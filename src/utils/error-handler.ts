/**
 * Centralized Error Handling Utilities
 * Provides consistent error handling and reporting across Argos
 */

/**
 * Base SQL MCP Error class
 */
export class SQLMCPError extends Error {
  constructor(
    message: string,
    public _code: string,
    public _details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'SQLMCPError';
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Security violation error
 */
export class SecurityViolationError extends SQLMCPError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'SECURITY_VIOLATION', details);
    this.name = 'SecurityViolationError';
  }
}

/**
 * A query was refused because it names a table or column that does not exist.
 * The message is safe to show the agent; `correction` is the suggested fix.
 */
export class NameCheckError extends SQLMCPError {
  constructor(
    message: string,
    readonly correction: string,
    details?: Record<string, unknown>
  ) {
    super(message, 'NAME_CHECK', details);
    this.name = 'NameCheckError';
  }
}

/**
 * Database connection error
 */
export class ConnectionError extends SQLMCPError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'CONNECTION_ERROR', details);
    this.name = 'ConnectionError';
  }
}

/**
 * Configuration error
 */
export class ConfigurationError extends SQLMCPError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'CONFIGURATION_ERROR', details);
    this.name = 'ConfigurationError';
  }
}

/**
 * Circuit breaker open error
 */
export class CircuitOpenError extends ConnectionError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, details);
    this.name = 'CircuitOpenError';
  }
}

/**
 * Validation error
 */
export class ValidationError extends SQLMCPError {
  constructor(
    message: string,
    public field: string = 'unknown',
    details?: Record<string, unknown>
  ) {
    super(message, 'VALIDATION_ERROR', { field, ...details });
    this.name = 'ValidationError';
  }
}

/**
 * Extract error message from unknown error type
 */
export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown error';
}

/**
 * Error categories for classification
 */

/**
 * Error severity levels
 */

/**
 * Create a sanitized error message for security
 */
export function sanitizeError(error: unknown): string {
  if (error instanceof SecurityViolationError || error instanceof NameCheckError) {
    // Already sanitized for security violations and name checks
    return error.message;
  }

  if (error instanceof Error) {
    return sanitizeMessage(error.message);
  }

  return 'Unknown error occurred';
}

/** Skip the entire value. If we cannot identify its end, suppress the rest of the message. */
function valueEnd(message: string, start: number) {
  const quote = message[start];
  if (quote !== "'" && quote !== '"') {
    for (let i = start; i < message.length; i++) {
      if (/[\\'"]/.test(message[i])) return message.length;
      if (/[\s,;]/.test(message[i])) return i;
    }
    return message.length;
  }
  for (let i = start + 1; i < message.length; i++) {
    if (message[i] === quote) {
      // A backslash can be literal in SQL or escape the quote in other formats.
      // Continuing under either assumption could expose the next credential.
      if (message[i - 1] === '\\') return message.length;
      if (message[i + 1] === quote) {
        i++;
        continue;
      }
      const tail = message.slice(i + 1);
      if (/^[^\s,;]|^\s+['"]/.test(tail)) return message.length;
      return i + 1;
    }
  }
  return message.length;
}

/** Shared credential scrubbing for logs and errors, including SQL and backslash quoting. */
export function redactAssignments(message: string) {
  const assignment =
    /(password|passwd|pwd|passphrase|token|secret|key|api[_-]?key|authorization|credentials?)\s*[=:]\s*/gi;
  let start = 0,
    output = '';
  let match;
  while ((match = assignment.exec(message))) {
    output += message.slice(start, match.index) + match[1] + '=[REDACTED]';
    start = valueEnd(message, assignment.lastIndex);
    assignment.lastIndex = start;
  }
  return output + message.slice(start);
}

/**
 * Sanitize a raw error message string by removing sensitive information.
 * Used by sanitizeError and by SQLMCPServer when it logs tool arguments.
 */
export function sanitizeMessage(message: string): string {
  // Strip PEM key blocks entirely (private keys, certificates).
  message = message.replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[REDACTED KEY]');

  // Bearer / authorization tokens (no key=value shape).
  message = message.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]');

  message = redactAssignments(message);

  // Remove potential connection strings
  message = message.replace(/[a-zA-Z0-9]+:\/\/[^\s]+/g, '<connection_string>');

  // Mask email addresses (PII commonly surfaced in unique-constraint violations, e.g.
  // `Key (email)=(jane@corp.com) already exists`).
  message = message.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '<email>');

  // Mask database usernames disclosed in driver auth errors
  // (`for user "readonly_user"`, `user 'root'@'10.0.0.5'`).
  message = message.replace(/\b(for\s+user|user)\s+["']([^"']+)["']/gi, '$1 <user>');

  // Mask bare host:port / IPv4:port tokens that leak internal network topology
  // (`ECONNREFUSED 10.0.0.5:5432`, `connect ETIMEDOUT db.internal.corp:3306`).
  message = message.replace(
    /\b(?:\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+):\d{2,5}\b/g,
    '<host:port>'
  );

  // Remove file paths that might contain sensitive info
  message = message.replace(/[C-Z]:\\[^\s,;]+/gi, '<file_path>');
  message = message.replace(/(?<![a-zA-Z0-9._-])(?:\/[a-zA-Z0-9._-]+){2,}/g, '<file_path>');

  // Mask credit card numbers
  message = message.replace(/\b\d{4}-\d{4}-\d{4}-\d{4}\b/g, 'XXXX-XXXX-XXXX-XXXX');

  // Mask SSN format
  message = message.replace(/\b\d{3}-\d{2}-\d{4}\b/g, 'XXX-XX-XXXX');

  // Limit message length to prevent information leakage
  message = message.substring(0, 500);

  return message;
}

/**
 * Export all error types for easy importing
 * (Classes are already exported inline above)
 */

/** Driver messages, details and stacks may contain complete rows. Only classify known codes. */
export function publicDriverError(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  switch (code) {
    case 'ETIMEDOUT':
    case 'ETIMEOUT':
    case '57014':
      return 'Database operation interrupted or timed out';
    case 'SQLITE_CONSTRAINT':
    case '23505':
    case 'ER_DUP_ENTRY':
      return 'Database constraint violation';
    default:
      return 'Database operation failed';
  }
}
