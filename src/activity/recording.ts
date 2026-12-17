import { createHash, randomUUID } from 'node:crypto';
import { activityMetrics } from '../classes/MetricsManager.js';
import { eventId } from '../utils/audit-logger.js';
import { createRetention } from './retention.js';
import { queryShape } from './shape.js';
import type { Connections } from '../management/connections.js';
import {
  loadRedaction,
  publicStatement,
  sanitizeSql,
  type createDisclosure,
  type PublicResult,
} from '../policy/disclosure.js';
import { loadProfile, type QueryRequest } from '../policy/evaluate.js';
import { tokenize } from '../policy/objects.js';
import type { Controller } from '../policy/session.js';
import type { ReadResult } from '../service/execute.js';
import type { Stores } from '../storage/stores.js';

export const recordingLevels = ['off', 'metadata', 'sql', 'full', 'ephemeral'] as const;
export type RecordingLevel = (typeof recordingLevels)[number];
export type RecordingTarget = { id: string; revision: number };
export type ListSource = 'live' | 'history' | 'pins';
export type Cursor = { at: number; key: string };
export interface Summary extends Cursor, RecordingTarget {
  session: string;
  client: string;
  path: QueryRequest['path'];
  status: 'ok' | 'failed';
  rowCount: number;
  elapsedMs: number;
  cached: boolean;
  truncated: boolean;
  pinned: boolean;
  available: number;
  /** Statement keyword and table names only (see queryShape). Absent on older entries. */
  operation?: string;
  tables?: string[];
}
export interface RecordingEntry {
  guard: string;
  summary: Summary;
  sql?: string;
  result?: PublicResult;
}
interface LiveEntry {
  historyKey: string;
  lifetime: AbortSignal;
  entry: RecordingEntry;
  until: number;
  release: () => void;
  reveal?: string;
}
export interface RecordingPage extends Summary {
  level: RecordingLevel;
  sql?: string;
  rows?: PublicResult['rows'];
  transformed?: PublicResult['transformed'];
  offset: number;
  next: number | null;
  remainingMs?: number;
  canReveal: boolean;
}
const prefix = (id: string) => 'recording:' + id + ':';
const entryKey = (id: string, key: string) => prefix(id) + 'entry:' + key;
const setting = (id: string | null) =>
  id === null ? 'recording:default' : 'recording:override:' + id;
const savesText = (level: RecordingLevel) => level === 'full' || level === 'sql';
const showsRows = (level: RecordingLevel) => level === 'full' || level === 'ephemeral';
const retains = (level: RecordingLevel) => level !== 'off' && level !== 'ephemeral';

/** Run inside the same multi-file transaction as a connection or policy change. */
export function purgeRecording(stores: Stores, ids: string[]) {
  if (!ids.length) return;
  const changed = new Set(ids);
  for (const [store, namespace] of [
    [stores.activity, 'recording:'],
    [stores.cache, 'connection:'],
  ] as const) {
    const remove: string[] = [];
    for (const [key] of store.rows(namespace)) if (changed.has(key.split(':')[1])) remove.push(key);
    for (const key of remove) store.delete(key);
  }
}

function boundedSql(sql: string | null) {
  return sql && Buffer.byteLength(sql) <= 65536 ? sql : undefined;
}
function compare(a: Cursor, b: Cursor) {
  return b.at - a.at || b.key.localeCompare(a.key);
}

// A projected cell may itself echo a bind or literal (SELECT ? AS alias).
// Suppress the whole durable result if it contains an input. Bound the work
// on large IN lists. Never alter delivery or apply a second redaction pass.
function echoesInput(q: QueryRequest, index: number, result: PublicResult) {
  const { sql, parameters } = q.statements[index];
  const values = new Set(
    parameters.filter((p) => typeof p === 'string' || typeof p === 'number').map(String)
  );
  for (const token of tokenize(sql, q.target.adapter)) {
    // SQLite can resolve a quoted name as a literal. SQL Server quoting is
    // session-dependent. MySQL already refuses ambiguous quotes in tokenize.
    if (token.startsWith('"') && q.target.adapter !== 'postgresql') return true;
    if (token.startsWith("'")) values.add(token.slice(1, -1).replaceAll("''", "'"));
    if (/^\d/.test(token)) values.add(String(Number(token)));
  }
  values.delete('');
  if (!values.size) return false;
  if (values.size > 128) return true;
  let echo = false;
  const serialized = JSON.stringify(result, (_, value) => {
    if ((typeof value === 'number' || typeof value === 'string') && values.has(String(value)))
      echo = true;
    return value;
  });
  return (
    echo ||
    Array.from(values).some(
      (value) => value.length >= 4 && serialized.includes(JSON.stringify(value).slice(1, -1))
    )
  );
}

