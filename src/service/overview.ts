import type { createDiagnostics } from '../management/diagnostics.js';
import { loadProfile } from '../policy/evaluate.js';
import type { Stores } from '../storage/stores.js';
import { actions, decisions } from '../ui/audit.js';
import type { SecurityEvent } from '../utils/audit-logger.js';

export interface PaneQuery {
  key: string;
  /** The connection's id, for asking `pane.detail` about this query. */
  connectionId: string;
  at: number;
  connection: string;
  client: string;
  operation: string;
  tables: string[];
  status: 'ok' | 'failed';
  rowCount: number;
  elapsedMs: number;
  cached: boolean;
  truncated: boolean;
  pinned: boolean;
}
export interface PaneConnection {
  id: string;
  name: string;
  lastAt: number | null;
  total: number;
  errors: number;
  schema: { tables: number; views: number; refreshedAt: number; stale: boolean } | null;
}
export interface PaneAudit {
  key: string;
  at: string;
  action: string;
  decision: string;
  connection?: string;
}
/**
 * What the Claude Code pane may show of the private tabs. Claude can read the
 * pane, so this is metadata only: no SQL text, literal, result value, object
 * name beyond the tables a statement names, session or request identifier.
 * Strict mode requires a sign-in for these screens, so it withholds all of it.
 */
export type PaneOverview =
  | { strict: true }
  | { strict: false; queries: PaneQuery[]; connections: PaneConnection[]; audit: PaneAudit[] };

const LIMIT = 50;

/** Strict unless the saved policy is explicitly Standard. Unconfigured means Standard. */
export function strictPane(stores: Stores) {
  const saved = stores.config.get<{ settings?: { mode?: unknown } }>('security:management');
  return saved !== undefined && saved.settings?.mode !== 'standard';
}

type Service = ReturnType<typeof createDiagnostics>;
interface Listed {
  id: string;
  name: string;
  policyId: string;
}

/**
 * Enabled connections. The full record check refuses the whole list when one
 * stored row is malformed, so fall back to the raw rows, one at a time.
 */
function enabledConnections(stores: Stores, service: Service): Listed[] {
  try {
    return service.connections.list().filter((row) => row.enabled);
  } catch {
    return stores.config
      .entries<{ name?: unknown; enabled?: unknown; policyId?: unknown }>('connection:')
      .flatMap(([key, row]) =>
        row && row.enabled === true && typeof row.name === 'string'
          ? [
              {
                id: key.slice('connection:'.length),
                name: row.name,
                policyId: typeof row.policyId === 'string' ? row.policyId : 'read-only',
              },
            ]
          : []
      );
  }
}

/** The newest audit events still inside retention. An unreadable store gives none. */
function recentEvents(stores: Stores, retention: Service['retention']) {
  const recent: [string, SecurityEvent][] = [];
  const days = new Map<string | undefined, number>();
  const keep = (connection: string | undefined) => {
    if (!days.has(connection)) {
      let value = 90;
      try {
        value = retention.limits(connection).auditDays;
      } catch {
        try {
          value = retention.limits().auditDays;
        } catch {
          // Keep the default.
        }
      }
      days.set(connection, value);
    }
    return days.get(connection)!;
  };
  try {
    for (const [key, event] of stores.config.rows<SecurityEvent>('audit:')) {
      if (!event || !actions.has(event.action) || !decisions.has(event.decision)) continue;
      if (!(Date.parse(event.at) + keep(event.connection) * 86400000 > Date.now())) continue;
      recent.push([key, event]);
      if (recent.length >= LIMIT * 2) {
        recent.sort(([a], [b]) => (a < b ? 1 : -1));
        recent.length = LIMIT;
      }
    }
  } catch {
    // Show what was read before the failure.
  }
  return recent.sort(([a], [b]) => (a < b ? 1 : -1));
}

/** Every field is copied by name, so a field added upstream never reaches the pane. */
export function paneOverview(
  stores: Stores,
  service: ReturnType<typeof createDiagnostics>
): PaneOverview {
  if (strictPane(stores)) return { strict: true };
  const { recording, schemas, retention } = service;
  const enabled = enabledConnections(stores, service);
  const names = new Map(enabled.map((row) => [row.id, row.name]));
  // One connection that cannot be read (a broken import, a missing profile) must not empty the
  // whole overview: each is read on its own and skipped when it fails.
  type Entry = ReturnType<typeof recording.overview>['entries'][number];
  const rows: Entry[] = [];
  const connections: PaneConnection[] = [];
  for (const row of enabled) {
    let entries: Entry[] = [];
    let metrics = { total: 0, errors: 0 };
    try {
      ({ entries, metrics } = recording.overview({ id: row.id }));
    } catch {
      // No activity for this connection.
    }
    rows.push(...entries);
    let schema: PaneConnection['schema'];
    try {
      schema = schemas.summary(row.id, loadProfile(stores.config, row.policyId).revision);
    } catch {
      schema = null;
    }
    connections.push({
      id: row.id,
      name: row.name,
      lastAt: entries[0]?.at ?? null,
      total: metrics.total,
      errors: metrics.errors,
      schema: schema && {
        tables: schema.tables,
        views: schema.views,
        refreshedAt: schema.refreshedAt,
        stale: schema.stale,
      },
    });
  }
  rows.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const queries: PaneQuery[] = rows.slice(0, LIMIT).map((row) => ({
    key: row.key,
    at: row.at,
    connection: row.name,
    connectionId: row.id,
    client: row.client,
    operation: row.operation ?? 'OTHER',
    tables: [...(row.tables ?? [])],
    status: row.status,
    rowCount: row.rowCount,
    elapsedMs: row.elapsedMs,
    cached: row.cached,
    truncated: row.truncated,
    pinned: row.pinned,
  }));
  const audit: PaneAudit[] = [];
  const recent = recentEvents(stores, retention);
  for (const [key, event] of recent.slice(0, LIMIT)) {
    const connection = event.connection ? names.get(event.connection) : undefined;
    audit.push({
      key,
      at: event.at,
      action: event.action,
      decision: event.decision,
      ...(connection ? { connection } : {}),
    });
  }
  return { strict: false, queries, connections, audit };
}
