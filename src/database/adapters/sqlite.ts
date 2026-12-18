/**
 * SQLite Database Adapter
 */

import * as sqlite3Ns from 'sqlite3';
import type { Database as SQLiteDatabase } from 'sqlite3';
// sqlite3 is a CommonJS native module. Under real Node ESM its exports are reachable only
// via `.default` (Node's cjs-module-lexer does not detect its dynamically-assigned named
// exports), so `import * as sqlite3; sqlite3.Database` is `undefined` at runtime and connect
// crashes with "Database is not a constructor". Resolve the concrete module object — this
// works for the real package (uses `.default`) and for the jest mock (no `.default`).
const sqlite3 = ((sqlite3Ns as unknown as { default?: typeof sqlite3Ns }).default ??
  sqlite3Ns) as typeof sqlite3Ns;
const { Database } = sqlite3;
import { DatabaseAdapter, type ManagedQuery } from './base.js';
import { tokenize } from '../../policy/objects.js';
import { sqlitePrivileges, type PrivilegeReport } from '../privileges.js';
import type { DatabaseConnection, QueryResult } from '../../types/index.js';

/**
 * A promise for a sqlite3 callback, settled on the next turn of the event loop.
 *
 * sqlite3 6.x runs its completion callbacks without draining the microtask queue, so a
 * promise settled directly inside one resumes its `await` only at the next macrotask. In
 * an idle MCP server reading stdin that was 8-30 s later, for every query, schema capture
 * and EXPLAIN. setImmediate settles it in the check phase that follows the callback, after
 * which the microtasks run.
 */
function onNextTurn<T>(
  executor: (resolve: (value: T) => void, reject: (error: unknown) => void) => void
): Promise<T> {
  return new Promise<T>((resolve, reject) =>
    executor(
      (value) => setImmediate(resolve, value),
      (error) => setImmediate(reject, error)
    )
  );
}

// ============================================================================
// SQLite Adapter Implementation
// ============================================================================

/** changes() keeps its value after any other statement, so only ask it after one of these. */
function changesRows(query: string) {
  try {
    return /^(?:INSERT|UPDATE|DELETE|REPLACE)$/i.test(tokenize(query, 'sqlite')[0] ?? '');
  } catch {
    return false;
  }
}

/**
 *
 */
export class SQLiteAdapter extends DatabaseAdapter {
  // ============================================================================
  // Connection Management
  // ============================================================================

  /**
   *
   */
  async connect(options?: { existingOnly: boolean }): Promise<DatabaseConnection> {
    this.validateConfig(['file']);

    const file = this.config.file as string;

    // Fail secure: for SELECT-only databases, open READONLY. This prevents the default
    // OPEN_READWRITE|OPEN_CREATE behaviour from (a) creating a new database file at an
    // attacker-supplied path and (b) writing to an existing file (see FIND-110). Non
    // SELECT-only databases keep the default read/write/create mode.
    const mode = this.config.select_only
      ? sqlite3.OPEN_READONLY
      : sqlite3.OPEN_READWRITE | (options?.existingOnly ? 0 : sqlite3.OPEN_CREATE);

    return onNextTurn<DatabaseConnection>((resolve, reject) => {
      const db = new Database(file, mode, (err) => {
        if (err) {
          reject(this.createError('Failed to connect to SQLite database', err));
        } else if (options?.existingOnly) {
          // An open handle alone does not validate the database header.
          db.get('SELECT 1 FROM sqlite_schema LIMIT 1', (error) => {
            if (error) db.close(() => reject(error));
            else resolve(db as DatabaseConnection);
          });
        } else {
          resolve(db as DatabaseConnection);
        }
      });
    });
  }

  /**
   *
   */
  async disconnect(connection: DatabaseConnection): Promise<void> {
    return onNextTurn<void>((resolve, reject) => {
      const sqliteDb = connection as SQLiteDatabase;
      sqliteDb.close((err) => {
        if (err) {
          reject(this.createError('Failed to disconnect from SQLite database', err));
        } else {
          resolve();
        }
      });
    });
  }

  /**
   *
   */
  isConnected(connection: DatabaseConnection): boolean {
    try {
      // Connected means the handle says open === true. The null and
      // missing-property checks that used to precede this only restated it:
      // optional chaining covers a missing handle, the strict comparison covers
      // a missing or non-true property, and the catch covers a throwing getter.
      return (connection as unknown as Record<string, unknown> | null | undefined)?.open === true;
    } catch {
      return false;
    }
  }

  // ============================================================================
  // Query Execution
  // ============================================================================

