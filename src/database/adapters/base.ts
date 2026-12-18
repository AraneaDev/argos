/**
 * Abstract base class for database adapters
 */

import type {
  DatabaseConnection,
  DatabaseConfig,
  QueryResult,
  DatabaseTypeString,
} from '../../types/index.js';
import type { PrivilegeReport } from '../privileges.js';

// ============================================================================
// Abstract Database Adapter
// ============================================================================

/**
 *
 */
export interface ManagedQuery {
  limit: number;
  signal: AbortSignal;
}
/** Common adapter contract. */
export abstract class DatabaseAdapter {
  protected config: DatabaseConfig;
  protected connectionTimeout: number;

  /** Whether opening this adapter requires TLS, after tunnel host substitution. */
  requiresTls(): boolean {
    return false;
  }

  constructor(config: DatabaseConfig) {
    this.config = config;
    this.connectionTimeout =
      typeof config.timeout === 'number'
        ? config.timeout
        : typeof config.timeout === 'string'
          ? parseInt(config.timeout, 10) || 30000
          : 30000;
  }

  // ============================================================================
  // Abstract Methods (must be implemented by subclasses)
  // ============================================================================

  /**
   * Create a connection to the database
   */
  abstract connect(_options?: {
    existingOnly: boolean;
    managed?: boolean;
  }): Promise<DatabaseConnection>;

  /**
   * Execute a query against the database
   */
  abstract executeQuery(
    _connection: DatabaseConnection,
    _query: string,
    _params?: unknown[],
    _managed?: ManagedQuery
  ): Promise<QueryResult>;

  /**
   * Disconnect from the database
   */
  abstract disconnect(_connection: DatabaseConnection): Promise<void>;

  /** Close the pool behind the connection. Only pooled drivers have one. */
  destroyPool?(): Promise<void>;

  /**
   * Test if the connection is still alive
   */
  abstract isConnected(_connection: DatabaseConnection): boolean;

  /**
   * Begin a transaction
   */
  abstract beginTransaction(_connection: DatabaseConnection): Promise<void>;

  /** Bind the complete managed batch to one physical connection. */
  async transaction(connection: DatabaseConnection) {
    await this.beginTransaction(connection);
    return {
      connection,
      commit: () => this.commitTransaction(connection),
      rollback: () => this.rollbackTransaction(connection),
    };
  }

  /**
   * Commit a transaction
   */
  abstract commitTransaction(_connection: DatabaseConnection): Promise<void>;

  /**
   * Rollback a transaction
   */
  abstract rollbackTransaction(_connection: DatabaseConnection): Promise<void>;

  /**
   * Ask the database what this connection's role may do, with read-only queries.
   * Engines without a probe say so by throwing; the caller treats that as unknown.
   */
  public async probePrivileges(_connection: DatabaseConnection): Promise<PrivilegeReport> {
    throw new Error(`no privilege probe for ${this.config.type}`);
  }

  // ============================================================================
  // Common Implementation Methods
  // ============================================================================

  /**
   * Get the database type
   */
  public getType(): DatabaseTypeString {
    return this.config.type;
  }

  /**
   * Validate that required configuration fields are present
   */
  protected validateConfig(requiredFields: string[]): void {
    const missing: string[] = [];

    for (const field of requiredFields) {
      const value = this.config[field as keyof DatabaseConfig];
      if (value === undefined || value === null || value === '') {
        missing.push(field);
      }
    }

    if (missing.length > 0) {
      throw new Error(`Missing required configuration fields: ${missing.join(', ')}`);
    }
  }

  /**
   * Parse string values to appropriate types
   */
  protected parseConfigValue<T>(
    // undefined and null are accepted explicitly because the first branch below
    // returns the default for them. Without it, T widens to include undefined
    // whenever an optional config field is passed, so a caller who wants a
    // plain number back has to cast around a function that already guarantees
    // one.
    value: string | number | boolean | T | undefined | null,
    type: 'string' | 'number' | 'boolean',
    defaultValue: T
  ): T {
    if (value === undefined || value === null) {
      return defaultValue;
    }

    switch (type) {
      case 'string':
        return String(value) as T;
      case 'number': {
        if (typeof value === 'number') return value as T;
        const parsed = parseInt(String(value), 10);
        return (isNaN(parsed) ? defaultValue : parsed) as T;
      }
      case 'boolean':
        if (typeof value === 'boolean') return value as T;
        return (String(value).toLowerCase() === 'true') as T;
      default:
        return value as T;
    }
  }

