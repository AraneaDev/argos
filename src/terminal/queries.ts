import { paintRows } from './paint.js';
import {
  frameColumns,
  frameRoom,
  layoutFrame,
  type Binding,
  type Frame,
  type SidebarNeed,
} from '../ui/frame.js';
import { isDeepStrictEqual } from 'node:util';
import type {
  Cursor,
  ListSource,
  RecordingLevel,
  RecordingPage,
  RecordingTarget,
  Summary,
} from '../activity/recording.js';
import type { ReadResult } from '../service/execute.js';
import type { LocalClient } from '../service/protocol.js';
import { request, type Operations } from '../service/router.js';
import { recordingLabels } from '../ui/activity.js';
import { reviewLines, type Menu } from '../ui/menu.js';
import { cells, fit, printable, type QueryTab } from '../ui/model.js';
import { interactive, type Answers, type Challenge } from '../ui/security.js';

type Connection = RecordingTarget & { name: string };
type Feed = { level: RecordingLevel; entries: Summary[]; next: Cursor | null };
type Original = { cells: { row: number; label: string; value: unknown }[]; remainingMs: number };
type Status = Operations['management.status']['result'];
type Mode = ListSource | 'editor';
type Task = (stop: AbortSignal) => Promise<void>;
interface Host {
  paint(): void;
  run(task: Task): void;
  consent(c: Challenge, stop: AbortSignal): Promise<Answers | null>;
  ask(label: string, value: string, masked: boolean): Promise<string | null>;
  close(): void;
  revoke(reason: string): void;
}
/** Content columns from which an open page sits beside its list: a 140-column terminal. */
const WIDE = 136;
const NO_SIDEBAR: SidebarNeed = { from: Infinity, rows: 0, width: 0 };
const names = { live: 'Live', history: 'History', pins: 'Pins', editor: 'Read-only SQL' };
const modeOf: Record<QueryTab, Mode> = {
  queries: 'history',
  results: 'live',
  editor: 'editor',
  pins: 'pins',
};
const stamp = (at: number) => new Date(at).toISOString().replace('T', ' ').slice(0, 19);
const status = (row: Summary | ReadResult) =>
  [
    row.truncated ? 'Truncated' : '',
    'status' in row && row.status === 'failed' ? 'Failed' : 'OK',
    row.rowCount + (row.rowCount === 1 ? ' row' : ' rows'),
    Math.round(row.elapsedMs) + ' ms',
    row.cached ? 'Cached' : '',
  ]
    .filter(Boolean)
    .join(' · ');

// Vertical, wrapped rows keep long labels and values reachable on a narrow terminal.
function resultLines(row: RecordingPage | ReadResult, offset: number) {
  const page = 'key' in row;
  const rows = page ? row.rows : row.rows.slice(offset, offset + 50);
  const count = page ? row.available : row.rows.length;
  const lines: string[] = [];
  if (page) {
    if (!offset) lines.push(row.sql ? 'SQL · ' + row.sql : 'SQL omitted');
    if (!offset) lines.push(row.path + ' · ' + row.client + ' · ' + stamp(row.at) + ' UTC');
  }
  if (!offset && row.transformed?.length)
    lines.push('Redaction · ' + row.transformed.map((t) => t.label + ' ' + t.action).join(', '));
  if (!rows) lines.push('Results omitted');
  else if (rows.length) {
    lines.push('Rows ' + (offset + 1) + '–' + (offset + rows.length) + ' of ' + count);
    rows.forEach((value, i) => lines.push(offset + i + 1 + '  ' + JSON.stringify(value)));
  }
  if (page) lines.push('Session ' + row.session, 'Query ' + row.key);
  return lines;
}

