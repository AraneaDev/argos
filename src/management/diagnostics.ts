import { randomUUID } from 'node:crypto';
import type { SchemaView } from '../schema/explorer.js';
import { createExecution } from '../service/execute.js';
import { managedDispatcher } from '../tools/managed.js';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ConnectionManager } from '../classes/ConnectionManager.js';
import { EnhancedSSHTunnelManager } from '../classes/EnhancedSSHTunnelManager.js';
import { isPrivilegeReport } from '../database/privileges.js';
import type { Runtime } from '../migration/recovery.js';
import { createManagedRuntime } from '../service/runtime.js';
import { checkPrivateHome } from '../service/endpoint.js';
import type { ConnectionRecord } from './connections.js';

type Status = 'passed' | 'failed' | 'warning' | 'unavailable';
type Stage =
  'credentials' | 'dns' | 'ssh' | 'socket' | 'tls' | 'authentication' | 'database' | 'privileges';
export interface CheckResult {
  stage: Stage;
  status: Status;
}
interface Observation {
  revision: number;
  observedAt: string;
  ok: boolean;
  checks: CheckResult[];
}

// Allow only structured driver codes. Free text may contain credentials, user names or SQL.
function failure(error: unknown): Stage | undefined {
  for (let depth = 0; depth < 4 && error && typeof error === 'object'; depth++) {
    const { code, cause } = error as { code?: unknown; cause?: unknown };
    switch (code) {
      case 'ENOTFOUND':
      case 'EAI_AGAIN':
        return 'dns';
      case 'ECONNREFUSED':
      case 'ENETUNREACH':
      case 'EHOSTUNREACH':
        return 'socket';
      case 'ERR_TLS_CERT_ALTNAME_INVALID':
      case 'CERT_HAS_EXPIRED':
      case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
      case 'DEPTH_ZERO_SELF_SIGNED_CERT':
        return 'tls';
      case '28P01':
      case 'ER_ACCESS_DENIED_ERROR':
      case 'ELOGIN':
        return 'authentication';
    }
    error = cause;
  }
  return undefined;
}

async function probe(
  row: ConnectionRecord,
  service: ReturnType<typeof createManagedRuntime>,
  signal: AbortSignal
) {
  const { id, config } = row;
  const checks = new Map<Stage, Status>([['credentials', 'unavailable']]);
  const tunnels = new EnhancedSSHTunnelManager();
  const local = config.type === 'sqlite';
  const ssh = !!(row.sshProfileId || config.ssh_host);
  let stage: Stage = 'credentials';
  const manager = new ConnectionManager(tunnels, undefined, undefined, {
    id,
    signal,
    maxBatchSize: row.extension.max_batch_size,
    async resolve() {
      const resolved = await service.references.resolve(row);
      signal.throwIfAborted();
      checks.set('credentials', 'passed');
      // The SSH server resolves the destination. Never send that name to local DNS.
      const host = resolved.ssh_host || resolved.host;
      if (!local && host && !isIP(host) && !host.startsWith('/')) {
        stage = 'dns';
        await lookup(host);
        signal.throwIfAborted();
        checks.set(stage, 'passed');
      }
      stage = ssh ? 'ssh' : 'database';
      return resolved;
    },
    diagnostic(event, error) {
      if (event === 'tls-required') checks.set('tls', 'unavailable');
      if (event === 'ssh') {
        checks.set('ssh', 'passed');
        stage = 'database';
      }
      if (event === 'failed') stage = failure(error) ?? 'database';
      if (event === 'connected' && !local) {
        checks.set('socket', 'passed');
        if (checks.has('tls')) checks.set('tls', 'passed');
        checks.set('authentication', 'passed');
      }
    },
  });
  if (ssh) checks.set('ssh', 'unavailable');
  if (!local) {
    checks.set('socket', 'unavailable');
    checks.set('authentication', 'unavailable');
  }
  checks.set('database', 'unavailable');
  checks.set('privileges', 'unavailable');
  try {
    manager.initialize({ [id]: config });
    await manager.getConnection(id);
    signal.throwIfAborted();
    if (!local) await manager.executeQuery(id, 'SELECT 1');
    checks.set('database', 'passed');
  } catch {
    if (!manager.getPrivileges(id)) checks.set(stage, 'failed');
    else if (!config.require_readonly_role || manager.getAdapter(id))
      checks.set('database', 'failed');
  } finally {
    const result = manager.getPrivileges(id);
    if (isPrivilegeReport(result))
      checks.set(
        'privileges',
        result.canWrite ? (config.require_readonly_role ? 'failed' : 'warning') : 'passed'
      );
    else if (result && config.require_readonly_role) checks.set('privileges', 'failed');
    try {
      await manager.closeAllConnections();
    } finally {
      await tunnels.closeAllTunnels();
    }
  }
  const stages: Stage[] = [
    'credentials',
    'dns',
    'ssh',
    'socket',
    'tls',
    'authentication',
    'database',
    'privileges',
  ];
  return stages.flatMap((stage) => {
    const status = checks.get(stage);
    return status ? [{ stage, status }] : [];
  });
}

