import { randomUUID } from 'node:crypto';
import { protection, storageMode, unlockStorage } from '../storage/bootstrap.js';
import type { Challenge, StorageStatus } from '../ui/security.js';
import { RequestError, type Session } from './protocol.js';

type Route = (session: Session, op: string, input: unknown) => Promise<unknown>;

/** The owner keeps serving the same endpoint while locked. Challenges die with their socket. */
export async function storageGate(
  home: string,
  serviceId: string,
  open: (access?: {
    key: Buffer;
    session: Session;
    action: 'storage-setup' | 'storage-unlock';
  }) => Promise<Route>
) {
  let mode: StorageStatus = storageMode(home);
  let dispatch: Route | undefined;
  const pending = new WeakMap<AbortSignal, { id: string; expires: number }>();
  if (mode === 'plain') {
    try {
      dispatch = await open();
    } catch {
      mode = 'recovery';
    }
  }
  async function route(session: Session, op: string, input: unknown) {
    const socket = session.disconnected;
    session.signal.throwIfAborted();
    if (op === 'storage.status' && input === null) return mode;
    if (dispatch) return dispatch(session, op, input);
    if (op === 'status' && input === null)
      return { serviceId, pid: process.pid, sessionId: session.id };
    if (!socket || socket.aborted || mode === 'recovery') throw new RequestError('locked');
    const fresh = mode === 'setup';
    const action = fresh ? 'storage-setup' : 'storage-unlock';
    if (op === 'storage.prepare' && input === action) {
      const id = randomUUID();
      pending.set(socket, { id, expires: performance.now() + 120000 });
      return {
        id,
        action,
        fields: ['storagePassword'],
        review: fresh
          ? ['Create encrypted storage', ...protection]
          : [
              'Unlock storage for this service until it exits.',
              'Management and vault remain separately locked.',
            ],
      } satisfies Challenge;
    }
    if (op !== 'storage.confirm' && op !== 'storage.cancel') throw new RequestError('locked');
    const review = pending.get(socket);
    if (
      !review ||
      !input ||
      typeof input !== 'object' ||
      !('id' in input) ||
      input.id !== review.id
    )
      throw new RequestError('locked');
    pending.delete(socket);
    if (op === 'storage.cancel') return null;
    if (
      Object.keys(input).length !== 3 ||
      !('confirmed' in input) ||
      input.confirmed !== true ||
      !('storagePassword' in input) ||
      performance.now() >= review.expires
    )
      throw new RequestError('locked');
    try {
      dispatch = await unlockStorage(
        home,
        fresh,
        input.storagePassword,
        session.signal,
        review.expires,
        (key) => open({ key, session, action })
      );
      mode = 'open';
      return null;
    } catch {
      const current = storageMode(home);
      if (!dispatch && current !== mode) mode = current === 'locked' ? 'locked' : 'recovery';
      throw new RequestError('locked');
    }
  }
  return route;
}
