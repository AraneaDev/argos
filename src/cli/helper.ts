import { launchTarget, ordinaryDraft } from '../ui/menu.js';
import { isAbsolute } from 'node:path';
import { connectLocal } from '../service/lifecycle.js';
import { request } from '../service/router.js';
import type { PaneOverview } from '../service/overview.js';
import type { PaneDetail } from '../service/detail.js';

/** Explicit projection of the pane overview, nested records included. No future fields. */
export function projectOverview(reply: PaneOverview): PaneOverview {
  if (reply.strict !== false) return { strict: true };
  return {
    strict: false,
    queries: reply.queries.map((q) => ({
      key: q.key,
      at: q.at,
      connection: q.connection,
      connectionId: q.connectionId,
      client: q.client,
      operation: q.operation,
      tables: q.tables.map(String),
      status: q.status,
      rowCount: q.rowCount,
      elapsedMs: q.elapsedMs,
      cached: q.cached,
      truncated: q.truncated,
    })),
    connections: reply.connections.map((c) => ({
      id: c.id,
      name: c.name,
      lastAt: c.lastAt,
      total: c.total,
      errors: c.errors,
      schema: c.schema && {
        tables: c.schema.tables,
        views: c.schema.views,
        refreshedAt: c.schema.refreshedAt,
        stale: c.schema.stale,
      },
    })),
    audit: reply.audit.map((e) => ({
      key: e.key,
      at: e.at,
      action: e.action,
      decision: e.decision,
      ...(e.connection ? { connection: e.connection } : {}),
    })),
  };
}

/** Explicit projection of one detail reply. No future fields. */
export function projectDetail(reply: PaneDetail): PaneDetail {
  if (reply === null) return null;
  if ('strict' in reply) return { strict: true };
  if (reply.kind === 'query')
    return {
      kind: 'query',
      sql: reply.sql === null ? null : String(reply.sql),
      columns: reply.columns.map(String),
      rows: reply.rows.map((r) => r.map(String)),
      rowCount: reply.rowCount,
      latest: reply.latest === true,
      transformed: reply.transformed.map(String),
    };
  return {
    kind: 'schema',
    refreshedAt: reply.refreshedAt,
    stale: reply.stale,
    tables: reply.tables.map((t) => ({
      schema: String(t.schema),
      name: String(t.name),
      kind: t.kind === 'view' ? 'view' : 'table',
      columns: t.columns,
    })),
    ...(reply.table
      ? {
          table: {
            schema: String(reply.table.schema),
            name: String(reply.table.name),
            columns: reply.table.columns.map((c) => ({
              name: String(c.name),
              type: String(c.type),
              nullable: c.nullable === true,
              key: c.key === 'PK' || c.key === 'FK' ? c.key : '',
            })),
            out: reply.table.out.map((x) => ({ from: String(x.from), to: String(x.to) })),
            in: reply.table.in.map((x) => ({ from: String(x.from), to: String(x.to) })),
          },
        }
      : {}),
  };
}

/** The exit code that tells the pane the store is locked. Stdout stays empty. */
export const LOCKED_EXIT = 75;
/** Thrown when the service's encrypted store still waits for its passphrase. */
export class PaneLocked extends Error {}

/**
 * A locked store is a state the pane shows, not a failure: the passphrase can
 * only be entered in a local terminal, so the pane says so instead of loading.
 * It prints nothing, as every other refusal does.
 */
export async function paneHelper(args: string[]) {
  try {
    return await answer(args);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Storage locked'))
      throw new PaneLocked('Storage locked');
    throw error;
  }
}

/** Polls are public. Management always requires a fresh interactive terminal and socket. */
async function answer(args: string[]) {
  const [operation, home, owner, revision] = args;
  if (operation === 'manage' && home && isAbsolute(home) && owner && args.length === 3) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Interactive terminal required');
    launchTarget(owner);
    const draft = ordinaryDraft(JSON.parse(process.env.ARGOS_PUBLIC_DRAFT ?? '{}'));
    delete process.env.ARGOS_PUBLIC_DRAFT;
    const { runManagedTerminal } = await import('../terminal/run.js');
    const client = await connectLocal(home);
    try {
      await runManagedTerminal(client, undefined, { target: owner, draft });
      return;
    } finally {
      client.close();
    }
  }
  // Touches no service and no storage: a locked Argos can still say that there is an update.
  if (operation === 'update' && home && isAbsolute(home) && args.length === 2) {
    const { availableUpdate } = await import('../update/check.js');
    const { installedByScript } = await import('../update/offer.js');
    return { version: await availableUpdate(home), installable: installedByScript(home) };
  }
  if (operation === 'overview' && home && isAbsolute(home) && args.length === 2) {
    const client = await connectLocal(home);
    try {
      return projectOverview(await request(client, 'pane.overview', null));
    } finally {
      client.close();
    }
  }
  if (operation === 'detail' && home && isAbsolute(home) && args.length === 3) {
    let input: unknown;
    try {
      input = JSON.parse(args[2]);
    } catch {
      throw Error('Unsupported pane request');
    }
    const client = await connectLocal(home);
    try {
      return projectDetail(await request(client, 'pane.detail', input)) ?? { none: true };
    } finally {
      client.close();
    }
  }
  if (
    operation !== 'changes' ||
    !home ||
    !isAbsolute(home) ||
    !(
      args.length === 2 ||
      (args.length === 4 &&
        owner &&
        /^\d+$/.test(revision) &&
        Number.isSafeInteger(Number(revision)))
    )
  )
    throw Error('Unsupported pane request');
  const client = await connectLocal(home);
  try {
    const reply = await request(
      client,
      'changes',
      owner ? { serviceId: owner, sequence: Number(revision) } : null
    );
    const { serviceId, sequence, kind } = reply;
    // Explicit projection, including nested records. No session identifiers or future fields.
    const approvals =
      reply.approvals?.map(({ id, deadline, title, client }) => ({
        id,
        deadline,
        title,
        client,
      })) ?? [];
    const cursor = {
      serviceId,
      sequence,
      kind,
      pendingCount: approvals.length,
      ...(approvals.length ? { approvals } : {}),
    };
    return kind === 'unchanged'
      ? cursor
      : {
          ...cursor,
          connections: reply.connections.map(({ id, name, revision }) => ({ id, name, revision })),
        };
  } finally {
    client.close();
  }
}
