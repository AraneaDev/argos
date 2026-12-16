import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ProjectedCache } from '../classes/QueryCache.js';
import type { ConnectionRecord } from '../management/connections.js';
import type { CheckResult } from '../management/diagnostics.js';
import type { PublicResult as Projection } from '../policy/disclosure.js';
import {
  builtins,
  evaluate,
  loadProfile,
  queryRequest,
  type QueryInput,
  type QueryRequest,
} from '../policy/evaluate.js';
import { filterObjects, hasRestrictions, tokenize, type TableMetadata } from '../policy/objects.js';
import type { Store } from '../storage/stores.js';
import { AuditUnavailable, writeSecurityEvent } from '../utils/audit-logger.js';
import { closeBy, closeDeadline } from '../utils/close-deadline.js';
import { publicDriverError } from '../utils/error-handler.js';
import { catalog, type RunQuery } from './catalog.js';
import type { createManagedRuntime } from './runtime.js';

export interface ReadResult extends Projection {
  rowCount: number;
  truncated: boolean;
  elapsedMs: number;
  cached?: boolean;
}
type Metrics = { executions: number; errors: number; cacheHits: number };
export type PublicResult =
  | ReadResult
  | { results: ReadResult[] }
  | { rowCount: number; elapsedMs: number; truncated: boolean; recommendations: string[] }
  | { tables: TableMetadata[] }
  | { checks: CheckResult[] }
  | Metrics;
type Service = ReturnType<typeof createManagedRuntime>;
class Refusal extends Error {}
/** Only controlled text may be returned by managed operations. */
export class ExecutionFailure extends Error {}
const refuse = (): never => {
  throw new Refusal();
};

// Reserve space for the outer JSON envelope, where string quotes and backslashes
// are escaped again. Share the budget across all statements in a batch.
const responseBudget = 420 * 1024;
function bound(result: ReadResult, budget: number) {
  let remaining = budget - Buffer.byteLength(JSON.stringify({ ...result, rows: [] })) - 16;
  if (remaining < 0) throw Error('Result too large');
  for (let i = 0; i < result.rows.length; i++) {
    const cost = Buffer.byteLength(JSON.stringify(result.rows[i])) + 1;
    if (cost > remaining) {
      result.rows.length = i;
      result.truncated = true;
      break;
    }
    remaining -= cost;
  }
  return remaining;
}
// Never return plans, planner messages, user-provided identifiers or literals.
// The legacy PostgreSQL EXPLAIN ANALYZE would execute the statement a second time.
function recommendations(q: QueryRequest, rowCount: number, truncated: boolean, elapsedMs: number) {
  const words = tokenize(q.statements[0].sql, q.target.adapter).map((word) => word.toUpperCase());
  const hints: string[] = [];
  if (
    words.some((word, i) => word === '*' && ['SELECT', 'DISTINCT', ',', '.'].includes(words[i - 1]))
  )
    hints.push('Select only the columns you need.');
  if (truncated || rowCount > 1000)
    hints.push('Use pagination to limit the number of rows returned.');
  if (words.includes('JOIN')) hints.push('Check indexes on join columns.');
  if (elapsedMs > 1000)
    hints.push('Review the database execution plan for expensive scans and sorts.');
  return hints;
}
function bindings(request: QueryRequest) {
  const { adapter } = request.target;
  for (const { sql, parameters } of request.statements) {
    const tokens = tokenize(sql, adapter);
    const slots = tokens.filter((t) => /^([?]|[$]\d+|@param\d+)$/i.test(t));
    if (adapter === 'postgresql') {
      const unique = new Set(slots);
      if (
        unique.size !== parameters.length ||
        parameters.some((_, i) => !unique.has('$' + (i + 1)))
      )
        refuse();
    } else if (slots.length !== parameters.length || slots.some((t) => t !== '?')) refuse();
  }
}
interface State {
  queue: Promise<void>;
  cache: ProjectedCache<ReadResult>;
  metrics: Metrics;
}
function state(): State {
  return {
    queue: Promise.resolve(),
    cache: new ProjectedCache(),
    metrics: { executions: 0, errors: 0, cacheHits: 0 },
  };
}

