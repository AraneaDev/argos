/**
 * SQL Server (MSSQL) Database Adapter
 */

import * as sqlNs from 'mssql';
import type { ConnectionPool as MSSQLConnectionPool, IResult, config as MSSQLConfig } from 'mssql';
// mssql is a CommonJS module whose value exports (ConnectionPool, Request, TYPES, …) are
// reachable only via `.default` under real Node ESM — `import * as sql; sql.ConnectionPool`
// is `undefined` at runtime and connect crashes. Resolve the concrete module object (works
// for the real package via `.default` and for the jest mock, which has no `.default`).
const sql = ((sqlNs as unknown as { default?: typeof sqlNs }).default ?? sqlNs) as typeof sqlNs;
import { DatabaseAdapter, type ManagedQuery } from './base.js';
import { azureCliCredential } from '../azure-credential.js';
import { MSSQL_PRIVILEGE_QUERY, mssqlPrivileges, type PrivilegeReport } from '../privileges.js';
import type { DatabaseConnection, QueryResult } from '../../types/index.js';

// ============================================================================
// SQL Server Adapter Implementation
// ============================================================================

/**
 *
 */
/**
 * Whether a connect failure came from acquiring the token rather than from the
 * connection itself. `@azure/identity` raises these two; everything else --- a
 * firewall, a private-endpoint-only server, a wrong database name --- arrives
 * as a driver ConnectionError, and pointing the user at `az login` for one of
 * those sends them somewhere the problem is not.
 */
function isCredentialFailure(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'CredentialUnavailableError' || name === 'AuthenticationError';
}

/**
 *
 */
export class MSSQLAdapter extends DatabaseAdapter {
  private readonly failed = new WeakSet<MSSQLConnectionPool>();
  // ============================================================================
  // Connection Management
  // ============================================================================

  /**
   *
   */
  override requiresTls(): boolean {
    return (
      this.config.authentication === 'azure-cli' ||
      this.parseConfigValue(this.config.encrypt, 'boolean', true)
    );
  }

  /** Open the pool with the effective encryption settings. */
  async connect(): Promise<DatabaseConnection> {
    const azureCli = this.config.authentication === 'azure-cli';

    this.validateConfig(
      azureCli ? ['host', 'database'] : ['host', 'database', 'username', 'password']
    );

    const connectionConfig: MSSQLConfig = {
      server: this.config.host as string,
      port: this.parseConfigValue(this.config.port, 'number', 1433),
      database: this.config.database as string,
      connectionTimeout: this.connectionTimeout,
      requestTimeout: this.connectionTimeout,
      options: {
        // A bearer token on an unencrypted wire is worse than a password: it is
        // replayable against every database the signed-in identity can reach.
        // Azure SQL requires TLS anyway, so encrypt=false is refused, not honoured.
        encrypt: this.requiresTls(),
        // encrypt=true alone is not protection. An attacker who presents a
        // forged certificate still terminates the TLS and captures the bearer
        // token, so ssl_verify=false cannot reach the token-auth path either.
        trustServerCertificate: azureCli ? false : !this.verifyServerCertificate(),
        enableArithAbort: true,
      },
      pool: {
        max: 10,
        min: 0,
        idleTimeoutMillis: 30000,
      },
    };

    if (azureCli) {
      connectionConfig.authentication = {
        type: 'token-credential',
        options: {
          credential: await azureCliCredential(this.config),
        },
      };
    } else {
      connectionConfig.user = this.config.username as string;
      connectionConfig.password = this.config.password as string;
    }

    try {
      const pool = new sql.ConnectionPool(connectionConfig);
      pool.on('error', () => this.failed.add(pool));
      await pool.connect();
      return pool as DatabaseConnection;
    } catch (error) {
      throw this.createError(
        azureCli && isCredentialFailure(error)
          ? 'Failed to connect to SQL Server database using Azure CLI authentication. ' +
              'Check that the Azure CLI is installed and that `az login` has been run'
          : 'Failed to connect to SQL Server database',
        error as Error
      );
    }
  }

  /**
   *
   */
  async disconnect(connection: DatabaseConnection): Promise<void> {
    try {
      const mssqlPool = connection as MSSQLConnectionPool;
      await mssqlPool.close();
    } catch (error) {
      throw this.createError('Failed to disconnect from SQL Server database', error as Error);
    }
  }

