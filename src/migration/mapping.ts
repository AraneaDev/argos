import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Stores } from '../storage/stores.js';

/** Only confirmed canonical paths route to the whole store. Never reparse a mapped file. */
export function mapping(path: string) {
  return 'migration:path:' + path;
}
/**
 *
 */
export function isMapped(store: Stores['config'], path: string) {
  if (!isAbsolute(path)) return false;
  try {
    const canonical = realpathSync(path);
    return statSync(canonical).isFile() && store.get(mapping(canonical)) === true;
  } catch {
    return false;
  }
}
