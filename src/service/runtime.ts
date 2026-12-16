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