  /**
   * Create a standardized error with context
   */
  protected createError(message: string, originalError?: Error): Error {
    const errorMessage = `${this.getType()} adapter error: ${message}`;

    if (originalError) {
      const error = new Error(`${errorMessage} - ${originalError.message}`, {
        cause: originalError,
      });
      error.stack = originalError.stack;
      return error;
    }

    return new Error(errorMessage);
  }

  /**
   * Truncate rows if they exceed the limit
   */
  protected truncateResults(
    rows: unknown[],
    maxRows: number
  ): { rows: unknown[]; truncated: boolean } {
    if (rows.length <= maxRows) {
      return { rows, truncated: false };
    }

    return {
      rows: rows.slice(0, maxRows),
      truncated: true,
    };
  }

  /**
   * Extract field names from query results (implementation varies by adapter)
   */
  protected abstract extractFieldNames(_result: unknown): string[];

  /**
   * Whether the server's TLS certificate must be verified.
   *
   * Fails secure. Verification is switched off only when the configuration says
   * so in a form this recognises; an unrecognised value leaves it on. The plain
   * boolean coercion used elsewhere treats every string but 'true' as false,
   * which would turn a typo, or a 'yes' that never went through the config-file
   * parser, into a silently disabled certificate check.
   */
  protected verifyServerCertificate(): boolean {
    // One expression covers every input, because stringifying lands each on the
    // right side of the list: false -> 'false' (off), true -> 'true' (on), and
    // an absent, null or misspelled value stringifies to something the list does
    // not contain, so it stays on.
    return !['false', '0', 'no', 'off'].includes(
      String(this.config.ssl_verify).trim().toLowerCase()
    );
  }

  /**
   * Resolve the effective maximum row count from configuration (default 1000).
   */
  protected getMaxRows(): number {
    const configured = this.config.max_rows;
    return typeof configured === 'number' && configured > 0 ? configured : 1000;
  }

  /**
   * Resolve the per-statement timeout in ms from configuration (default 30000, 0 disables).
   */
  protected getStatementTimeoutMs(): number {
    const raw = this.config.query_timeout ?? this.config.timeout;
    const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? ''), 10);
    return Number.isFinite(n) && n >= 0 ? n : 30000;
  }

  /**
   * Build a normalized QueryResult from rows collected via a streaming/cursor path that
   * stops at maxRows+1 (FIND-109), so the full result set is never materialized in the Node
   * heap. The caller supplies the true observed row count and truncation flag because the
   * driver result was consumed incrementally rather than buffered.
   * @param rows - the retained rows (already capped at maxRows)
   * @param observedRowCount - rows actually seen (>= rows.length), or rows changed by a write
   * @param truncated - whether more rows existed beyond the cap
   * @param startTime - Date.now() captured at query start
   * @returns the normalized result
   */
  protected buildStreamedResult(
    rows: Record<string, unknown>[],
    observedRowCount: number,
    truncated: boolean,
    startTime: number
  ): QueryResult {
    // No length check: Object.keys of the ?? {} fallback is already [] for an
    // empty result, so guarding on rows.length only restated it.
    const fields = Object.keys(rows[0] ?? {});
    const baseResult: QueryResult = {
      rows,
      rowCount: observedRowCount,
      fields,
      truncated,
      execution_time_ms: Date.now() - startTime,
    };
    return baseResult;
  }

  /**
   * Normalize query result to standard format
   */
  protected normalizeQueryResult(rawResult: unknown, startTime: number): QueryResult {
    const executionTime = Date.now() - startTime;
    const cap = this.getMaxRows();

    // Extract rows - implementation varies by adapter
    const rawRows = this.extractRawRows(rawResult);
    const { rows, truncated } = this.truncateResults(rawRows, cap);

    // Extract field names
    const fields = this.extractFieldNames(rawResult);

    // Create base result
    const baseResult: QueryResult = {
      rows: rows as Record<string, unknown>[],
      rowCount: rawRows.length,
      fields,
      truncated,
      execution_time_ms: executionTime,
    };

    return baseResult;
  }

  /**
   * Extract raw rows from database-specific result (implementation varies by adapter)
   */
  protected abstract extractRawRows(_result: unknown): unknown[];
}
