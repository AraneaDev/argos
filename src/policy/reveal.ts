import { randomUUID } from 'node:crypto';
import type { ConnectionRecord, Connections } from '../management/connections.js';
import type { Store } from '../storage/stores.js';
import { hasRevealChallenge, type Controller } from './session.js';

interface Cell {
  row: number;
  label: string;
  value: string | number | boolean;
}
interface Entry {
  connection: string;
  revision: number;
  until: number;
  cells: Cell[];
  release: () => void;
}

/** Originals are held separately from public results. Even a pending challenge holds only a key. */
export function liveReveals(store: Store, connections: Connections) {
  const entries = new Map<string, Entry>();
  const viewers = new Set<AbortSignal>();
  function forget(key: string) {
    const entry = entries.get(key);
    if (!entry) return;
    entries.delete(key);
    entry.cells.length = 0;
    entry.release();
  }
  function clear(ids?: string[]) {
    for (const [key, entry] of entries) if (!ids || ids.includes(entry.connection)) forget(key);
  }
  function attach(lifetime: AbortSignal) {
    lifetime.throwIfAborted();
    viewers.add(lifetime);
    lifetime.addEventListener(
      'abort',
      () => {
        viewers.delete(lifetime);
        clear();
      },
      { once: true }
    );
  }
  function capture(row: ConnectionRecord, origin: AbortSignal, publish: (key: string) => void) {
    if (!viewers.size || origin.aborted || row.allowReveal !== true || !hasRevealChallenge(store))
      return;
    let size = 0;
    const cells: Cell[] = [];
    return {
      add(index: number, label: string, value: unknown) {
        if (value === null || value === undefined || size > 65536) return;
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
          return;
        const cell = { row: index, label, value };
        // Count encoded bytes and reject the entire snapshot on overflow.
        if (typeof value === 'string' && value.length > 65536) size = 65537;
        else size += Buffer.byteLength(JSON.stringify(cell)) + 1;
        if (size <= 65536) cells.push(cell);
      },
      finish() {
        if (!cells.length || size > 65536 || origin.aborted || !viewers.size) return;
        publish(retain(row.id, row.revision, origin, cells));
      },
    };
  }
  // Keep the timer and abort listener outside capture so neither retains the publisher or driver result.
  function retain(connection: string, revision: number, origin: AbortSignal, cells: Cell[]) {
    if (entries.size >= 16) forget(entries.keys().next().value!);
    const key = randomUUID();
    const expire = () => forget(key);
    const timer = setTimeout(expire, 30000).unref();
    origin.addEventListener('abort', expire, { once: true });
    entries.set(key, {
      connection,
      revision,
      cells,
      until: performance.now() + 30000,
      release() {
        clearTimeout(timer);
        origin.removeEventListener('abort', expire);
      },
    });
    return key;
  }
  function current(key: string) {
    const entry = entries.get(key);
    if (entry && performance.now() < entry.until && viewers.size) {
      const row = connections.get(entry.connection);
      if (row.enabled && row.allowReveal === true && row.revision === entry.revision)
        return { entry, name: row.name };
    }
    forget(key);
    throw Error('Live result unavailable');
  }
  // The management session runs this plan only after fresh authentication and successful audit.
  function prepare(key: string): ReturnType<Controller['prepare']> & { until: number } {
    const {
      name,
      entry: { until },
    } = current(key);
    const review = [
      'View original cells once',
      name,
      'Live result ' + key,
      'No copying or exporting',
    ];
    return {
      action: 'reveal',
      until,
      review,
      run(signal) {
        signal.throwIfAborted();
        const { entry } = current(key);
        const cells = entry.cells.slice();
        const remainingMs = Math.floor(entry.until - performance.now());
        forget(key);
        if (remainingMs <= 0) throw Error('Live result expired');
        return { cells, remainingMs };
      },
    };
  }
  return {
    attach,
    clear,
    capture,
    prepare,
    available(key: string) {
      try {
        current(key);
        return true;
      } catch {
        return false;
      }
    },
    forget,
    close() {
      clear();
      viewers.clear();
    },
  };
}
