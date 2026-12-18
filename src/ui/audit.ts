import type { Store } from '../storage/stores.js';
import { back, field, link, type Page } from '../management/pages.js';
import type { createRetention } from '../activity/retention.js';
import { eventId, type SecurityEvent } from '../utils/audit-logger.js';
import { reviewLines } from './menu.js';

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
      const lines = [
        new Date(value.at).toISOString(),
        value.action,
        value.decision,
        'Session',
        eventId(value.session),
        'Request',
        eventId(value.request),
        ...(value.connection ? ['Connection', eventId(value.connection)] : []),
        ...(Number.isSafeInteger(value.revision) ? ['Revision ' + value.revision] : []),
        ...(Number.isSafeInteger(value.policyRevision) ? ['Policy ' + value.policyRevision] : []),
      ];
      return {
        guard: retention.guard(),
        title: 'Security event',
        items: [
          ...reviewLines(lines, 20).map((line) => link(line, refresh)),
          link('Same session', () => page({ ...filter, session: value.session })),
          back(refresh),
        ],
      };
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
        input('action', 'Action'),
        input('session', 'Session'),
        input('connection', 'Connection ID'),
        link('Refresh', () => page(filter)),
        link('Clear filters', () => page()),
        ...events
          .slice(0, 50)
          .map(({ key, event }) =>
            link(
              event.action + ' · ' + event.decision + ' · ' + new Date(event.at).toISOString(),
              () => detail(key)
            )
          ),
        ...(events.length > 50 ? [link('Older events', () => page(filter, events[49].key))] : []),
        back(home),
      ],
    };
  }
  return page;
}
