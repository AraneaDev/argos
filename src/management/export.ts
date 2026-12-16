import { checkText, type ConnectionDraft, type Group, type Connections } from './connections.js';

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

/** Rebuild the proposal before showing anything from an untrusted file. */
export function previewRestore(manager: Connections, data: string) {
  let bundle;
  try {
    bundle = JSON.parse(data);
  } catch {
    throw Error('Invalid configuration export');
  }
  if (bundle?.version !== 1 || !Array.isArray(bundle.groups) || !Array.isArray(bundle.connections))
    throw Error('Invalid configuration export');
  const groups = bundle.groups.map(({ id, name }: Group) => {
    if (typeof id !== 'string' || !/^[-\w]{1,128}$/.test(id)) throw Error('Invalid group');
    checkText(name);
    return { id, name };
  });
  const connections = bundle.connections.map((row: ConnectionDraft) =>
    manager.sanitized({ ...row, enabled: false, allowReveal: false }, groups)
  );
  return { groups, connections };
}

/** Restore never grants access. Review and enable separately after local reference checks. */
export async function restoreExport(manager: Connections, data: string, expectedRevision: number) {
  const bundle = previewRestore(manager, data);
  return manager.restore(bundle.connections, bundle.groups, expectedRevision);
}
