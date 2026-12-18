import { marketplacePath } from './install-plugin.js';
import { lstatSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPrivateHome, dial, endpoint } from '../service/endpoint.js';
import { handshake } from '../service/protocol.js';
import { request } from '../service/router.js';

/** Check the installed marketplace copy without executing it or printing its environment. */
function plugin(home: string) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const hooks = join(marketplacePath(), 'plugins/argos/hooks');
  try {
    const path = join(hooks, 'argos.env.json');
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return 'unavailable';
    if (!stat.isFile() || stat.size > 65536) return 'failed';
    const env = JSON.parse(readFileSync(path, 'utf8'));
    return env.home === home &&
      env.config === undefined &&
      env.node === process.execPath &&
      env.cli === join(root, 'dist/cli.js') &&
      lstatSync(env.cli).isFile() &&
      lstatSync(join(hooks, 'register.tsx')).isFile()
      ? 'passed'
      : 'failed';
  } catch {
    return 'failed';
  }
}

/** Never launch or initialize a missing service directory as a side effect of inspection. */
export async function doctor(home: string) {
  const result = {
    plugin: plugin(home),
    service: 'failed',
    permissions: 'failed',
    storage: 'unavailable',
    vault: 'unavailable',
  };
  try {
    const root = checkPrivateHome(home);
    result.permissions = 'passed';
    const socket = await dial(endpoint(root));
    if (!socket) return result;
    const client = await handshake(socket);
    try {
      const { permissions, storage, vault } = await request(
        client,
        'doctor',
        null,
        AbortSignal.timeout(15000)
      );
      return { ...result, service: 'passed', permissions, storage, vault };
    } catch (error) {
      // A locked service is running and reachable. Only the storage behind it is closed.
      if (error instanceof Error && error.message.startsWith('Storage locked.'))
        return { ...result, service: 'passed', storage: 'locked' };
      throw error;
    } finally {
      client.close();
    }
  } catch {
    return result;
  }
}
