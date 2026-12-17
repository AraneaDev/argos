import { randomBytes, randomUUID } from 'node:crypto';
import { RequestError, type Session } from '../service/protocol.js';
import type { Runtime } from '../migration/recovery.js';
import { createVault } from '../credentials/vault.js';
import { securityEvent } from '../utils/audit-logger.js';
import type { Answers, Challenge, Settings, SensitiveAction } from '../ui/security.js';
import { derive, enroll, verify, type Verifier } from './password.js';

const grants = new WeakMap<Session, SensitiveAction>();
/** Consume one service-issued grant on the exact confirming request. */
export async function authorize(session: Session, action: SensitiveAction): Promise<void> {
  const granted = grants.get(session);
  grants.delete(session);
  if (!granted || granted !== action) throw Error('Interactive authorization required');
  session.signal.throwIfAborted();
}

interface Plan {
  guard?: AbortSignal;
  action: SensitiveAction;
  review: unknown;
  fields?: ('secret' | 'passphrase' | 'storagePassword')[];
  run: (
    signal: AbortSignal,
    values: Pick<Answers, 'secret' | 'passphrase' | 'storagePassword'>
  ) => unknown;
}
export interface Controller {
  clearReveals?(): void;
  staleMenu?(): boolean | undefined;
  reviewId?(): string | undefined;
  revealId?(): string | undefined;
  read(
    operation: string,
    input: unknown,
    signal: AbortSignal,
    guard?: Session['guardResponse']
  ): unknown;
  prepare(operation: string, input: unknown): Plan;
}
interface State {
  owner: Session;
  lifetime: AbortController;
  controller?: Controller;
  deadline?: number;
  timer?: NodeJS.Timeout;
  pending?: {
    challenge: Challenge;
    plan: Plan;
    expires: number;
    timer: NodeJS.Timeout;
    settings?: Settings;
  };
  busy?: boolean;
}
const defaults: Settings = { mode: 'standard', idleMs: 300000 };
const policyKey = 'security:management';
const saltKey = 'security:vault-salt';

/** A Standard-mode reveal needs an independent vault challenge. */
export function hasRevealChallenge(config: Runtime['stores']['config']) {
  return !!(config.get<{ verifier?: Verifier }>(policyKey)?.verifier || config.get(saltKey));
}

function exact(input: unknown, ...keys: string[]): asserts input is Record<string, unknown> {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(input, k))
  )
    throw Error('Invalid input');
}
function settings(input: unknown): Settings {
  exact(input, 'mode', 'idleMs');
  const { mode, idleMs } = input;
  if (
    (mode !== 'standard' && mode !== 'protected' && mode !== 'strict') ||
    typeof idleMs !== 'number' ||
    !Number.isSafeInteger(idleMs) ||
    idleMs < 60000 ||
    idleMs > 86400000
  )
    throw Error('Invalid settings');
  return { mode, idleMs };
}