  /**
   *
   */
  isConnected(connection: DatabaseConnection): boolean {
    try {
      const mssqlPool = connection as MSSQLConnectionPool;
      return !!(mssqlPool && mssqlPool.connected && !this.failed.has(mssqlPool));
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

    try {
      const mssqlPool = connection as MSSQLConnectionPool;
      const request = mssqlPool.request();

      // Add parameters if provided
      params.forEach((param, index) => {
        request.input(`param${index}`, param);
      });

      // Replace ? placeholders with named parameters for SQL Server, skipping any
      // '?' that appears inside a string literal so parameter order stays aligned.
      const processedQuery = this.replacePlaceholders(query);

      if (managed) {
        return await new Promise<QueryResult>((resolve, reject) => {
          const kept: Record<string, unknown>[] = [];
          let count = 0;
          request.stream = true;
          const cancel = () => {
            try {
              request.cancel();
            } catch {
              /* Already closing. */
            }
          };
          managed.signal.addEventListener('abort', cancel, { once: true });
          request.on('row', (row) => {
            if (count++ < managed.limit) kept.push(row);
          });
          // Streaming diagnostics can precede release of the active request.
          // Only the completion callback makes rollback safe on this transaction.
          let failure: Error | undefined;
          request.on('error', (error: Error) => {
            failure ??= error;
          });
          request.query(processedQuery, (error, result) => {
            managed.signal.removeEventListener('abort', cancel);
            if (failure || error) reject(failure ?? error);
            else {
              // A trigger reports its own counts first, the statement itself comes last.
              const changed = result?.rowsAffected?.at(-1) ?? 0;
              resolve(
                this.buildStreamedResult(kept, count || changed, count > kept.length, startTime)
              );
            }
          });
        });
      }
      const result = await request.query(processedQuery);
      return this.normalizeQueryResult(result, startTime);
    } catch (error) {
      throw this.createError('Failed to execute SQL Server query', error as Error);
    }
  }

  /**
   * Convert positional '?' placeholders to `@paramN`, ignoring '?' inside string
   * literals and comments so a literal question mark does not shift parameter
   * order. Parameters are bound positionally as `@param0`..`@paramN-1`, so a slot
   * consumed by a question mark that was never a placeholder leaves the real
   * one referring to a variable that was never declared.
   */
  private replacePlaceholders(query: string): string {
    let out = '';
    let paramIndex = 0;
    let inSingle = false;
    let inDouble = false;
    let inBracket = false;
    let inLineComment = false;
    // T-SQL block comments nest, so this is a depth rather than a flag.
    let blockCommentDepth = 0;

    for (let i = 0; i < query.length; i++) {
      const ch = query[i];
      const next = query[i + 1];

      // Inside a -- line comment: it ends at the newline, which is kept.
      if (inLineComment) {
        out += ch;
        if (ch === '\n' || ch === '\r') {
          inLineComment = false;
        }
        continue;
      }
      // Inside a /* block comment */, which may contain further nested ones.
      if (blockCommentDepth > 0) {
        if (ch === '/' && next === '*') {
          out += ch + next;
          i++;
          blockCommentDepth++;
        } else if (ch === '*' && next === '/') {
          out += ch + next;
          i++;
          blockCommentDepth--;
        } else {
          out += ch;
        }
        continue;
      }
      // Inside a single-quoted string literal: '' is an escaped quote (stays in string).
      if (inSingle) {
        out += ch;
        if (ch === "'") {
          if (next === "'") {
            out += next;
            i++;
          } else {
            inSingle = false;
          }
        }
        continue;
      }
      // Inside a double-quoted identifier: "" is an escaped quote.
      if (inDouble) {
        out += ch;
        if (ch === '"') {
          if (next === '"') {
            out += next;
            i++;
          } else {
            inDouble = false;
          }
        }
        continue;
      }
      // Inside a [bracketed identifier]: ]] is an escaped bracket.
      if (inBracket) {
        out += ch;
        if (ch === ']') {
          if (next === ']') {
            out += next;
            i++;
          } else {
            inBracket = false;
          }
        }
        continue;
      }

      // Not inside any quoted/bracketed/comment context. Comment openers are
      // tested before the quote openers so a '?' after them is never bound, and
      // after them so a '--' inside a string is still just text.
      if (ch === '-' && next === '-') {
        inLineComment = true;
        out += ch + next;
        i++;
      } else if (ch === '/' && next === '*') {
        blockCommentDepth = 1;
        out += ch + next;
        i++;
      } else if (ch === "'") {
        inSingle = true;
        out += ch;
      } else if (ch === '"') {
        inDouble = true;
        out += ch;
      } else if (ch === '[') {
        inBracket = true;
        out += ch;
      } else if (ch === '?') {
        out += `@param${paramIndex++}`;
      } else {
        out += ch;
      }
    }

    return out;
  }

  protected extractRawRows(result: unknown): unknown[] {
    const mssqlResult = result as IResult<unknown>;
    return Array.isArray(mssqlResult.recordset) ? mssqlResult.recordset : [];
  }

  protected extractFieldNames(result: unknown): string[] {
    const mssqlResult = result as IResult<Record<string, unknown>>;
    if (!Array.isArray(mssqlResult.recordset) || mssqlResult.recordset.length === 0) {
      return [];
    }
    return Object.keys(mssqlResult.recordset[0] || {});
  }

  // ============================================================================
  // Transaction Management
  // ============================================================================

  /**
   *
   */
  override async transaction(connection: DatabaseConnection) {
    const tx = (connection as MSSQLConnectionPool).transaction();
    await tx.begin();
    return {
      connection: tx as unknown as DatabaseConnection,
      commit: async () => {
        await tx.commit();
      },
      rollback: async () => {
        await tx.rollback();
      },
    };
  }
  /** Start a legacy batch. */
  async beginTransaction(connection: DatabaseConnection): Promise<void> {
    try {
      const mssqlPool = connection as MSSQLConnectionPool;
      const request = mssqlPool.request();
      await request.query('BEGIN TRANSACTION');
    } catch (error) {
      throw this.createError('Failed to begin SQL Server transaction', error as Error);
    }
  }

  /**
   *
   */
  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    try {
      const mssqlPool = connection as MSSQLConnectionPool;
      const request = mssqlPool.request();
      await request.query('COMMIT TRANSACTION');
    } catch (error) {
      throw this.createError('Failed to commit SQL Server transaction', error as Error);
    }
  }

  /**
   *
   */
  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    try {
      const mssqlPool = connection as MSSQLConnectionPool;
      const request = mssqlPool.request();
      await request.query('ROLLBACK TRANSACTION');
    } catch (error) {
      throw this.createError('Failed to rollback SQL Server transaction', error as Error);
    }
  }

  /** What this connection's role may do, from one read-only query. */
  override async probePrivileges(connection: DatabaseConnection): Promise<PrivilegeReport> {
    return mssqlPrivileges(await this.executeQuery(connection, MSSQL_PRIVILEGE_QUERY));
  }

  // ============================================================================
  // SQL Server-specific Methods
  // ============================================================================
}
