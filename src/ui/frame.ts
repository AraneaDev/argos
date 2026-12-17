import { cells, fit, printable, type ScreenRow, type ScreenSegment } from './model.js';

/** What a piece of text is. The terminal and the pane each pick the colour. */
export type Role = NonNullable<ScreenSegment['role']>;
export type Surface = 'terminal' | 'pane';

export interface NavEntry {
  /** The press id, such as `tab:queries` or `section:Groups`. */
  id: string;
  label: string;
  current: boolean;
  group?: string;
}
export interface ListEntry {
  /** The press id, such as `row:3`. */
  id: string;
  label: string;
  tag?: string;
  selected: boolean;
}
export interface DetailLine {
  label?: string;
  value: string;
  /** Makes the line a button with this press id. */
  press?: string;
  /** Overrides the default: a heading for the first unlabelled line, plain after. */
  role?: Role;
}
export interface Binding {
  /** The press key: `up`, `enter`, `escape`, `m` and so on. */
  action: string;
  label: string;
}
/** One view, described by its parts. `layoutFrame` decides where they go. */
export interface Frame {
  title: string;
  count?: number;
  status?: string;
  /** Makes the status a button with this press id. */
  statusPress?: string;
  nav: NavEntry[];
  /** The narrowest width that shows the sidebar; 110 unless set. */
  sidebarFrom?: number;
  listTitle?: string;
  detailsTitle?: string;
  position?: string;
  list: ListEntry[];
  scroll: number;
  details: DetailLine[];
  detailScroll: number;
  focus: 'list' | 'detail';
  notice?: { text: string; warning: boolean };
  empty?: string;
  /** Without a details column, draw the details under the list when there is room. */
  detailsBelow?: boolean;
  bindings: Binding[];
}

const terminalKeys: Record<string, string> = {
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  enter: 'Enter',
  escape: 'Esc',
  'ctrl+u': 'Ctrl+U',
};
// Claude Code keeps arrows, Enter and Escape for itself.
const paneKeys: Record<string, string> = {
  up: 'k',
  down: 'j',
  left: 'h',
  right: 'l',
  enter: 'd',
  escape: 'b',
};
/** The key a person presses for `action` on `surface`. */
export function keyName(action: string, surface: Surface) {
  const names = surface === 'pane' ? paneKeys : terminalKeys;
  return Object.hasOwn(names, action) ? names[action] : action;
}

const SIDEBAR_WIDTH = 110;
const SPLIT_WIDTH = 72;
const GAP = ' │ ';
const ruled = (height: number) => height >= 9;
const bodyRows = (height: number) => Math.max(0, height - 2 - (ruled(height) ? 2 : 0));

/** What the sidebar needs: rows for its entries, headings and gaps, and the widest line. */
export interface SidebarNeed {
  from: number;
  rows: number;
  width: number;
}
/** The main frame's sidebar: twelve views under two headings. */
// The main views' sidebar: its width is pinned by a test against the drawn sidebar.
const MAIN_SIDEBAR: SidebarNeed = { from: SIDEBAR_WIDTH, rows: 15, width: 15 };
function sidebarNeed(frame: Frame): SidebarNeed {
  const groups = new Set(frame.nav.map((e) => e.group).filter((g) => g !== undefined)).size;
  const labels = frame.nav.map((e) => cells(printable(e.label)) + 2);
  return {
    from: frame.sidebarFrom ?? SIDEBAR_WIDTH,
    // A single group may drop its heading; several need theirs and a gap between.
    rows: groups <= 1 ? frame.nav.length : frame.nav.length + groups * 2 - 1,
    width: Math.max(0, ...labels),
  };
}

/** Content widths of each column, 0 when hidden. Dividers come on top. */
export function frameColumns(
  width: number,
  height: number,
  hasDetails: boolean,
  need: SidebarNeed = MAIN_SIDEBAR
) {
  const sidebar =
    need.rows > 0 && width >= need.from && bodyRows(height) >= need.rows
      ? Math.min(24, Math.floor(width * 0.3), need.width)
      : 0;
  const rest = sidebar ? width - sidebar - GAP.length : width;
  const details = hasDetails && width >= SPLIT_WIDTH ? Math.floor(rest * 0.45) : 0;
  const list = details ? rest - details - GAP.length : rest;
  return { sidebar, list, details };
}

/** Break text at spaces into lines no wider than `width`, at most `limit` of them. */
export function wrapText(text: string, width: number, limit = Infinity): string[] {
  const lines: string[] = [];
  let rest = text;
  while (cells(rest) > width && lines.length + 1 < limit) {
    const clipped = fit(rest, width + 1).replace(/…$/u, '');
    const space = clipped.lastIndexOf(' ');
    const part = space > width / 2 ? clipped.slice(0, space) : fit(rest, width).replace(/…$/u, '');
    if (!part) break;
    lines.push(part);
    rest = rest.slice(part.length).trimStart();
  }
  return [...lines, rest];
}

