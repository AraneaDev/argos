/**
 * Types Runtime Code Tests
 * Tests exported constants, type guards, validators, and utility functions
 * from types/index.ts, types/mcp.ts, types/database.ts, types/config.ts
 */

import {
  // Constants from types/index.ts
  SERVER_VERSION,
  SERVER_NAME,
  // Type guards from types/database.ts
  isValidRedactionType,
  // Type guards from types/mcp.ts
  // Config utilities from types/config.ts
  DEFAULT_DATABASE_PORTS,
  // Error classes
  SecurityViolationError,
} from '../../../src/types/index.js';

// ============================================================================
// Config Constants Tests (types/config.ts)
// ============================================================================

describe('types/config.ts constants', () => {
  it('should export DEFAULT_DATABASE_PORTS', () => {
    expect(DEFAULT_DATABASE_PORTS.mysql).toBe(3306);
    expect(DEFAULT_DATABASE_PORTS.postgresql).toBe(5432);
    expect(DEFAULT_DATABASE_PORTS.postgres).toBe(5432);
    expect(DEFAULT_DATABASE_PORTS.sqlite).toBe(0);
    expect(DEFAULT_DATABASE_PORTS.mssql).toBe(1433);
    expect(DEFAULT_DATABASE_PORTS.sqlserver).toBe(1433);
  });
});

// ============================================================================
// Database Type Guards (types/database.ts)
// ============================================================================

describe('database type guards', () => {
  describe('isValidRedactionType', () => {
    it('should return true for valid redaction types', () => {
      expect(isValidRedactionType('full_mask')).toBe(true);
      expect(isValidRedactionType('partial_mask')).toBe(true);
      expect(isValidRedactionType('replace')).toBe(true);
      expect(isValidRedactionType('custom')).toBe(true);
    });

    it('should return false for invalid types', () => {
      expect(isValidRedactionType('hash')).toBe(false);
      expect(isValidRedactionType('')).toBe(false);
    });
  });
});

// ============================================================================
// Config Type Guards and Utilities (types/config.ts)
// ============================================================================
