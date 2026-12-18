import { reconcile } from '../migration/recovery.js';
import { getLogger } from '../utils/logger.js';
import { securityEvent } from '../utils/audit-logger.js';
import { managementController } from '../management/controller.js';
import { createManagement } from '../policy/session.js';
import { randomUUID } from 'node:crypto';
import { createServer, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';
import { claim, endpoint, ensurePrivateHome, bindPath, publish, pipeServer } from './endpoint.js';
import { storageGate } from './storage.js';
import { serve } from './protocol.js';
import { createRouter } from './router.js';
import { installationChecks, createDiagnostics } from '../management/diagnostics.js';
import { openRuntime } from './runtime.js';

async function start(home: string) {
  if (process.platform !== 'win32') process.umask(0o077);
  getLogger({ enableFile: false, enableConsole: false });
  const root = ensurePrivateHome(home);
  const lock = await claim(root, endpoint(root));
  const address = bindPath(root);
  const serviceId = randomUUID();
  const idle = Number(process.env.ARGOS_SERVICE_IDLE_MS ?? 60000);
  if (!Number.isSafeInteger(idle) || idle <= 0 || idle > 2147483647)
    throw new Error('Invalid idle timeout');
  let closeRuntime: (() => Promise<void>) | undefined;
  const route = await storageGate(root, serviceId, async (access) => {
    const runtime = await openRuntime(root, access?.key);
    try {
      if (access) securityEvent(runtime.stores.config, access.session, access.action, 'authorized');
      // A locked vault must remain unlockable. A pending owner still blocks
      // publication until the authenticated import or rotation retries cleanup.
      await reconcile(runtime).catch(() => undefined);
      const encrypted = !!access;
      const diagnostics = createDiagnostics(runtime);
      const management = createManagement(runtime, (lifetime, sessionId) =>
        managementController(runtime, diagnostics, lifetime, encrypted, sessionId)
      );
      closeRuntime = async () => {
        management.close();
        try {
          await diagnostics.close();
        } finally {
          runtime.close();
        }
      };
      return createRouter(
        serviceId,
        runtime.stores,
        () => installationChecks(runtime, root),
        management,
        diagnostics.approvals,
        diagnostics
      ).route;
    } catch (error) {
      runtime.close();
      throw error;
    }
  });
  let active = 0;
  let timer: NodeJS.Timeout;
  function activity(delta: number) {
    active += delta;
    clearTimeout(timer);
    if (!active)
      timer = setTimeout(
        () =>
          server.close(async () => {
            try {
              await closeRuntime?.();
            } finally {
              lock.close();
            }
          }),
        idle
      );
  }
  function accept(socket: Socket) {
    activity(1);
    socket.once('close', () => activity(-1));
    serve(socket, serviceId, route, activity);
  }
  const server = address.key ? pipeServer(address.key, accept) : createServer(accept);
  server.listen({ path: address.path, exclusive: true }, async () => {
    await publish(root, address);
    activity(0);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--serve') {
  start(process.argv[3]).catch(() => {
    process.exitCode = 1;
  });
}
