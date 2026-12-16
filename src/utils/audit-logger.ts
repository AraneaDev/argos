import type { Store } from '../storage/stores.js';
import type { Session } from '../service/protocol.js';
import type { SensitiveAction } from '../ui/security.js';
import { appendFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';

/**
 *
 */
export function hashQuery(sql: string): string {
  const normalized = sql.replace(/\s+/g, ' ').toLowerCase().trim();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 8);
}

/**
 *
 */
export async function writeAuditLog(
  dbName: string,
  sql: string,
  durationMs: number,
  outcome: 'success' | string
): Promise<void> {
  // Named for the product. Installations that ran a pre-rebrand version have
  // their earlier records under ~/.sql-ts/audit; those files are left where they
  // are rather than moved, because relocating an audit trail is not something
  // this should do behind the operator's back.
  const dir = join(homedir(), '.argos', 'audit');
  // Owner-only dir/file (FIND-114): the audit log holds query metadata/timing. It carries no
  // secrets or plaintext SQL, but keep it consistent with the rest of the 0600 hardening.
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const ts = new Date().toISOString();
  const line = `${ts}  ${dbName}  ${hashQuery(sql)}  ${durationMs}ms  ${outcome}\n`;
  await appendFile(join(dir, `${dbName}.log`), line, { encoding: 'utf8', mode: 0o600 });
}

type ManagementAction = SensitiveAction | 'lock' | 'logout' | 'disconnect' | 'expired';
type SecurityAction = ManagementAction | 'execution' | 'approval';
type Decision =
  | 'authorized'
  | 'denied'
  | 'revoked'
  | 'approved'
  | 'cancelled'
  | 'expired'
  | 'invalidated'
  | 'completed'
  | 'refused'
  | 'uncertain';
export interface SecurityEvent {
  at: string;
  session: string;
  request: string;
  action: SecurityAction;
  decision: Decision;
  connection?: string;
  revision?: number;
  policyRevision?: number;
}

/** Classify a required audit write failure without propagating storage errors. */
export class AuditUnavailable extends Error {}
const failures = new WeakSet<Store>();
/** Keep a warning until service restart, without retaining the underlying error. */
export function auditFailed(store: Store) {
  return failures.has(store);
}

/** Only service-issued identifiers can appear in the independent security trail. */
export function eventId(value: string) {
  return typeof value === 'string' && /^[-a-zA-Z0-9_]{1,128}$/.test(value) ? value : 'unknown';
}

/** Fixed schema shared by management, execution and approval decisions. */
export function writeSecurityEvent(store: Store, event: Omit<SecurityEvent, 'at'>) {
  const at = new Date().toISOString();
  try {
    store.set('audit:' + at + ':' + randomUUID(), {
      at,
      session: eventId(event.session),
      request: eventId(event.request),
      action: event.action,
      decision: event.decision,
      connection: event.connection && eventId(event.connection),
      revision: event.revision,
      policyRevision: event.policyRevision,
    });
  } catch {
    failures.add(store);
    throw new AuditUnavailable('Security audit unavailable');
  }
}

/** Managed security decisions have a separate, fixed schema independent of activity retention. */
export function securityEvent(
  store: Store,
  session: Session,
  action: ManagementAction,
  decision: 'authorized' | 'denied' | 'revoked'
) {
  writeSecurityEvent(store, { session: session.id, request: session.requestId, action, decision });
}
