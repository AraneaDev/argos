import type { Connections } from './connections.js';

/** Rebuild via the configuration allowlist. Only opaque links cross the credential boundary. */
export function previewExport(manager: Connections) {
  return JSON.stringify(
    {
      version: 1,
      groups: manager.groups(),
      connections: manager.list().map((row) => manager.sanitized(row)),
    },
    null,
    2
  );
}

/** Restore never grants access. Review and enable separately after local reference checks. */
export async function restoreExport(manager: Connections, data: string, expectedRevision: number) {
  let bundle;
  try {
    bundle = JSON.parse(data);
  } catch {
    throw Error('Invalid configuration export');
  }
  if (bundle?.version !== 1 || !Array.isArray(bundle.groups) || !Array.isArray(bundle.connections))
    throw Error('Invalid configuration export');
  return manager.restore(bundle.connections, bundle.groups, expectedRevision);
}