/** One per owner. The disposable diagnostic handle never enters the execution registry. */
export function createDiagnostics(runtime: Runtime) {
  const history = new Map<string, Observation>();
  const pending = new Map<string, { controller: AbortController; task: Promise<Observation> }>();
  const service = createManagedRuntime(
    runtime,
    async (row) => (await run(row)).ok,
    (ids) => {
      for (const id of ids) {
        pending.get(id)?.controller.abort();
        history.delete(id);
      }
    }
  );
  let closed = false;
  async function run(row: ConnectionRecord, signal?: AbortSignal): Promise<Observation> {
    const { id, revision } = row;
    if (closed || pending.has(id)) throw Error('Connection test unavailable');
    const controller = new AbortController();
    const live = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const task = probe(row, service, live)
      .catch(() => {
        throw Error('Connection test unavailable');
      })
      .then((checks) => {
        if (live.aborted || service.connections.get(id).revision !== revision)
          throw Error('Connection revision changed');
        const observed = {
          checks,
          revision,
          observedAt: new Date().toISOString(),
          ok:
            checks.every((c) => c.status !== 'failed') &&
            checks.some((c) => c.stage === 'database' && c.status === 'passed'),
        };
        history.set(id, observed);
        return structuredClone(observed);
      })
      .finally(() => pending.delete(id));
    pending.set(id, { controller, task });
    return task;
  }
  const execution = createExecution(
    runtime.stores.config,
    service,
    async (row, signal) => (await run(row, signal)).checks
  );
  return {
    ...service,
    execution,
    ...managedDispatcher(service.connections, execution),
    async visibleSchema(
      id: string,
      refresh: boolean,
      context: { offline?: boolean; session?: string; signal?: AbortSignal } = {}
    ): Promise<SchemaView> {
      const signal = context.signal ?? new AbortController().signal;
      const request = execution.prepare(id, {
        session: context.session ?? randomUUID(),
        client: 'Schema explorer',
        path: 'discovery',
        statements: [],
        options: {
          operation: refresh ? 'sql_refresh_schema' : 'sql_get_schema',
          offline: context.offline === true,
        },
      });
      const result = await execution.execute(request, signal);
      execution.current(request, signal);
      if (!('tables' in result)) throw Error('Unavailable');
      return result;
    },
    async diagnose(id: string): Promise<CheckResult[]> {
      return (await run(service.connections.get(id))).checks;
    },
    last(id: string) {
      const { enabled, revision } = service.connections.get(id);
      const report = history.get(id);
      return { enabled, ...(report?.revision === revision ? structuredClone(report) : {}) };
    },
    clearCache(id: string) {
      service.connections.get(id);
      execution.clear(id);
      service.schemas.invalidate(id);
      runtime.stores.transaction(() => {
        const cache = runtime.stores.cache;
        for (const [key] of cache.entries('connection:' + id + ':')) cache.delete(key);
      });
    },
    async close() {
      closed = true;
      for (const p of pending.values()) p.controller.abort();
      await Promise.all([
        service.close(),
        Promise.allSettled(Array.from(pending.values(), (p) => p.task)),
      ]);
    },
  };
}

function check(fn: () => void): Status {
  try {
    fn();
    return 'passed';
  } catch {
    return 'failed';
  }
}
/** Local status only. Never resolve a credential or reveal a store error. */
export function installationChecks(runtime: Runtime, home: string) {
  const { stores, providers } = runtime;
  return {
    storage: check(() => stores.verify()),
    permissions: check(() => {
      checkPrivateHome(home);
      stores.checkPermissions();
    }),
    vault: providers.vault.unlocked ? ('passed' as const) : ('unavailable' as const),
  };
}
