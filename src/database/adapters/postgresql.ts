/**
 * PostgreSQL Database Adapter
 */

import * as tls from 'node:tls';
import * as pg from 'pg';
import type { Client as PgClient, PoolClient } from 'pg';
import { DatabaseAdapter, type ManagedQuery } from './base.js';
import { usesAzureCliAuth } from '../../utils/config.js';
import { azureCliCredential, type EntraCredential } from '../azure-credential.js';
import {
  POSTGRES_PRIVILEGE_QUERY,
  postgresPrivileges,
  type PrivilegeReport,
} from '../privileges.js';
import type { DatabaseConnection, QueryResult } from '../../types/index.js';

// ============================================================================
// PostgreSQL Adapter Implementation
// ============================================================================

/** The resource Azure Database for PostgreSQL accepts Entra access tokens for. */
export const AZURE_POSTGRES_SCOPE = 'https://ossrdbms-aad.database.windows.net/.default';

/**
 * Whether a connect failure came from acquiring the token rather than from the
 * connection itself; see the same check in the SQL Server adapter.
 */
function isCredentialFailure(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'CredentialUnavailableError' || name === 'AuthenticationError';
}

/**
 *
 */
export class PostgreSQLAdapter extends DatabaseAdapter {
  private readonly failed = new WeakSet<PgClient>();
  private _pool?: pg.Pool;
  private credential?: Promise<EntraCredential>;

  /** The Azure CLI credential, built once per adapter. */
  private entraCredential(): Promise<EntraCredential> {
    this.credential ??= azureCliCredential(this.config);
    return this.credential;
  }

  /**
   * A fresh Entra access token, the password for one new connection. Tokens live
   * 5 to 60 minutes, so the pool asks again for every connection it opens rather
   * than holding one string that would expire under it.
   */
  private async entraToken(): Promise<string> {
    const credential = await this.entraCredential();
    const token = await credential.getToken(AZURE_POSTGRES_SCOPE);
    if (!token?.token) {
      const error = new Error('The Azure CLI returned no access token');
      error.name = 'CredentialUnavailableError';
      throw error;
    }
    return token.token;
  }

  // ============================================================================
  // Connection Management
  // ============================================================================

  /** Azure CLI authentication always requires verified TLS. */
  override requiresTls(): boolean {
    return (
      usesAzureCliAuth(this.config) || this.parseConfigValue(this.config.ssl, 'boolean', false)
    );
  }

  private getPool(managed = false): pg.Pool {
    if (!this._pool) {
      const host = this.config.host as string;
      const database = this.config.database as string;
      const username = this.config.username as string;
      const password = this.config.password as string;
      const azureCli = usesAzureCliAuth(this.config);

      // Same resolution as every other adapter: query_timeout, else the
      // connection timeout, else 30s. This used to read query_timeout directly
      // and ignore both a numeric string and the timeout fallback, so the same
      // configuration could mean one thing here and another on MySQL.
      const statementTimeout = this.getStatementTimeoutMs();

      const poolConfig: pg.PoolConfig = {
        host,
        port: this.parseConfigValue(this.config.port, 'number', 5432),
        database,
        user: username,
        // An async password is called by pg for every new connection.
        password: azureCli ? () => this.entraToken() : password,
        max: 10,
        connectionTimeoutMillis: this.connectionTimeout,
        // Server-side cancellation: PostgreSQL aborts a query that runs longer than
        // this, so a runaway query cannot tie up the connection indefinitely.
        statement_timeout: statementTimeout,
        query_timeout: managed ? 0 : statementTimeout,
      };

      if (azureCli) {
        // A bearer token on an unverified connection goes to whoever answers, and is
        // replayable against every database the identity can reach: TLS with
        // certificate verification, whatever ssl and ssl_verify say.
        poolConfig.ssl = this.verifiedTls();
      } else if (this.config.ssl !== undefined) {
        // Mirror the same SSL branches as the old connect() to avoid behavior change
        if (this.requiresTls()) {
          const sslVerify = this.verifyServerCertificate();
          poolConfig.ssl = sslVerify ? this.verifiedTls() : { rejectUnauthorized: false };
        } else {
          poolConfig.ssl = false; // explicitly disable
        }
      }

      this._pool = new pg.Pool(poolConfig);
      // pg-pool removes its idle error listener at checkout. Subscribe once per
      // physical client, before handoff, and keep it through release and drain.
      this._pool.on('connect', (client) => {
        client.on('error', () => this.failed.add(client));
      });
      // Idle errors are also forwarded by the pool after it removes the client.
      this._pool.on('error', (_error, client) => {
        if (client) this.failed.add(client);
      });
    }
    return this._pool;
  }

