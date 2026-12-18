import type { createDiagnostics } from '../management/diagnostics.js';
import { apply, back, field, link, type Control, type Page } from '../management/pages.js';
import { schemaLines, type SchemaView } from '../schema/explorer.js';
import { reviewLines } from './menu.js';

const pageSize = 50;
const short = (label: string) => (label.length <= 512 ? label : label.slice(0, 511) + '…');

/**
 * The public tab only opens this workspace. All labels, searches and details
 * stay on the authenticated socket. A page turn uses the same approved view.
 */
export function schemaPages(
  service: ReturnType<typeof createDiagnostics>,
  session: string,
  home: () => Page
) {
  const { connections, schemas } = service;
  let pending: AbortController | undefined;
  function cancel() {
    pending?.abort();
    pending = undefined;
  }
  function index(offset = 0): Page {
    const rows = connections.discover();
    return {
      title: 'Schema explorer',
      hint: rows.length ? 'Choose a connection' : 'No enabled connections',
      items: [
        ...rows
          .slice(offset, offset + pageSize)
          .map((row) => link(short(row.name), () => target(row.id))),
        ...(offset ? [link('Previous', () => index(offset - pageSize))] : []),
        ...(offset + pageSize < rows.length ? [link('Next', () => index(offset + pageSize))] : []),
        back(home),
      ],
    };
  }
  function target(id: string, hint = 'Browse refreshes expired schemas on use'): Page {
    cancel();
    const row = connections.execution(id);
    const select = (label: string, mode: 'browse' | 'offline' | 'refresh'): Control => ({
      label,
      next: (_, signal) => open(id, mode, signal),
    });
    const details = [row.name, row.id];
    const goBack = () => target(id);
    return {
      title: 'Schema · ' + short(row.name),
      hint,
      items: [
        select('Browse', 'browse'),
        select('Offline · cached only', 'offline'),
        select('Refresh now', 'refresh'),
        apply('Clear cache', 'cache', [...details, 'Clear schema and query caches'], () => {
          service.clearCache(id);
          return target(id, 'Cache cleared');
        }),
        field('Refresh interval in seconds', String(schemas.interval(id)), (value) => {
          const seconds = Number(value);
          if (!/^\d+$/.test(value) || seconds < 1 || seconds > 86400)
            return target(id, 'Enter 1 to 86400 seconds');
          return {
            title: 'Refresh on use',
            items: [
              apply(
                'Save interval',
                'policy',
                [...details, seconds + ' seconds', 'No background checks'],
                () => {
                  schemas.configure(id, seconds);
                  return target(id, 'Interval saved');
                }
              ),
              back(goBack),
            ],
          };
        }),
        back(() => index()),
      ],
    };
  }
  async function open(
    id: string,
    mode: 'browse' | 'offline' | 'refresh',
    signal: AbortSignal
  ): Promise<Page> {
    const row = connections.execution(id);
    const watched = service.watch(id, row.revision);
    const controller = new AbortController();
    const live = AbortSignal.any([signal, watched, controller.signal]);
    const before = new Set(service.approvals.list().map((p) => p.id));
    const task = service.visibleSchema(id, mode === 'refresh', {
      session,
      signal: live,
      offline: mode === 'offline',
    });
    const unavailable = () => target(id, 'Unavailable · check cache, access and connection');
    function display(view: SchemaView) {
      live.throwIfAborted();
      return browser(id, view);
    }
    // A discovery approval may be reviewed on this same management socket.
    // Submission is synchronous up to queue insertion. Release the menu now
    // and let Open consume only this task, with no second discovery request.
    const queued = service.approvals.list().find((p) => !before.has(p.id));
    if (!queued) {
      try {
        return display(await task);
      } catch {
        live.throwIfAborted();
        return unavailable();
      }
    }
    const requestId = queued.id.slice(0, 8);
    pending = controller;
    let result: SchemaView | null | undefined;
    void task.then(
      (view) => {
        result = view;
      },
      () => {
        result = null;
      }
    );
    function waiting(): Page {
      return {
        guard: watched,
        title: 'Schema · approval requested',
        hint: 'a Approvals · ' + requestId + ' · return here after review',
        items: [
          link('Open approved schema', () => {
            live.throwIfAborted();
            if (result === undefined) return waiting();
            pending = undefined;
            return result ? display(result) : unavailable();
          }),
          back(() => target(id)),
        ],
      };
    }
    return waiting();
  }
  function browser(id: string, view: SchemaView): Page {
    const name = short(connections.execution(id).name);
    const lines = [...view.changes, ...schemaLines(view, view.redactions)];
    const time = new Date(view.refreshedAt).toISOString();
    function page(search = '', offset = 0): Page {
      const guard = schemas.guard(view);
      const now = Date.now();
      const stale = view.stale || now >= view.expiresAt || now < view.refreshedAt;
      const title = (stale ? 'STALE · ' : '') + 'Schema · ' + name;
      const needle = search.toLowerCase();
      const matches = needle ? lines.filter((line) => line.toLowerCase().includes(needle)) : lines;
      const age = Math.max(0, Math.floor((now - view.refreshedAt) / 1000));
      const here = () => page(search, offset);
      function detail(line: string, start = 0): Page {
        schemas.guard(view);
        const text = reviewLines([line.slice(start, start + 2048)], 14);
        return {
          guard,
          title,
          hint: 'Refreshed ' + time,
          items: [
            back(here),
            ...text.map((part) => link(part, here)),
            ...(start ? [link('Previous', () => detail(line, start - 2048))] : []),
            ...(start + 2048 < line.length ? [link('Next', () => detail(line, start + 2048))] : []),
          ],
        };
      }
      return {
        guard,
        title,
        hint: matches.length + ' matches · ' + age + 's old · ' + time,
        items: [
          field('Search', search, (value) => page(value.trim().slice(0, 256))),
          { label: 'Refresh now', next: (_, signal) => open(id, 'refresh', signal) },
          link(view.changes.length + ' changes · ' + time, () =>
            detail('Last refresh ' + time + ' · ' + view.changes.length + ' changes')
          ),
          ...matches
            .slice(offset, offset + pageSize)
            .map((line) => link(short(line), () => detail(line))),
          ...(offset ? [link('Previous', () => page(search, offset - pageSize))] : []),
          ...(offset + pageSize < matches.length
            ? [link('Next', () => page(search, offset + pageSize))]
            : []),
          back(() => target(id)),
        ],
      };
    }
    return page();
  }
  return { index, cancel };
}
