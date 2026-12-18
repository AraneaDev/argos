import { randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';

const version = 2;
const frameLimit = 1024 * 1024;
type Frame = Record<string, unknown>;

export interface Session {
  readonly id: string;
  readonly channel: 'local';
  readonly requestId: string;
  readonly signal: AbortSignal;
  readonly disconnected?: AbortSignal;
  /** Fence a private response until the socket finishes writing it. */
  readonly guardResponse?: (signal: AbortSignal) => void;
}

/** Only explicitly safe error codes cross the IPC boundary. */
/**
 * The only failures a reply names. Everything else crosses as `failed`, so no
 * error text can carry a value out of the service. A confirmation that ran out
 * of time, a refused password and a busy key derivation are named because the
 * person needs to know which one to fix.
 */
export type RequestCode = 'stale' | 'audit' | 'locked' | 'expired' | 'denied' | 'busy';

/** A failure the service reports by its code instead of `failed`. */
export class RequestError extends Error {
  readonly code: RequestCode;
  constructor(code: RequestCode) {
    super(code);
    this.code = code;
  }
}

export interface LocalClient {
  readonly serviceId: string;
  request(op: string, input: unknown, signal?: AbortSignal): Promise<unknown>;
  close(): void;
}

function send(socket: Socket, message: Frame, guard?: AbortSignal): void {
  if (guard?.aborted) return send(socket, { version, id: message.id, error: 'stale' });
  const frame = JSON.stringify(message) + '\n';
  if (Buffer.byteLength(frame) > frameLimit) throw new Error('Service message too large');
  if (!guard) {
    socket.write(frame);
    return;
  }
  // Bytes handed off to the OS cannot be recalled. Destroy a blocked socket
  // on revocation so queued private frames cannot drain after a policy change.
  const revoke = () => socket.destroy();
  guard.addEventListener('abort', revoke, { once: true });
  socket.write(frame, () => guard.removeEventListener('abort', revoke));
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
      { resolve: (value: unknown) => void; reject: (reason: Error) => void; cleanup: () => void }
    >();
    socket.on('close', () => {
      clearTimeout(timer);
      closed = true;
      const error = new Error(
        'Service disconnected. Outcome unknown. Do not retry writes automatically.'
      );
      reject(error);
      for (const call of calls.values()) {
        call.cleanup();
        call.reject(error);
      }
      calls.clear();
    });
    receive(socket, (message) => {
      if (!ready) {
        if (
          message.version !== version ||
          typeof message.serviceId !== 'string' ||
          !message.serviceId ||
          Object.keys(message).length !== 2
        ) {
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
          request(op, input, signal) {
            return new Promise((resolve, reject) => {
              if (closed || socket.destroyed) throw new Error('Service client closed');
              signal?.throwIfAborted();
              const id = ++sequence;
              const cancel = () => {
                if (!socket.destroyed) send(socket, { version, cancel: id });
              };
              send(socket, { id, op, input, version });
              calls.set(id, {
                resolve,
                reject,
                cleanup: () => signal?.removeEventListener('abort', cancel),
              });
              signal?.addEventListener('abort', cancel, { once: true });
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
      if (
        message.version !== version ||
        typeof id !== 'number' ||
        !calls.has(id) ||
        Object.keys(message).length !== 3 ||
        (!Object.hasOwn(message, 'result') &&
          (typeof message.error !== 'string' ||
            ![
              'stale',
              'audit',
              'locked',
              'expired',
              'denied',
              'busy',
              'cancelled',
              'failed',
            ].includes(message.error)))
      )
        return void socket.destroy();
      const call = calls.get(id)!;
      calls.delete(id);
      call.cleanup();
      if (message.error)
        call.reject(
          new Error(
            message.error === 'locked'
              ? 'Storage locked. Open argos tui for local unlock or restore a complete backup.'
              : message.error === 'audit'
                ? 'Security audit unavailable. Check storage and permissions.'
                : message.error === 'stale'
                  ? 'Stale revision. Refresh the snapshot.'
                  : message.error === 'cancelled'
                    ? 'Request cancelled. Outcome unknown.'
                    : message.error === 'expired'
                      ? 'Review expired. Start it again.'
                      : message.error === 'denied'
                        ? 'Password not accepted.'
                        : message.error === 'busy'
                          ? 'Authentication busy. Try again.'
                          : 'Service operation failed'
          )
        );
      else call.resolve(message.result);
      if (closed && !calls.size) socket.end();
    });
  });
}

/** Report active operations independently of the connection lifetime. */
export function serve(
  socket: Socket,
  serviceId: string,
  dispatch: (session: Session, op: string, input: unknown) => Promise<unknown>,
  activity: (delta: number) => void
) {
  const sessionId = randomUUID();
  const lifetime = new AbortController();
  const running = new Map<number, AbortController>();
  let last = 0;
  socket.once('close', () => {
    lifetime.abort();
    for (const controller of running.values()) controller.abort();
  });
  send(socket, { serviceId, version });
  receive(socket, (frame) => {
    if (socket.destroyed) return;
    const { id, op, input, cancel } = frame;
    if (frame.version !== version) return void socket.destroy();
    if (
      typeof cancel === 'number' &&
      Number.isSafeInteger(cancel) &&
      cancel > 0 &&
      cancel <= last &&
      Object.keys(frame).length === 2
    ) {
      running.get(cancel)?.abort();
      return;
    }
    if (
      typeof id !== 'number' ||
      !Number.isSafeInteger(id) ||
      id <= last ||
      typeof op !== 'string' ||
      !Object.hasOwn(frame, 'input') ||
      Object.keys(frame).length !== 4
    )
      return void socket.destroy();
    last = id;
    const controller = new AbortController();
    running.set(id, controller);
    let guard: AbortSignal | undefined;
    const session: Session = Object.freeze({
      guardResponse(signal: AbortSignal) {
        guard = AbortSignal.any([signal, guard ?? controller.signal]);
      },
      id: sessionId,
      disconnected: lifetime.signal,
      channel: 'local',
      requestId: randomUUID(),
      signal: controller.signal,
    });
    activity(1);
    void dispatch(session, op, input)
      .then(
        (result) => send(socket, { version, id, result }, guard),
        (error) =>
          send(socket, {
            version,
            id,
            error: controller.signal.aborted
              ? 'cancelled'
              : error instanceof RequestError
                ? error.code
                : 'failed',
          })
      )
      .catch(() => socket.destroy())
      .finally(() => {
        running.delete(id);
        activity(-1);
      });
  });
}
