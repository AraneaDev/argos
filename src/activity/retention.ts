import type { Connections } from '../management/connections.js';
import type { PublicResult } from '../policy/disclosure.js';
import type { Stores } from '../storage/stores.js';
import { auditFailed, type SecurityEvent } from '../utils/audit-logger.js';
import type { RecordingEntry } from './recording.js';

export const defaults = Object.freeze({
  historyDays: 30,
  resultDays: 7,
  auditDays: 90,
  storageMB: 500,
  maxRows: 1000,
  resultMB: 5,
});
export type Limits = Record<keyof typeof defaults, number>;
type Draft = { at: number; guard: string; sql: string };
const day = 86400000;
const mb = 1024 * 1024;
const setting = (id: string | null) => 'retention:' + (id === null ? 'default' : 'override:' + id);
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Days and rows are positive integers. A fractional MB can express a sub-frame result cap. */
export function validateLimits(value: Partial<Limits>) {
  for (const [field, n] of Object.entries(value)) {
    if (
      !Object.hasOwn(defaults, field) ||
      !Number.isFinite(n) ||
      (field.endsWith('MB')
        ? n * mb < 1 || n * mb > Number.MAX_SAFE_INTEGER
        : !Number.isSafeInteger(n) ||
          n < 1 ||
          (field.endsWith('Days') && n * day > Number.MAX_SAFE_INTEGER))
    )
      throw Error('Invalid retention limit');
  }
  return value;
}

/** Count UTF-8 encoded JSON, including transformation labels, delimiters and array commas. */
function fit(result: PublicResult, limits: Limits) {
  let left =
    Math.floor(limits.resultMB * mb) - bytes({ rows: [], transformed: result.transformed });
  if (left < 0) return -1;
  let n = 0;
  for (const row of result.rows) {
    if (n === limits.maxRows) break;
    left -= bytes(row) + (n ? 1 : 0);
    if (left < 0) break;
    n++;
  }
  return n;
}
function truncate(entry: RecordingEntry, n: number) {
  entry.summary.truncated = true;
  entry.summary.available = Math.max(0, n);
  if (n > 0) entry.result!.rows.length = n;
  else delete entry.result;
}

type Usage = { bytes: number; byId: Map<string, number>; due: number; pressure: boolean };
function add(usage: Usage, id: string, size: number) {
  usage.bytes += size;
  usage.byId.set(id, (usage.byId.get(id) ?? 0) + size);
}

/**
 * One owner serializes pruning with publication. Track only aggregate usage between passes.
 * The budget covers encoded activity records, excluding SQLite free pages and separate audit.
 */
