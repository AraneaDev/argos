import {
  layoutFrame,
  type Binding,
  type DetailLine,
  type Frame,
  type Surface,
  type Tile,
} from './frame.js';
// Plain values only. Adapters keep transport, credentials and protected views outside this model.
export const tabs = {
  queries: 'Queries',
  schema: 'Schema',
  connections: 'Connections',
  activity: 'Activity',
  audit: 'Audit',
  approvals: 'Approvals',
};
export type Screen = keyof typeof tabs;
/**
 * The pane and the terminal offer the same tabs, drawn by the same code. Neither edits or
 * runs a query: the agent sends every query, and these tabs show what it ran and found.
 */
export const screens = Object.keys(tabs) as Screen[];
/** The tabs that show the agent's work, from the service's overview. */
export const insightTabs: readonly Screen[] = ['queries', 'schema', 'activity', 'audit'];
export const insightTab = (screen: string) => (insightTabs as readonly string[]).includes(screen);
const manageTabs = new Set<Screen>(['activity', 'audit', 'approvals']);
export interface ScreenItem {
  id: string;
  name: string;
  revision?: number;
  summary?: string;
  details?: readonly string[];
  /** When a pending approval ends, in milliseconds since the epoch. */
  deadline?: number;
}
export const approvalId = (id: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
/** Public metadata only. Never copy a service response into plugin state. */
export function approvalItem({
  id,
  deadline,
  title,
  client,
}: {
  id: string;
  deadline: number;
  title?: string;
  client?: string;
}): ScreenItem {
  const text = (value: unknown) => value === undefined || typeof value === 'string';
  if (
    typeof id !== 'string' ||
    !approvalId(id) ||
    !Number.isSafeInteger(deadline) ||
    !text(title) ||
    !text(client)
  )
    throw Error('Invalid approval');
  return {
    id,
    // A service from before 7.1 sends no title.
    name: title?.slice(0, 200) || 'Pending ' + id.slice(0, 8),
    // The service records every stdio client as MCP: it has no name it could vouch for.
    summary: !client
      ? ''
      : 'Asked by ' + (client === 'MCP' ? 'an MCP client' : client.slice(0, 100)),
    details: ['Request ' + id],
    deadline,
  };
}
/** What is left until `deadline`, such as `expires in 1:52`. */
export function expiresIn(deadline: number, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  return 'expires in ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
export type Focus = 'list' | 'detail';
interface Position {
  selectedId: string | null;
  focus: Focus;
  scroll: number;
  detailScroll: number;
}
export interface ViewState extends Position {
  alerts?: string[];
  /** When the pane last polled: it redraws only for a changed state, and a countdown has to run. */
  now?: number;
  width: number;
  height: number;
  screen: Screen;
  items: Partial<Record<Screen, readonly ScreenItem[]>>;
  positions: Partial<Record<Screen, Position>>;
  returnTo: Screen | null;
  pendingCount: number;
  /** Set by the overview: Strict mode keeps the insight tabs empty. */
  strict?: boolean;
  /** Why the pane's overview could not load, shown instead of the rows. */
  overviewError?: string;
  /** The pane's service is running with its encrypted storage still locked. */
  locked?: boolean;
  /** Stat tiles per tab, set by the pane from its overview. */
  tiles?: Partial<Record<Screen, Tile[]>>;
  /** Rich details for one item (a query's statement and result, a table's columns), by item id. */
  detail?: { id: string; lines: DetailLine[] };
  /** The connection whose schema the Schema tab shows. */
  schemaConnection?: string;
}
export type Action =
  | { type: 'dismiss'; id: string }
  | { type: 'refresh'; screen: Screen; items: readonly ScreenItem[]; pendingCount?: number }
  | { type: 'resize'; width: number; height: number }
  | { type: 'open'; screen: Screen }
  | { type: 'move'; by: number }
  | { type: 'select'; id: string }
  | { type: 'enter' | 'back' };

// Structural subset of plugin/hooks/lib/types. The service build has no plugin dependency.
export interface ScreenSegment {
  text: string;
  bold?: boolean;
  color?: string;
  dim?: boolean;
  bg?: string;
  press?: { id: string; label: string; hotkey?: string };
  hidden?: true;
  /** What the text is, for each surface to colour: see `Role` in frame.ts. */
  role?:
    | 'heading'
    | 'accent'
    | 'secondary'
    | 'muted'
    | 'divider'
    | 'warning'
    | 'selected'
    | 'plain'
    | 'chip'
    | 'badge'
    | 'tab'
    | 'number'
    | 'good'
    | 'bad';
}
export interface ScreenRow {
  key: string;
  segments: ScreenSegment[];
}

export const dimension = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);
export const defaultPosition = (_screen?: Screen): Position => ({
  selectedId: null,
  scroll: 0,
  detailScroll: 0,
  focus: 'list',
});
/** Start disconnected, with no records inferred from the environment. */
export function initialView(width = 80, height = 24): ViewState {
  return {
    width: dimension(width),
    height: dimension(height),
    screen: 'connections',
    items: {},
    positions: {},
    pendingCount: 0,
    returnTo: null,
    ...defaultPosition('connections'),
  };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const wide =
  /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3fffd}]|\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;
