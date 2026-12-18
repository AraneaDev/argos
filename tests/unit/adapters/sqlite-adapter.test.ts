/**
 * SQLite Database Adapter Tests
 * Tests the SQLite-specific database adapter implementation
 *
 * NOTE: Some complex async tests have been simplified to avoid hanging issues
 */

import { SQLiteAdapter } from '../../../src/database/adapters/sqlite.js';
import type { DatabaseConnection, DatabaseConfig, QueryResult } from '../../../src/types/index.js';

// Mock variables must be declared before jest.mock() calls
const mockAll = jest.fn();
const mockRun = jest.fn();
const mockGet = jest.fn();
const mockClose = jest.fn();
const mockEach = jest.fn();
const mockInterrupt = jest.fn();

// db.prepare(sql) as node-sqlite3 runs it: each() steps through mockEach(sql, params, rowCb,
// completeCb), and finalize() calls back only once the step has finished reporting, which
// for a step that never completes is never.
const mockPrepare = jest.fn((sql: string, _prepared?: (err: Error | null) => void) => {
  let stepped = false;
  let finalized: (() => void) | undefined;
  const statement = {
    each(params: unknown, rowCb: Function, completeCb: Function) {
      mockEach(sql, params, rowCb, (...args: unknown[]) => {
        completeCb(...args);
        setImmediate(() => {
          stepped = true;
          finalized?.();
        });
      });
      return statement;
    },
    finalize(cb: () => void) {
      finalized = cb;
      if (stepped) cb();
      return statement;
    },
  };
  return statement;
});

const mockDatabase = {
  all: mockAll,
  run: mockRun,
  get: mockGet,
  close: mockClose,
  prepare: mockPrepare,
  interrupt: mockInterrupt,
  open: true,
};

// Helper: drive the db.each streaming callbacks (rowCallback per row, then completeCallback).
function eachEmits(rows: unknown[] | null, err: Error | null = null) {
  return (_sql: string, _params: unknown, rowCb: Function, completeCb: Function) => {
    process.nextTick(() => {
      if (err) {
        // node-sqlite3 never passes a statement's error to the completion callback: it
        // completes with null, then reports the error through the row callback.
        completeCb(null, 0);
        rowCb(err);
        return;
      }
      for (const r of rows ?? []) rowCb(null, r);
      completeCb(null, (rows ?? []).length);
    });
  };
}

// Mock the 'sqlite3' module (OPEN_* constants mirror the real numeric flags)
jest.mock('sqlite3', () => ({
  Database: jest.fn(),
  OPEN_READONLY: 1,
  OPEN_READWRITE: 2,
  OPEN_CREATE: 4,
}));

import * as sqlite3 from 'sqlite3';

// Use jest.mocked for proper typing
const mockSqlite3Database = jest.mocked(sqlite3.Database);

// ============================================================================
// Test Suite
// ============================================================================