export function createRetention(
  stores: Stores,
  connections: Connections,
  invalidate: (ids: string[]) => void
) {
  const { activity, config } = stores;
  let writeFailed = false,
    cleanupFailed = false;
  let lifetime = new AbortController();
  function revoke() {
    lifetime.abort();
    lifetime = new AbortController();
  }
  function saved(id: string | null) {
    return validateLimits(config.get<Partial<Limits>>(setting(id)) ?? {});
  }
  function limits(id: string | null = null): Limits {
    return { ...defaults, ...saved(null), ...(id ? saved(id) : {}) };
  }
  function pruneAudit(now: number) {
    const days = new Map<string, number>();
    const global = limits().auditDays;
    const expired: string[] = [];
    for (const [key, event] of config.rows<SecurityEvent>('audit:')) {
      const id = event.connection;
      if (id && !days.has(id)) days.set(id, limits(id).auditDays);
      if (Date.parse(event.at) + (id ? days.get(id)! : global) * day <= now) expired.push(key);
    }
    for (const key of expired) config.delete(key);
    return expired.length;
  }
  function sweep(now: number, tighten = false) {
    const next: Usage = { bytes: 0, byId: new Map(), due: Infinity, pressure: false };
    const global = limits();
    const settings = new Map<string, Limits>();
    const expired: string[] = [];
    const changes = new Map<string, number>();
    const results: { key: string; id: string; at: number }[] = [];
    // The store iterator decrypts one row at a time. Never gather result payloads in memory.
    for (const [key, value] of activity.rows<RecordingEntry | Draft>('recording:')) {
      const id = key.split(':')[1];
      if (!settings.has(id)) settings.set(id, limits(id));
      const cap = settings.get(id)!;
      const at = 'summary' in value ? value.summary.at : value.at;
      const until = at + cap.historyDays * day;
      if (until <= now) {
        expired.push(key);
        continue;
      }
      next.due = Math.min(next.due, until);
      if ('summary' in value && value.result) {
        const deadline = at + cap.resultDays * day;
        const n = deadline <= now ? -1 : fit(value.result, cap);
        if (n < value.result.rows.length) {
          changes.set(key, n);
          truncate(value, n);
        }
        if (value.result) {
          results.push({ key, id, at });
          next.due = Math.min(next.due, deadline);
        }
      }
      add(next, id, bytes([key, value]));
    }
    for (const key of expired) activity.delete(key);
    for (const [key, n] of changes) {
      const entry = activity.get<RecordingEntry>(key)!;
      truncate(entry, n);
      activity.set(key, entry);
    }
    const localPressure = (id: string) => next.byId.get(id)! > settings.get(id)!.storageMB * mb;
    const sharedPressure = () => next.bytes > global.storageMB * mb;
    results.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
    // Resolve local excess first so unrelated connections do not lose results needlessly.
    function evict(key: string, id: string) {
      const entry = activity.get<RecordingEntry>(key)!;
      if (!entry.result) return;
      const size = bytes([key, entry]);
      truncate(entry, 0);
      add(next, id, bytes([key, entry]) - size);
      activity.set(key, entry);
      changes.set(key, 0);
    }
    for (const { key, id } of results) if (localPressure(id)) evict(key, id);
    for (const { key, id } of results) {
      if (!sharedPressure()) break;
      evict(key, id);
    }
    next.pressure = sharedPressure() || [...next.byId.keys()].some(localPressure);
    const removedAudit = pruneAudit(now);
    return { next, changed: !!(tighten || removedAudit || expired.length || changes.size) };
  }
  function refresh(cutoff?: number, update?: (now: number) => void) {
    try {
      const { next, changed } = stores.transaction(() => {
        const now = cutoff ?? Date.now();
        if (!Number.isSafeInteger(now)) throw Error('Invalid time');
        update?.(now);
        return sweep(now, !!update);
      });
      if (changed) revoke();
      cleanupFailed = false;
      return next;
    } catch {
      cleanupFailed = true;
      throw Error('Activity cleanup failed');
    }
  }
  let usage = refresh();
  function ensure() {
    if (Date.now() >= usage.due || cleanupFailed) usage = refresh();
  }
  function configure(id: string | null, change: Partial<Limits> | null) {
    const ids = id === null ? connections.list().map((row) => row.id) : [connections.get(id).id];
    const value = change && validateLimits({ ...saved(id), ...change });
    // Expire under the old settings first. Raising a limit between timer ticks
    // must not make an expired draft, result, history entry or audit event visible.
    usage = refresh(undefined, (now) => {
      if (now >= usage.due || cleanupFailed) sweep(now);
      else pruneAudit(now);
      if (value) config.set(setting(id), value);
      else config.delete(setting(id));
      config.set('revision', connections.revision() + 1);
    });
    invalidate(ids);
  }
  function pin(key: string, guard: string, pinned: boolean) {
    let found = false;
    usage = refresh(undefined, (now) => {
      // A lookup before acquiring the write lock may include expired rows.
      // Commit due cleanup even when there is no longer an entry to pin.
      if (now >= usage.due || cleanupFailed) sweep(now);
      const entry = activity.get<RecordingEntry>(key);
      if (entry?.guard !== guard) return;
      entry.summary.pinned = pinned;
      activity.set(key, entry);
      found = true;
    });
    if (!found) throw Error('Recording unavailable');
  }
  function write(key: string, value: RecordingEntry | Draft | null) {
    ensure();
    const id = key.split(':')[1];
    const cap = limits(id);
    const budget = limits().storageMB * mb;
    // Keep minimal metadata if eviction cannot relieve pressure. Stop growing
    // the affected store until expiry, deletion or a larger budget frees space.
    if (
      value &&
      usage.pressure &&
      (usage.bytes > budget || (usage.byId.get(id) ?? 0) > cap.storageMB * mb)
    ) {
      if ('summary' in value) return;
      throw Error('Activity storage limit exceeded');
    }
    const size = value ? bytes([key, value]) : 0;
    const publish = () => (value ? activity.set(key, value) : activity.delete(key));
    try {
      if (
        !value ||
        !('summary' in value) ||
        usage.bytes + size > budget ||
        (usage.byId.get(id) ?? 0) + size > cap.storageMB * mb
      ) {
        usage = refresh(undefined, publish);
      } else {
        activity.set(key, value);
        add(usage, id, size);
        usage.due = Math.min(
          usage.due,
          value.summary.at +
            day * Math.min(cap.historyDays, value.result ? cap.resultDays : Infinity)
        );
      }
    } catch (error) {
      writeFailed = true;
      throw error;
    }
  }
  // Security events can arrive independently of query recording, including when Off.
  const timer = setInterval(() => {
    try {
      ensure();
      if (stores.transaction(() => pruneAudit(Date.now()))) revoke();
    } catch {
      cleanupFailed = true;
    }
  }, 60000).unref();
  return {
    configure,
    limits,
    saved,
    ensure,
    pin,
    write,
    fit: (id: string, result: PublicResult) => fit(result, limits(id)),
    async enforceRetention(nowMs: number): Promise<void> {
      usage = refresh(nowMs);
    },
    invalidated(ids: string[]) {
      if (ids.length) revoke();
      if (ids.some((id) => usage.byId.has(id))) usage.due = 0;
    },
    status() {
      if (!cleanupFailed && usage.due <= Date.now()) {
        try {
          ensure();
        } catch {
          /* Report cleanup failure even if the store remains full. */
        }
      }
      return {
        bytes: usage.bytes,
        pressure: usage.pressure,
        writeFailed,
        cleanupFailed,
        auditFailed: auditFailed(config),
      };
    },
    guard: (): AbortSignal => lifetime.signal,
    failed() {
      writeFailed = true;
    },
    close() {
      clearInterval(timer);
      lifetime.abort();
    },
  };
}