  /**
   * TLS with certificate verification. Through an SSH tunnel the connection goes to
   * 127.0.0.1, so the certificate is checked against the database's own hostname
   * (tls_servername), which is also sent as SNI.
   */
  private verifiedTls(): pg.PoolConfig['ssl'] {
    const name = this.config.tls_servername;
    if (!name) return { rejectUnauthorized: true };
    return {
      rejectUnauthorized: true,
      servername: name,
      checkServerIdentity: (_host, cert) => tls.checkServerIdentity(name, cert),
    };
  }

  /**
   *
   */
  async connect(options?: {
    managed?: boolean;
    existingOnly?: boolean;
  }): Promise<DatabaseConnection> {
    const azureCli = usesAzureCliAuth(this.config);
    this.validateConfig(
      azureCli ? ['host', 'database', 'username'] : ['host', 'database', 'username', 'password']
    );
    try {
      const client: PoolClient = await this.getPool(options?.managed).connect();
      if (this.config.read_only_session) {
        try {
          // Database-enforced: any write in this session fails with
          // "cannot execute ... in a read-only transaction".
          await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
        } catch (error) {
          client.release(true);
          throw error;
        }
      }
      return client as DatabaseConnection;
    } catch (error) {
      throw this.createError(
        azureCli && isCredentialFailure(error)
          ? 'Failed to connect to PostgreSQL using Azure CLI authentication. ' +
              'Check that the Azure CLI is installed and that `az login` has been run'
          : 'Failed to acquire PostgreSQL connection from pool',
        error as Error
      );
    }
  }

  /**
   *
   */
  async disconnect(connection: DatabaseConnection): Promise<void> {
    try {
      const poolClient = connection as PoolClient;
      poolClient.release(this.failed.has(poolClient));
    } catch (error) {
      throw this.createError('Failed to release PostgreSQL connection to pool', error as Error);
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
      const pgClient = connection as PgClient & {
        connection?: { stream?: { destroyed?: boolean } };
      };
      if (this.failed.has(pgClient) || !pgClient?.connection?.stream) return false;
      return pgClient.connection.stream.destroyed !== true;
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
      const pgClient = connection as PgClient;
      if (managed) {
        // A pg callback forces row accumulation, including the callback added by
        // pg's client timeout. The managed service owns that timer, statement_timeout
        // remains active on the database.
        return await new Promise<QueryResult>((resolve, reject) => {
          const kept: Record<string, unknown>[] = [];
          let count = 0;
          const stream = new pg.Query(query, params);
          stream.on('row', (row) => {
            if (count++ < managed.limit) kept.push(row);
          });
          stream.on('error', reject);
          // Without rows, the command tag says how many a write changed. DDL has no count.
          stream.on('end', (result?: { rowCount: number | null }) =>
            resolve(
              this.buildStreamedResult(
                kept,
                count || (result?.rowCount ?? 0),
                count > kept.length,
                startTime
              )
            )
          );
          pgClient.query(stream);
        });
      }
      const result = await pgClient.query(query, params);

      return this.normalizeQueryResult(result, startTime);
    } catch (error) {
      throw this.createError('Failed to execute PostgreSQL query', error as Error);
    }
  }

  protected extractRawRows(result: unknown): unknown[] {
    const pgResult = result as pg.QueryResult;
    return Array.isArray(pgResult.rows) ? pgResult.rows : [];
  }

  protected extractFieldNames(result: unknown): string[] {
    const pgResult = result as pg.QueryResult;
    return pgResult.fields?.map((field: pg.FieldDef) => field.name) || [];
  }

  // ============================================================================
  // Transaction Management
  // ============================================================================

  /**
   *
   */
  async beginTransaction(connection: DatabaseConnection): Promise<void> {
    try {
      const pgClient = connection as PgClient;
      await pgClient.query('BEGIN');
    } catch (error) {
      throw this.createError('Failed to begin PostgreSQL transaction', error as Error);
    }
  }

  /**
   *
   */
  async commitTransaction(connection: DatabaseConnection): Promise<void> {
    try {
      const pgClient = connection as PgClient;
      await pgClient.query('COMMIT');
    } catch (error) {
      throw this.createError('Failed to commit PostgreSQL transaction', error as Error);
    }
  }

  /**
   *
   */
  async rollbackTransaction(connection: DatabaseConnection): Promise<void> {
    try {
      const pgClient = connection as PgClient;
      await pgClient.query('ROLLBACK');
    } catch (error) {
      throw this.createError('Failed to rollback PostgreSQL transaction', error as Error);
    }
  }

  /** What this connection's role may do, from one read-only query. */
  override async probePrivileges(connection: DatabaseConnection): Promise<PrivilegeReport> {
    return postgresPrivileges(await this.executeQuery(connection, POSTGRES_PRIVILEGE_QUERY));
  }

  // ============================================================================
  // PostgreSQL-specific Methods
  // ============================================================================
}