/** Per-service enforcement and per-revision isolation. Nothing caller-owned reaches the adapter. */
export function createExecution(
  store: Store,
  service: Service,
  diagnose: (row: ConnectionRecord, signal: AbortSignal) => Promise<CheckResult[]>
) {
  const active = new Map<string, State>();
  function prepare(id: string, input: QueryInput) {
    const row = service.connections.execution(id);
    return queryRequest(row, loadProfile(store, row.policyId), input);
  }
  function current(request: QueryRequest, signal: AbortSignal) {
    signal.throwIfAborted();
    const { id, revision, policyId } = request.target;
    const row = service.connections.execution(id);
    if (
      row.revision !== revision ||
      row.policyId !== policyId ||
      !isDeepStrictEqual(structuredClone(loadProfile(store, policyId)), request.profile)
    )
      refuse();
    return row;
  }
  function audit(
    q: QueryRequest,
    request: string,
    decision: 'authorized' | 'completed' | 'uncertain' | 'refused'
  ) {
    writeSecurityEvent(store, {
      action: 'execution',
      decision,
      session: q.session,
      request,
      connection: q.target.id,
      revision: q.target.revision,
      policyRevision: q.profile.revision,
    });
  }
  async function execute(
    request: QueryRequest,
    signal: AbortSignal,
    disconnected?: AbortSignal
  ): Promise<PublicResult> {
    const canonical = prepare(request.target.id, request);
    if (!isDeepStrictEqual(request, canonical)) refuse();
    request = canonical;
    const { target, profile, path, statements, options } = request;
    const { id, revision, adapter, extension } = target;
    const auditId = randomUUID();
    let dispatched = false;
    const origin = disconnected ? AbortSignal.any([signal, disconnected]) : signal;
    const reveals: (string | undefined)[] = [];
    const began = performance.now();
    let statementIndex = 0;
    function record(
      index: number,
      status: 'ok' | 'failed',
      result: Pick<ReadResult, 'elapsedMs' | 'truncated' | 'rowCount'> & Partial<ReadResult>
    ) {
      try {
        service.recording.record(request, index, status, result, origin, reveals[index]);
      } catch {
        // Optional history must never turn a committed operation into an apparent failure.
        service.retention.failed();
        if (reveals[index]) service.disclosure.forget(reveals[index]);
      }
    }
    try {
      const watched = service.watch(id, revision);
      const live = AbortSignal.any([origin, watched]);
      current(request, live);
      const entry = active.get(id) ?? state();
      if (!active.has(id)) {
        active.set(id, entry);
        watched.addEventListener(
          'abort',
          () => {
            entry.cache.clear();
            active.delete(id);
          },
          { once: true }
        );
      }
      const { cache, metrics } = entry;
      const restricted = path !== 'discovery' && hasRestrictions(profile.objects);
      let q = request;
      function check() {
        current(q, live);
        if (evaluate(q) === 'deny') refuse();
      }
      // The manager keeps a single connection per revision. Serialize even reads
      // so another client cannot join a batch's transaction. No slot while waiting.
      async function exclusive<T>(work: () => Promise<T>) {
        const task = entry.queue.then(work);
        entry.queue = task.then(
          () => undefined,
          () => undefined
        );
        return task;
      }
      async function connected<T>(
        before: () => void,
        work: (run: RunQuery) => Promise<T>,
        transaction = false
      ) {
        before();
        const { connectionManager: manager } = await service.acquire(
          id,
          revision,
          path === 'editor' || path === 'analysis'
        );
        before();
        const { connection } = await manager.getConnection(id);
        before();
        const driver = manager.getAdapter(id);
        if (!driver) throw Error('Driver unavailable');
        let physical = connection;
        let drain = Promise.resolve();
        function retire() {
          void manager.closeConnection(id).catch(() => undefined);
        }
        const run: RunQuery = async (sql, params = [], limit = extension.max_rows) => {
          before();
          const timeout = AbortSignal.timeout(extension.query_timeout);
          const running = AbortSignal.any([live, timeout]);
          let interrupt!: () => void;
          const interrupted = new Promise<never>((_, reject) => {
            interrupt = () => reject(Error('Interrupted'));
            running.addEventListener('abort', interrupt, { once: true });
          });
          try {
            const pending = driver.executeQuery(physical, sql, [...params], {
              limit,
              signal: running,
            });
            if (transaction)
              drain = pending.then(
                () => undefined,
                () => undefined
              );
            const result = await Promise.race([pending, interrupted]);
            running.throwIfAborted();
            before();
            return result;
          } catch (error) {
            if (running.aborted && !transaction) retire();
            throw error;
          } finally {
            running.removeEventListener('abort', interrupt);
          }
        };
        if (!transaction) return work(run);
        const tx = await driver.transaction(connection);
        physical = tx.connection;
        try {
          before();
          const value = await work(run);
          before();
          await tx.commit();
          return value;
        } catch (error) {
          // Cancellation may win the race while the driver still owns the
          // request. Bound the wait and retire the handle on timeout. A late
          // completion still releases the transaction on its original handle.
          await closeBy(
            closeDeadline(),
            drain.then(() => tx.rollback())
          ).catch(retire);
          throw error;
        }
      }
      if (options.transaction && target.selectOnly) refuse();
      if (restricted) {
        // Cheap refusal before any catalog I/O. Only a read may need lineage.
        if (
          path === 'analysis' ||
          evaluate({
            ...request,
            target: { ...target, selectOnly: true },
            profile: { ...profile, objects: builtins[0].objects },
          }) === 'deny'
        )
          refuse();
        bindings(request);
        const metadata = await exclusive(() =>
          connected(
            () => current(request, live),
            (run) => catalog(target, run)
          )
        );
        q = queryRequest(current(request, live), profile, request, metadata);
      }
      const decision = evaluate(q);
      if (decision === 'deny') refuse();
      bindings(q);
      if (decision === 'approve' && !(await service.approvals.awaitDecision(q, live))) refuse();
      check();
      audit(q, auditId, 'authorized');
      async function dispatch(): Promise<PublicResult> {
        check();
        if (path === 'discovery') {
          switch (options.operation) {
            case 'sql_get_metrics':
              return { ...metrics };
            case 'sql_test_connection':
              return { checks: await diagnose(current(q, live), live) };
            case 'sql_get_schema':
            case 'sql_refresh_schema':
              return connected(check, async (run) => {
                const metadata = await catalog(target, run);
                const tables = filterObjects(profile.objects, adapter, metadata.tables).filter(
                  (t) =>
                    !options.table ||
                    options.table === t.name ||
                    options.table === t.schema + '.' + t.name
                );
                return { tables };
              });
            default:
              return refuse();
          }
        }
        const cacheKey =
          service.recording.level(id) === 'full' &&
          path === 'query' &&
          !restricted &&
          /^\s*select\b/i.test(statements[0].sql) &&
          !/\b(?:now|current_timestamp|current_date|datetime|date|strftime)\b/i.test(
            statements[0].sql
          )
            ? cache.key([revision, profile.revision, statements[0]])
            : undefined;
        if (cacheKey) {
          const hit = cache.get(cacheKey);
          if (hit) {
            metrics.cacheHits++;
            return { ...hit, cached: true };
          }
        }
        return connected(
          check,
          async (run) => {
            const results: ReadResult[] = [];
            let remaining = responseBudget;
            async function verifyCatalog() {
              const fresh = await catalog(target, run);
              if (
                !isDeepStrictEqual(q.metadata?.tables, structuredClone(fresh.tables)) ||
                q.metadata?.defaultSchema !== fresh.defaultSchema
              )
                refuse();
            }
            for (const statement of statements) {
              statementIndex = results.length;
              if (restricted) await verifyCatalog();
              check();
              if (!cacheKey) cache.clear();
              dispatched = true;
              if (service.recording.level(id) !== 'off') metrics.executions++;
              const start = performance.now();
              const raw = await run(statement.sql, statement.parameters);
              const elapsedMs = Math.round(performance.now() - start);
              if (restricted) await verifyCatalog();
              check();
              const level = service.recording.level(id);
              const projected = service.disclosure.protectResult(id, raw.rows, {
                ...(path !== 'analysis' && (level === 'full' || level === 'ephemeral')
                  ? {
                      origin,
                      live: (key: string) => {
                        reveals[statementIndex] = key;
                      },
                    }
                  : {}),
                revision,
                sql: statement.sql,
              });
              const { rowCount, truncated } = raw;
              if (path === 'analysis')
                return {
                  rowCount,
                  truncated,
                  elapsedMs,
                  recommendations: recommendations(q, rowCount, truncated, elapsedMs),
                };
              const result = { ...projected, rowCount, truncated, elapsedMs };
              remaining = bound(result, remaining);
              results.push(result);
            }
            check();
            if (
              cacheKey &&
              service.recording.level(id) === 'full' &&
              service.retention.fit(id, results[0]) === results[0].rows.length
            )
              cache.put(cacheKey, results[0]);
            return path === 'batch' ? { results } : results[0];
          },
          options.transaction === true
        );
      }
      const result = await exclusive(dispatch).catch((error) => {
        if (dispatched && service.recording.level(id) !== 'off') metrics.errors++;
        throw error;
      });
      check();
      audit(q, auditId, 'completed');
      if ('results' in result) result.results.forEach((value, i) => record(i, 'ok', value));
      else if ('rowCount' in result) record(0, 'ok', result);
      return result;
    } catch (error) {
      for (const key of reveals) if (key) service.disclosure.forget(key);
      if (dispatched)
        record(statementIndex, 'failed', {
          rowCount: 0,
          truncated: false,
          elapsedMs: Math.round(performance.now() - began),
        });
      let auditUnavailable = error instanceof AuditUnavailable;
      try {
        audit(request, auditId, dispatched ? 'uncertain' : 'refused');
      } catch {
        auditUnavailable = true;
      }
      if (auditUnavailable)
        throw new ExecutionFailure(
          dispatched
            ? 'Security audit unavailable. Outcome unknown. Do not retry writes automatically.'
            : 'Security audit unavailable. Check storage and permissions.'
        );
      const reason =
        error instanceof Refusal
          ? 'Request refused by policy or approval.'
          : publicDriverError(error) + '. Check the connection and unlock the vault if needed.';
      throw new ExecutionFailure(
        dispatched
          ? 'Execution interrupted or failed. Outcome unknown. Do not retry writes automatically.'
          : reason,
        { cause: error }
      );
    }
  }
  return { prepare, execute, current, clear: (id: string) => active.get(id)?.cache.clear() };
}
