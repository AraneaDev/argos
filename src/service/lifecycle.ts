import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { dial, endpoint, ensurePrivateHome } from './endpoint.js';
import { handshake, type LocalClient } from './protocol.js';

export type { LocalClient } from './protocol.js';

/** Connect once, launching a detached contender only if there is no listener. */
export async function connectLocal(home: string): Promise<LocalClient> {
  const root = ensurePrivateHome(home);
  const path = endpoint(root);
  const socket = await dial(path);
  if (socket) return handshake(socket);
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL(import.meta.url.endsWith('.ts') ? './main.ts' : './main.js', import.meta.url)
      ),
      '--serve',
      root,
    ],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }
  );
  let failure: Error | undefined;
  child.on('error', (error) => {
    failure = error;
  });
  child.unref();
  const deadline = Date.now() + 5000;
  do {
    if (failure) throw failure;
    await delay(50);
    const peer = await dial(endpoint(root));
    if (peer) return handshake(peer);
  } while (Date.now() < deadline);
  throw new Error('Service startup timed out');
}
