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
  editor: 'Editor',
  connections: 'Connections',
  pins: 'Pins',
  results: 'Results',
  settings: 'Settings',
  security: 'Security',
  credentials: 'Credentials',
  audit: 'Audit',
  activity: 'Activity',
  approvals: 'Approvals',
};
/** Private workspaces share a trusted terminal. Only the destination crosses the public pane. */
export const queryTabs = {
  queries: 'Query history',
  editor: 'Read-only SQL',
  pins: 'Pinned queries',
  results: 'Live results',
};
export type QueryTab = keyof typeof queryTabs;
/** Recognize only the private query destinations. */
export function queryTab(screen: string): screen is QueryTab {
  return Object.hasOwn(queryTabs, screen);
}
/** Destinations that hand off to a private management terminal. */
export function privateTab(screen: string) {
  return queryTab(screen) || screen === 'schema' || screen === 'activity' || screen === 'audit';
}
export type Screen = keyof typeof tabs;
export const screens = Object.keys(tabs) as Screen[];
/**
 * The pane shows data, it does not edit or run anything: the Editor, Results and the
 * Manage shortcuts (Settings, Security, Credentials) only work in a terminal.
 */
export const paneScreens: readonly Screen[] = [
  'queries',
  'schema',
  'connections',
  'pins',
  'audit',
  'activity',
  'approvals',
];
const manageTabs = new Set<Screen>([
  'settings',
  'security',
  'credentials',
  'audit',
  'activity',
  'approvals',
]);
/** The tabs this view offers, in order. */
export const tabsOf = (v: { tabs?: readonly Screen[] }) => v.tabs ?? screens;
export interface ScreenItem {
  id: string;
  name: string;
  revision?: number;
  summary?: string;
  details?: readonly string[];
}
export const approvalId = (id: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id);
/** Public metadata only. Never copy a service response into plugin state. */
export function approvalItem({ id, deadline }: { id: string; deadline: number }): ScreenItem {
  if (typeof id !== 'string' || !approvalId(id) || !Number.isSafeInteger(deadline))
    throw Error('Invalid approval');
  return {
    id,
    name: 'Pending ' + id.slice(0, 8),
    summary: 'Expires ' + new Date(deadline).toISOString(),
    details: [id],
  };
}
export type Focus = 'list' | 'detail' | 'draft';
interface Position {
  selectedId: string | null;
  focus: Focus;
  scroll: number;
  detailScroll: number;
}
export interface ViewState extends Position {
  /** The tabs this surface offers; every tab when absent. */
  tabs?: readonly Screen[];
  alerts?: string[];
  launcher?: { at: number; target?: string; editing?: string; fields?: Record<string, string> };
  width: number;
  height: number;
  screen: Screen;
  items: Partial<Record<Screen, readonly ScreenItem[]>>;
  positions: Partial<Record<Screen, Position>>;
  returnTo: Screen | null;
  pendingCount: number;
  draft: string;
  /** Set by the pane's overview: Strict mode keeps the private tabs' rows local. */
  strict?: boolean;
  /** Why the pane's overview could not load, shown instead of the rows. */
  overviewError?: string;
  /** The pane's service is running with its encrypted storage still locked. */
  locked?: boolean;
  /** Stat tiles per tab, set by the pane from its overview. */
  tiles?: Partial<Record<Screen, Tile[]>>;
  /** Rich details for one item (a query's statement and result, a table's columns), by item id. */
  detail?: { id: string; lines: DetailLine[] };
  /** The connection whose schema the Schema tab shows in the pane. */
  schemaConnection?: string;
}
export type Action =
  | { type: 'dismiss'; id: string }
  | { type: 'refresh'; screen: Screen; items: readonly ScreenItem[]; pendingCount?: number }
  | { type: 'resize'; width: number; height: number }
  | { type: 'open'; screen: Screen }
  | { type: 'move'; by: number }
  | { type: 'select'; id: string }
  | { type: 'enter' | 'back' }
  | { type: 'draft'; value: string };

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
export const defaultPosition = (screen: Screen): Position => ({
  selectedId: null,
  scroll: 0,
  detailScroll: 0,
  focus: screen === 'editor' ? 'draft' : 'list',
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
    draft: '',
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
  if (v.screen === 'editor') return ['Read-only SQL', v.draft || 'Enter a query'];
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
  if (queryTab(screen)) return [queryTabs[screen], 'Choose a connection to continue.'];
  switch (screen) {
    case 'connections':
      return items.connections === undefined
        ? ['Loading connections…']
        : [
            'No enabled connections',
            'Add or enable a connection in Manage.',
            'Moving from Argos 6? Choose Import INI in Manage.',
          ];
    case 'approvals':
      return items.approvals === undefined
        ? ['Loading approvals…']
        : ['No entries awaiting approval', 'New requests appear here automatically.'];
    case 'settings':
      return [
        'Connection settings',
        'Edit connections, permissions and redaction rules in Manage.',
      ];
    case 'credentials':
      return ['Credentials and SSH', 'Set up database and SSH credentials in Manage.'];
    case 'security':
      return ['Security and vault', 'Change sign-in settings or unlock the vault in Manage.'];
    case 'schema':
      return ['Schema explorer', 'Browse tables, columns and relationships.'];
    case 'activity':
      return ['Activity', 'Inspect recent activity.'];
    case 'audit':
      return ['Security audit', 'Review security events.'];
    default:
      return [tabs[screen]];
  }
}

function bindings(v: ViewState, surface: Surface, workspace: boolean): Binding[] {
  const out: Binding[] = [];
  const add = (action: string, label: string) => out.push({ action, label });
  if (v.screen === 'approvals' && v.selectedId) add('v', 'Review');
  if (v.focus === 'detail' || v.returnTo) add('escape', 'Back');
  // The pane hands every private tab to the local terminal with o, rows or not.
  if (workspace && surface === 'terminal') add('enter', 'Open');
  // Only a tab the pane cannot show yet offers the hand-off; a listed tab shows its data here.
  if (surface === 'pane' && privateTab(v.screen) && workspace) add('o', 'Open');
  add('m', 'Manage');
  if (!workspace && v.selectedId && v.focus === 'list') add('enter', 'Details');
  add('left', '');
  add('right', 'Tabs');
  if (!workspace && v.focus !== 'draft' && (v.selectedId || v.focus === 'detail')) {
    add('up', '');
    add('down', v.focus === 'detail' ? 'Scroll' : 'Move');
  }
  // The pane's rows are metadata only: pinning and paging happen in the local terminal.
  const local = surface === 'terminal';
  if (local && v.selectedId && (v.screen === 'queries' || v.screen === 'pins')) add('p', 'Pin');
  if (local && v.selectedId && (v.screen === 'queries' || v.screen === 'results')) {
    add('[', 'Prev');
    add(']', 'Next');
  }
  if (surface === 'pane' && v.screen === 'schema' && (v.items.connections?.length ?? 0) > 1)
    add('n', 'Next connection');
  if (v.screen === 'editor' && v.draft.trim()) add('r', 'Run');
  if (v.screen !== 'approvals') add('a', 'Approvals');
  if (surface === 'terminal') add('q', 'Quit');
  return out;
}

const listTitles: Partial<Record<Screen, [string, string]>> = {
  connections: ['Enabled connections', '◆'],
  approvals: ['Waiting', '⚠'],
  queries: ['History', '≡'],
  results: ['Results', '◇'],
  pins: ['Pinned', '★'],
  activity: ['Connections', '◆'],
  schema: ['Tables', '■'],
  audit: ['Events', '⚑'],
};
/** The details column's title per tab: a query shows its statement first. */
const detailTitles: Partial<Record<Screen, [string, string]>> = {
  queries: ['Query', '›_'],
  results: ['Query', '›_'],
  pins: ['Query', '›_'],
};

/** What the pane says on a private tab whose overview has no rows. */
const nothing: Partial<Record<Screen, string>> = {
  queries: 'No recorded queries yet',
  results: 'No recorded queries yet',
  editor: 'Ask Claude to run a query. It shows up under Queries.',
  pins: 'No pinned queries',
  activity: 'No enabled connections',
  schema: 'No schema snapshot yet. Ask Claude for the schema of this connection.',
  audit: 'No recent security events',
};

/** One tab screen as a shared frame. */
export function screenFrame(v: ViewState, surface: Surface): Frame {
  const records = visibleItems(v);
  // The pane lists a private tab's metadata once the overview arrives.
  const listed = surface === 'pane' && records.length > 0;
  const workspace = privateTab(v.screen) && !v.selectedId && !v.draft && !listed;
  const empty = !records.length && !v.draft;
  const loaded = v.items[v.screen] !== undefined && Object.hasOwn(nothing, v.screen);
  // The pane never sends you elsewhere: it shows rows, says it is loading, or says what failed.
  // The one exception is a locked store: its passphrase must not be typed where Claude can read it.
  const lines =
    surface === 'pane' && v.locked
      ? ['Storage locked', 'Run argos tui in a terminal to unlock it. The pane fills in by itself.']
      : workspace && surface === 'pane'
        ? v.overviewError
          ? [tabs[v.screen], 'Could not load · ' + v.overviewError]
          : loaded || v.screen === 'editor'
            ? [tabs[v.screen], v.strict ? 'Hidden in Strict mode' : nothing[v.screen]!]
            : [tabs[v.screen], 'Loading…']
        : empty || workspace
          ? guide(v)
          : details(v);
  const at = records.findIndex((i) => i.id === v.selectedId);
  const rich =
    v.detail && v.detail.id === v.selectedId && !workspace && !empty ? v.detail.lines : null;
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
    nav: tabsOf(v).map((screen, i) => ({
      id: 'tab:' + screen,
      label: (i < 9 ? i + 1 + ' ' : '') + tabs[screen],
      current: screen === v.screen,
      group: manageTabs.has(screen) ? 'MANAGE' : 'WORK',
    })),
    ...(listTitles[v.screen]
      ? { listTitle: listTitles[v.screen]![0], listIcon: listTitles[v.screen]![1] }
      : {}),
    ...(at >= 0 ? { position: at + 1 + ' of ' + records.length } : {}),
    list:
      workspace || empty || v.screen === 'editor'
        ? []
        : records.map((item, index) => ({
            id: 'row:' + index,
            label: item.name + (item.summary ? ' · ' + item.summary : ''),
            selected: item.id === v.selectedId,
          })),
    scroll: v.scroll,
    // A table's details carry their own section titles.
    ...(records.length && v.screen !== 'editor' && !(rich && v.screen === 'schema')
      ? { detailsTitle: detailTitle, detailsIcon: v.focus === 'detail' ? '▸' : detailIcon }
      : {}),
    details: rich ?? lines.map((value) => ({ value })),
    // Too narrow for a details column: the selected query or table shows under the list.
    ...(rich ? { detailsBelow: true } : {}),
    detailScroll: workspace || empty ? 0 : v.detailScroll,
    focus: v.focus === 'list' ? 'list' : 'detail',
    bindings: bindings(v, surface, workspace),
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
  if (!id || view.launcher?.editing || !approvalId(id)) return;
  return view.items.approvals?.find((item) => item.id === id);
}

/** Short labels keep the decision shortcuts usable in a narrow pane. */
export function alertLines(view: ViewState, item: ScreenItem) {
  const count = 'Approvals (' + view.pendingCount + ')';
  return [
    'Approval required',
    count + ' · ' + item.id.slice(0, 8),
    printable(item.summary ?? ''),
    'Review exact input before approving.',
    'Later keeps this request pending.',
  ];
}

/** The approval alert as a shared frame: the same decision keys on both surfaces. */
export function alertFrame(view: ViewState, item: ScreenItem): Frame {
  const [title, ...lines] = alertLines(view, item);
  return {
    title,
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
