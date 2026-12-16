import {
  recordingLevels,
  type RecordingLevel,
  type RecordingTarget,
  type Cursor,
} from '../activity/recording.js';
import type { createDiagnostics } from '../management/diagnostics.js';
import { defaults, validateLimits, type Limits } from '../activity/retention.js';
import { reviewLines } from './menu.js';
import { apply, back, field, link, type Page } from '../management/pages.js';
import type { Controller } from '../policy/session.js';

export const recordingLabels: Record<RecordingLevel, string> = {
  off: 'Off',
  metadata: 'Metadata only',
  sql: 'SQL only',
  full: 'Full',
  ephemeral: 'Ephemeral',
};
const descriptions: Record<RecordingLevel, string> = {
  off: 'No live inspection or query history.',
  metadata: 'Keep timing, target, status and counts only.',
  sql: 'Also keep sanitized SQL. No results or query cache.',
  full: 'Keep sanitized SQL, bounded redacted results and an in-memory result cache.',
  ephemeral: 'Inspect live for up to 60 seconds. No history, pins, drafts or cache.',
};
function fields(value: unknown, ...keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw Error('Invalid input');
}
function target(input: unknown, ...keys: string[]) {
  fields(input, 'id', 'revision', ...keys);
  const { id, revision } = input;
  if (typeof id !== 'string' || typeof revision !== 'number' || !Number.isSafeInteger(revision))
    throw Error('Invalid target');
  return { id, revision };
}
function item(input: Record<string, unknown>) {
  if (typeof input.key !== 'string' || !/^[-a-f0-9]{36}$/.test(input.key))
    throw Error('Invalid entry');
  return input.key;
}
function cursor(input: unknown): Cursor | undefined {
  if (input === undefined) return;
  fields(input, 'at', 'key');
  if (typeof input.at !== 'number' || !Number.isSafeInteger(input.at))
    throw Error('Invalid cursor');
  return { at: input.at, key: item(input) };
}

/** Service-owned pages and private operations behind the interactive management session. */
export function recordingControls(service: ReturnType<typeof createDiagnostics>, home: () => Page) {
  const { connections, recording } = service;
  // A status poll must not read the page and cancel a pending authentication challenge.
  // Track only its public live ID and expiry, including after the one-time token is spent.
  let display: { key: string; guard: AbortSignal; until: number } | undefined;
  function revealId() {
    if (display && !display.guard.aborted && performance.now() < display.until) return display.key;
    display = undefined;
    return undefined;
  }
  function label(id: string | null) {
    return (
      recordingLabels[recording.level(id)] +
      (id !== null && !recording.saved(id) ? ' (default)' : '')
    );
  }
  function index(): Page {
    return {
      title: 'Recording',
      hint: 'Choose a default or override one connection',
      items: [
        link('Global default · ' + label(null), () => choices(null)),
        ...connections
          .list()
          .map((row) => link(row.name + ' · ' + label(row.id), () => choices(row.id))),
        back(home),
      ],
    };
  }
  function choices(id: string | null): Page {
    const affected =
      id === null
        ? connections.list().filter((row) => !recording.saved(row.id))
        : [connections.get(id)];
    const name = id === null ? 'Global default' : connections.get(id).name;
    const change = (value: RecordingLevel | null) =>
      apply(
        value === null ? 'Use default · ' + label(null) : recordingLabels[value],
        'policy',
        [
          name + ' · currently ' + label(id),
          descriptions[value ?? recording.level(null)],
          'Where the effective level changes, discard history, results, pins, drafts and caches and interrupt pending work.',
          'Security audit and delivery to the requester remain independent.',
          ...affected.map((row) => row.name + ' · ' + row.id + ' · revision ' + row.revision),
        ],
        async () => {
          await recording.applyRecording(id, value);
          return index();
        }
      );
    return {
      title: name + ' · ' + label(id),
      items: [...(id === null ? [] : [change(null)]), ...recordingLevels.map(change), back(index)],
    };
  }
  function read(operation: string, input: unknown, guard?: (signal: AbortSignal) => void) {
    fields(input, 'id', 'revision', 'source', 'before', 'key', 'offset');
    const { source, offset } = input;
    const { id, revision } = target(input, 'source', 'before', 'key', 'offset');
    guard?.(service.watch(id, revision));
    if (source !== 'live') {
      service.retention.ensure();
      guard?.(service.retention.guard());
    }
    if (
      operation === 'activity-list' &&
      (source === 'live' || source === 'history' || source === 'pins')
    )
      return recording.list(target(input, 'source', 'before'), source, cursor(input.before));
    if (
      operation === 'activity-page' &&
      (source === 'live' || source === 'history') &&
      typeof offset === 'number'
    )
      return recording.page(
        target(input, 'source', 'key', 'offset'),
        item(input),
        source,
        offset,
        guard
      );
    if (operation === 'activity-draft') return recording.draft(target(input));
    throw Error('Invalid inspection');
  }
  function pin(
    row: RecordingTarget,
    key: string,
    pinned: boolean
  ): ReturnType<Controller['prepare']> {
    key = recording.retainedKey(key);
    const { at } = recording.page(row, key, 'history', 0);
    return {
      action: 'activity',
      review: [
        pinned ? 'Pin query' : 'Unpin query',
        connections.get(row.id).name,
        new Date(at).toISOString(),
        key,
      ],
      run: () => recording.pin(row, key, pinned),
    };
  }
  function prepare(operation: string, input: unknown): ReturnType<Controller['prepare']> {
    fields(input, 'id', 'revision', 'key', 'pinned', 'sql');
    if (operation === 'activity-reveal') {
      const key = item(input);
      const plan = recording.prepareReveal(target(input, 'key'), key);
      display = { key, guard: plan.guard, until: plan.until };
      return plan;
    }
    if (operation === 'activity-pin' && typeof input.pinned === 'boolean')
      return pin(target(input, 'key', 'pinned'), item(input), input.pinned);
    if (
      operation === 'activity-draft' &&
      typeof input.sql === 'string' &&
      input.sql.length <= 65536
    )
      return recording.prepareDraft(target(input, 'sql'), input.sql);
    throw Error('Invalid inspection');
  }
  return {
    index,
    choices,
    label,
    read,
    prepare,
    revealId,
    clearReveal: () => {
      display = undefined;
    },
  };
}

