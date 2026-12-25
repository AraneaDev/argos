import {
  header,
  isRoomy as hasRoom,
  MARKS,
  tabs as kitTabs,
  tiles as kitTiles,
  type Row as KitRow,
  type State,
} from './kit/parts.js';
import { cells, fit, printable, type ScreenRow, type ScreenSegment } from './model.js';

/** What a piece of text is. The terminal and the pane each pick the colour. */
export type Role = NonNullable<ScreenSegment['role']>;
export type Surface = 'terminal' | 'pane';

export interface NavEntry {
  /** The press id, such as `tab:queries` or `section:Groups`. */
  id: string;
  label: string;
  current: boolean;
}
export interface ListEntry {
  /** The press id, such as `row:3`. */
  id: string;
  label: string;
  tag?: string;
  selected: boolean;
  /** Entries of one group stand together under this title. */
  group?: string;
  /** Lines up what follows the name in `name · more` with the other aligned entries of its group. */
  aligned?: boolean;
}
/** A stat tile: a figure and its label, `label · remark` when there is more to say. The tone colours its edge. */
export interface Tile {
  value: string;
  label: string;
  tone?: 'number' | 'good' | 'bad' | 'warn';
}
/** A table drawn inside the details: the column names and the rows. */
export interface Grid {
  columns: string[];
  rows: string[][];
  /** Right-align these columns. */
  numeric?: boolean[];
}
export interface DetailLine {
  label?: string;
  value: string;
  /** Draws the line as a section title, `VALUE  right`, with a blank row before it. */
  section?: {
    right?: string;
    /** With a grid on the next line: the title counts the rows on screen out of this many. */
    total?: string;
  };
  /** Draws a table in place of the line; `value` is ignored. */
  grid?: Grid;
  /** The value in pieces, each in a role of its own. They make up exactly `value`. */
  parts?: { text: string; role: Role }[];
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
  /** What the status says about things: `neutral` unless set. */
  statusState?: State;
  nav: NavEntry[];
  /** What the header says after the title. */
  about?: string;
  /** Stat tiles under the tabs, when the frame is tall enough. */
  tiles?: Tile[];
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
  enter: 'enter',
  escape: 'esc',
  'ctrl+u': 'ctrl+u',
};
/** The key a person presses for `action`: the pane takes arrows, Enter and Escape as the terminal does. */
export function keyName(action: string) {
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
/** Below this width the details fold under or in place of the list. */
const SPLIT_WIDTH = 72;
/** Between the two columns. */
const GAP = '  ';
/** Tall enough for a blank row under the header and the tabs and over the keys. */
const apart = (height: number) => height >= 12;
/** Tall enough for the stat tiles. */
const tiled = (height: number) => height >= 18;
/** The size counts the margins, which the caller leaves out of `width`. */
const roomy = (width: number, height: number) => hasRoom(width + 4, height);
/** The cells from the edge of a row or a panel to its text. */
const reachOf = (width: number, height: number) => (roomy(width, height) ? 3 : 2);
/** The cells a frame with details alone has for a line of text. */
export const frameText = (width: number, height: number) =>
  Math.max(1, width - 2 * reachOf(width, height));
/** The margin at either side of the pane. The terminal keeps its own (`terminalLayout`). */
export const paneMargin = (width: number, height: number) => (hasRoom(width, height) ? 2 : 1);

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

/** Text on a ground, with an edge at its left: every row of a list and of a panel. */
function edged(
  segments: ScreenSegment[],
  width: number,
  reach: number,
  look: { fill?: ScreenSegment['fill']; edge?: ScreenSegment['tone']; press?: string }
): ScreenSegment[] {
  const { fill, edge, press } = look;
  const on = <T extends ScreenSegment>(s: T): T => (fill ? { ...s, fill } : s);
  const start = Math.min(reach, width);
  const room = Math.max(0, width - 2 * start);
  return [
    { ...seg(edge ? '▎' : ' ', 'plain'), ...(edge ? { tone: edge } : {}) },
    seg(' '.repeat(start - 1), 'plain'),
    // The button of a row is its text alone.
    ...(room
      ? padded(
          press
            ? segments.map((s) =>
                s.text.trim() ? { ...s, press: { id: press, label: s.text } } : s
              )
            : segments,
          room
        )
      : []),
    seg(' '.repeat(Math.max(0, width - start - room)), 'plain'),
  ].map(on);
}

/** The kit's rows as this frame's. A press goes along as its id. */
const fromKit = (row: KitRow<string>, width: number): ScreenSegment[] =>
  padded(
    row.map(({ text, tone, fill, bold, press }) => ({
      text,
      role: fill === 'selected' ? 'tab' : 'plain',
      ...(tone ? { tone } : {}),
      ...(fill ? { fill } : {}),
      ...(bold ? { bold } : {}),
      ...(press ? { press: { id: press, label: text } } : {}),
    })),
    width
  );

/** `眼  argos  Title · 12 · about ……… ● status`, with the status pinned to the right edge. */
function headerRow(
  frame: Pick<Frame, 'title' | 'count' | 'about' | 'status' | 'statusState' | 'statusPress'>,
  width: number
): ScreenSegment[] {
  const text = printable(frame.status ?? '');
  const end = text ? cells(text) + 4 : 0;
  const bare = printable(frame.title);
  const counted = bare + (frame.count ? ' · ' + frame.count : '');
  // Too narrow for everything: the count goes first, then the tool's name, then the status.
  const title = 11 + cells(counted) + end <= width ? counted : bare;
  const about = frame.about ? ' · ' + printable(frame.about) : '';
  const status = { state: frame.statusState ?? 'neutral', text };
  const own = { mark: MARKS.argos, name: 'argos', status };
  if (width < 11 + cells(title) + end) {
    const left = width - end >= cells(title) ? width - end : width;
    const row = [{ ...seg(fit(title, left), 'plain'), bold: true }];
    if (left === width) return padded(row, width);
    const [sign] = header({ ...own, context: '' }, 40).slice(-1);
    return [
      ...padded(row, width - end + 2),
      { ...seg(sign.text, 'plain', frame.statusPress), tone: sign.tone },
    ];
  }
  const row = fromKit(header({ ...own, context: title + about }, width), width);
  if (!text) return padded(row.slice(0, -1), width);
  if (frame.statusPress)
    row[row.length - 1] = {
      ...row[row.length - 1],
      press: { id: frame.statusPress, label: text },
    };
  return row;
}

/** One row of tabs; slides so the current one stays visible. */
function navRow(entries: NavEntry[], width: number): ScreenSegment[] {
  const items = entries.map((e) => ({ label: printable(e.label), press: e.id }));
  const at = Math.max(
    0,
    entries.findIndex((e) => e.current)
  );
  const press = entries.length ? { id: entries[at].id, label: items[at].label } : undefined;
  return fromKit(kitTabs(items, at, width), width).map((s) =>
    s.role === 'tab' && press ? { ...s, press } : s
  );
}

const states: Record<NonNullable<Tile['tone']>, State> = {
  number: 'neutral',
  good: 'fine',
  warn: 'look',
  bad: 'wrong',
};
/** The stat tiles, four at most. */
function tileRows(tiles: Tile[], width: number, height: number): ScreenSegment[][] {
  const items = tiles.slice(0, 4).map((t) => {
    const [label, ...more] = printable(t.label).split(' · ');
    return {
      label,
      figure: printable(t.value),
      remark: more.join(' · '),
      state: states[t.tone ?? 'number'],
    };
  });
  // Two rows of tiles leave a list no room in a small window.
  if (width < 60 && height < 32) return [];
  return kitTiles(items, width, { roomy: roomy(width, height) && width >= 72 }).map((row) =>
    fromKit(row, width)
  );
}

/** A section title in capitals, what goes with it after it. */
function sectionRow(name: string, right: string, width: number): ScreenSegment[] {
  const title = fit(printable(name).toUpperCase(), width);
  const note = right ? '  ' + printable(right) : '';
  const out: ScreenSegment[] = [seg(title, 'heading')];
  if (note && cells(title) + cells(note) <= width) out.push(seg(note, 'muted'));
  return padded(out, width);
}

/** The title rows over a column: the title and, where there is room, a blank row. */
function titleBlock(name: string, right: string, width: number, air: boolean) {
  const rows = [sectionRow(name, right, width)];
  if (air) rows.push(blankRow(width));
  return rows;
}

/** An entry's text: its name, then what it says about itself in quiet, and its tag at the right. */
function entryRow(item: ListEntry, width: number, column: number): ScreenSegment[] {
  const tag = item.tag && width >= 26 ? printable(item.tag) : '';
  const shown = tag && cells(tag) + 2 <= width * 0.6 ? tag : '';
  const room = width - (shown ? cells(shown) + 2 : 0);
  const label = printable(item.label);
  const split = item.aligned && column ? label.indexOf(' · ') : -1;
  if (split >= 0) {
    const name = cell(label.slice(0, split), column);
    const value = seg(fit(label.slice(split + 3), room - column), 'muted');
    const row = padded([seg(name, item.selected ? 'selected' : 'plain'), value], room);
    return shown ? [...row, seg('  ', 'plain'), seg(shown, 'muted')] : row;
  }
  const text = fit(label, room);
  const at = text.indexOf(' · ');
  const name = at < 0 ? text : text.slice(0, at);
  const out = [seg(name, item.selected ? 'selected' : 'plain')];
  if (at >= 0) out.push(seg(text.slice(at), 'muted'));
  return shown ? [...padded(out, width - cells(shown)), seg(shown, 'muted')] : padded(out, width);
}

function listLines(frame: Frame, width: number, rows: number, height: number, air: boolean) {
  const reach = reachOf(air ? Infinity : 0, height);
  const text = Math.max(1, width - 2 * reach);
  const lines: ScreenSegment[][] = [];
  const plain = (segments: ScreenSegment[]) => edged(segments, width, reach, {});
  // The heading shows when the list fits under it, or when there is room to spare a row.
  if (frame.listTitle && (rows > frame.list.length + 1 || rows >= 6)) {
    const position = frame.position ? printable(frame.position) : '';
    lines.push(...titleBlock(frame.listTitle, position, text, air && rows >= 8).map(plain));
  }
  if (!frame.list.length && frame.empty)
    lines.push(
      ...wrapText(printable(frame.empty), text, 3).map((t) => plain([seg(fit(t, text), 'muted')]))
    );
  // Each entry with the titles that go over it. The first group's title needs no blank row.
  const groups = frame.list.some((item) => item.group);
  // Where the values of a group's entries start, if every one of them fits when lined up.
  const starts = new Map<string | undefined, number>();
  for (const group of new Set(frame.list.map((item) => item.group))) {
    const pairs = frame.list
      .filter((item) => item.group === group && item.aligned && item.label.includes(' · '))
      .map(({ label, tag }) => {
        const [name, ...more] = printable(label).split(' · ');
        return [cells(name) + 2, cells(more.join(' · ')) + (tag ? cells(printable(tag)) + 2 : 0)];
      });
    const start = Math.max(0, ...pairs.map(([name]) => name));
    if (pairs.every(([, more]) => start + more <= text)) starts.set(group, start);
  }
  type Line = { row: ScreenSegment[]; at?: number };
  const all: Line[] = [];
  let stripe = 0;
  frame.list.forEach((item, i) => {
    if (groups && (i === 0 || item.group !== frame.list[i - 1].group)) {
      if (i > 0) all.push({ row: blankRow(width) });
      if (item.group) all.push({ row: plain(sectionRow(item.group, '', text)) });
      stripe = 0;
    }
    const look = item.selected
      ? { fill: 'selected' as const, edge: 'accent' as const }
      : stripe % 2
        ? { fill: 'stripe' as const }
        : {};
    stripe++;
    const row = edged(entryRow(item, text, starts.get(item.group) ?? 0), width, reach, {
      ...look,
      press: item.id,
    });
    all.push({ row, at: i });
  });
  // Keep the selection in view even when the caller's scroll assumed another height.
  const visible = Math.max(1, rows - lines.length);
  const at = all.findIndex((line) => line.at !== undefined && frame.list[line.at].selected);
  const first = all.findIndex((line) => line.at === Math.max(0, frame.scroll));
  let scroll = Math.max(0, Math.min(groups ? 0 : first, all.length - visible));
  if (at >= 0 && at < scroll) scroll = at;
  if (at >= scroll + visible) scroll = at - visible + 1;
  // Near an end the rest of it comes along, so its title or its last entry shows too.
  if (groups && at >= 0 && all.length - at <= Math.floor(visible / 2))
    scroll = Math.max(scroll, all.length - visible);
  // A cut list says so on its first and last row, unless it has too few rows to spare.
  const hints = visible >= 5 && all.length > visible;
  if (hints && at >= 0) {
    if (at <= scroll) scroll = Math.max(0, at - 1);
    else if (at >= scroll + visible - 1) scroll = Math.min(all.length, at + 2) - visible;
  }
  const end = scroll + visible;
  const out = all.slice(scroll, end).map((line) => line.row);
  const more = (hidden: Line[], arrow: string) => {
    const count = hidden.filter((line) => line.at !== undefined).length;
    return plain([seg(fit(count + ' more ' + arrow, text), 'muted')]);
  };
  if (hints && scroll > 0) out[0] = more(all.slice(0, scroll + 1), '↑');
  if (hints && end < all.length) out[visible - 1] = more(all.slice(end - 1), '↓');
  return [...lines, ...out];
}

/** The cells inside a details panel `width` wide, and the rows it keeps for itself. */
function panelOf(width: number, height: number, air: boolean) {
  const reach = reachOf(air ? Infinity : 0, height);
  return { reach, text: Math.max(1, width - 2 * reach), rows: air ? 2 : 0 };
}

function detailTitleRows(frame: Frame, width: number, rows: number, air: boolean) {
  return frame.detailsTitle && rows > frame.details.length
    ? titleBlock(frame.detailsTitle, '', width, air)
    : [];
}

/** The details as a panel of at most `rows` rows. Its edge lights up while it has the keys. */
function detailLines(
  frame: Frame,
  width: number,
  rows: number,
  height: number,
  air: boolean
): { key: string; row: ScreenSegment[] }[] {
  const panel = panelOf(width, height, air);
  const room = Math.max(0, rows - panel.rows);
  const title = detailTitleRows(frame, panel.text, room, air);
  const blocks = detailBlocks(frame, panel.text);
  const lines = blocks.flat();
  // detailScroll counts drawn rows, so wrapped lines scroll one row at a time.
  const visible = Math.max(0, room - title.length);
  const offset = Math.max(0, Math.min(frame.detailScroll, lines.length - visible));
  const end = offset + visible;
  let start = 0;
  frame.details.forEach((d, i) => {
    const grid = frame.details[i + 1]?.grid;
    if (d.section?.total !== undefined && grid) {
      // The grid opens with its column names.
      const data = start + blocks[i].length + 1;
      const first = Math.max(data, offset);
      const last = Math.min(data + grid.rows.length, end);
      const right =
        (last > first ? first - data + 1 + '–' + (last - data) + ' of ' : '') + d.section.total;
      lines[start + (i > 0 ? 1 : 0)] = sectionRow(d.value, right, panel.text);
    }
    start += blocks[i].length;
  });
  if (rows <= 0 || !(title.length + lines.length)) return [];
  const edge =
    frame.focus === 'detail' && frame.list.length
      ? 'accent'
      : frame.statusState === 'look' && !frame.nav.length
        ? 'look'
        : 'second';
  const framed = (segments: ScreenSegment[]) =>
    edged(segments, width, panel.reach, { fill: 'panel', edge });
  const blank = { key: 'air', row: framed(blankRow(panel.text)) };
  const body = [...title, ...lines.slice(offset, end)].map((r) => ({
    key: 'line',
    row: framed(r),
  }));
  return air ? [blank, ...body, blank] : body;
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
  const names = line(
    grid.columns.map((c) => c.toUpperCase()),
    'heading',
    true
  );
  return [names, ...grid.rows.map((r) => line(r, 'plain', true))];
}

function detailRows(frame: Frame, width: number): ScreenSegment[][] {
  return detailBlocks(frame, width).flat();
}

/** The drawn rows of every detail line, one block per line. */
function detailBlocks(frame: Frame, width: number): ScreenSegment[][][] {
  // Labels share one column, at most 14 cells and never more than half the width.
  const labelWidth = Math.min(
    14,
    Math.floor(width / 2),
    Math.max(0, ...frame.details.map((d) => (d.label ? cells(printable(d.label)) + 2 : 0)))
  );
  return frame.details.map((d, i) => {
    if (d.section) {
      const rows = i > 0 ? [blankRow(width)] : [];
      rows.push(sectionRow(d.value, d.section.right ?? '', width));
      return rows;
    }
    if (d.parts)
      return [
        padded(
          d.parts.map((part) => seg(part.text, part.role)),
          width
        ),
      ];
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
    if (!label) return [[seg(value, 'plain')]];
    return wrapText(printable(d.value), Math.max(1, width - labelWidth)).map((part, k) => [
      seg(k ? ' '.repeat(labelWidth) : label, 'muted'),
      seg(cell(part, width - labelWidth), d.role ?? 'plain'),
    ]);
  });
}

type KeyGroup = { actions: string[]; label: string };
/**
 * The footer as up to `limit` rows, every key as `key: what it does`. Bindings
 * without a label join the next one, so `←` and `→ Tabs` read as `←→: tabs`.
 * What fits on no row is left out.
 */
function footer(bindings: Binding[], width: number, limit: number): ScreenSegment[][] {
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
  const gap = compact ? '  ' : '   ';
  const names = (g: KeyGroup) => g.actions.map((a) => keyName(a));
  // Compact keeps only the first label: the main action stays named.
  const labelOf = (g: KeyGroup) =>
    g.label && (!compact || g === groups[0])
      ? (compact ? ' ' : ': ') +
        g.label.replace(/^\p{Lu}(?!\p{Lu})/u, (first) => first.toLowerCase())
      : '';
  const size = (g: KeyGroup) => cells(names(g).join('') + labelOf(g));
  const lines: ScreenSegment[][] = [[]];
  for (const g of groups) {
    const last = lines[lines.length - 1];
    if (last.length && used(last) + gap.length + size(g) > width) {
      if (lines.length >= limit) break;
      lines.push([]);
    }
    const line = lines[lines.length - 1];
    if (line.length) line.push(seg(gap, 'plain'));
    g.actions.forEach((action, k) => {
      if (used(line) >= width) return;
      const label = k === g.actions.length - 1 ? labelOf(g) : '';
      const press = 'key:' + action;
      const colon = label.slice(0, compact ? 1 : 2);
      line.push(seg(fit(names(g)[k] + colon, Math.max(1, width - used(line))), 'accent', press));
      const rest = fit(label.slice(colon.length), width - used(line));
      if (rest) line.push(seg(rest, 'muted', press));
    });
  }
  return lines.map((line) => padded(line, width));
}

/** Where `layoutFrame` puts things: the columns, the rows above and below the body, and the body's room. */
function measure(frame: Frame, width: number, height: number) {
  const columns = frameColumns(width, frame.details.length > 0 && frame.list.length > 0);
  const nav = frame.nav.length > 0;
  const space = apart(height);
  const air = roomy(width, height);
  const keys = footer(frame.bindings, width, space ? 2 : 1);
  const tiles = frame.tiles?.length && tiled(height) ? tileRows(frame.tiles, width, height) : [];
  const gap = Number(space);
  const top = 1 + gap + (nav ? 1 + gap : 0) + (tiles.length ? tiles.length + 1 : 0);
  const body = Math.max(0, height - top - gap - keys.length);
  // A notice never takes the last body row from a list or details.
  const content = frame.list.length > 0 || frame.details.length > 0;
  const lines = Math.min(body >= 8 ? 2 : 1, content ? body - 1 : body);
  const reach = reachOf(width, height);
  const notice =
    frame.notice && lines > 0
      ? wrapText(printable(frame.notice.text), Math.max(1, width - 2 * reach), lines).map((line) =>
          edged(
            [
              seg(
                fit(line, Math.max(1, width - 2 * reach)),
                frame.notice!.warning ? 'warning' : 'muted'
              ),
            ],
            width,
            reach,
            {}
          )
        )
      : [];
  // The notice stands apart from what it is about.
  if (notice.length && body - notice.length >= 6) notice.unshift(blankRow(width));
  const room = body - Math.min(body, notice.length);
  return { columns, nav, space, air, keys, tiles, body, notice, room };
}

/**
 * The largest useful `detailScroll`: drawn detail rows beyond what the frame
 * shows. The reducer clamps with it, so End reaches the last line and no
 * press scrolls past it.
 */
export function detailLimit(frame: Frame, width: number, height: number) {
  if (width <= 0 || height <= 0) return 0;
  const m = measure(frame, width, height);
  const panel = panelOf(m.columns.details || m.columns.list, height, m.air);
  const room = Math.max(0, m.room - panel.rows);
  const total = detailRows(frame, panel.text).length;
  const title = detailTitleRows(frame, panel.text, room, m.air).length;
  return Math.max(0, total - Math.max(0, room - title));
}

/** Lay a frame out for both surfaces. Every row is exactly `width` cells. */
export function layoutFrame(frame: Frame, width: number, height: number): ScreenRow[] {
  if (width <= 0 || height <= 0) return [];
  const { columns, nav, space, air, keys, tiles, body, notice, room } = measure(
    frame,
    width,
    height
  );
  const rows: ScreenRow[] = [{ key: 'title', segments: headerRow(frame, width) }];
  const gap = (key: string) => rows.push({ key, segments: blankRow(width) });
  if (space) gap('gap-top');
  if (nav) {
    rows.push({ key: 'nav', segments: navRow(frame.nav, width) });
    if (space) gap('gap-nav');
  }
  if (tiles.length) {
    tiles.forEach((segments, i) => rows.push({ key: 'tiles-' + i, segments }));
    gap('gap-tiles');
  }
  const bare = !frame.list.length && !frame.details.length && !!frame.empty;
  const showDetails =
    !bare && (columns.details > 0 || frame.focus === 'detail' || !frame.list.length);
  // Without a details column, the details may go under the list after a blank row. They get
  // what the list leaves, a third of the room at least, as long as the list keeps three rows.
  const spare = Math.max(Math.floor(room / 3), room - frame.list.length - 4);
  const below =
    frame.detailsBelow && !columns.details && !showDetails && frame.details.length
      ? detailLines({ ...frame, detailScroll: 0 }, width, spare, height, air)
      : [];
  const listRoom = below.length && room - below.length - 1 >= 3 ? room - below.length - 1 : room;
  type Line = { key: string; row: ScreenSegment[] };
  const asLines = (list: ScreenSegment[][]): Line[] => list.map((row) => ({ key: 'line', row }));
  // Beside a panel with air the list starts a row lower, so both titles stand on one line.
  const drop = columns.details && air ? 1 : 0;
  const main: Line[] =
    columns.details || !showDetails
      ? asLines([
          ...Array.from({ length: drop }, () => blankRow(columns.list)),
          ...listLines(frame, columns.list, listRoom - drop, height, air),
        ])
      : detailLines(frame, columns.list, room, height, air);
  if (listRoom < room) main.push({ key: 'line', row: blankRow(columns.list) }, ...below);
  const side = columns.details ? detailLines(frame, columns.details, room, height, air) : [];
  let line = 0;
  for (let i = 0; i < room; i++) {
    const segments: ScreenSegment[] = [...(main[i]?.row ?? blankRow(columns.list))];
    if (columns.details) {
      segments.push(seg(GAP, 'plain'));
      segments.push(...(side[i]?.row ?? blankRow(columns.details)));
    }
    rows.push({ key: main[i]?.key === 'air' ? 'air:' + i : 'body:' + line++, segments });
  }
  notice
    .slice(0, body)
    .forEach((segments, i) => rows.push({ key: i ? 'notice-' + i : 'notice', segments }));
  if (space) gap('gap-bottom');
  keys.forEach((segments, i) => rows.push({ key: i ? 'keys-' + i : 'keys', segments }));
  return rows.slice(Math.max(0, rows.length - height));
}

/** How many rows `layoutFrame` gives the text of a frame with details alone: for pagers that must show every line. */
export function frameRoom(frame: Frame, width: number, height: number) {
  const { room, air } = measure({ ...frame, list: [], details: [] }, width, height);
  return Math.max(0, room - panelOf(width, height, air).rows);
}

const POPUP_KEYS = [
  ['pane', 'p', 'open pane'],
  ['review', 'v', 'review'],
  ['deny', 'n', 'deny'],
  ['later', 'l', 'later'],
] as const;
/** A waiting request above the prompt, for a closed pane: a panel with an amber edge. */
export function popupRows(
  request: { name: string; summary: string; more: number; expires?: string },
  width: number
): ScreenRow[] {
  const room = Math.max(1, width - 4);
  const { name, summary, more, expires } = request;
  const about = [summary, more > 0 ? more + ' more waiting' : ''].filter(Boolean).join(' · ');
  const frame = {
    title: 'Approval required',
    ...(expires ? { status: expires } : {}),
    statusState: 'look' as const,
  };
  const keys: ScreenSegment[][] = [[seg(fit('ctrl+x tab, then', room), 'muted')]];
  for (const [id, hotkey, label] of POPUP_KEYS) {
    const text = fit(hotkey + ': ' + label, room);
    if (used(keys[keys.length - 1]) + 3 + cells(text) > room) keys.push([]);
    const line = keys[keys.length - 1];
    if (line.length) line.push(seg('   ', 'plain'));
    line.push({ ...seg(text, 'plain'), press: { id: 'popup:' + id, label, hotkey } });
  }
  const text = fit(printable(name) + (about ? ' · ' + printable(about) : ''), room);
  const split = Math.min(printable(name).length, text.length);
  return [
    headerRow(frame, room),
    blankRow(room),
    [seg(text.slice(0, split), 'selected'), seg(text.slice(split), 'muted')],
    ...wrapText('Approve in the Argos pane, or run argos in a terminal.', room).map((line) => [
      seg(line, 'plain'),
    ]),
    blankRow(room),
    ...keys,
  ].map((row, i) => ({
    key: 'popup-' + i,
    segments: edged(row, width, 2, { fill: 'panel', edge: 'look' }),
  }));
}
