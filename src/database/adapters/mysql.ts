/**
 * MySQL Database Adapter
 */

import { createConnection, isIP } from 'node:net';
import * as mysql from 'mysql2/promise';
import type {
  Connection as MySQLConnection,
  Pool as MySQLPool,
  PoolConnection as MySQLPoolConnection,
} from 'mysql2/promise';
import { DatabaseAdapter, type ManagedQuery } from './base.js';
import { MYSQL_PRIVILEGE_QUERY, mysqlPrivileges, type PrivilegeReport } from '../privileges.js';
import type { DatabaseConnection, QueryResult } from '../../types/index.js';

// ============================================================================
// MySQL Adapter Implementation
// ============================================================================

/**
 * Minimal shape of the underlying (non-promise) mysql2 core connection used for row
 * streaming — exposed as `.connection` on a promise pool connection.
 */
interface MySQLStreamingConnection {
  execute: MySQLStreamingConnection['query'];
  query: (sql: string, values?: unknown[]) => { stream: (opts?: unknown) => NodeJS.ReadableStream };
}

/**
 *
 */
export class MySQLAdapter extends DatabaseAdapter {
  private _pool?: MySQLPool;

  // ============================================================================
  // Connection Management
  // ============================================================================

  private azureHost(): string | undefined {
    // SSH replaces the socket address. Keep the original host's TLS policy and login.
    return [this.config.host, this.config.tls_servername].find(
      (host) => host && /\.(?:mariadb|mysql)\.database\.azure\.com/i.test(host)
    );
  }

  /** Azure MySQL and MariaDB require TLS even with password authentication. */
  override requiresTls(): boolean {
    return Boolean(this.azureHost()) || this.parseConfigValue(this.config.ssl, 'boolean', false);
  }

  private getPool(): MySQLPool {
    if (!this._pool) {
      const host = this.config.host as string;
      const database = this.config.database as string;
      const username = this.config.username as string;
      const password = this.config.password as string;

      const port = this.parseConfigValue(this.config.port, 'number', 3306);
      const poolConfig: mysql.PoolOptions = {
        host,
        port,
        database,
        user: username,
        password,
        waitForConnections: true,
        connectionLimit: 10,
        connectTimeout: this.connectionTimeout,
      };

      if (this.requiresTls()) {
        const verify = this.verifyServerCertificate();
        const identity = this.config.tls_servername ?? host;
        // mysql2 omits servername for IP literals. With its preconnected
        // socket Node can then verify against localhost instead of the IP.
        if (verify && (!identity || isIP(identity)))
          throw Error('Use a DNS name for verified MySQL TLS');
        poolConfig.ssl = verify
          ? { rejectUnauthorized: true, verifyIdentity: true }
          : { rejectUnauthorized: false };
        if (identity !== host) {
          // mysql2 derives both SNI and the verified name from host. Only
          // the transport connects to the SSH tunnel's local address.
          poolConfig.host = identity;
          poolConfig.stream = () =>
            createConnection({ host, port, noDelay: true, keepAlive: true });
        }
      }
      const azureHost = this.azureHost();
      if (azureHost && !username.includes('@')) {
        const serverName = azureHost.split('.')[0];
        poolConfig.user = `${username}@${serverName}`;
      }

      this._pool = mysql.createPool(poolConfig);
    }
    return this._pool;
  }

  /**
   *
   */
  async connect(): Promise<DatabaseConnection> {
    this.validateConfig(['host', 'database', 'username', 'password']);
    try {
      const conn: MySQLPoolConnection = await this.getPool().getConnection();
      await this.applyStatementTimeout(conn);
      if (this.config.read_only_session) {
        try {
          // Database-enforced: writes to tables fail with ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION.
          await conn.query('SET SESSION TRANSACTION READ ONLY');
        } catch (error) {
          conn.release();
          throw error;
        }
      }
      return conn as DatabaseConnection;
    } catch (error) {
      throw this.createError('Failed to acquire MySQL connection from pool', error as Error);
    }
  }

  /**
   * Enforce a server-side statement timeout so a runaway query is cancelled by the DB
   * itself, not just by the client-side race (FIND-108). MySQL 5.7.8+ uses
   * `max_execution_time` (ms, SELECT statements); MariaDB uses `max_statement_time` (s).
   * Best-effort: a server supporting neither falls back to the client-side timeout.
   * @param conn - a freshly acquired pool connection
   */
  private async applyStatementTimeout(conn: MySQLPoolConnection): Promise<void> {
    const timeoutMs = this.getStatementTimeoutMs();
    if (timeoutMs <= 0) return;
    const runner = conn as unknown as {
      query: (sql: string, values?: unknown[]) => Promise<unknown>;
    };
    try {
      await runner.query('SET SESSION max_execution_time = ?', [timeoutMs]);
    } catch {
      try {
        await runner.query('SET SESSION max_statement_time = ?', [Math.ceil(timeoutMs / 1000)]);
      } catch {
        /* server supports neither — rely on the client-side timeout in ConnectionManager */
      }
    }
  }