  /**
   *
   */
  async executeQuery(
    connection: DatabaseConnection,
    query: string,
    params: unknown[] = [],
    managed?: ManagedQuery
  ): Promise<QueryResult> {
    const startTime = Date.now();
    const cap = managed?.limit ?? this.getMaxRows();
    const timeoutMs = this.getStatementTimeoutMs();

    return onNextTurn<QueryResult>((resolve, reject) => {
      const sqliteDb = connection as SQLiteDatabase;
      const kept: Record<string, unknown>[] = [];
      let observed = 0;
      let truncated = false;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;

      const interrupt = () => {
        try {
          sqliteDb.interrupt();
        } catch {
          /* Already closing. */
        }
      };
      managed?.signal.addEventListener('abort', interrupt, { once: true });
      const finish = (err?: Error | null): void => {
        if (settled) return;
        settled = true;
        managed?.signal.removeEventListener('abort', interrupt);
        if (timer) clearTimeout(timer);
        if (err) {
          reject(this.createError('Failed to execute SQLite query', err));
          return;
        }
        if (observed || !changesRows(query)) {
          resolve(this.buildStreamedResult(kept, observed, truncated, startTime));
          return;
        }
        // each() does not report changes. Queries on a connection run one at a time, so this
        // still reads the write above. That write succeeded: a failed count must not undo it.
        sqliteDb.get('SELECT changes() AS n', (failed: Error | null, row?: { n: number }) =>
          resolve(this.buildStreamedResult(kept, failed ? 0 : (row?.n ?? 0), truncated, startTime))
        );
      };

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          // Abort the in-flight statement server-side (FIND-108) instead of only giving up
          // client-side. interrupt() cancels the running query on this connection; queries
          // are serialized per connection so no other statement is affected.
          try {
            sqliteDb.interrupt();
          } catch {
            /* ignore — connection may already be closing */
          }
          finish(new Error(`Query timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        if (timer.unref) timer.unref();
      }

      // Stream rows one at a time, retaining only up to maxRows so a huge result set never
      // fully materializes in the Node heap (FIND-109). The observed count and truncation
      // flag are tracked independently of what is retained.
      //
      // A failing step completes each() with null and reports its error through the row
      // callback, and the two arrive in no fixed order. The rows and the completion share
      // one async handle, the error comes before finalize on the statement's queue, so the
      // result settles once both have called back. A failed prepare drops the queued calls
      // without their callbacks, so it settles there.
      let failure: Error | null = null;
      let pending = 2;
      const done = (): void => {
        if (--pending === 0) finish(failure);
      };
      const statement = sqliteDb.prepare(query, (err: Error | null) => {
        if (err) finish(err);
      });
      statement.each(
        params,
        (err: Error | null, row: Record<string, unknown>) => {
          if (err) {
            failure ??= err;
            return;
          }
          observed++;
          if (kept.length < cap) kept.push(row);
          else truncated = true;
        },
        done
      );
      statement.finalize(done);
    });
  }

  // Required by the base contract but not on any live path: executeQuery streams
  // through buildStreamedResult, so this adapter never calls
  // normalizeQueryResult, the only caller of the two extractors below. They are
  // kept so the class satisfies DatabaseAdapter and so a future buffered path
  // has them, which is also why they carry no tests.
  protected extractRawRows(result: unknown): unknown[] {
    const sqliteResult = result as { rows: unknown[] };
    return Array.isArray(sqliteResult.rows) ? sqliteResult.rows : [];
  }

  protected extractFieldNames(result: unknown): string[] {
    const sqliteResult = result as { rows: Record<string, unknown>[] };
    if (!Array.isArray(sqliteResult.rows) || sqliteResult.rows.length === 0) {
      return [];
    }
    return Object.keys(sqliteResult.rows[0] || {});
  }

  // ============================================================================
  // Transaction Management
  // ============================================================================

  /**
   *
   */
  async beginTransaction(connection: DatabaseConnection): Promise<void> {
    return onNextTurn<void>((resolve, reject) => {
      const sqliteDb = connection as SQLiteDatabase;
      sqliteDb.run('BEGIN TRANSACTION', (err) => {
        if (err) {
          reject(this.createError('Failed to begin SQLite transaction', err));
        } else {
          resolve();
        }
      });
    });
  }

  /**
   *
   */
  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    return onNextTurn<void>((resolve, reject) => {
      const sqliteDb = connection as SQLiteDatabase;
      sqliteDb.run('COMMIT', (err) => {
        if (err) {
          reject(this.createError('Failed to commit SQLite transaction', err));
        } else {
          resolve();
        }
      });
    });
  }

  /**
   *
   */
  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    return onNextTurn<void>((resolve, reject) => {
      const sqliteDb = connection as SQLiteDatabase;
      sqliteDb.run('ROLLBACK', (err) => {
        if (err) {
          reject(this.createError('Failed to rollback SQLite transaction', err));
        } else {
          resolve();
        }
      });
    });
  }

  /** SQLite has no roles: the file is opened read-only for a select_only database, read-write otherwise. */
  override async probePrivileges(_connection: DatabaseConnection): Promise<PrivilegeReport> {
    return sqlitePrivileges(!!this.config.select_only);
  }

  // ============================================================================
  // SQLite-specific Methods
  // ============================================================================
}