const size = (g: string) => (/^\p{M}+$/u.test(g) ? 0 : wide.test(g) ? 2 : 1);
/** Count display columns without splitting combining sequences. */
export function cells(text: string) {
  let width = 0;
  for (const { segment } of graphemes.segment(text)) width += size(segment);
  return width;
}
/** Render line breaks, escape sequences and direction overrides literally. */
export function printable(text: string) {
  return text.replace(
    /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}\u200b\ufeff]/gu,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  );
}
/** Clip an ordinary label at a display-cell boundary. */
export function fit(text: string, width: number) {
  if (width <= 0) return '';
  let used = 0,
    prefix = '',
    short = '';
  for (const { segment } of graphemes.segment(text)) {
    used += size(segment);
    if (used > width) return short + '…';
    prefix += segment;
    if (used < width) short = prefix;
  }
  return prefix;
}

export const bodyHeight = (v: ViewState) => Math.max(0, v.height - 3);
export const visibleItems = (v: ViewState) => v.items[v.screen] ?? [];
export const selectedItem = (v: ViewState) => visibleItems(v).find((i) => i.id === v.selectedId);
/** A preview has no authority to make a decision, even if it fits. */
export function details(v: ViewState) {
  const item = selectedItem(v);
  if (!item) return [];
  return [
    item.name,
    ...(item.summary ? [item.summary] : []),
    ...(item.revision !== undefined ? ['Revision ' + item.revision] : []),
    ...(item.details ?? []),
    ...(v.screen === 'approvals' ? ['Preview only'] : []),
  ];
}

/** What an empty tab says. Keys live in the footer, so the text names no key. */
function guide({ screen, items }: ViewState): string[] {
  switch (screen) {
    case 'connections':
      return items.connections === undefined
        ? ['Loading connections…']
        : [
            'No enabled connections',
            'Add or enable one in Manage: run argos in a terminal, then press m.',
            'Moving from Argos 6? Choose Import INI there.',
          ];
    case 'approvals':
      return items.approvals === undefined
        ? ['Loading approvals…']
        : ['No entries awaiting approval', 'New requests appear here automatically.'];
    default:
      return [tabs[screen]];
  }
}

function bindings(v: ViewState, surface: Surface): Binding[] {
  const out: Binding[] = [];
  const add = (action: string, label: string) => out.push({ action, label });
  if (v.screen === 'approvals' && v.selectedId) add('v', 'Review');
  if (v.focus === 'detail' || v.returnTo) add('escape', 'Back');
  // Management needs a local sign-in, so only the terminal offers it.
  if (surface === 'terminal') add('m', 'Manage');
  if (v.selectedId && v.focus === 'list') add('enter', 'Details');
  add('left', '');
  add('right', 'Tabs');
  if (v.selectedId || v.focus === 'detail') {
    add('up', '');
    add('down', v.focus === 'detail' ? 'Scroll' : 'Move');
  }
  if (v.screen === 'schema' && (v.items.connections?.length ?? 0) > 1) add('n', 'Next connection');
  if (v.screen !== 'approvals') add('a', 'Approvals');
  if (surface === 'terminal') add('q', 'Quit');
  return out;
}

const listTitles: Partial<Record<Screen, [string, string]>> = {
  connections: ['Enabled connections', '◆'],
  approvals: ['Waiting', '⚠'],
  queries: ['History', '≡'],
  activity: ['Connections', '◆'],
  schema: ['Tables', '■'],
  audit: ['Events', '⚑'],
};
/** The details column's title per tab: a query shows its statement first. */
const detailTitles: Partial<Record<Screen, [string, string]>> = {
  queries: ['Query', '›_'],
};

/** What an insight tab says when its overview has no rows. */
const nothing: Partial<Record<Screen, string>> = {
  queries: 'No recorded queries yet. Ask Claude to run one.',
  activity: 'No enabled connections',
  schema: 'No schema snapshot yet. Ask Claude for the schema of this connection.',
  audit: 'No recent security events',
};