const seg = (text: string, role: Role, press?: string): ScreenSegment => ({
  text,
  role,
  ...(press ? { press: { id: press, label: text } } : {}),
});
/** Clip to `width` and pad with spaces so every column keeps its edge. */
function cell(text: string, width: number) {
  const clipped = fit(text, width);
  return clipped + ' '.repeat(Math.max(0, width - cells(clipped)));
}
/** A label on the left and a tag flush right, inside `width`. */
function spread(left: string, right: string, width: number) {
  const tag = right && width >= 32 && cells(right) + 2 <= width / 2 ? right : '';
  const room = width - (tag ? cells(tag) + 1 : 0);
  return cell(left, room) + (tag ? ' ' + tag : '');
}

function titleRow(frame: Frame, width: number): ScreenSegment[] {
  const branded = width >= 52;
  const logo = branded ? '◈ argos · ' : '';
  const full = printable(frame.title) + (frame.count ? '  ·  ' + frame.count : '');
  const status = frame.status ? printable(frame.status) : '';
  const room = width - cells(logo);
  const fits = (title: string) => !!status && cells(title) + 1 + cells(status) <= room;
  // The title's name has priority, then the status, then the title's count.
  const title = fits(full) || !fits(printable(frame.title)) ? full : printable(frame.title);
  const badge = fits(title) ? status : '';
  const label = cell(title, room - (badge ? cells(badge) + 1 : 0));
  return [
    ...(logo ? [seg('◈ argos', 'heading'), seg(' · ', 'muted')] : []),
    seg(label, 'heading'),
    ...(badge ? [seg(' ', 'plain'), seg(badge, 'secondary', frame.statusPress)] : []),
  ];
}

/** One row of tabs; slides so the current one stays visible. */
function navRow(entries: NavEntry[], width: number, surface: Surface): ScreenSegment[] {
  // Brackets mark the current tab where colour may be missing.
  const texts = entries.map((e) =>
    e.current && surface === 'terminal'
      ? '[' + printable(e.label) + ']'
      : ' ' + printable(e.label) + ' '
  );
  const current = Math.max(
    0,
    entries.findIndex((e) => e.current)
  );
  let first = 0,
    last = texts.length;
  const span = () => texts.slice(first, last).reduce((n, t) => n + cells(t), 0);
  while (last - first > 1 && span() > width) {
    if (current - first > last - 1 - current) first++;
    else last--;
  }
  const out = entries
    .slice(first, last)
    .map((e, i) => seg(fit(texts[first + i], width), e.current ? 'selected' : 'muted', e.id));
  const used = out.reduce((n, s) => n + cells(s.text), 0);
  if (used < width) out.push(seg(' '.repeat(width - used), 'plain'));
  return out;
}

function sidebarLines(entries: NavEntry[], width: number, rows: number): ScreenSegment[] {
  const lines: ScreenSegment[] = [];
  const groups = new Set(entries.map((e) => e.group).filter((g) => g !== undefined)).size;
  const headed = groups > 1 || entries.length + groups <= rows;
  let group: string | undefined;
  for (const e of entries) {
    if (headed && e.group !== undefined && e.group !== group) {
      if (group !== undefined) lines.push(seg(cell('', width), 'plain'));
      lines.push(seg(cell(printable(e.group), width), 'secondary'));
      group = e.group;
    }
    const text = cell((e.current ? '▸ ' : '  ') + printable(e.label), width);
    lines.push(seg(text, e.current ? 'heading' : 'plain', e.id));
  }
  return lines;
}

function listLines(frame: Frame, width: number, rows: number): ScreenSegment[][] {
  const lines: ScreenSegment[][] = [];
  // The heading shows when the list fits under it, or when there is room to spare a row.
  if (frame.listTitle && (rows > frame.list.length || rows >= 6)) {
    const position = frame.position ? printable(frame.position) : '';
    lines.push([seg(spread(printable(frame.listTitle), position, width), 'heading')]);
  }
  if (!frame.list.length && frame.empty) lines.push([seg(cell(frame.empty, width), 'muted')]);
  // Keep the selection in view even when the caller's scroll assumed another height.
  const visible = Math.max(1, rows - lines.length);
  const at = frame.list.findIndex((item) => item.selected);
  let scroll = Math.max(0, Math.min(frame.scroll, frame.list.length - visible));
  if (at >= 0 && at < scroll) scroll = at;
  if (at >= scroll + visible) scroll = at - visible + 1;
  for (const item of frame.list.slice(scroll, scroll + visible)) {
    const label = (item.selected ? '› ' : '  ') + printable(item.label);
    const text = spread(label, item.tag ? printable(item.tag) : '', width);
    lines.push([seg(text, item.selected ? 'selected' : 'plain', item.id)]);
  }
  return lines;
}

