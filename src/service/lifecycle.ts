import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { claim, dial, endpoint, ensurePrivateHome, bindPath, publish } from './endpoint.js';
import { handshake, serve, type LocalClient } from './protocol.js';

export type { LocalClient } from './protocol.js';

/** Connect once, launching a detached contender only if there is no listener. */
export async function connectLocal(home: string): Promise<LocalClient> {
  const root = ensurePrivateHome(home);
  const path = endpoint(root);
  const socket = await dial(path);
  if (socket) return handshake(socket);
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve', root], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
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

async function start(home: string) {
  if (process.platform !== 'win32') process.umask(0o077);
  const root = ensurePrivateHome(home);
  const lock = await claim(root, endpoint(root));
  const path = bindPath(root);
  const serviceId = randomUUID();
  const idle = Number(process.env.ARGOS_SERVICE_IDLE_MS ?? 60000);
  if (!Number.isSafeInteger(idle) || idle <= 0 || idle > 2147483647)
    throw new Error('Invalid idle timeout');
  let active = 0;
  let timer: NodeJS.Timeout;
  function activity(delta: number) {
    active += delta;
    clearTimeout(timer);
    if (!active) timer = setTimeout(() => server.close(() => lock.close()), idle);
  }
  async function dispatch(op: string) {
    if (op === 'status') return { serviceId, pid: process.pid };
    throw new Error('Unknown operation');
  }
  let ready = false;
  const server = createServer((socket) => {
    if (!ready) {
      // Keep the ACL probe open briefly, without reading or serving any requests.
      socket.on('error', () => socket.destroy());
      socket.setTimeout(5000, () => socket.destroy());
      socket.resume();
      return;
    }
    activity(1);
    socket.once('close', () => activity(-1));
    serve(socket, serviceId, dispatch, activity);
  });
  server.listen({ path, exclusive: true }, async () => {
    await publish(root, path);
    ready = true;
    activity(0);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--serve') {
  start(process.argv[3]).catch(() => {
    process.exitCode = 1;
  });
}
