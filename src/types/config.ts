/**
 * Configuration-related types and validation
 */

import type { DatabaseConfig, DatabaseTypeString } from './database.js';

// ============================================================================
// Configuration File Types
// ============================================================================

// ============================================================================
// Parsed Configuration Types
// ============================================================================

export interface ParsedSecurityConfig {
  max_joins: number;
  max_subqueries: number;
  max_unions: number;
  max_group_bys: number;
  max_complexity_score: number;
  max_query_length: number;
}

export interface ParsedExtensionConfig {
  max_rows: number;
  max_batch_size: number;
  query_timeout: number;
}

export interface ParsedServerConfig {
  databases: Record<string, DatabaseConfig>;
  security?: ParsedSecurityConfig;
  extension?: ParsedExtensionConfig;
}

export const DEFAULT_DATABASE_PORTS: Record<DatabaseTypeString, number> = {
  mysql: 3306,
  postgresql: 5432,
  postgres: 5432,
  sqlite: 0, // Not applicable
  mssql: 1433,
  sqlserver: 1433,
};

// ============================================================================
// Configuration Utilities
// ============================================================================
