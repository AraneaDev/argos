import type { createDiagnostics } from '../management/diagnostics.js';
type Intent = { kind: 'enable' | 'disable' | 'test' | 'clear-cache'; id: string; revision: number };

/** Construct only inside an authorized interactive session. */
export function quickControls(service: ReturnType<typeof createDiagnostics>) {
  const { connections, last } = service;
  return {
    view(id: string) {
      const row = connections.get(id);
      return {
        id,
        ...last(id),
        revision: connections.revision(),
        actions: ['test', row.enabled ? 'disable' : 'enable', 'clear-cache'],
      };
    },
    async dispatch({ kind, id, revision }: Intent) {
      if (connections.revision() !== revision) throw Error('Review current revision');
      switch (kind) {
        case 'enable':
        case 'disable':
          connections.setEnabled(id, kind === 'enable', revision);
          break;
        case 'test':
          await service.diagnose(id);
          break;
        case 'clear-cache':
          service.clearCache(id);
          break;
        default:
          throw Error('Unknown control');
      }
      return last(id);
    },
  };
}
