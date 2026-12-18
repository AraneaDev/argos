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
/** A stat tile: a figure over its label. The tone colours the figure. */
export interface Tile {
  value: string;
  label: string;
  tone?: 'number' | 'good' | 'bad' | 'warn';
}
/** A table drawn inside the details: a header, a rule and the rows. */
export interface Grid {
  columns: string[];
  rows: string[][];
  /** Right-align these columns. */
  numeric?: boolean[];
}
export interface DetailLine {
  label?: string;
  value: string;
  /** Draws the line as a section title, `icon value ──── right`, with a blank row before and after. */
  section?: {
    icon: string;
    right?: string;
    /** With a grid on the next line: the title counts the rows on screen out of this many. */
    total?: string;
  };
  /** Draws a table in place of the line; `value` is ignored. */
  grid?: Grid;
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
  /** `badge` unless set. */
  statusRole?: Role;
  nav: NavEntry[];
  /** The connections, as chips in the header. The current one is marked. */
  chips?: { label: string; current?: boolean }[];
  /** Stat tiles under the tabs, when the frame is tall enough. */
  tiles?: Tile[];
  listTitle?: string;
  /** The icon before the list title; `≡` unless set. */
  listIcon?: string;
  detailsTitle?: string;
  /** The icon before the details title; `›` unless set. */
  detailsIcon?: string;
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
/** The key a person presses for `action`: the pane takes arrows, Enter and Escape as the terminal does. */
export function keyName(action: string, _surface?: Surface) {
  return Object.hasOwn(terminalKeys, action) ? terminalKeys[action] : action;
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

/** Below this width the details fold under or in place of the list. */
const SPLIT_WIDTH = 72;
/** Between the two columns: blank cells, no divider, as in the Argos 6 pane. */
const GAP = '    ';
const ruled = (height: number) => height >= 9;
/** Tall enough for blank rows around the header and under section titles. */
const spaced = (height: number) => height >= 16;
/** Tall enough for the stat tiles: four rows and a blank row. */
const tiled = (height: number) => height >= 18;
/** Navigation keys sit left in the footer; every other action sits right. */
const NAVIGATION = new Set(['up', 'down', 'left', 'right', 'escape', 'tab', 'shift+tab']);

/** Content widths of the two columns, 0 when the details have no column of their own. */
export function frameColumns(width: number, hasDetails: boolean) {
  if (!hasDetails || width < SPLIT_WIDTH) return { list: width, details: 0 };
  const list = Math.max(28, Math.min(64, Math.floor(width * 0.4)));
  return { list, details: width - list - GAP.length };
}

const blankRow = (width: number): ScreenSegment[] => [seg(' '.repeat(width), 'plain')];
const used = (segments: ScreenSegment[]) => segments.reduce((n, s) => n + cells(s.text), 0);
/** Pad a row of segments to exactly `width` cells. */
function padded(segments: ScreenSegment[], width: number): ScreenSegment[] {
  const n = used(segments);
  return n < width ? [...segments, seg(' '.repeat(width - n), 'plain')] : segments;
}

/** `argos  Title   chip chip chip ……… status`, with the status pinned to the right edge. */
function headerRow(frame: Frame, width: number): ScreenSegment[] {
  const status = frame.status ? ' ' + printable(frame.status) + ' ' : '';
  const logo = width >= 40;
  const space = width - (logo ? 7 : 0);
  const name = printable(frame.title);
  const full = name + (frame.count ? ' · ' + frame.count : '');
  const fits = (title: string) => !!status && cells(title) + 1 + cells(status) <= space;
  // The title's name has priority, then the status, then the title's count.
  const named = fits(full) || !fits(name) ? full : name;
  const badge = fits(named) ? status : '';
  let room = space - (badge ? cells(badge) + 1 : 0);
  const title = fit(named, Math.max(0, room));
  room -= cells(title);
  const out: ScreenSegment[] = logo ? [seg('argos', 'heading'), seg('  ', 'plain')] : [];
  out.push(seg(title, 'secondary'));
  let first = true;
  for (const chip of frame.chips ?? []) {
    const text = ' ' + printable(chip.label) + ' ';
    const lead = first ? '    ' : ' ';
    if (cells(lead + text) > room) break;
    out.push(seg(lead, 'plain'), seg(text, chip.current ? 'tab' : 'chip'));
    room -= cells(lead + text);
    first = false;
  }
  if (!badge) return padded(out, width);
  return [
    ...padded(out, width - cells(badge)),
    seg(badge, frame.statusRole ?? 'badge', frame.statusPress),
  ];
}

/** One row of tabs; slides so the current one stays visible. A group change draws a divider. */
function navRow(entries: NavEntry[], width: number, surface: Surface): ScreenSegment[] {
  // Brackets mark the current tab where colour may be missing.
  const texts = entries.map((e) =>
    e.current && surface === 'terminal'
      ? '[' + printable(e.label) + ']'
      : ' ' + printable(e.label) + ' '
  );
  const SEP = '  │  ';
  const sep = (i: number, first: number) =>
    i > first && entries[i].group !== entries[i - 1].group ? SEP : ' ';
  const current = Math.max(
    0,
    entries.findIndex((e) => e.current)
  );
  let first = 0,
    last = texts.length;
  const span = () =>
    texts
      .slice(first, last)
      .reduce((n, t, k) => n + cells(t) + (k ? cells(sep(first + k, first)) : 0), 0);
  while (last - first > 1 && span() > width) {
    if (current - first > last - 1 - current) first++;
    else last--;
  }
  const out: ScreenSegment[] = [];
  for (let i = first; i < last; i++) {
    if (i > first) out.push(seg(sep(i, first), 'divider'));
    const e = entries[i];
    const role: Role = e.current
      ? 'tab'
      : e.group && e.group !== entries[0].group
        ? 'muted'
        : 'plain';
    out.push(seg(fit(texts[i], width - used(out)), role, e.id));
  }
  return padded(out, width);
}

const tone = (t: Tile['tone']): Role =>
  t === 'good' ? 'good' : t === 'bad' ? 'bad' : t === 'warn' ? 'warning' : 'number';

/** The stat tiles as a box: a figure and a label per tile, as many tiles as fit 14 cells each. */
function tileRows(tiles: Tile[], width: number): ScreenSegment[][] {
  const n = Math.min(tiles.length, Math.floor((width - 1) / 15));
  if (n <= 0) return [];
  const inner = width - (n + 1);
  const base = Math.floor(inner / n);
  const widths = tiles.slice(0, n).map((_, i) => (i < n - 1 ? base : inner - base * (n - 1)));
  const line = (l: string, m: string, r: string) => [
    seg(l + widths.map((w) => '─'.repeat(w)).join(m) + r, 'divider'),
  ];
  const cellsRow = (pick: (t: Tile) => [string, Role]) => {
    const out: ScreenSegment[] = [seg('│', 'divider')];
    tiles.slice(0, n).forEach((t, i) => {
      const [text, role] = pick(t);
      const shown = fit('  ' + printable(text), widths[i] - 1);
      out.push(
        seg(shown, role),
        seg(' '.repeat(widths[i] - cells(shown)), 'plain'),
        seg('│', 'divider')
      );
    });
    return out;
  };
  return [
    line('┌', '┬', '┐'),
    cellsRow((t) => [t.value, tone(t.tone)]),
    cellsRow((t) => [t.label, 'muted']),
    line('└', '┴', '┘'),
  ];
}

/** A section title: `icon name ──────── right`, the rule running to the right edge. */
function sectionRow(icon: string, name: string, right: string, width: number): ScreenSegment[] {
  const head = icon ? icon + ' ' : '';
  const tail = right ? ' ' + printable(right) : '';
  const title = fit(printable(name), Math.max(1, width - cells(head) - 1));
  const fill = width - cells(head) - cells(title) - 1 - cells(tail);
  const out: ScreenSegment[] = [];
  if (head) out.push(seg(icon, 'accent'), seg(' ', 'plain'));
  out.push(seg(title, 'heading'));
  if (fill >= 2)
    out.push(
      seg(' ' + '─'.repeat(fill - (tail ? 0 : 0)), 'divider'),
      ...(tail ? [seg(tail, 'muted')] : [])
    );
  else if (width - used(out) >= 2)
    out.push(seg(' ' + '─'.repeat(width - used(out) - 1), 'divider'));
  return padded(out, width).slice(0);
}

/** The title rows over a column: the section row and, when there is room, a blank row. */
function titleBlock(icon: string, name: string, right: string, width: number, height: number) {
  const rows = [sectionRow(icon, name, right, width)];
  if (spaced(height)) rows.push(blankRow(width));
  return rows;
}

function listLines(frame: Frame, width: number, rows: number, height: number): ScreenSegment[][] {
  const lines: ScreenSegment[][] = [];
  // The heading shows when the list fits under it, or when there is room to spare a row.
  if (frame.listTitle && (rows > frame.list.length + 1 || rows >= 6)) {
    const position = frame.position ? printable(frame.position) : '';
    lines.push(
      ...titleBlock(frame.listIcon ?? '≡', printable(frame.listTitle), position, width, height)
    );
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

function detailTitleRows(frame: Frame, width: number, rows: number, height: number) {
  return frame.detailsTitle && rows > frame.details.length
    ? titleBlock(frame.detailsIcon ?? '›', printable(frame.detailsTitle), '', width, height)
    : [];
}

function detailLines(
  frame: Frame,
  width: number,
  rows: number,
  height: number,
  whole = false
): ScreenSegment[][] {
  const title = detailTitleRows(frame, width, rows, height);
  const blocks = detailBlocks(frame, width, height);
  const lines = blocks.flat();
  // detailScroll counts drawn rows, so wrapped lines scroll one row at a time.
  const visible = Math.max(0, rows - title.length);
  const offset = Math.max(0, Math.min(frame.detailScroll, lines.length - visible));
  const end = whole ? lines.length : offset + visible;
  let start = 0;
  frame.details.forEach((d, i) => {
    const grid = frame.details[i + 1]?.grid;
    if (d.section?.total !== undefined && grid) {
      // The grid opens with its column names and a rule.
      const data = start + blocks[i].length + 2;
      const first = Math.max(data, offset);
      const last = Math.min(data + grid.rows.length, end);
      const right =
        (last > first ? first - data + 1 + '–' + (last - data) + ' of ' : '') + d.section.total;
      lines[start + (i > 0 ? 1 : 0)] = sectionRow(d.section.icon, d.value, right, width);
    }
    start += blocks[i].length;
  });
  return [...title, ...lines.slice(offset)];
}

/** A table that keeps every row inside `width`: columns that do not fit are left out, long cells clipped. */
function gridRows(grid: Grid, width: number): ScreenSegment[][] {
  const gap = 2;
  const want = grid.columns.map((c, i) =>
    Math.min(
      40,
      Math.max(cells(printable(c)), ...grid.rows.map((r) => cells(printable(r[i] ?? ''))))
    )
  );
  const shown: number[] = [];
  let total = 0;
  for (let i = 0; i < want.length; i++) {
    const need = Math.max(1, want[i]) + (shown.length ? gap : 0);
    if (total + need > width) break;
    shown.push(i);
    total += need;
  }
  if (!shown.length && want.length) shown.push(0);
  const sizes = shown.map((i) => Math.min(Math.max(1, want[i]), width));
  const line = (values: string[], role: Role, align: boolean) => {
    const out: ScreenSegment[] = [];
    shown.forEach((i, k) => {
      const v = fit(printable(values[i] ?? ''), sizes[k]);
      const padding = ' '.repeat(sizes[k] - cells(v));
      const right = align && grid.numeric?.[i];
      if (k) out.push(seg(' '.repeat(gap), 'plain'));
      out.push(seg(right ? padding + v : v + padding, role));
    });
    return padded(out, width).slice(0);
  };
  const header = line(grid.columns, 'heading', true);
  const rule = padded(
    shown.flatMap((_, k) => [
      ...(k ? [seg(' '.repeat(gap), 'plain')] : []),
      seg('─'.repeat(sizes[k]), 'divider'),
    ]),
    width
  );
  return [header, rule, ...grid.rows.map((r) => line(r, 'plain', true))];
}

function detailRows(frame: Frame, width: number, height = 0): ScreenSegment[][] {
  return detailBlocks(frame, width, height).flat();
}

/** The drawn rows of every detail line, one block per line. */
function detailBlocks(frame: Frame, width: number, height: number): ScreenSegment[][][] {
  // Labels share one column, at most 14 cells and never more than half the width.
  const labelWidth = Math.min(
    14,
    Math.floor(width / 2),
    Math.max(0, ...frame.details.map((d) => (d.label ? cells(printable(d.label)) + 2 : 0)))
  );
  return frame.details.map((d, i) => {
    if (d.section) {
      const rows = i > 0 ? [blankRow(width)] : [];
      rows.push(
        ...titleBlock(d.section.icon, printable(d.value), d.section.right ?? '', width, height)
      );
      return rows;
    }
    if (d.grid) return gridRows(d.grid, width);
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

type KeyGroup = { actions: string[]; label: string };
/**
 * The footer as up to `limit` rows. Bindings without a label join the next
 * one, so `←` and `→ Tabs` read as `←→ Tabs`. Navigation keys sit left and
 * actions right on one row when both fit; otherwise they flow in order and
 * what fits on no row is left out.
 */
function footer(
  bindings: Binding[],
  width: number,
  surface: Surface,
  limit: number
): ScreenSegment[][] {
  const groups: KeyGroup[] = [];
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
  const gap = compact ? '  ' : '    ';
  const keys = (g: KeyGroup) => g.actions.map((a) => keyName(a, surface));
  // Compact keeps only the first label: the main action stays named.
  const named = (g: KeyGroup) => !!g.label && (!compact || g === groups[0]);
  const size = (g: KeyGroup) => cells(keys(g).join('')) + (named(g) ? 1 + cells(g.label) : 0);
  const draw = (line: KeyGroup[], room: number) => {
    const out: ScreenSegment[] = [];
    let taken = 0;
    const add = (text: string, role: Role, press?: string) => {
      const clipped = fit(text, room - taken);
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
      if (surface === 'terminal' && label) add(label, 'accent');
    }
    return out;
  };
  const left = groups.filter((g) => g.actions.every((a) => NAVIGATION.has(a)));
  const right = groups.filter((g) => !left.includes(g));
  const span = (line: KeyGroup[]) =>
    line.reduce((n, g, i) => n + size(g) + (i ? gap.length : 0), 0);
  if (left.length && right.length && span(left) + gap.length + span(right) <= width) {
    const l = draw(left, width);
    const r = draw(right, width - used(l) - gap.length);
    return [[...padded(l, width - used(r)), ...r]];
  }
  const lines: KeyGroup[][] = [[]];
  let taken = 0;
  for (const g of groups) {
    const line = lines[lines.length - 1];
    const need = size(g) + (line.length ? gap.length : 0);
    if (taken + need <= width || !line.length) {
      line.push(g);
      taken += need;
    } else if (lines.length < limit) {
      lines.push([g]);
      taken = size(g);
    } else break;
  }
  return lines.map((line) => padded(draw(line, width), width));
}

/** Where `layoutFrame` puts things: the columns, the rows above and below the body, and the body's room. */
function measure(frame: Frame, width: number, height: number, surface: Surface) {
  const columns = frameColumns(width, frame.details.length > 0 && frame.list.length > 0);
  const nav = frame.nav.length > 0;
  const rule = ruled(height);
  const space = spaced(height);
  const keys = footer(frame.bindings, width, surface, height >= 12 ? 2 : 1);
  const tiles = frame.tiles?.length && tiled(height) ? tileRows(frame.tiles, width) : [];
  const top =
    1 +
    (space ? 1 : 0) +
    Number(nav) +
    (rule ? 1 : 0) +
    (space ? 1 : 0) +
    (tiles.length ? tiles.length + 1 : 0);
  const bottom = keys.length + (rule ? 1 : 0) + (space && rule ? 1 : 0);
  const body = Math.max(0, height - top - bottom);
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
  return { columns, nav, rule, space, keys, tiles, body, notice, room };
}

/**
 * The largest useful `detailScroll`: drawn detail rows beyond what the frame
 * shows. The reducer clamps with it, so End reaches the last line and no
 * press scrolls past it.
 */
export function detailLimit(frame: Frame, width: number, height: number, surface: Surface) {
  if (width <= 0 || height <= 0) return 0;
  const m = measure(frame, width, height, surface);
  const column = m.columns.details || m.columns.list;
  const total = detailRows(frame, column, height).length;
  const title = detailTitleRows(frame, column, m.room, height).length;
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
  const { columns, nav, rule, space, keys, tiles, body, notice, room } = measure(
    frame,
    width,
    height,
    surface
  );
  const rows: ScreenRow[] = [{ key: 'title', segments: headerRow(frame, width) }];
  if (space) rows.push({ key: 'gap-top', segments: blankRow(width) });
  if (nav) rows.push({ key: 'nav', segments: navRow(frame.nav, width, surface) });
  if (rule) rows.push({ key: 'rule-top', segments: [seg('─'.repeat(width), 'divider')] });
  if (space) rows.push({ key: 'gap-nav', segments: blankRow(width) });
  if (tiles.length) {
    tiles.forEach((segments, i) => rows.push({ key: 'tiles-' + i, segments }));
    rows.push({ key: 'gap-tiles', segments: blankRow(width) });
  }
  const bare = !frame.list.length && !frame.details.length && !!frame.empty;
  const showDetails =
    !bare && (columns.details > 0 || frame.focus === 'detail' || !frame.list.length);
  // Without a details column, a frame may keep up to a third of the room under its list
  // for the details, after a blank row, as long as the list keeps three rows.
  const below =
    frame.detailsBelow && !columns.details && !showDetails && frame.details.length
      ? detailLines({ ...frame, detailScroll: 0 }, columns.list, Math.floor(room / 3), height, true)
      : [];
  const listRoom = below.length && room - below.length - 1 >= 3 ? room - below.length - 1 : room;
  const main =
    columns.details || !showDetails
      ? listLines(frame, columns.list, listRoom, height)
      : detailLines(frame, columns.list, room, height);
  if (listRoom < room) main.push(blankRow(columns.list), ...below);
  const side = columns.details ? detailLines(frame, columns.details, room, height) : [];
  for (let i = 0; i < room; i++) {
    const segments: ScreenSegment[] = [...(main[i] ?? blankRow(columns.list))];
    if (columns.details) {
      segments.push(seg(GAP, 'plain'));
      segments.push(...(side[i] ?? blankRow(columns.details)));
    }
    rows.push({ key: 'body:' + i, segments });
  }
  notice
    .slice(0, body)
    .forEach((line, i) => rows.push({ key: i ? 'notice-' + i : 'notice', segments: [line] }));
  if (space && rule) rows.push({ key: 'gap-bottom', segments: blankRow(width) });
  if (rule) rows.push({ key: 'rule-bottom', segments: [seg('─'.repeat(width), 'divider')] });
  keys.forEach((segments, i) => rows.push({ key: i ? 'keys-' + i : 'keys', segments }));
  return rows.slice(Math.max(0, rows.length - height));
}

/** How many body rows `layoutFrame` gives a frame: for pagers that must show every line. */
export function frameRoom(frame: Frame, width: number, height: number, surface: Surface) {
  const probe = { ...frame, list: [], details: [] };
  return layoutFrame(probe, width, height, surface).filter((r) => r.key.startsWith('body:')).length;
}
