import type { Socket } from 'node:net';

const version = 1;
const frameLimit = 1024 * 1024;
type Frame = Record<string, unknown>;

export interface LocalClient {
  readonly serviceId: string;
  request(op: string, input: unknown): Promise<unknown>;
  close(): void;
}

function send(socket: Socket, message: Frame) {
  const frame = JSON.stringify(message) + '\n';
  if (Buffer.byteLength(frame) > frameLimit) throw new Error('Service message too large');
  socket.write(frame);
}

function receive(socket: Socket, handle: (message: Frame) => void) {
  let pending = '';
  socket.setEncoding('utf8');
  socket.on('error', () => socket.destroy());
  socket.on('data', (text: string) => {
    pending += text;
    try {
      let end;
      while ((end = pending.indexOf('\n')) !== -1) {
        const frame = pending.slice(0, end);
        if (Buffer.byteLength(frame) > frameLimit) throw new Error('Oversized frame');
        pending = pending.slice(end + 1);
        handle(JSON.parse(frame));
      }
      if (Buffer.byteLength(pending) > frameLimit) socket.destroy();
    } catch {
      socket.destroy();
    }
  });
}

/** Handshake once and reject unresolved calls on transport failure. */
export function handshake(socket: Socket): Promise<LocalClient> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Service handshake timed out'));
      socket.destroy();
    }, 2000);
    let ready = false;
    let closed = false;
    let sequence = 0;
    const calls = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (reason: Error) => void }
    >();
    socket.on('close', () => {
      clearTimeout(timer);
      closed = true;
      const error = new Error('Service disconnected');
      reject(error);
      for (const call of calls.values()) call.reject(error);
      calls.clear();
    });
    receive(socket, (message) => {
      if (!ready) {
        if (message.version !== version || typeof message.serviceId !== 'string') {
          reject(
            new Error('Incompatible service protocol. Upgrade Argos and restart the service.')
          );
          socket.destroy();
          return;
        }
        clearTimeout(timer);
        ready = true;
        resolve({
          serviceId: message.serviceId,
          request(op, input) {
            return new Promise((resolve, reject) => {
              if (closed || socket.destroyed) throw new Error('Service client closed');
              const id = ++sequence;
              send(socket, { id, op, input, version });
              calls.set(id, { resolve, reject });
            });
          },
          close() {
            closed = true;
            if (!calls.size) socket.end();
          },
        });
        return;
      }
      const id = message.id;
      if (typeof id !== 'number' || !calls.has(id)) return void socket.destroy();
      const call = calls.get(id)!;
      calls.delete(id);
      if (message.error) call.reject(new Error('Service operation failed'));
      else call.resolve(message.result);
      if (closed && !calls.size) socket.end();
    });
  });
}

/** Report active operations independently of the connection lifetime. */
export function serve(
  socket: Socket,
  serviceId: string,
  dispatch: (op: string, input: unknown) => Promise<unknown>,
  activity: (delta: number) => void
) {
  send(socket, { serviceId, version });
  receive(socket, ({ id, op, input, version: peerVersion }) => {
    if (peerVersion !== version || !Number.isSafeInteger(id) || typeof op !== 'string')
      return void socket.destroy();
    activity(1);
    void dispatch(op, input)
      .then(
        (result) => send(socket, { id, result }),
        () => send(socket, { id, error: true })
      )
      .catch(() => socket.destroy())
      .finally(() => activity(-1));
  });
}
