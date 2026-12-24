import type { Store } from '../storage/stores.js';
import { back, factPage, field, grouped, link, timeOf, type Page } from '../management/pages.js';
import type { createRetention } from '../activity/retention.js';
import { eventId, type SecurityEvent } from '../utils/audit-logger.js';

export const actions = new Set<SecurityEvent['action']>([
  'storage-setup',
  'storage-unlock',
  'storage-backup',
  'setup',
  'login',
  'security',
  'vault-create',
  'vault-lock',
  'vault-unlock',
  'connection',
  'credential',
  'policy',
  'inspect',
  'approve',
  'deny',
  'reveal',
  'import',
  'export',
  'restore',
  'test',
  'cache',
  'activity',
  'lock',
  'logout',
  'disconnect',
  'expired',
  'approval',
  'execution',
]);
export const decisions = new Set<SecurityEvent['decision']>([
  'authorized',
  'denied',
  'revoked',
  'approved',
  'cancelled',
  'expired',
  'invalidated',
  'completed',
  'refused',
  'uncertain',
]);

type Filter = Partial<Pick<SecurityEvent, 'session' | 'connection' | 'action'>>;
type Retention = ReturnType<typeof createRetention>;

/** The audit screen never joins execution events to recorded SQL, credentials or result data. */
export function auditPages(config: Store, retention: Retention, home: () => Page) {
  function page(filter: Filter = {}, before?: string): Page {
    const refresh = () => page(filter, before);
    const events: { key: string; event: SecurityEvent }[] = [];
    const days = new Map<string | undefined, number>();
    function visible(event: SecurityEvent) {
      const { connection, session, action, decision, at } = event;
      if (
        !actions.has(action) ||
        !decisions.has(decision) ||
        (filter.session && filter.session !== session) ||
        (filter.connection && filter.connection !== connection) ||
        (filter.action && filter.action !== action)
      )
        return false;
      if (!days.has(connection)) days.set(connection, retention.limits(connection).auditDays);
      return Date.parse(at) + days.get(connection)! * 86400000 > Date.now();
    }
    function sort() {
      events.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
      if (events.length > 51) events.length = 51;
    }
    for (const [key, event] of config.rows<SecurityEvent>('audit:')) {
      if ((!before || key < before) && visible(event)) events.push({ key, event });
      if (events.length === 100) sort();
    }
    sort();
    function detail(key: string): Page {
      const value = config.get<SecurityEvent>(key);
      if (!value || !visible(value)) return refresh();
      return factPage({
        guard: retention.guard(),
        title: 'Security event',
        about: [
          { label: 'Action', value: value.action },
          { label: 'Decision', value: value.decision },
          { label: 'Time', value: timeOf(value.at) + ' UTC' },
          { label: 'Session', value: eventId(value.session) },
          { label: 'Request', value: eventId(value.request) },
          ...(value.connection ? [{ label: 'Connection', value: eventId(value.connection) }] : []),
          ...(Number.isSafeInteger(value.revision)
            ? [{ label: 'Revision', value: String(value.revision) }]
            : []),
          ...(Number.isSafeInteger(value.policyRevision)
            ? [{ label: 'Policy', value: 'revision ' + value.policyRevision }]
            : []),
        ],
        items: [
          link('Same session', () => page({ ...filter, session: value.session })),
          back(refresh),
        ],
      });
    }
    const input = (key: keyof Filter, label: string) =>
      field(label, filter[key] ?? '', (value) => {
        if (value && value !== eventId(value)) throw Error('Invalid filter');
        return page({ ...filter, [key]: value });
      });
    return {
      guard: retention.guard(),
      title: 'Security audit',
      hint: retention.status().auditFailed
        ? 'Audit write failed · check storage'
        : 'Independent of recording · UTC',
      items: [
        ...grouped('Filters', [
          input('action', 'Action'),
          input('session', 'Session'),
          input('connection', 'Connection ID'),
          link('Clear filters', () => page()),
          link('Refresh', () => page(filter)),
        ]),
        ...grouped('Events', [
          ...events.slice(0, 50).map(({ key, event }) => ({
            ...link(event.action + ' · ' + event.decision, () => detail(key)),
            tag: timeOf(event.at),
          })),
          ...(events.length > 50 ? [link('Older events', () => page(filter, events[49].key))] : []),
        ]),
        back(home),
      ],
    };
  }
  return page;
}