/** One owner per service, one interactive state per transport lifetime. */
export function createManagement(
  runtime: Runtime,
  factory?: (signal: AbortSignal, sessionId: string) => Controller,
  now = () => performance.now()
) {
  const { config } = runtime.stores;
  const { vault } = runtime.providers;
  const states = new Map<AbortSignal, State>();
  let closed = false;
  let deriving = false;
  function audit(...args: Parameters<typeof securityEvent>) {
    try {
      securityEvent(...args);
    } catch {
      throw new RequestError('audit');
    }
  }
  function policy() {
    const saved = config.get<{ settings: Settings; verifier?: Verifier }>(policyKey);
    if (saved === undefined) return { configured: false, ...defaults, verifier: undefined };
    const value = settings(saved.settings);
    if ((value.mode === 'standard') !== !saved.verifier)
      throw Error('Invalid management configuration');
    return { configured: true, ...value, verifier: saved.verifier };
  }
  function clear(state: State) {
    clearTimeout(state.pending?.timer);
    state.pending = undefined;
  }
  function revoke(state: State) {
    states.delete(state.owner.disconnected!);
    clear(state);
    clearTimeout(state.timer);
    state.lifetime.abort();
  }
  function revokeAll() {
    for (const state of states.values()) revoke(state);
  }
  function expire(state: State) {
    revoke(state);
    try {
      audit(config, state.owner, 'expired', 'revoked');
    } catch {
      /* Revocation must still take effect. */
    }
  }
  function touch(state: State) {
    const { mode, idleMs } = policy();
    if (mode === 'standard') return;
    clearTimeout(state.timer);
    state.deadline = now() + idleMs;
    state.timer = setTimeout(() => expire(state), idleMs).unref();
  }
  function assertLive(state: State, session: Session) {
    session.signal.throwIfAborted();
    if (state.deadline !== undefined && now() >= state.deadline) expire(state);
    state.lifetime.signal.throwIfAborted();
  }
  function prepare(state: State, operation: string, input: unknown) {
    const current = policy();
    const fields: Challenge['fields'] = [];
    let plan: Plan;
    let next: Settings | undefined;
    if (operation === 'setup' || operation === 'security') {
      if (operation === 'setup' ? current.configured : !state.controller)
        throw Error('Unavailable');
      next = settings(input);
      if (current.verifier) fields.push('password');
      if (next.mode !== 'standard' && !current.verifier) fields.push('newPassword');
      plan = { action: operation, review: next, run: () => null };
    } else if (operation === 'login') {
      if (!current.configured || state.controller || input !== null) throw Error('Unavailable');
      if (current.verifier) fields.push('password');
      plan = { action: operation, review: null, run: () => null };
    } else {
      if (!state.controller) throw Error('Locked');
      if (
        operation === 'vault-create' ||
        operation === 'vault-unlock' ||
        operation === 'vault-lock'
      ) {
        if (input !== null) throw Error('Invalid input');
        if (operation === 'vault-create' && config.get(saltKey) !== undefined)
          throw Error('Vault exists');
        plan = { action: operation, review: null, run: () => null };
        if (operation !== 'vault-lock') fields.push('vaultPassword');
      } else {
        plan = state.controller.prepare(operation, input);
        if (
          ['setup', 'security', 'login'].includes(plan.action) ||
          plan.action.startsWith('vault-')
        )
          throw Error('Reserved action');
      }
      if (plan.fields) fields.push(...plan.fields);
      if (current.mode === 'strict' || plan.action === 'reveal') {
        if (current.verifier) fields.push('password');
        else if (config.get(saltKey)) fields.push('vaultPassword');
        else throw Error('Reveal unavailable');
      }
    }
    const challenge = { id: randomUUID(), action: plan.action, review: plan.review, fields };
    state.pending = {
      challenge,
      plan,
      expires: now() + 120000,
      timer: setTimeout(() => clear(state), 120000).unref(),
      settings: next,
    };
    return challenge;
  }

  async function confirm(state: State, session: Session, input: unknown) {
    const pending = state.pending;
    clear(state);
    if (!pending) throw Error('Missing review');
    const { plan, challenge, settings: next } = pending;
    const { action } = plan;
    const current = policy();
    let verifier = current.verifier;
    let key: Buffer | undefined;
    const salt =
      config.get<string>(saltKey) ??
      (action === 'vault-create' ? randomBytes(16).toString('hex') : undefined);
    const check = () => {
      assertLive(state, session);
      if (now() >= pending.expires) throw new RequestError('expired');
    };
    try {
      exact(input, 'id', 'confirmed', ...challenge.fields);
      if (input.id !== challenge.id || input.confirmed !== true) throw Error('Not confirmed');
      check();
      for (const field of plan.fields ?? []) {
        const value = input[field];
        if (typeof value !== 'string' || value.length > 65536 || (field === 'secret' && !value))
          throw Error('Missing secret');
      }
      if (challenge.fields.some((field) => field !== 'secret' && field !== 'passphrase')) {
        if (deriving) throw new RequestError('busy');
        deriving = true;
        try {
          if (challenge.fields.includes('password'))
            await verify(input.password, verifier!).catch(() => {
              throw new RequestError('denied');
            });
          if (challenge.fields.includes('newPassword')) verifier = await enroll(input.newPassword);
          if (challenge.fields.includes('vaultPassword')) {
            if (!salt) throw Error('Missing vault');
            key = await derive('vault', input.vaultPassword, salt);
            check();
            if (action !== 'vault-create') {
              const probe = createVault(config);
              try {
                probe.unlock(key);
              } finally {
                probe.lock();
              }
            }
          }
        } finally {
          deriving = false;
        }
      }
      check();
    } catch (error) {
      key?.fill(0);
      audit(config, session, action, 'denied');
      throw error;
    }
    try {
      audit(config, session, action, 'authorized');
      grants.set(session, action);
      await authorize(session, action);
      check();
      if (next) {
        config.set(policyKey, {
          settings: next,
          verifier: next.mode === 'standard' ? undefined : verifier,
        });
        if (action === 'security') {
          revokeAll();
          return null;
        }
        for (const other of states.values()) if (other !== state) revoke(other);
      }
      if (action === 'setup' || action === 'login') {
        state.controller = factory?.(state.lifetime.signal, session.id) ?? {
          read() {
            throw Error('Unavailable');
          },
          prepare() {
            throw Error('Unavailable');
          },
        };
      }
      touch(state);
      if (action === 'vault-create') {
        // initialize locks its handle before checking existence. Preserve a live key on stale reviews.
        if (config.get(saltKey) !== undefined || config.get('vault:v1:check') !== undefined)
          throw Error('Vault exists');
        try {
          config.transaction(() => {
            vault.initialize(key!);
            config.set(saltKey, salt);
          });
        } catch (error) {
          vault.lock();
          throw error;
        }
      } else if (action === 'vault-unlock') vault.unlock(key!);
      else if (action === 'vault-lock') {
        vault.lock();
        for (const other of states.values()) other.controller?.clearReveals?.();
      }
      const values = Object.fromEntries((plan.fields ?? []).map((field) => [field, input[field]]));
      if (plan.guard) session.guardResponse?.(AbortSignal.any([plan.guard, state.lifetime.signal]));
      const result = await plan.run(
        AbortSignal.any([session.signal, state.lifetime.signal]),
        values
      );
      assertLive(state, session);
      return result ?? null;
    } finally {
      key?.fill(0);
    }
  }

  async function route(session: Session, op: string, input: unknown) {
    const socket = session.disconnected;
    if (!socket || closed) throw Error('Socket required');
    socket.throwIfAborted();
    session.signal.throwIfAborted();
    let state = states.get(socket);
    if (state?.deadline !== undefined && now() >= state.deadline) {
      expire(state);
      state = undefined;
    }
    if (op === 'management.status' && input === null) {
      const { configured, mode, idleMs } = policy();
      return {
        configured,
        mode,
        idleMs,
        authenticated: !!state?.controller,
        staleMenu: state?.controller?.staleMenu?.(),
        reviewId: state?.controller?.reviewId?.(),
        revealId: state?.controller?.revealId?.(),
        vaultConfigured: !!config.get(saltKey),
        vaultUnlocked: vault.unlocked,
      };
    }
    if (!state) {
      if (op !== 'management.prepare') throw Error('Locked');
      state = { owner: session, lifetime: new AbortController() };
      states.set(socket, state);
      const opened = state;
      socket.addEventListener(
        'abort',
        () => {
          revoke(opened);
          if (opened.controller)
            try {
              audit(config, session, 'disconnect', 'revoked');
            } catch {
              /* Already revoked. */
            }
        },
        { once: true, signal: state.lifetime.signal }
      );
    }
    if (op === 'management.logout' && input === null) {
      revoke(state);
      audit(config, session, 'logout', 'revoked');
      return null;
    }
    if (op === 'management.lock' && input === null && state.controller) {
      revokeAll();
      audit(config, session, 'lock', 'revoked');
      return null;
    }
    if (state.busy) throw Error('Busy');
    state.busy = true;
    try {
      if (op === 'management.cancel') {
        exact(input, 'id');
        if (state.pending && state.pending.challenge.id === input.id) {
          const { action } = state.pending.challenge;
          clear(state);
          audit(config, session, action, 'denied');
        }
        return null;
      }
      if (op === 'management.confirm') return await confirm(state, session, input);
      exact(input, 'operation', 'input');
      if (typeof input.operation !== 'string') throw Error('Invalid command');
      if (op === 'management.prepare') {
        clear(state);
        return prepare(state, input.operation, input.input);
      }
      if (op === 'management.read' && state.controller) {
        // Navigation can touch a draft even on a failed read. Never retain a prior consent.
        clear(state);
        const result = await state.controller.read(
          input.operation,
          input.input,
          AbortSignal.any([session.signal, state.lifetime.signal]),
          session.guardResponse
        );
        assertLive(state, session);
        return result ?? null;
      }
      throw Error('Unsupported request');
    } finally {
      state.busy = false;
    }
  }
  return {
    route,
    close() {
      closed = true;
      revokeAll();
    },
  };
}
