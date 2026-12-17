import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { writeSecurityEvent } from '../utils/audit-logger.js';
import type { Store } from '../storage/stores.js';
import type { createConnections } from '../management/connections.js';
import type { createDisclosure } from './disclosure.js';
import type { Controller } from './session.js';
import { evaluate, loadProfile, queryRequest, type QueryRequest } from './evaluate.js';
import { approvalLines, type PendingApproval, type ReviewPage } from '../ui/approvals.js';

type Outcome = 'approved' | 'denied' | 'expired' | 'cancelled' | 'invalidated';
interface Entry extends PendingApproval {
  request: QueryRequest;
  unchanged: () => boolean;
  disclosure: 'ordinary' | 'reveal';
  live: AbortSignal;
  expired: () => boolean;
  finish: (outcome: Outcome) => void;
}
interface Inspection {
  id: string;
  token: string;
  lines: string[];
  size: number;
  index: number;
  expires: number;
}
function args(
  input: unknown,
  ...keys: string[]
): asserts input is Record<string, unknown> & { id: string } {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !('id' in input) ||
    typeof input.id !== 'string' ||
    Object.keys(input).length !== keys.length + 1 ||
    keys.some((k) => !Object.hasOwn(input, k))
  )
    throw Error('Invalid review');
}

/** One in-memory queue per service. The actual dispatch belongs to the waiting caller. */
export function createApprovals(
  store: Store,
  connections: ReturnType<typeof createConnections>,
  disclosure: ReturnType<typeof createDisclosure>,
  timeoutMs = Number(process.env.ARGOS_APPROVAL_TIMEOUT_MS ?? 120000)
) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
    throw Error('Invalid approval deadline');
  const pending = new Map<string, Entry>();
  let closed = false;
  function current(request: QueryRequest) {
    const row = connections.execution(request.target.id);
    const profile = loadProfile(store, row.policyId);
    const rebuilt = queryRequest(row, profile, request, request.metadata);
    if (!isDeepStrictEqual(rebuilt, request) || evaluate(rebuilt) !== 'approve')
      throw Error('Stale request');
    const mode = disclosure.approval(rebuilt);
    if (mode === 'deny') throw Error('Cannot inspect input');
    return { mode, frozen: rebuilt };
  }
  function lookup(id: string) {
    const entry = pending.get(id);
    if (!entry) throw Error('Unavailable');
    if (entry.expired()) entry.finish('expired');
    else {
      try {
        if (entry.unchanged() && current(entry.request).mode === entry.disclosure) return entry;
      } catch {
        /* Fail closed on missing policy or disabled connection. */
      }
      entry.finish('invalidated');
    }
    throw Error('Stale approval');
  }
  async function awaitDecision(
    request: QueryRequest,
    signal: AbortSignal,
    id = randomUUID()
  ): Promise<boolean> {
    if (closed || signal.aborted || pending.size >= 64 || pending.has(id)) return false;
    try {
      const { mode, frozen } = current(request);
      const deadline = Date.now() + timeoutMs,
        until = performance.now() + timeoutMs;
      return await new Promise<boolean>((resolve) => {
        const controller = new AbortController();
        const live = controller.signal;
        const expired = () => Date.now() >= deadline || performance.now() >= until;
        const timer = setTimeout(() => finish('expired'), timeoutMs).unref();
        function finish(outcome: Outcome) {
          if (!pending.delete(id)) throw Error('Consumed');
          clearTimeout(timer);
          controller.abort();
          try {
            writeSecurityEvent(store, {
              action: 'approval',
              decision: outcome,
              session: frozen.session,
              request: id,
              connection: frozen.target.id,
              revision: frozen.target.revision,
              policyRevision: frozen.profile.revision,
            });
          } catch {
            resolve(false);
            if (outcome === 'approved' || outcome === 'denied') throw Error('Audit unavailable');
            return;
          }
          const accepted = outcome === 'approved' && !signal.aborted && !expired();
          resolve(accepted);
          if (outcome === 'approved' && !accepted) throw Error('Expired approval');
        }
        pending.set(id, {
          id,
          deadline,
          expired,
          request: frozen,
          disclosure: mode,
          finish,
          live,
          unchanged: () => isDeepStrictEqual(request, frozen),
        });
        signal.addEventListener('abort', () => finish('cancelled'), { once: true, signal: live });
      });
    } catch {
      return false;
    }
  }

  function reviewer(lifetime: AbortSignal) {
    let inspection: Inspection | undefined, timer: NodeJS.Timeout | undefined;
    let generation = 0;
    let detach: (() => void) | undefined;
    function clear() {
      generation++;
      clearTimeout(timer);
      detach?.();
      detach = undefined;
      inspection = undefined;
    }
    lifetime.addEventListener('abort', clear, { once: true });
    function active() {
      if (inspection && Date.now() >= inspection.expires) clear();
      return inspection;
    }
    function page(view: Inspection): ReviewPage {
      const { lines, size, index, expires } = view;
      view.token = randomUUID();
      return {
        token: view.token,
        lines: lines.slice(index * size, (index + 1) * size),
        index,
        count: Math.ceil(lines.length / size),
        expires,
      };
    }
    function check(id: string, token: unknown) {
      const view = active();
      if (!view || view.id !== id || view.token !== token) throw Error('Incomplete review');
      return view;
    }
    function read(operation: string, input: unknown) {
      if (operation === 'approval-close') {
        clear();
        return null;
      }
      args(input, 'token');
      lookup(input.id);
      const view = check(input.id, input.token);
      if (operation !== 'approval-next' || (view.index + 1) * view.size >= view.lines.length)
        throw Error('No further pages');
      view.index++;
      return page(view);
    }
    function prepare(operation: string, input: unknown): ReturnType<Controller['prepare']> {
      if (operation === 'approval-inspect') {
        clear();
        args(input, 'width', 'height');
        const { id, width, height } = input;
        if (
          typeof width !== 'number' ||
          typeof height !== 'number' ||
          !Number.isSafeInteger(width) ||
          !Number.isSafeInteger(height) ||
          width < 32 ||
          height < 5
        )
          throw Error('Enlarge terminal');
        const { disclosure: mode } = lookup(id),
          version = generation;
        const size = Math.min(height, 128) - 2,
          columns = Math.min(width, 256) - 1;
        function inspect(signal: AbortSignal) {
          signal.throwIfAborted();
          lifetime.throwIfAborted();
          const live = lookup(id);
          if (version !== generation) throw Error('Review revoked');
          const expires =
            live.disclosure === 'reveal'
              ? Math.min(live.deadline, Date.now() + 30000)
              : live.deadline;
          inspection = {
            id,
            token: '',
            index: 0,
            expires,
            size,
            lines: approvalLines(id, live.request, columns),
          };
          timer = setTimeout(clear, Math.max(0, expires - Date.now())).unref();
          live.live.addEventListener('abort', clear, { once: true });
          detach = () => live.live.removeEventListener('abort', clear);
          return page(inspection);
        }
        return mode === 'reveal'
          ? disclosure.prepareInput(() => lookup(id).request, inspect)
          : {
              action: 'inspect',
              review: ['Inspect exact input once', id, 'Approval is a separate decision.'],
              run: inspect,
            };
      }
      const approve = operation === 'approval-approve';
      if (!approve && operation !== 'approval-deny') throw Error('Unknown decision');
      args(input, ...(approve ? ['token'] : []));
      const { id, token } = input;
      const name = lookup(id).request.target.name;
      // A prepared challenge owns the review. Failed authentication, cancellation
      // or abandoned confirmation must never let a client reuse its final page.
      const grant = randomUUID();
      if (approve) {
        const view = check(id, token);
        if ((view.index + 1) * view.size < view.lines.length) throw Error('Incomplete review');
        view.token = grant;
        view.lines.length = 0;
      }
      return {
        action: approve ? 'approve' : 'deny',
        review: [approve ? 'Approve once' : 'Deny request', id, name],
        run(signal) {
          signal.throwIfAborted();
          lifetime.throwIfAborted();
          if (approve) check(id, grant);
          lookup(id).finish(approve ? 'approved' : 'denied');
        },
      };
    }
    return { read, prepare, clear, reviewId: () => active()?.id };
  }
  return {
    awaitDecision,
    reviewer,
    list(): PendingApproval[] {
      for (const entry of pending.values()) if (entry.expired()) entry.finish('expired');
      return Array.from(pending.values(), ({ id, deadline }) => ({ id, deadline }));
    },
    invalidate(ids: string[]) {
      for (const entry of pending.values())
        if (ids.includes(entry.request.target.id)) entry.finish('invalidated');
    },
    close() {
      closed = true;
      for (const entry of pending.values()) entry.finish('invalidated');
    },
  };
}
