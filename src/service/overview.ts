import type { createDiagnostics } from '../management/diagnostics.js';
import { loadProfile } from '../policy/evaluate.js';
import type { Stores } from '../storage/stores.js';
import { actions, decisions } from '../ui/audit.js';
import type { SecurityEvent } from '../utils/audit-logger.js';

export interface PaneQuery {
  key: string;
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
function strict(stores: Stores) {
  const saved = stores.config.get<{ settings?: { mode?: unknown } }>('security:management');
  return saved !== undefined && saved.settings?.mode !== 'standard';
}

/** Every field is copied by name, so a field added upstream never reaches the pane. */
export function paneOverview(
  stores: Stores,
  service: ReturnType<typeof createDiagnostics>
): PaneOverview {
  if (strict(stores)) return { strict: true };
  const { recording, schemas, retention } = service;
  const enabled = service.connections.list().filter((row) => row.enabled);
  const names = new Map(enabled.map((row) => [row.id, row.name]));
  const queries: PaneQuery[] = recording.overview({}).entries.map((row) => ({
    key: row.key,
    at: row.at,
    connection: row.name,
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
  const connections: PaneConnection[] = enabled.map((row) => {
    const { entries, metrics } = recording.overview({ id: row.id });
    let schema: PaneConnection['schema'];
    try {
      schema = schemas.summary(row.id, loadProfile(stores.config, row.policyId).revision);
    } catch {
      // A missing profile or configuration shows as no snapshot, never as an error.
      schema = null;
    }
    return {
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
    };
  });
  const audit: PaneAudit[] = [];
  const days = new Map<string | undefined, number>();
  const events = stores.config.rows<SecurityEvent>('audit:');
  const recent: [string, SecurityEvent][] = [];
  for (const [key, event] of events) {
    if (!actions.has(event.action) || !decisions.has(event.decision)) continue;
    if (!days.has(event.connection))
      days.set(event.connection, retention.limits(event.connection).auditDays);
    if (Date.parse(event.at) + days.get(event.connection)! * 86400000 <= Date.now()) continue;
    recent.push([key, event]);
    if (recent.length >= LIMIT * 2) {
      recent.sort(([a], [b]) => (a < b ? 1 : -1));
      recent.length = LIMIT;
    }
  }
  recent.sort(([a], [b]) => (a < b ? 1 : -1));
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
