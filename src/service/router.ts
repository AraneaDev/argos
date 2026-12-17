import { isMapped } from '../migration/mapping.js';
import type { createDiagnostics } from '../management/diagnostics.js';
import type { createApprovals } from '../policy/approvals.js';
import type { PendingApproval } from '../ui/approvals.js';
import type { Controls } from '../ui/security.js';
import type { createManagement } from '../policy/session.js';
import type { installationChecks } from '../management/diagnostics.js';
import type { Stores } from '../storage/stores.js';
import type { ToolDispatchFn } from '../tools/dispatcher.js';
import type { MCPToolResponse } from '../types/index.js';
import { paneOverview, type PaneOverview } from './overview.js';
import { detailRequest, paneDetail, type PaneDetail } from './detail.js';
import { RequestError, type LocalClient, type Session } from './protocol.js';

interface Cursor {
  serviceId: string;
  sequence: number;
}
interface Connection {
  name: string;
  revision: number;
  enabled: boolean;
}
type Listing = (Omit<Connection, 'enabled'> & { id: string })[];
export interface Operations extends Controls {
  'migration.mapped': { input: string; result: boolean };
  doctor: {
    input: null;
    result: ReturnType<typeof installationChecks>;
  };
  status: { input: null; result: { serviceId: string; pid: number; sessionId: string } };
  changes: {
    input: Cursor | null;
    result: Cursor & { approvals?: PendingApproval[] } & (
        { kind: 'unchanged' } | { kind: 'snapshot'; connections: Listing }
      );
  };
  'pane.overview': { input: null; result: PaneOverview };
  'pane.detail': { input: unknown; result: PaneDetail };
  editor: { input: { id: string; revision: number; sql: string }; result: MCPToolResponse };
  tool: {
    input: { name: string; args: Record<string, unknown>; expectedRevision: number };
    result: MCPToolResponse;
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * One configuration commit advances the durable sequence once. No retained event log:
 * any missed commit or different owner requires a fresh projection.
 */
export function createRouter(
  serviceId: string,
  stores: Stores,
  doctor?: () => Operations['doctor']['result'],
  management?: ReturnType<typeof createManagement>,
  approvals?: ReturnType<typeof createApprovals>,
  service?: ReturnType<typeof createDiagnostics>
) {
  function connections(): Listing {
    return stores.config.entries<Connection>('connection:').flatMap(([key, value]) => {
      if (value.enabled !== true) return [];
      if (typeof value.name !== 'string' || !revision(value.revision))
        throw Error('Invalid connection');
      return [{ id: key.slice('connection:'.length), name: value.name, revision: value.revision }];
    });
  }
  async function route(session: Session, op: string, input: unknown): Promise<unknown> {
    session.signal.throwIfAborted();
    if (management && op.startsWith('management.')) return management.route(session, op, input);
    if (op === 'migration.mapped' && typeof input === 'string')
      return isMapped(stores.config, input);
    if (op === 'doctor' && input === null && doctor) return doctor();
    if (op === 'pane.overview' && input === null && service)
      return paneOverview(stores, service) satisfies Operations['pane.overview']['result'];
    if (op === 'pane.detail' && service) {
      const request = detailRequest(input);
      if (!request) throw Error('Invalid detail request');
      return paneDetail(stores, service, request) satisfies Operations['pane.detail']['result'];
    }
    if (op === 'status' && input === null)
      return {
        serviceId,
        pid: process.pid,
        sessionId: session.id,
      } satisfies Operations['status']['result'];
    const sequence = stores.config.get('revision') ?? 0;
    if (!revision(sequence)) throw Error('Invalid revision');
    if (op === 'changes') {
      if (
        input !== null &&
        (!record(input) ||
          Object.keys(input).length !== 2 ||
          typeof input.serviceId !== 'string' ||
          !revision(input.sequence))
      )
        throw Error('Invalid cursor');
      const cursor = { serviceId, sequence, ...(approvals ? { approvals: approvals.list() } : {}) };
      return (
        input?.serviceId === serviceId && input.sequence === sequence
          ? { ...cursor, kind: 'unchanged' }
          : { ...cursor, kind: 'snapshot', connections: connections() }
      ) satisfies Operations['changes']['result'];
    }
    if (
      service &&
      op === 'editor' &&
      record(input) &&
      Object.keys(input).length === 3 &&
      typeof input.id === 'string' &&
      revision(input.revision) &&
      typeof input.sql === 'string'
    )
      return service.editor(session, input.id, input.revision, input.sql);
    if (
      op === 'tool' &&
      record(input) &&
      Object.keys(input).length === 3 &&
      typeof input.name === 'string' &&
      record(input.args) &&
      revision(input.expectedRevision)
    ) {
      if (sequence !== input.expectedRevision) throw new RequestError('stale');
      if (service) return service.tool(session, input.name, input.args);
    }
    throw Error('Unsupported request');
  }
  return { route };
}

/** Typed client calls over the transport's deliberately opaque payloads. */
export function request<K extends keyof Operations>(
  client: LocalClient,
  op: K,
  input: Operations[K]['input'],
  signal?: AbortSignal
): Promise<Operations[K]['result']> {
  return client.request(op, input, signal) as Promise<Operations[K]['result']>;
}

/** Adapt the MCP dispatcher contract without importing execution handlers in thin clients. */
export function serviceDispatcher(
  client: LocalClient,
  expectedRevision: number,
  signal?: AbortSignal
): ToolDispatchFn {
  return (name, args) => request(client, 'tool', { name, args, expectedRevision }, signal);
}