/** One tab screen as a shared frame: the same for the pane and the terminal but for key names. */
export function screenFrame(v: ViewState, surface: Surface): Frame {
  const records = visibleItems(v);
  const empty = !records.length;
  const loaded = v.items[v.screen] !== undefined;
  // Never send anyone elsewhere: show rows, say it is loading, or say what failed.
  // The one exception is a locked store: its passphrase must not be typed where Claude can read it.
  const lines = v.locked
    ? ['Storage locked', 'Run argos tui in a terminal to unlock it. This fills in by itself.']
    : !empty
      ? details(v)
      : !insightTab(v.screen)
        ? guide(v)
        : v.overviewError
          ? [tabs[v.screen], 'Could not load · ' + v.overviewError]
          : v.strict
            ? [tabs[v.screen], 'Hidden in Strict mode']
            : loaded
              ? [tabs[v.screen], nothing[v.screen]!]
              : [tabs[v.screen], 'Loading…'];
  const at = records.findIndex((i) => i.id === v.selectedId);
  const rich = v.detail && v.detail.id === v.selectedId && !empty ? v.detail.lines : null;
  const [detailTitle, detailIcon] = detailTitles[v.screen] ?? ['Details', '›'];
  const tiles = v.tiles?.[v.screen];
  const chips = (v.items.connections ?? []).map((c) => ({ label: c.name }));
  return {
    title: tabs[v.screen],
    ...(chips.length ? { chips } : {}),
    ...(tiles?.length && !v.locked ? { tiles } : {}),
    ...(records.length ? { count: records.length } : {}),
    status: 'Approvals (' + v.pendingCount + ')',
    statusPress: 'tab:approvals',
    nav: screens.map((screen, i) => ({
      id: 'tab:' + screen,
      label: i + 1 + ' ' + tabs[screen],
      current: screen === v.screen,
      group: manageTabs.has(screen) ? 'MANAGE' : 'WORK',
    })),
    ...(listTitles[v.screen]
      ? { listTitle: listTitles[v.screen]![0], listIcon: listTitles[v.screen]![1] }
      : {}),
    ...(at >= 0 ? { position: at + 1 + ' of ' + records.length } : {}),
    list: empty
      ? []
      : records.map((item, index) => ({
          id: 'row:' + index,
          label: item.name + (item.summary ? ' · ' + item.summary : ''),
          selected: item.id === v.selectedId,
        })),
    scroll: v.scroll,
    // A table's details carry their own section titles.
    ...(records.length && !(rich && v.screen === 'schema')
      ? { detailsTitle: detailTitle, detailsIcon: v.focus === 'detail' ? '▸' : detailIcon }
      : {}),
    details: rich ?? lines.map((value) => ({ value })),
    // Too narrow for a details column: the selected query or table shows under the list.
    ...(rich ? { detailsBelow: true } : {}),
    detailScroll: empty ? 0 : v.detailScroll,
    focus: v.focus === 'list' ? 'list' : 'detail',
    bindings: bindings(v, surface),
  };
}

/** Shared rows for the terminal and Claude pane. */
export function screenRows(v: ViewState, surface: Surface = 'pane'): ScreenRow[] {
  if (!v.height || !v.width) return [];
  return layoutFrame(screenFrame(v, surface), v.width, v.height, surface);
}

/** Public notification data only. Review and denial always go to a private terminal. */
export function approvalAlert(view: ViewState) {
  const id = view.alerts?.[0];
  if (!id || !approvalId(id)) return;
  return view.items.approvals?.find((item) => item.id === id);
}

/** Short labels keep the decision shortcuts usable in a narrow pane. */
export function alertLines(view: ViewState, item: ScreenItem) {
  const more = view.pendingCount - 1;
  return [
    'Approval required',
    printable(item.name),
    printable(item.summary ?? ''),
    ' ',
    'Review the exact statement before you approve.',
    more > 0 ? more + ' more waiting in the queue.' : '',
  ];
}

/** The approval alert as a shared frame: the same decision keys on both surfaces. */
export function alertFrame(view: ViewState, item: ScreenItem): Frame {
  const [title, ...lines] = alertLines(view, item);
  return {
    title,
    status: item.deadline === undefined ? undefined : expiresIn(item.deadline, view.now),
    statusRole: 'warning',
    nav: [],
    list: [],
    scroll: 0,
    details: lines.filter((line) => line).map((value) => ({ value })),
    detailScroll: 0,
    focus: 'detail',
    bindings: [
      { action: 'v', label: 'Review' },
      { action: 'n', label: 'Deny' },
      { action: 'escape', label: 'Later' },
      { action: 'a', label: 'Queue' },
    ],
  };
}