describe('SQLiteAdapter', () => {
  let config: DatabaseConfig;
  let adapter: SQLiteAdapter;

  beforeEach(() => {
    config = {
      type: 'sqlite',
      file: '/tmp/test.db',
      timeout: 30000,
    };

    adapter = new SQLiteAdapter(config);

    // Reset mocks
    jest.clearAllMocks();

    // Mock constructor to call callback with no error and return mock database
    (mockSqlite3Database as any).mockImplementation((...args: any[]) => {
      const callback = args.find((arg) => typeof arg === 'function');
      if (callback) {
        process.nextTick(() => callback(null));
      }
      return mockDatabase;
    });

    mockAll.mockImplementation((query: string, params: any, callback: Function) => {
      process.nextTick(() => callback(null, [{ id: 1, name: 'test' }]));
    });

    mockEach.mockImplementation(eachEmits([{ id: 1, name: 'test' }]));

    mockRun.mockImplementation((query: string, callbackOrParams: any, maybeCallback?: Function) => {
      const callback = typeof callbackOrParams === 'function' ? callbackOrParams : maybeCallback;
      if (callback) {
        process.nextTick(() => callback(null));
      }
    });

    mockGet.mockImplementation((query: string, callback: Function) => {
      process.nextTick(() => callback(null, { version: '3.39.0' }));
    });

    mockClose.mockImplementation((callback: Function) => {
      process.nextTick(() => callback(null));
    });

    mockDatabase.open = true;
  });

  // ============================================================================
  // Constructor and Configuration Tests
  // ============================================================================

  describe('constructor', () => {
    it('should initialize with valid SQLite config', () => {
      expect(adapter.getType()).toBe('sqlite');
      expect((adapter as any).config.file).toBe('/tmp/test.db');
    });
  });

  // ============================================================================
  // Connection Management Tests
  // ============================================================================

  describe('connect', () => {
    it('should connect to SQLite database successfully', async () => {
      const connection = await adapter.connect();

      // Now called with an explicit open mode (FIND-110): readwrite/create for non
      // SELECT-only DBs, readonly for SELECT-only.
      expect(mockSqlite3Database).toHaveBeenCalledWith(
        '/tmp/test.db',
        expect.any(Number),
        expect.any(Function)
      );
      expect(connection).toBe(mockDatabase);
    });

    it('should validate required configuration fields', async () => {
      const incompleteConfig = { type: 'sqlite' as const };
      const incompleteAdapter = new SQLiteAdapter(incompleteConfig);

      await expect(incompleteAdapter.connect()).rejects.toThrow(
        'Missing required configuration fields: file'
      );
    });

    it('should handle connection errors', async () => {
      const connectionError = new Error('Connection failed');
      (mockSqlite3Database as any).mockImplementation((...args: any[]) => {
        const callback = args.find((arg) => typeof arg === 'function');
        if (callback) {
          process.nextTick(() => callback(connectionError));
        }
        return mockDatabase;
      });

      await expect(adapter.connect()).rejects.toThrow(
        'sqlite adapter error: Failed to connect to SQLite database - Connection failed'
      );
    });

    it('should handle different file paths', async () => {
      const memoryConfig = { ...config, file: ':memory:' };
      const memoryAdapter = new SQLiteAdapter(memoryConfig);

      await memoryAdapter.connect();

      expect(mockSqlite3Database).toHaveBeenCalledWith(
        ':memory:',
        expect.any(Number),
        expect.any(Function)
      );
    });

    it('opens SELECT-only databases READONLY, others READWRITE|CREATE (FIND-110)', async () => {
      const roAdapter = new SQLiteAdapter({ ...config, select_only: true });
      await roAdapter.connect();
      expect((mockSqlite3Database as any).mock.calls[0][1]).toBe(sqlite3.OPEN_READONLY);

      jest.clearAllMocks();
      (mockSqlite3Database as any).mockImplementation((...args: any[]) => {
        const cb = args.find((a) => typeof a === 'function');
        if (cb) process.nextTick(() => cb(null));
        return mockDatabase;
      });
      const rwAdapter = new SQLiteAdapter({ ...config, select_only: false });
      await rwAdapter.connect();
      expect((mockSqlite3Database as any).mock.calls[0][1]).toBe(
        sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE
      );
    });
  });

  describe('disconnect', () => {
    it('should disconnect from SQLite database successfully', async () => {
      const connection = await adapter.connect();
      await adapter.disconnect(connection);

      expect(mockClose).toHaveBeenCalled();
    });

    it('should handle disconnect errors', async () => {
      const disconnectError = new Error('Disconnect failed');
      mockClose.mockImplementation((callback: Function) => {
        process.nextTick(() => callback(disconnectError));
      });

      const connection = await adapter.connect();
      await expect(adapter.disconnect(connection)).rejects.toThrow(
        'sqlite adapter error: Failed to disconnect from SQLite database - Disconnect failed'
      );
    });
  });

  describe('isConnected', () => {
    it('should return true for connected database', async () => {
      const connection = await adapter.connect();
      mockDatabase.open = true;

      expect(adapter.isConnected(connection)).toBe(true);
    });

    it('should return false for closed database', async () => {
      const connection = await adapter.connect();
      mockDatabase.open = false;

      expect(adapter.isConnected(connection)).toBe(false);
    });

    it('should return false for invalid connection', () => {
      expect(adapter.isConnected(null as any)).toBe(false);
      expect(adapter.isConnected({} as any)).toBe(false);
    });

    it('should handle exceptions gracefully', () => {
      const badConnection = {
        get open() {
          throw new Error('Property access failed');
        },
      };

      expect(adapter.isConnected(badConnection as any)).toBe(false);
    });
  });

  // ============================================================================
  // Query Execution Tests
  // ============================================================================

  describe('executeQuery', () => {
    let connection: DatabaseConnection;

    beforeEach(async () => {
      connection = await adapter.connect();
    });

    it('should execute query successfully (streamed via a prepared statement)', async () => {
      const mockRows = [
        { id: 1, name: 'John' },
        { id: 2, name: 'Jane' },
      ];
      mockEach.mockImplementation(eachEmits(mockRows));

      const result = await adapter.executeQuery(connection, 'SELECT * FROM users');

      expect(mockEach).toHaveBeenCalledWith(
        'SELECT * FROM users',
        [],
        expect.any(Function),
        expect.any(Function)
      );
      expect(result.rows).toEqual(mockRows);
      expect(result.fields).toEqual(['id', 'name']);
      expect(result.rowCount).toBe(2);
      expect(result.truncated).toBe(false);
      expect(result.execution_time_ms).toBeGreaterThanOrEqual(0);
    });

    it('should execute query with parameters', async () => {
      mockEach.mockImplementation(eachEmits([{ id: 1, name: 'John' }]));

      await adapter.executeQuery(connection, 'SELECT * FROM users WHERE id = ?', [1]);

      expect(mockEach).toHaveBeenCalledWith(
        'SELECT * FROM users WHERE id = ?',
        [1],
        expect.any(Function),
        expect.any(Function)
      );
    });

    it('should handle query execution errors', async () => {
      const queryError = new Error('Query execution failed');
      mockEach.mockImplementation(eachEmits(null, queryError));

      await expect(adapter.executeQuery(connection, 'INVALID SQL')).rejects.toThrow(
        'sqlite adapter error: Failed to execute SQLite query - Query execution failed'
      );
    });

    it('keeps the rows delivered after finalize calls back', async () => {
      // Rows reach JS through each()'s own async handle, so finalize can call back first.
      mockPrepare.mockImplementationOnce(() => {
        const statement = {
          each: (_params: unknown, rowCb: Function, completeCb: Function) => {
            setImmediate(() => {
              rowCb(null, { id: 1 });
              rowCb(null, { id: 2 });
              completeCb(null, 2);
            });
            return statement;
          },
          finalize: (cb: () => void) => {
            process.nextTick(cb);
            return statement;
          },
        };
        return statement as any;
      });

      const result = await adapter
        .executeQuery(connection, 'SELECT id FROM t')
        .then((r) => ({ ...r, rows: [...r.rows] }));
      expect(result.rows).toEqual([{ id: 1 }, { id: 2 }]);
      expect(result.rowCount).toBe(2);
    });

    it('rejects a query that fails to prepare', async () => {
      // node-sqlite3 reports a failed prepare to its callback and drops the queued each()
      // and finalize() without calling them.
      mockPrepare.mockImplementationOnce((_sql, prepared) => {
        process.nextTick(() => prepared?.(new Error('no such table: missing')));
        return { each: () => undefined, finalize: () => undefined } as any;
      });

      await expect(adapter.executeQuery(connection, 'SELECT * FROM missing')).rejects.toThrow(
        'no such table: missing'
      );
    });

    it('should handle empty result sets', async () => {
      mockEach.mockImplementation(eachEmits([]));

      const result = await adapter.executeQuery(connection, 'SELECT * FROM empty_table');

      expect(result.rows).toEqual([]);
      expect(result.fields).toEqual([]);
      expect(result.rowCount).toBe(0);
      expect(result.truncated).toBe(false);
    });

    it('bounds retained rows to max_rows but reports the true count (FIND-109)', async () => {
      // More rows than max_rows (default 1000): the heap must hold only the cap.
      const largeRowSet = Array(1500)
        .fill(0)
        .map((_, i) => ({ id: i + 1, name: `User${i + 1}` }));
      mockEach.mockImplementation(eachEmits(largeRowSet));

      const result = await adapter.executeQuery(connection, 'SELECT * FROM large_table');

      expect(result.rows).toHaveLength(1000); // retained rows capped at max_rows
      expect(result.rowCount).toBe(1500); // true observed count
      expect(result.truncated).toBe(true);
    });

    it('should extract field names from first row', async () => {
      mockEach.mockImplementation(
        eachEmits([{ user_id: 1, full_name: 'John', email: 'john@example.com' }])
      );

      const result = await adapter.executeQuery(connection, 'SELECT * FROM users');

      expect(result.fields).toEqual(['user_id', 'full_name', 'email']);
    });

    it('interrupts a runaway query at the statement timeout (FIND-108)', async () => {
      // Simulate a query that never completes: db.each emits nothing and never calls the
      // completion callback, so only the statement-timeout can settle the promise.
      mockEach.mockImplementation(() => {
        /* never invokes any callback */
      });
      const slowAdapter = new SQLiteAdapter({
        type: 'sqlite',
        file: '/tmp/test.db',
        select_only: true,
        query_timeout: 40,
      } as unknown as DatabaseConfig);
      const conn = await slowAdapter.connect();

      await expect(slowAdapter.executeQuery(conn, 'SELECT * FROM huge')).rejects.toThrow(
        /timed out after 40ms/i
      );
      expect(mockInterrupt).toHaveBeenCalled();
    });

    it('should not arm a timer when the timeout is disabled', async () => {
      // A query that never completes: with the timeout disabled there is no
      // timer to fire, so nothing ever interrupts it.
      mockEach.mockImplementation(() => {
        /* never invokes any callback */
      });
      const untimedAdapter = new SQLiteAdapter({
        type: 'sqlite',
        file: '/tmp/test.db',
        select_only: true,
        query_timeout: 0,
      } as unknown as DatabaseConfig);
      const conn = await untimedAdapter.connect();

      void untimedAdapter.executeQuery(conn, 'SELECT * FROM huge');
      await new Promise((resolve) => setTimeout(resolve, 80));

      expect(mockInterrupt).not.toHaveBeenCalled();
    });

    it('should not interrupt a query that finished before the timeout', async () => {
      mockEach.mockImplementation(eachEmits([{ id: 1 }]));
      const timedAdapter = new SQLiteAdapter({
        type: 'sqlite',
        file: '/tmp/test.db',
        select_only: true,
        query_timeout: 40,
      } as unknown as DatabaseConfig);
      const conn = await timedAdapter.connect();

      const result = await timedAdapter.executeQuery(conn, 'SELECT 1');

      expect(result.rowCount).toBe(1);
      // The timer is cleared on completion, so the interrupt never runs.
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(mockInterrupt).not.toHaveBeenCalled();
    });

    it('should reject when the error arrives before the step completes', async () => {
      // The other order node-sqlite3 can report a failing step in (eachEmits covers the first).
      mockEach.mockImplementation(
        (_sql: string, _params: unknown, rowCb: Function, completeCb: Function) => {
          process.nextTick(() => {
            rowCb(new Error('row decode failed'), undefined);
            completeCb(null, 0);
          });
        }
      );

      await expect(adapter.executeQuery(connection, 'SELECT * FROM users')).rejects.toThrow(
        'sqlite adapter error: Failed to execute SQLite query - row decode failed'
      );
    });
  });

  // ============================================================================
  // Transaction Management Tests
  // ============================================================================

  describe('transaction management', () => {
    let connection: DatabaseConnection;

    beforeEach(async () => {
      connection = await adapter.connect();
    });

    describe('beginTransaction', () => {
      it('should begin transaction successfully', async () => {
        await adapter.beginTransaction(connection);
        expect(mockRun).toHaveBeenCalledWith('BEGIN TRANSACTION', expect.any(Function));
      });

      it('should handle begin transaction errors', async () => {
        const transactionError = new Error('Begin failed');
        mockRun.mockImplementation((query: string, callback: Function) => {
          if (query === 'BEGIN TRANSACTION') {
            process.nextTick(() => callback(transactionError));
          } else {
            process.nextTick(() => callback(null));
          }
        });

        await expect(adapter.beginTransaction(connection)).rejects.toThrow(
          'sqlite adapter error: Failed to begin SQLite transaction - Begin failed'
        );
      });
    });

    describe('commitTransaction', () => {
      it('should commit transaction successfully', async () => {
        await adapter.commitTransaction(connection);
        expect(mockRun).toHaveBeenCalledWith('COMMIT', expect.any(Function));
      });

      it('should handle commit transaction errors', async () => {
        const commitError = new Error('Commit failed');
        mockRun.mockImplementation((query: string, callback: Function) => {
          if (query === 'COMMIT') {
            process.nextTick(() => callback(commitError));
          } else {
            process.nextTick(() => callback(null));
          }
        });

        await expect(adapter.commitTransaction(connection)).rejects.toThrow(
          'sqlite adapter error: Failed to commit SQLite transaction - Commit failed'
        );
      });
    });

    describe('rollbackTransaction', () => {
      it('should rollback transaction successfully', async () => {
        await adapter.rollbackTransaction(connection);
        expect(mockRun).toHaveBeenCalledWith('ROLLBACK', expect.any(Function));
      });

      it('should handle rollback transaction errors', async () => {
        const rollbackError = new Error('Rollback failed');
        mockRun.mockImplementation((query: string, callback: Function) => {
          if (query === 'ROLLBACK') {
            process.nextTick(() => callback(rollbackError));
          } else {
            process.nextTick(() => callback(null));
          }
        });

        await expect(adapter.rollbackTransaction(connection)).rejects.toThrow(
          'sqlite adapter error: Failed to rollback SQLite transaction - Rollback failed'
        );
      });
    });
  });

  // ============================================================================
  // SQLite-specific Methods Tests (Simplified)
  // ============================================================================

  // ============================================================================
  // Integration Scenarios Tests (Simplified)
  // ============================================================================

  describe('integration scenarios', () => {
    it('should handle basic workflow', async () => {
      // Connect
      const connection = await adapter.connect();
      expect(adapter.isConnected(connection)).toBe(true);

      // Execute query
      const result = await adapter.executeQuery(connection, 'SELECT * FROM users');
      expect(result).toBeDefined();

      // Transaction workflow
      await adapter.beginTransaction(connection);
      await adapter.commitTransaction(connection);

      // Disconnect
      await adapter.disconnect(connection);
      expect(mockClose).toHaveBeenCalled();
    });
  });

  // ============================================================================
  // Error Handling and Edge Cases (Simplified)
  // ============================================================================

  describe('error handling and edge cases', () => {
    it('should handle a query that yields no rows gracefully', async () => {
      const connection = await adapter.connect();

      // db.each emits no rows and completes cleanly.
      mockEach.mockImplementation(eachEmits([]));

      const result = await adapter.executeQuery(connection, 'SELECT 1');
      expect(result.rows).toEqual([]);
      expect(result.fields).toEqual([]);
    });

    it('should handle empty rows when extracting field names', async () => {
      const connection = await adapter.connect();

      mockEach.mockImplementation(eachEmits([]));

      const result = await adapter.executeQuery(connection, 'SELECT * FROM empty_table');
      expect(result.fields).toEqual([]);
    });
  });
});
