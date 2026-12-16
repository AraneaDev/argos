import { createSchemaCache } from '../schema/explorer.js';
import { createRecording } from '../activity/recording.js';
import { getLogger } from '../utils/logger.js';
import { createApprovals } from '../policy/approvals.js';
import { createDisclosure } from '../policy/disclosure.js';
import { createConnections, type ConnectionRecord } from '../management/connections.js';
import { createReferences } from '../management/references.js';

import { ConnectionManager } from '../classes/ConnectionManager.js';
import { EnhancedSSHTunnelManager } from '../classes/EnhancedSSHTunnelManager.js';
import { MetricsManager } from '../classes/MetricsManager.js';
import { QueryCache } from '../classes/QueryCache.js';
import { SchemaManager } from '../classes/SchemaManager.js';
import { SecurityManager } from '../classes/SecurityManager.js';

import { openStores } from '../storage/stores.js';
import { createProviders, type ExternalIdentity } from '../credentials/providers.js';

/** Open private state only after claiming exclusive service ownership. */
export async function openRuntime(home: string, key?: Uint8Array) {
  const stores = await openStores(home, key);
  const providers = createProviders(stores.config, {
    lookup: (ref) => stores.config.get<ExternalIdentity>('identity:' + ref.id),
  });
  return {
    stores,
    providers,
    close() {
      providers.vault.lock();
      stores.close();
    },
  };
}

/** Shared construction for legacy entry points until service execution is enabled. */
export function createManagers(schemaPath: string) {
  const sshTunnelManager = new EnhancedSSHTunnelManager();
  const securityManager = new SecurityManager();
  const metricsManager = new MetricsManager();
  const queryCache = new QueryCache();
  const connectionManager = new ConnectionManager(sshTunnelManager, metricsManager, queryCache);
  const schemaManager = new SchemaManager(connectionManager, schemaPath);
  return {
    sshTunnelManager,
    securityManager,
    metricsManager,
    queryCache,
    connectionManager,
    schemaManager,
  };
}

/**
 * One service registry. Keep each revision's resources isolated so late
 * disconnects and retries can never reach the replacement pool or tunnel.
 */
export function createManagedRuntime(
  runtime: Awaited<ReturnType<typeof openRuntime>>,
  test: (row: ConnectionRecord) => Promise<boolean>,
  onInvalidate?: (ids: string[]) => void
) {
  getLogger({ enableFile: false, enableConsole: false });
  const active = new Map<
    string,
    {
      controller: AbortController;
      revision: number;
      handle?: ReturnType<typeof build>;
      editor?: ReturnType<typeof build>;
    }
  >();
  const draining = new Set<Promise<void>>();
  let closed = false;
  const connections = createConnections(runtime, { invalidate, test });
  const disclosure = createDisclosure(runtime.stores.config, connections);
  const schemas = createSchemaCache(runtime.stores, connections, disclosure);
  const recording = createRecording(runtime.stores, connections, disclosure, invalidate);
  const approvals = createApprovals(runtime.stores.config, connections, disclosure);
  const references = createReferences(runtime, connections, invalidate);
  function invalidate(ids: string[]) {
    approvals.invalidate(ids);
    disclosure.clear(ids);
    recording.clear(ids);
    onInvalidate?.(ids);
    for (const id of ids) {
      schemas.invalidate(id);
      const old = active.get(id);
      if (!old) continue;
      active.delete(id);
      old.controller.abort();
      for (const handle of [old.handle, old.editor]) {
        if (!handle) continue;
        const task = handle.connectionManager
          .closeAllConnections()
          .finally(() => handle.sshTunnelManager.closeAllTunnels())
          .catch(() => undefined);
        draining.add(task);
        void task.finally(() => draining.delete(task));
      }
    }
  }
  function watch(id: string, revision: number): AbortSignal {
    if (closed || connections.execution(id).revision !== revision)
      throw Error('Connection revision changed');
    const old = active.get(id);
    if (old?.revision === revision) return old.controller.signal;
    if (old) invalidate([id]);
    const controller = new AbortController();
    active.set(id, { controller, revision });
    return controller.signal;
  }
  function build(row: ConnectionRecord, signal: AbortSignal, editor: boolean) {
    const sshTunnelManager = new EnhancedSSHTunnelManager();
    const connectionManager = new ConnectionManager(sshTunnelManager, undefined, undefined, {
      id: row.id,
      signal,
      maxBatchSize: row.extension.max_batch_size,
      async resolve() {
        const config = await references.resolve(row);
        // Only disclosure projects driver rows. In particular, catalog rows must be unmodified.
        delete config.redaction;
        if (editor) Object.assign(config, { select_only: true, read_only_session: true });
        return config;
      },
    });
    connectionManager.initialize({ [row.id]: row.config });
    const securityManager = new SecurityManager();
    securityManager.initialize({
      databases: { [row.id]: row.config },
      security: row.security,
      extension: row.extension,
    });
    return {
      connectionManager,
      sshTunnelManager,
      securityManager,
      signal,
      extension: row.extension,
    };
  }
  async function acquire(id: string, revision: number, editor = false) {
    const signal = watch(id, revision);
    const current = active.get(id)!;
    return (current[editor ? 'editor' : 'handle'] ??= build(
      connections.execution(id),
      signal,
      editor
    ));
  }
  async function close() {
    closed = true;
    approvals.close();
    recording.close();
    disclosure.close();
    invalidate([...active.keys()]);
    await Promise.all(draining);
  }
  return {
    connections,
    references,
    disclosure,
    recording,
    schemas,
    retention: recording.retention,
    approvals,
    watch,
    acquire,
    invalidate,
    close,
  };
}