/** One owner serializes publication, pinning and purge in synchronous SQLite transactions. */
export function createRecording(
  stores: Stores,
  connections: Connections,
  disclosure: ReturnType<typeof createDisclosure>,
  invalidate: (ids: string[]) => void
) {
  const { activity, config } = stores;
  const live = new Map<string, LiveEntry>();
  const pending = new Map<string, WeakMap<object, string>>();
  let closed = false;
  function saved(id: string | null) {
    const value = config.get<RecordingLevel>(setting(id));
    if (value !== undefined && !recordingLevels.includes(value))
      throw Error('Invalid recording level');
    return value;
  }
  function level(id: string | null = null): RecordingLevel {
    return saved(id) ?? saved(null) ?? 'sql';
  }
  function current({ id, revision }: RecordingTarget) {
    const row = connections.execution(id);
    if (closed || revision !== row.revision) throw Error('Recording unavailable');
    const ceiling = level(id);
    // Include actual policy contents so a restored store cannot reuse a revision
    // number to open data captured under a different profile.
    const guard = createHash('sha256')
      .update(
        JSON.stringify([
          row,
          ceiling,
          loadProfile(config, row.policyId),
          loadRedaction(config, row.redactionId),
        ])
      )
      .digest('hex');
    return { row, ceiling, guard };
  }
  function reconcile() {
    const guards = new Map<string, string | null>();
    stores.transaction(() => {
      const remove: string[] = [];
      for (const [key, value] of activity.rows<{ guard: string }>('recording:')) {
        const id = key.split(':')[1];
        if (!guards.has(id)) {
          try {
            const { ceiling, guard } = current(connections.execution(id));
            guards.set(id, retains(ceiling) ? guard : null);
          } catch {
            guards.set(id, null);
          }
        }
        if (!guards.get(id) || guards.get(id) !== value.guard) remove.push(key);
      }
      for (const key of remove) activity.delete(key);
      // Managed results are never restored from a persistent query cache.
      const obsolete: string[] = [];
      for (const [key] of stores.cache.rows('connection:')) {
        const [, id, kind] = key.split(':');
        if (kind === 'results' || !config.get<{ enabled: boolean }>('connection:' + id)?.enabled)
          obsolete.push(key);
      }
      for (const key of obsolete) stores.cache.delete(key);
      for (const [key] of config.entries('recording:override:')) {
        if (!config.get('connection:' + key.split(':')[2])) config.delete(key);
      }
    });
  }
  reconcile();
  const retention = createRetention(stores, connections, invalidate);
  // The newest result Claude received, for the pane. Memory only: never written to a store.
  let latest: {
    id: string;
    key: string;
    guard: string;
    rows: PublicResult['rows'];
    transformed: PublicResult['transformed'];
  } | null = null;
  function forget(key: string) {
    const item = live.get(key);
    if (!item) return;
    if (item.reveal) disclosure.forget(item.reveal);
    item.release();
    live.delete(key);
  }
  function clear(ids?: string[]) {
    if (latest && (!ids || ids.includes(latest.id))) latest = null;
    if (!closed && ids) retention.invalidated(ids);
    if (ids) for (const id of ids) pending.delete(id);
    else pending.clear();
    for (const [key, item] of live) if (!ids || ids.includes(item.entry.summary.id)) forget(key);
  }
  function publish(entry: RecordingEntry, origin: AbortSignal, reveal?: string) {
    const historyKey = entry.summary.key;
    // A pin or a recovered history identifier must never grant live access.
    const key = randomUUID();
    const lifetime = new AbortController();
    if (live.size >= 64) forget(live.keys().next().value!);
    const expire = () => forget(key);
    const timer = setTimeout(expire, 60000).unref();
    origin.addEventListener('abort', expire, { once: true });
    live.set(key, {
      entry: { ...entry, summary: { ...entry.summary, key } },
      historyKey,
      lifetime: lifetime.signal,
      until: performance.now() + 60000,
      reveal,
      release() {
        lifetime.abort();
        clearTimeout(timer);
        origin.removeEventListener('abort', expire);
      },
    });
  }
  function active(key: string) {
    const item = live.get(key);
    if (item && performance.now() < item.until) return item;
    forget(key);
    return undefined;
  }
  async function applyRecording(id: string | null, value: RecordingLevel | null): Promise<void> {
    if (closed || (value === null ? id === null : !recordingLevels.includes(value)))
      throw Error('Invalid recording level');
    const affected = (
      id === null
        ? connections.list().filter((row) => saved(row.id) === undefined)
        : [connections.get(id)]
    ).filter((row) => level(row.id) !== (value ?? level(null)));
    const ids = affected.map((row) => row.id);
    // Every publisher checks this exact revision immediately before synchronous
    // insertion. No await or queued write can outlive the fence.
    stores.transaction(() => {
      const revision = connections.revision() + 1;
      if (value === null) config.delete(setting(id));
      else config.set(setting(id), value);
      purgeRecording(stores, ids);
      for (const row of affected) config.set('connection:' + row.id, { ...row, revision });
      config.set('revision', revision);
    });
    invalidate(ids);
  }
  function record(
    q: QueryRequest,
    index: number,
    status: Summary['status'],
    result: Pick<ReadResult, 'elapsedMs' | 'truncated' | 'rowCount'> & Partial<ReadResult>,
    origin: AbortSignal,
    reveal?: string
  ) {
    const { id, revision, adapter } = q.target;
    const { guard, ceiling } = current(q.target);
    if (ceiling === 'off' || q.path === 'discovery' || origin.aborted) return;
    const key = randomUUID();
    const entry: RecordingEntry = {
      guard,
      summary: {
        id,
        revision,
        key,
        at: Date.now(),
        session: eventId(q.session),
        client: q.client === 'Editor' || q.client === 'MCP' ? q.client : 'unknown',
        path: q.path,
        status,
        rowCount: result.rowCount,
        elapsedMs: result.elapsedMs,
        cached: !!result.cached,
        truncated: result.truncated,
        pinned: false,
        available: 0,
        ...queryShape(q.statements[index].sql, adapter),
      },
    };
    if (savesText(ceiling) || ceiling === 'ephemeral')
      entry.sql = boundedSql(publicStatement(q.statements[index], adapter).sql);
    if (showsRows(ceiling) && result.rows && result.transformed) {
      const n = retention.fit(id, { rows: result.rows, transformed: result.transformed });
      if (n >= 0) {
        entry.result = structuredClone({
          rows: result.rows.slice(0, n),
          transformed: result.transformed,
        });
        entry.summary.available = n;
      }
      if (n < result.rows.length || result.truncated) {
        entry.summary.truncated = true;
        if (reveal) disclosure.forget(reveal);
        reveal = undefined;
      }
    }
    if (retains(ceiling)) {
      const retained =
        entry.result && echoesInput(q, index, entry.result)
          ? {
              ...entry,
              result: undefined,
              summary: { ...entry.summary, truncated: true, available: 0 },
            }
          : entry;
      retention.write(entryKey(id, key), retained);
    }
    if (q.client === 'MCP') {
      const shown =
        result.rows && result.transformed && status === 'ok'
          ? { rows: result.rows.slice(0, 50), transformed: result.transformed }
          : null;
      latest =
        shown && !echoesInput(q, index, shown)
          ? { id, key, guard, ...structuredClone(shown) }
          : { id, key, guard, rows: [], transformed: [] };
    }
    publish(entry, origin, reveal);
  }
  /** The rows of Claude's newest query, while it is still the newest and its policy is unchanged. */
  function latestResult(target: RecordingTarget, key: string) {
    if (!latest || latest.key !== key || latest.id !== target.id) return null;
    let guard: string;
    try {
      ({ guard } = current(target));
    } catch {
      return null;
    }
    if (guard !== latest.guard) return null;
    return structuredClone({ rows: latest.rows, transformed: latest.transformed });
  }
  function overview(
    filter: Partial<Pick<Summary, 'id' | 'session' | 'client' | 'status'>>,
    before?: Cursor
  ) {
    retention.ensure();
    const metrics = activityMetrics();
    const entries: (Summary & { level: RecordingLevel; name: string })[] = [];
    const visible = new Map<string, ReturnType<typeof current>>();
    for (const row of connections.list()) {
      if (!row.enabled || (filter.id && row.id !== filter.id) || !retains(level(row.id))) continue;
      visible.set(row.id, current(row));
    }
    for (const [key, entry] of activity.rows<RecordingEntry>('recording:')) {
      const row = entry.summary;
      if (!row || key !== entryKey(row.id, row.key)) continue;
      const target = visible.get(row.id);
      if (
        !target ||
        target.guard !== entry.guard ||
        target.row.revision !== row.revision ||
        (filter.client && row.client !== filter.client) ||
        (filter.session && row.session !== filter.session) ||
        (filter.status && row.status !== filter.status)
      )
        continue;
      metrics.add(row);
      if (before && compare(row, before) <= 0) continue;
      entries.push({ ...row, level: target.ceiling, name: target.row.name });
      if (entries.length >= 100) {
        entries.sort(compare);
        entries.length = 51;
      }
    }
    entries.sort(compare);
    const next = entries.length > 50 ? { key: entries[49].key, at: entries[49].at } : null;
    return { entries: entries.slice(0, 50), next, metrics: metrics.totals };
  }
  function list(target: RecordingTarget, source: ListSource, before?: Cursor) {
    if (source !== 'live') retention.ensure();
    const { guard, ceiling } = current(target);
    const entries: Summary[] = [];
    const add = (entry?: RecordingEntry) => {
      if (entry?.guard !== guard || entry.summary.id !== target.id) return;
      if (source === 'pins' && !entry.summary.pinned) return;
      if (!before || compare(entry.summary, before) > 0) entries.push({ ...entry.summary });
      if (entries.length >= 100) {
        entries.sort(compare);
        entries.length = 51;
      }
    };
    if (ceiling !== 'off' && source === 'live') {
      for (const key of live.keys()) add(active(key)?.entry);
    } else if (retains(ceiling) && source !== 'live') {
      for (const [, entry] of activity.rows<RecordingEntry>(prefix(target.id) + 'entry:'))
        add(entry);
    }
    entries.sort(compare);
    const next = entries.length > 50 ? { key: entries[49].key, at: entries[49].at } : null;
    return { level: ceiling, entries: entries.slice(0, 50), next };
  }
  function lookup(target: RecordingTarget, key: string, source: 'history' | 'live') {
    const { guard, ceiling } = current(target);
    if (source !== 'live') retention.ensure();
    const item = source === 'live' ? active(key) : undefined;
    const entry =
      source === 'live'
        ? item?.entry
        : retains(ceiling)
          ? activity.get<RecordingEntry>(entryKey(target.id, key))
          : undefined;
    if (
      ceiling === 'off' ||
      entry?.guard !== guard ||
      entry.summary.key !== key ||
      entry.summary.id !== target.id
    )
      throw Error('Recording unavailable');
    return { entry, item, ceiling };
  }
  function page(
    target: RecordingTarget,
    key: string,
    source: 'history' | 'live',
    offset: number,
    guard?: (signal: AbortSignal) => void
  ): RecordingPage {
    const { entry, item, ceiling } = lookup(target, key, source);
    if (item) guard?.(item.lifetime);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > entry.summary.available)
      throw Error('Invalid offset');
    const result = showsRows(ceiling) ? entry.result : undefined;
    const rows = result?.rows.slice(offset, offset + 50);
    const next = offset + (rows?.length ?? 0);
    return {
      ...entry.summary,
      level: ceiling,
      offset,
      next: next < entry.summary.available ? next : null,
      sql: ceiling === 'metadata' ? undefined : entry.sql,
      rows: structuredClone(rows),
      transformed: structuredClone(result?.transformed),
      remainingMs: item ? Math.max(0, Math.floor(item.until - performance.now())) : undefined,
      canReveal: !!item?.reveal && disclosure.available(item.reveal),
    };
  }
  function retainedKey(key: string) {
    return active(key)?.historyKey ?? key;
  }
  function pin(target: RecordingTarget, key: string, pinned: boolean) {
    key = retainedKey(key);
    const { entry } = lookup(target, key, 'history');
    retention.pin(entryKey(target.id, key), entry.guard, pinned);
    for (const item of live.values())
      if (item.historyKey === key) item.entry.summary.pinned = pinned;
  }
  function prepareReveal(
    target: RecordingTarget,
    key: string
  ): ReturnType<Controller['prepare']> & { until: number; guard: AbortSignal } {
    const { item, ceiling } = lookup(target, key, 'live');
    if (!item?.reveal || !showsRows(ceiling)) throw Error('Reveal unavailable');
    const plan = disclosure.prepareReveal(item.reveal);
    return {
      ...plan,
      guard: item.lifetime,
      review: [
        'View original cells once',
        connections.get(target.id).name,
        'Live result ' + key,
        'No copying or exporting',
      ],
    };
  }
  function draft(target: RecordingTarget) {
    const { guard, ceiling } = current(target);
    if (!savesText(ceiling)) return null;
    retention.ensure();
    const value = activity.get<{ guard: string; sql: string }>(prefix(target.id) + 'draft');
    return value?.guard === guard ? value.sql : null;
  }
  function cleanDraft(target: RecordingTarget, sql: string) {
    const { row, ceiling } = current(target);
    const type = row.config.type;
    const adapter = type === 'postgres' ? 'postgresql' : type === 'sqlserver' ? 'mssql' : type;
    const cleaned = sql === '' ? '' : boundedSql(sanitizeSql(sql, adapter));
    if (!savesText(ceiling) || cleaned === undefined) throw Error('Draft unavailable');
    return cleaned;
  }
  function saveDraft(target: RecordingTarget, sql: string) {
    const sanitized = cleanDraft(target, sql);
    const key = prefix(target.id) + 'draft';
    retention.write(
      key,
      sanitized ? { guard: current(target).guard, sql: sanitized, at: Date.now() } : null
    );
  }
  // The pending challenge only owns a token. Dropping the map on invalidation
  // removes even unconfirmed draft text, and abandoned tokens can be collected.
  function prepareDraft(target: RecordingTarget, sql: string): ReturnType<Controller['prepare']> {
    const sanitized = cleanDraft(target, sql);
    const token = {};
    const drafts = pending.get(target.id) ?? new WeakMap<object, string>();
    drafts.set(token, sanitized);
    pending.set(target.id, drafts);
    return draftPlan(target, token, !!sanitized);
  }
  function draftPlan(
    target: RecordingTarget,
    token: object,
    save: boolean
  ): ReturnType<Controller['prepare']> {
    return {
      action: 'activity',
      review: [
        save ? 'Replace draft with sanitized SQL' : 'Delete draft',
        connections.get(target.id).name,
        'Literals and parameters are not saved.',
      ],
      run() {
        const value = pending.get(target.id)?.get(token);
        if (value === undefined) throw Error('Draft unavailable');
        pending.get(target.id)?.delete(token);
        saveDraft(target, value);
      },
    };
  }
  return {
    retention,
    overview,
    summary(target: RecordingTarget, key: string) {
      return { ...lookup(target, key, 'history').entry.summary };
    },
    applyRecording,
    level,
    saved,
    record,
    list,
    page,
    pin,
    retainedKey,
    draft,
    prepareDraft,
    saveDraft,
    prepareReveal,
    clear,
    latestResult,
    close() {
      closed = true;
      retention.close();
      clear();
    },
  };
}
