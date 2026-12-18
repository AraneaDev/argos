/**
 * Main type exports for Argos
 */

// Database types
export type {
  DatabaseType,
  DatabaseTypeString,
  DatabaseConfig,
  MSSQLAuthenticationMode,
  DatabaseConnection,
  ConnectionInfo,
  QueryResult,
  // Field Redaction types
  FieldPatternType,
  RedactionType,
  FieldRedactionRule,
  DatabaseRedactionConfig,
} from './database.js';

export { MSSQL_AUTHENTICATION_MODES } from './database.js';

// MCP protocol types
export type { MCPToolContent, MCPToolResponse } from './mcp.js';

// Security types
export type {
  SecurityValidation,
  ComplexityRiskLevel,
  QueryComplexityAnalysis,
  ComplexityLimits,
  TokenType,
  SQLToken,
  SecurityConfig,
  SecurityManagerConfig,
  ISecurityManager,
} from './security.js';

// SSH types
export type {
  SSHConnectionConfig,
  SSHForwardConfig,
  SSHTunnelInfo,
  SSHTunnelCreateOptions,
} from './ssh.js';

// Configuration types
export type { ParsedServerConfig, ParsedSecurityConfig, ParsedExtensionConfig } from './config.js';

// Error classes (single source of truth in error-handler.ts)
export {
  SQLMCPError,
  SecurityViolationError,
  NameCheckError,
  ConnectionError,
  ConfigurationError,
} from '../utils/error-handler.js';

// Type guards
export { isValidRedactionType } from './database.js';

export { validateSSHConfig } from './ssh.js';

// Constants
export { DEFAULT_DATABASE_PORTS } from './config.js';
export const SERVER_VERSION = '7.0.0'; // x-release-please-version
export const SERVER_NAME = 'argos';