function detailLines(frame: Frame, width: number, rows: number): ScreenSegment[][] {
  const title =
    frame.detailsTitle && rows > frame.details.length
      ? [[seg(cell(printable(frame.detailsTitle), width), 'heading')]]
      : [];
  const lines = detailRows(frame, width);
  // detailScroll counts drawn rows, so wrapped lines scroll one row at a time.
  const visible = Math.max(0, rows - title.length);
  const offset = Math.max(0, Math.min(frame.detailScroll, lines.length - visible));
  return [...title, ...lines.slice(offset)];
}

function detailRows(frame: Frame, width: number): ScreenSegment[][] {
  // Labels share one column, at most 14 cells and never more than half the width.
  const labelWidth = Math.min(
    14,
    Math.floor(width / 2),
    Math.max(0, ...frame.details.map((d) => (d.label ? cells(printable(d.label)) + 2 : 0)))
  );
  return frame.details.flatMap((d, i) => {
    const first = i === 0 && !d.label;
    const label = d.label && labelWidth ? cell(printable(d.label), labelWidth) : '';
    const value = cell(printable(d.value), width - cells(label));
    if (d.press) return [[seg(cell(label + value, width), 'accent', d.press)]];
    if (!label && !d.label)
      return wrapText(printable(d.value), width).map((part) => {
        const text = fit(part, width);
        const pad = width - cells(text);
        const role = d.role ?? (first ? 'heading' : 'plain');
        return pad ? [seg(text, role), seg(' '.repeat(pad), 'plain')] : [seg(text, role)];
      });
    return label ? [[seg(label, 'muted'), seg(value, 'plain')]] : [[seg(value, 'plain')]];
  });
}

/**
 * The footer as up to `limit` rows. Bindings without a label join the next
 * one, so `←` and `→ Tabs` read as `←→ Tabs`; what fits on no row is left out.
 */
function footer(
  bindings: Binding[],
  width: number,
  surface: Surface,
  limit: number
): ScreenSegment[][] {
  const groups: { actions: string[]; label: string }[] = [];
  let pending: string[] = [];
  for (const b of bindings) {
    pending.push(b.action);
    if (b.label) {
      groups.push({ actions: pending, label: b.label });
      pending = [];
    }
  }
  if (pending.length) groups.push({ actions: pending, label: '' });
  // Below 32 columns the other keys lose their labels, so every key stays reachable.
  const compact = width < 32;
  const gap = compact ? '  ' : '   ';
  const keys = (g: (typeof groups)[number]) => g.actions.map((a) => keyName(a, surface));
  // Compact keeps only the first label: the main action stays named.
  const named = (g: (typeof groups)[number]) => !!g.label && (!compact || g === groups[0]);
  const size = (g: (typeof groups)[number]) =>
    cells(keys(g).join('')) + (named(g) ? 1 + cells(g.label) : 0);
  const lines: (typeof groups)[] = [[]];
  let used = 0;
  for (const g of groups) {
    const line = lines[lines.length - 1];
    const need = size(g) + (line.length ? gap.length : 0);
    if (used + need <= width || !line.length) {
      line.push(g);
      used += need;
    } else if (lines.length < limit) {
      lines.push([g]);
      used = size(g);
    } else break;
  }
  return lines.map((line) => {
    const out: ScreenSegment[] = [];
    let taken = 0;
    const add = (text: string, role: Role, press?: string) => {
      const clipped = fit(text, width - taken);
      if (!clipped) return;
      out.push(seg(clipped, role, press));
      taken += cells(clipped);
    };
    for (const [i, g] of line.entries()) {
      if (i) add(gap, 'plain');
      const label = named(g) ? ' ' + g.label : '';
      g.actions.forEach((action, k) => {
        const last = k === g.actions.length - 1;
        // A pane button reads as one control, its label included.
        if (surface === 'pane' && last) add(keys(g)[k] + label, 'accent', 'key:' + action);
        else add(keys(g)[k], 'accent', 'key:' + action);
      });
      if (surface === 'terminal' && label) add(label, 'muted');
    }
    if (taken < width) out.push(seg(' '.repeat(width - taken), 'plain'));
    return out;
  });
}