  /**
   *
   */
  async disconnect(connection: DatabaseConnection): Promise<void> {
    try {
      const poolConn = connection as MySQLPoolConnection;
      poolConn.release();
    } catch (error) {
      throw this.createError('Failed to release MySQL connection to pool', error as Error);
    }
  }

  /**
   *
   */
  override async destroyPool(): Promise<void> {
    if (this._pool) {
      await this._pool.end();
      this._pool = undefined;
    }
  }

  /**
   *
   */
  isConnected(connection: DatabaseConnection): boolean {
    try {
      if (!connection) {
        return false;
      }
      const mysqlConn = connection as MySQLConnection;
      // Audit H4: `typeof execute === 'function'` is true even after the underlying
      // socket is closed (a mysql2 PoolConnection keeps its methods). Inspect the
      // core connection's socket state instead, so dead connections are detected
      // and ConnectionManager.getConnection recreates them transparently.
      const core = (
        mysqlConn as unknown as {
          connection?: { stream?: { destroyed?: boolean } };
        }
      ).connection;
      if (core?.stream) {
        // If the stream is explicitly destroyed, the connection is dead.
        if (core.stream.destroyed === true) return false;
      }
      return typeof mysqlConn.execute === 'function';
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
    const mysqlConn = connection as MySQLConnection;

    // Stream rows and retain only up to maxRows so a huge result set never fully
    // materializes in the Node heap (FIND-109). Uses the underlying (non-promise) core
    // connection, which exposes the row stream. Falls back to the buffered `execute`
    // path when streaming is unavailable (e.g. a mocked connection in unit tests).
    const core = (mysqlConn as unknown as { connection?: MySQLStreamingConnection }).connection;

    if (!core || typeof core.query !== 'function') {
      if (managed) throw Error('Streaming required');
      try {
        const [rows, fields] = await mysqlConn.execute(
          query,
          (params ?? []) as (string | number | boolean | null)[]
        );
        return this.normalizeQueryResult({ rows, fields }, startTime);
      } catch (error) {
        throw this.createError('Failed to execute MySQL query', error as Error);
      }
    }

    return new Promise<QueryResult>((resolve, reject) => {
      const kept: Record<string, unknown>[] = [];
      let observed = 0;
      let truncated = false;
      let changed = 0;
      let settled = false;

      const finish = (err?: Error): void => {
        if (settled) return;
        settled = true;
        if (err) {
          reject(this.createError('Failed to execute MySQL query', err));
          return;
        }
        resolve(this.buildStreamedResult(kept, observed || changed, truncated, startTime));
      };

      let stream: NodeJS.ReadableStream;
      try {
        stream =
          managed && params.length
            ? core.execute(query, params).stream()
            : core.query(query, params).stream();
      } catch (err) {
        finish(err as Error);
        return;
      }

      stream.on('data', (row: Record<string, unknown>) => {
        if (managed && row.constructor?.name === 'ResultSetHeader') {
          changed = Number(row.affectedRows) || 0;
          return;
        }
        observed++;
        if (kept.length < cap) kept.push(row);
        else truncated = true;
      });
      stream.on('error', (err: Error) => finish(err));
      stream.on('end', () => finish());
    });
  }

  protected extractRawRows(result: unknown): unknown[] {
    const mysqlResult = result as { rows: unknown[]; fields: unknown[] };
    return Array.isArray(mysqlResult.rows) ? mysqlResult.rows : [];
  }

  protected extractFieldNames(result: unknown): string[] {
    const mysqlResult = result as { rows: unknown[]; fields: mysql.FieldPacket[] };
    return mysqlResult.fields?.map((field: mysql.FieldPacket) => field.name) || [];
  }

  // ============================================================================
  // Transaction Management
  // ============================================================================

  /**
   *
   */
  async beginTransaction(connection: DatabaseConnection): Promise<void> {
    try {
      const mysqlConn = connection as MySQLConnection;
      await mysqlConn.beginTransaction();
    } catch (error) {
      throw this.createError('Failed to begin MySQL transaction', error as Error);
    }
  }

  /**
   *
   */
  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    try {
      const mysqlConn = connection as MySQLConnection;
      await mysqlConn.commit();
    } catch (error) {
      throw this.createError('Failed to commit MySQL transaction', error as Error);
    }
  }

  /**
   *
   */
  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    try {
      const mysqlConn = connection as MySQLConnection;
      await mysqlConn.rollback();
    } catch (error) {
      throw this.createError('Failed to rollback MySQL transaction', error as Error);
    }
  }

  /** What this connection's role may do, from one read-only query. */
  override async probePrivileges(connection: DatabaseConnection): Promise<PrivilegeReport> {
    return mysqlPrivileges(await this.executeQuery(connection, MYSQL_PRIVILEGE_QUERY));
  }
}