type Service = ReturnType<typeof createDiagnostics>;
type ActivityFilter = Parameters<Service['recording']['overview']>[0];
const names: Record<keyof Limits, string> = {
  historyDays: 'History days',
  resultDays: 'Result days',
  auditDays: 'Audit days',
  storageMB: 'Storage MB',
  maxRows: 'Max rows',
  resultMB: 'Result MB',
};

/** Manage retention only after the management controller has established an interactive session. */
export function activityPages(
  service: Service,
  home: () => Page,
  recording: ReturnType<typeof recordingControls>
) {
  const { retention, connections } = service;
  function warnings() {
    const { pressure, writeFailed, cleanupFailed, auditFailed } = retention.status();
    return [
      ...(pressure ? ['Storage over limit · results pruned'] : []),
      ...(writeFailed ? ['Activity write failed · check storage'] : []),
      ...(cleanupFailed ? ['Cleanup failed · check storage'] : []),
      ...(auditFailed ? ['Audit write failed · check storage'] : []),
    ];
  }
  function settings(): Page {
    return {
      title: 'Retention',
      hint: 'Activity · ' + retention.status().bytes + ' bytes',
      items: [
        ...warnings().map((line) => link(line, settings)),
        link('Global defaults', () => edit(null)),
        ...connections
          .list()
          .map((row) => link(row.name + ' · ' + recording.label(row.id), () => edit(row.id))),
        back(() => page()),
      ],
    };
  }
  function edit(id: string | null, draft: Partial<Limits> = {}, hint?: string): Page {
    const name = id ? connections.get(id).name : 'Global defaults';
    const current = retention.limits(id);
    const saved = retention.saved(id);
    const effective = { ...current, ...draft };
    const keys = Object.keys(names) as (keyof Limits)[];
    const save = (value: Partial<Limits> | null) =>
      apply(
        value ? 'Save limits' : id ? 'Use global defaults' : 'Restore built-in defaults',
        'policy',
        [
          name,
          ...(id ? [id] : []),
          ...keys.map(
            (k) =>
              names[k] +
              ' · ' +
              current[k] +
              ' → ' +
              (value ? effective : id ? retention.limits() : defaults)[k]
          ),
          'The global storage limit also applies across connections. Each MB is 1,048,576 bytes.',
          'This can permanently delete history, results, pins, drafts and security events. Live results, caches and pending work will be cleared.',
        ],
        () => {
          retention.configure(id, value);
          return settings();
        }
      );
    return {
      title: 'Retention · ' + name,
      hint: hint ?? 'Positive integers · MB may be fractional',
      items: [
        ...keys.map((k) =>
          field(names[k], String(effective[k]), (text) => {
            try {
              if (!/^\d+(?:\.\d+)?$/.test(text)) throw Error('Invalid limit');
              return edit(id, validateLimits({ ...draft, [k]: Number(text) }));
            } catch {
              return edit(id, draft, 'Invalid ' + names[k] + ' · enter a positive value');
            }
          })
        ),
        ...(Object.keys(draft).length ? [save(draft)] : []),
        ...(Object.keys(saved).length ? [save(null)] : []),
        back(settings),
      ],
    };
  }
  function page(filter: ActivityFilter = {}, before?: Cursor): Page {
    if (retention.status().cleanupFailed) return settings();
    const { entries, metrics: m, next } = service.recording.overview(filter, before);
    const refresh = () => page(filter, before);
    function detail(id: string, revision: number, key: string): Page {
      // Re-read by identity on every navigation. Only show metadata in this workspace.
      const current = service.recording.summary({ id, revision }, key);
      const lines = [
        recording.label(id),
        connections.get(id).name,
        id,
        current.status === 'failed' ? 'Execution failed or interrupted' : 'Succeeded',
        current.path,
        new Date(current.at).toISOString(),
        current.rowCount + ' rows',
        current.elapsedMs + ' ms',
        current.available + ' saved rows',
        ...(current.truncated ? ['Truncated'] : []),
        ...(current.cached ? ['Cache hit'] : []),
        ...(current.pinned ? ['Pinned'] : []),
        current.client,
        'Session',
        current.session,
      ];
      return {
        guard: retention.guard(),
        title: 'Activity · ' + current.client,
        items: [
          ...reviewLines(lines, 20).map((line) => link(line, refresh)),
          link('Same session', () => page({ ...filter, session: current.session })),
          link('Same connection', () => page({ ...filter, id })),
          back(refresh),
        ],
      };
    }
    const input = (key: 'client' | 'session', label: string) =>
      field(label, filter[key] ?? '', (value) => {
        if (!/^[-\w]{0,128}$/.test(value)) throw Error('Invalid filter');
        return page({ ...filter, [key]: value });
      });
    return {
      guard: retention.guard(),
      title: 'Activity · ' + recording.label(filter.id ?? null) + (filter.id ? '' : ' default'),
      hint: m.total + ' queries · ' + m.errors + ' errors',
      items: [
        ...warnings().map((line) => link(line, settings)),
        link('Retention', settings),
        link('Recording levels', recording.index),
        link('Connection · ' + (filter.id ? connections.get(filter.id).name : 'All'), () => ({
          guard: retention.guard(),
          title: 'Filter connection',
          items: [
            link('All', () => page({ ...filter, id: undefined })),
            ...connections
              .list()
              .filter((row) => row.enabled)
              .map((row) =>
                link(row.name + ' · ' + recording.label(row.id), () =>
                  page({ ...filter, id: row.id })
                )
              ),
            back(refresh),
          ],
        })),
        input('client', 'Client'),
        input('session', 'Session'),
        link(filter.status ? 'Show all outcomes' : 'Errors only', () =>
          page({ ...filter, status: filter.status ? undefined : 'failed' })
        ),
        link('Refresh', () => page(filter)),
        link('Clear filters', () => page()),
        link(m.rows + ' rows · ' + m.elapsedMs + ' ms', refresh),
        link(m.cacheHits + ' cache hits · ' + m.truncated + ' truncated', refresh),
        ...entries.map((row) =>
          link(
            (row.status === 'failed' ? 'Failed' : row.truncated ? 'Truncated' : 'OK') +
              ' · ' +
              row.name +
              ' · ' +
              recordingLabels[row.level] +
              ' · ' +
              row.client +
              ' · ' +
              new Date(row.at).toISOString(),
            () => detail(row.id, row.revision, row.key)
          )
        ),
        ...(next ? [link('Older queries', () => page(filter, next))] : []),
        back(home),
      ],
    };
  }
  return { page, settings };
}