/** Shared by the standalone terminal and Claude's terminal handoff. No public pane state. */
export function queryWorkspace(client: LocalClient, host: Host) {
  let tab: QueryTab | undefined,
    mode: Mode = 'editor';
  let connections: Connection[] = [],
    selected: Connection | undefined;
  let feed: Feed | undefined, page: RecordingPage | undefined, delivery: ReadResult | undefined;
  let originals: Original | undefined, timer: NodeJS.Timeout | undefined;
  let pending: AbortController | undefined;
  let sql = '',
    message = '',
    help = false,
    at = 0,
    scroll = 0,
    limit = 0,
    body = 0,
    offset = 0;
  let cursors: Cursor[] = [];
  let epoch = 0;
  let revealing: string | undefined;
  const target = () => {
    if (!selected) throw Error('Target unavailable');
    return { id: selected.id, revision: selected.revision };
  };
  const draftAllowed = () => feed?.level === 'full' || feed?.level === 'sql';
  const pinsAllowed = () => feed?.level !== 'off' && feed?.level !== 'ephemeral';
  const source = () => (mode === 'live' ? 'live' : 'history');
  function dismiss() {
    clearTimeout(timer);
    revealing = undefined;
    originals = undefined;
    delivery = undefined;
    page = undefined;
    help = false;
    scroll = offset = 0;
    message = '';
    epoch++;
  }
  function clear() {
    dismiss();
    pending?.abort();
    pending = undefined;
    sql = '';
    at = 0;
    feed = selected = tab = undefined;
    connections = [];
    cursors = [];
  }
  function expireAt(until: number) {
    clearTimeout(timer);
    const ms = until - performance.now();
    if (ms <= 0) throw Error('Expired');
    timer = setTimeout(() => {
      if (revealing) return host.revoke('Expired');
      dismiss();
      if (mode === 'live' && feed) feed.entries = [];
      message = 'Expired · r Refresh';
      host.paint();
    }, ms);
  }
  async function read<T>(operation: string, input: unknown, signal: AbortSignal) {
    const result = await request(client, 'management.read', { operation, input }, signal);
    signal.throwIfAborted();
    return result as T;
  }
  async function open(next: QueryTab, stop: AbortSignal) {
    clear();
    const list = await request(client, 'changes', null, stop);
    stop.throwIfAborted();
    if (list.kind !== 'snapshot') throw Error('Connections unavailable');
    tab = next;
    connections = list.connections.sort((a, b) => a.name.localeCompare(b.name));
    mode = modeOf[next];
  }
  function loadList(stop: AbortSignal) {
    return read<Feed>(
      'activity-list',
      { ...target(), source: mode === 'editor' ? 'live' : mode, before: cursors.at(-1) },
      stop
    );
  }
  function updateList(list: Feed) {
    const key = feed?.entries[at]?.key;
    at = Math.max(
      0,
      list.entries.findIndex((entry) => entry.key === key)
    );
    feed = list;
    if (mode === 'editor') feed.entries = [];
  }
  async function list(stop: AbortSignal, next?: Mode) {
    dismiss();
    if (next) {
      if (mode === 'editor' && next !== mode) sql = '';
      mode = next;
      at = 0;
      feed = undefined;
      cursors = [];
    }
    updateList(await loadList(stop));
  }
  async function loadPage(key: string, index: number, stop: AbortSignal) {
    const result = await read<RecordingPage>(
      'activity-page',
      { ...target(), source: source(), key, offset: index },
      stop
    );
    if (result.level !== feed?.level || result.key !== key) throw Error('Changed');
    return result;
  }
  async function inspect(key: string, index: number, stop: AbortSignal) {
    dismiss();
    const from = performance.now();
    page = await loadPage(key, index, stop);
    if (page.remainingMs !== undefined) expireAt(from + page.remainingMs);
    offset = index;
  }
  async function confirm(operation: string, input: unknown, stop: AbortSignal) {
    const result = await interactive(client, operation, input, (c) => host.consent(c, stop), stop);
    stop.throwIfAborted();
    return result;
  }
  async function reveal(key: string, stop: AbortSignal) {
    let from = 0;
    const result = (await interactive(
      client,
      'activity-reveal',
      { ...target(), key },
      async (c) => {
        revealing = key;
        const answers = await host.consent(c, stop);
        // Subtract the whole confirmation round trip from the service's remaining lifetime.
        from = performance.now();
        return answers;
      },
      stop
    )) as Original;
    const current = await request(client, 'management.status', null, stop);
    stop.throwIfAborted();
    if (!current.authenticated || current.revealId !== key || page?.key !== key)
      throw Error('Expired');
    expireAt(from + result.remainingMs);
    scroll = 0;
    originals = result;
    page.canReveal = false;
  }
  async function cache(stop: AbortSignal) {
    const { id, revision } = target();
    const menu = await read<Menu>('menu', { target: 'clear-cache:' + id + ':' + revision }, stop);
    const item = menu.items.find((i) => i.confirm && i.label === 'Clear cache');
    if (!item) throw Error('Unavailable');
    await confirm('apply', { key: item.key }, stop);
    message = 'Cache cleared';
  }
  // An editor request may block on its own approval. Never occupy the review controls
  // or automatically resubmit a failed read. A new target always cancels the old request.
  async function execute() {
    const job = new AbortController();
    const { signal } = job;
    pending = job;
    try {
      const row = target();
      const result = await request(client, 'editor', { ...row, sql }, signal);
      const current = await request(client, 'management.status', null, signal);
      const list = await request(client, 'changes', null, signal);
      signal.throwIfAborted();
      if (!current.authenticated || list.kind !== 'snapshot' || !matches(list.connections))
        return host.revoke('Changed · select again');
      if (result.isError) message = 'Failed · check SQL, access or approval';
      else {
        delivery = JSON.parse(result.content[0].text) as ReadResult;
        sql = '';
        offset = scroll = 0;
        expireAt(performance.now() + 60000);
      }
    } catch {
      if (!signal.aborted) host.revoke('Read unavailable');
    } finally {
      if (job === pending) {
        pending = undefined;
        host.paint();
      }
    }
  }
  function matches(rows: RecordingTarget[]) {
    return rows.some((r) => r.id === selected?.id && r.revision === selected.revision);
  }
  async function check(
    current: Status,
    rows: RecordingTarget[] | undefined,
    paused: boolean,
    stop: AbortSignal,
    inspected: string | undefined
  ) {
    if (!tab || !selected) return;
    if (rows && !matches(rows)) return host.revoke('Changed · select again');
    if (inspected && inspected === revealing && current.revealId !== inspected)
      return host.revoke('Expired');
    if (paused) return;
    const before = epoch;
    try {
      if (originals) {
        if (!current.revealId || current.revealId !== page?.key) throw Error('Expired');
        return;
      } else if (page) {
        const result = await loadPage(page.key, offset, stop);
        if (epoch !== before) return;
        // Contents are immutable for this key. Only pin, expiry and pruning can change.
        if (
          result.pinned === page?.pinned &&
          result.canReveal === page.canReveal &&
          result.available === page.available &&
          result.truncated === page.truncated
        )
          return;
        page = result;
      } else if (mode !== 'editor') {
        const result = await loadList(stop);
        if (epoch !== before) return;
        if (isDeepStrictEqual(result, feed)) return;
        updateList(result);
      } else return;
      host.paint();
    } catch {
      if (epoch === before && !stop.aborted) host.revoke('Expired or unavailable');
    }
  }
  function action(task: Task) {
    epoch++;
    host.run(async (stop) => {
      try {
        await task(stop);
      } catch (error) {
        if (stop.aborted) return;
        if (error instanceof Error && error.message === 'Cancelled') message = 'Cancelled';
        else host.revoke('Expired or unavailable');
      }
    });
  }
  function move(key: string) {
    const list = !help && !page && !delivery && (!selected || mode !== 'editor');
    const end = list ? (selected ? (feed?.entries.length ?? 0) : connections.length) - 1 : limit;
    const start = list ? at : scroll;
    const next =
      key === 'home'
        ? 0
        : key === 'end'
          ? end
          : key === 'pagedown'
            ? start + body
            : key === 'pageup'
              ? start - body
              : ['down', 'j', 'tab'].includes(key)
                ? start + 1
                : ['up', 'k', 'shift+tab'].includes(key)
                  ? start - 1
                  : start;
    const value = Math.max(0, Math.min(end, next));
    if (list) at = value;
    else scroll = value;
  }
  function press(key: string) {
    message = '';
    if (pending) {
      if (key === 'escape') {
        pending.abort();
        pending = undefined;
        message = 'Cancelled';
      }
      return;
    }
    if (key === '?' || help) {
      if (key === '?' || key === 'escape') {
        help = !help;
        scroll = 0;
      } else move(key);
      return;
    }
    if (!selected) {
      if (key === 'escape') return host.close();
      if (key === 'enter' && connections[at]) {
        selected = connections[at];
        return action((stop) => list(stop, mode));
      }
      if (key === 'r') return action((stop) => open(tab!, stop));
      return move(key);
    }
    if (originals) {
      if (key === 'escape' || key === 'enter')
        return action((stop) => inspect(page!.key, offset, stop));
      return move(key);
    }
    if (page || delivery) {
      const detail = page;
      if (key === 'escape') return delivery ? dismiss() : action((stop) => list(stop));
      if (key === '[' || key === ']') {
        const index =
          key === '['
            ? Math.max(0, offset - 50)
            : detail
              ? detail.next
              : offset + 50 < delivery!.rows.length
                ? offset + 50
                : null;
        if (index === null || index === offset) return;
        if (detail) return action((stop) => inspect(detail.key, index, stop));
        offset = index;
        scroll = 0;
        return;
      }
      if (key === 'p' && detail && pinsAllowed())
        return action(async (stop) => {
          await confirm(
            'activity-pin',
            { ...target(), key: detail.key, pinned: !detail.pinned },
            stop
          );
          await inspect(detail.key, offset, stop);
        });
      if (key === 'v' && detail?.canReveal && mode === 'live')
        return action(async (stop) => {
          try {
            await reveal(detail.key, stop);
          } finally {
            revealing = undefined;
          }
        });
      if (key === 'e' && detail?.sql && draftAllowed())
        return action(async (stop) => {
          await list(stop, 'editor');
          sql = detail.sql!;
          message = 'Sanitized SQL · edit before running';
        });
      return move(key);
    }
    if (key === 'escape' || key === 't') return action((stop) => open(tab!, stop));
    if (key === 'c') return action(cache);
    if (key === 'e' || key === 'l' || key === 'h' || key === 'p') {
      const next = ({ e: 'editor', l: 'live', h: 'history', p: 'pins' } as const)[key];
      if (next === 'editor' || next === 'live' || pinsAllowed())
        return action((stop) => list(stop, next));
      return;
    }
    if (mode === 'editor') {
      if (key === 'enter' || key === 'i')
        return action(async (stop) => {
          const text = await host.ask('Enter SQL · read-only', sql, false);
          stop.throwIfAborted();
          if (text !== null) {
            sql = text;
            scroll = 0;
          }
        });
      if (key === 'r' && sql.trim()) {
        void execute();
        return;
      }
      if (key === 's' && draftAllowed())
        return action(async (stop) => {
          await confirm('activity-draft', { ...target(), sql }, stop);
          message = sql ? 'Draft saved · sanitized' : 'Draft deleted';
        });
      if (key === 'o' && draftAllowed())
        return action(async (stop) => {
          const text = await read<string | null>('activity-draft', target(), stop);
          if (text !== null) {
            sql = text;
            scroll = 0;
          }
          message = text === null ? 'No saved draft' : 'Sanitized draft loaded';
        });
    } else {
      const item = feed?.entries[at];
      if (key === 'enter' && item) return action((stop) => inspect(item.key, 0, stop));
      if (key === 'r') return action((stop) => list(stop, mode));
      if (key === ']' && feed?.next) {
        cursors.push(feed.next);
        return action((stop) => list(stop));
      }
      if (key === '[' && cursors.length) {
        cursors.pop();
        return action((stop) => list(stop));
      }
    }
    move(key);
  }
  function render(width: number, height: number, count: number, notice: string) {
    if (width < 17 || height < 5) return fit('Enlarge terminal', width);
    const badge = count ? 'a Approvals (' + count + ') · ' : '';
    const level = feed ? recordingLabels[feed.level] : '';
    const header = selected
      ? level + ' · ' + names[mode] + ' · ' + selected.name
      : 'Choose connection';
    let title =
      message || badge + (selected ? 'Revision ' + selected.revision : 'Enabled connections');
    const key = (action: string, label: string): Binding => ({ action, label });
    let bindings: Binding[] = [
      key('up', ''),
      key('down', 'Move'),
      key('enter', 'Open'),
      key('b', 'Back'),
      key('r', 'Refresh'),
      key('q', 'Close'),
    ];
    let lines: string[];
    const nav =
      'e Editor · l Live' +
      (pinsAllowed() ? ' · h History · p Pins' : '') +
      ' · c Clear cache · t Target';
    if (help) {
      title = 'Keys · b Back';
      lines = [
        '↑↓ Scroll · PgUp PgDn',
        '[ Prev · ] Next',
        'a Approvals · x Lock',
        'b Back · q Close',
        nav,
      ];
      if (mode === 'editor') {
        lines.push('i Edit · r Run · b Cancel run');
        if (draftAllowed()) lines.push('s Save sanitized draft (empty deletes) · o Open draft');
      } else
        lines.push(
          'Enter Details · r Refresh',
          ...(pinsAllowed() ? ['p Pin or unpin in details'] : []),
          ...(draftAllowed() ? ['e Edit sanitized SQL'] : []),
          'v Reveal eligible live cells once'
        );
      bindings = [key('b', 'Back'), key('q', 'Close')];
    } else if (!selected) {
      lines = connections.map((row) => row.name + ' · revision ' + row.revision);
      if (!lines.length) lines = ['No enabled connections'];
      const focus = connections[at];
      if (focus && cells(printable(focus.name)) + 2 > width - 2)
        title = '…' + reviewLines([focus.name], width - 3).at(-1);
    } else if (pending) {
      lines = ['Running read-only query…', 'a Approvals · b Cancel'];
      bindings = [key('a', 'Approvals'), key('b', 'Cancel')];
    } else if (originals) {
      title = 'Original cells · temporary';
      lines = originals.cells.map(
        (c) => c.row + 1 + '  ' + JSON.stringify(c.label) + ' = ' + JSON.stringify(c.value)
      );
      bindings = [key('b', 'Clear'), key('up', ''), key('down', 'Scroll'), key('q', 'Close')];
    } else if (page || delivery) {
      const row = page ?? delivery!;
      const summary = badge + (page?.pinned ? 'Pinned · ' : '') + status(row);
      title = message || summary;
      lines = resultLines(row, offset);
      if (message || cells(summary) > width) lines.unshift(status(row));
      bindings = [
        ...(page?.canReveal ? [key('v', 'Reveal')] : []),
        ...(page && pinsAllowed() ? [key('p', page.pinned ? 'Unpin' : 'Pin')] : []),
        key('[', 'Prev'),
        key(']', 'Next'),
        key('up', ''),
        key('down', 'Scroll'),
        key('b', 'Back'),
        ...(page?.sql && draftAllowed() ? [key('e', 'Edit SQL')] : []),
      ];
    } else if (mode === 'editor') {
      title =
        message ||
        badge + 'i Edit · r Run' + (draftAllowed() ? ' · s Save draft · o Open draft' : '');
      lines = [sql || 'Enter a query with i', '', nav];
      // A clipped title can hide which connection this is: name it in full.
      if (cells(printable(header)) > width - (width >= 52 ? 10 : 0)) lines.unshift(selected.name);
      bindings = [key('i', 'Edit'), key('r', 'Run'), key('a', 'Approvals'), key('q', 'Close')];
    } else {
      title = message || badge + nav;
      bindings = [
        key('enter', 'Details'),
        ...(cursors.length ? [key('[', 'Prev')] : []),
        ...(feed?.next ? [key(']', 'Next')] : []),
        key('r', 'Refresh'),
        key('b', 'Back'),
        key('q', 'Close'),
      ];
      lines = [];
    }
    bindings.push(key('?', 'Keys'));
    const entries = feed?.entries ?? [];
    const listed = !help && !page && !delivery && (!selected || mode !== 'editor');
    // A wide terminal keeps the history beside the page it opened.
    const beside =
      !!page && !help && !originals && mode !== 'editor' && entries.length > 0 && width >= WIDE;
    const listRows =
      !selected && listed
        ? lines.map((label, i) => ({ id: 'row:' + i, label, selected: i === at }))
        : listed || beside
          ? entries.map((row, i) => ({
              id: 'row:' + i,
              label:
                (row.pinned ? '★ ' : '') +
                row.path +
                ' · ' +
                status(row) +
                ' · ' +
                stamp(row.at) +
                ' UTC',
              selected: i === at,
            }))
          : [];
    const frame: Frame = {
      title: header,
      nav: [],
      listTitle: selected ? names[mode] : 'Connections',
      list: listRows,
      scroll: 0,
      details: [],
      detailScroll: 0,
      focus: listed ? 'list' : 'detail',
      notice: { text: notice || title, warning: !!notice },
      ...(listed && selected && !entries.length
        ? { empty: feed?.level === 'off' ? 'Inspection off' : 'No entries' }
        : {}),
      bindings,
    };
    if (!listed) {
      const room = frameRoom({ ...frame, list: [] }, width, height, 'terminal');
      const column = beside ? frameColumns(width, height, true, NO_SIDEBAR).details : width;
      const wrapped = reviewLines(lines, column - 1);
      body = Math.max(1, room);
      limit = Math.max(0, wrapped.length - body);
      scroll = Math.min(scroll, limit);
      if (limit) frame.status = scroll + 1 + '/' + (limit + 1);
      frame.details = wrapped
        .slice(scroll, scroll + body)
        .map((value) => ({ value, role: 'plain' as const }));
    } else body = Math.max(1, frameRoom(frame, width, height, 'terminal') - 1);
    return paintRows(layoutFrame(frame, width, height, 'terminal')).join('\r\n');
  }
  return {
    active: () => !!tab,
    open,
    clear,
    render,
    press,
    check,
    suspend() {
      epoch++;
      if (mode !== 'editor' && feed) {
        dismiss();
        feed.entries = [];
        message = 'r Refresh';
      }
    },
    destination: () => tab,
    revealing: () => revealing,
  };
}
