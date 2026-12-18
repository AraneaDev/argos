import type { Store } from '../storage/stores.js';
import type { Session } from '../service/protocol.js';
import type { SensitiveAction } from '../ui/security.js';
import { randomUUID } from 'node:crypto';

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
