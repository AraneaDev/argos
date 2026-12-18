import { setTimeout as delay } from 'node:timers/promises';
import type { Session } from './protocol.js';

type Route = (session: Session, op: string, input: unknown) => Promise<unknown>;
/** Short reads that clients repeat by themselves. Everything else is work a stop would cut off. */
const reads = new Set(['status', 'storage.status', 'changes', 'pane.overview', 'pane.detail']);

/**
 * Lets a local client end the service for an update, but never while a query runs, an approval
 * waits or management works. `stop` gets called after the reply had time to leave.
 */
export function stoppable(route: Route, stop: () => void): Route {
  let working = 0;
  let stopping = false;
  return async (session, op, input) => {
    if (stopping) throw Error('Service stopping');
    if (op === 'service.busy' && input === null) return working > 0;
    if (op === 'service.stop' && input === null) {
      if (working) return false;
      stopping = true;
      void delay(50).then(stop);
      return true;
    }
    if (reads.has(op)) return route(session, op, input);
    working++;
    try {
      return await route(session, op, input);
    } finally {
      working--;
    }
  };
}