/** Where `layoutFrame` puts things: the columns, body rows and room left beside the notice. */
function measure(frame: Frame, width: number, height: number, surface: Surface) {
  const columns = frameColumns(
    width,
    height,
    frame.details.length > 0 && frame.list.length > 0,
    sidebarNeed(frame)
  );
  const nav = !columns.sidebar && frame.nav.length > 0;
  const rule = ruled(height);
  const keys = footer(frame.bindings, width, surface, height >= 12 ? 2 : 1);
  const body = Math.max(0, height - 1 - Number(nav) - keys.length - (rule ? 2 : 0));
  // A notice never takes the last body row from a list or details.
  const content = frame.list.length > 0 || frame.details.length > 0;
  const lines = Math.min(body >= 8 ? 2 : 1, content ? body - 1 : body);
  const notice =
    frame.notice && lines > 0
      ? wrapText(printable(frame.notice.text), width, lines).map((line) =>
          seg(cell(line, width), frame.notice!.warning ? 'warning' : 'muted')
        )
      : [];
  const room = body - Math.min(body, notice.length);
  return { columns, nav, rule, keys, body, notice, room };
}

/**
 * The largest useful `detailScroll`: drawn detail rows beyond what the frame
 * shows. The reducer clamps with it, so End reaches the last line and no
 * press scrolls past it.
 */
export function detailLimit(frame: Frame, width: number, height: number, surface: Surface) {
  if (width <= 0 || height <= 0) return 0;
  const m = measure(frame, width, height, surface);
  if (m.columns.sidebar && sidebarNeed(frame).rows > m.room)
    return detailLimit({ ...frame, sidebarFrom: Infinity }, width, height, surface);
  const column = m.columns.details || m.columns.list;
  const total = detailRows(frame, column).length;
  const title = frame.detailsTitle && m.room > frame.details.length ? 1 : 0;
  return Math.max(0, total - Math.max(0, m.room - title));
}

/** Lay a frame out for both surfaces. Every row is exactly `width` cells. */
export function layoutFrame(
  frame: Frame,
  width: number,
  height: number,
  surface: Surface
): ScreenRow[] {
  if (width <= 0 || height <= 0) return [];
  const { columns, nav, rule, keys, body, notice, room } = measure(frame, width, height, surface);
  const rows: ScreenRow[] = [{ key: 'title', segments: titleRow(frame, width) }];
  if (nav) rows.push({ key: 'nav', segments: navRow(frame.nav, width, surface) });
  if (rule) rows.push({ key: 'rule-top', segments: [seg('─'.repeat(width), 'divider')] });
  // A sidebar that no longer fits beside the notice folds into the nav row.
  if (columns.sidebar && sidebarNeed(frame).rows > room)
    return layoutFrame({ ...frame, sidebarFrom: Infinity }, width, height, surface);
  const sidebar = columns.sidebar ? sidebarLines(frame.nav, columns.sidebar, room) : [];
  const bare = !frame.list.length && !frame.details.length && !!frame.empty;
  const showDetails =
    !bare && (columns.details > 0 || frame.focus === 'detail' || !frame.list.length);
  // Without a details column, a frame may keep up to a third of the room under its list
  // for the details, after a blank row, as long as the list keeps three rows.
  const below =
    frame.detailsBelow && !columns.details && !showDetails && frame.details.length
      ? detailLines({ ...frame, detailScroll: 0 }, columns.list, Math.floor(room / 3))
      : [];
  const listRoom = below.length && room - below.length - 1 >= 3 ? room - below.length - 1 : room;
  const main =
    columns.details || !showDetails
      ? listLines(frame, columns.list, listRoom)
      : detailLines(frame, columns.list, room);
  if (listRoom < room) main.push([seg(' '.repeat(columns.list), 'plain')], ...below);
  const side = columns.details ? detailLines(frame, columns.details, room) : [];
  for (let i = 0; i < room; i++) {
    const segments: ScreenSegment[] = [];
    if (columns.sidebar) {
      segments.push(sidebar[i] ?? seg(' '.repeat(columns.sidebar), 'plain'));
      segments.push(seg(GAP, 'divider'));
    }
    segments.push(...(main[i] ?? [seg(' '.repeat(columns.list), 'plain')]));
    if (columns.details) {
      segments.push(seg(GAP, 'divider'));
      segments.push(...(side[i] ?? [seg(' '.repeat(columns.details), 'plain')]));
    }
    rows.push({ key: 'body:' + i, segments });
  }
  notice
    .slice(0, body)
    .forEach((line, i) => rows.push({ key: i ? 'notice-' + i : 'notice', segments: [line] }));
  if (rule) rows.push({ key: 'rule-bottom', segments: [seg('─'.repeat(width), 'divider')] });
  keys.forEach((segments, i) => rows.push({ key: i ? 'keys-' + i : 'keys', segments }));
  return rows.slice(Math.max(0, rows.length - height));
}

/** How many body rows `layoutFrame` gives a frame with no sidebar: for pagers that must show every line. */
export function frameRoom(frame: Frame, width: number, height: number, surface: Surface) {
  const probe = { ...frame, list: [], details: [], sidebarFrom: Infinity };
  return layoutFrame(probe, width, height, surface).filter((r) => r.key.startsWith('body:')).length;
}
