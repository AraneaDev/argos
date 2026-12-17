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
    'heading' | 'accent' | 'secondary' | 'muted' | 'divider' | 'warning' | 'selected' | 'plain';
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
export const splitView = (v: ViewState) => v.width >= 72 && v.screen !== 'editor';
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

function button(text: string, id: string, active = false): ScreenSegment {
  return {
    text,
    press: { id, label: text },
    ...(active ? { color: 'suggestion', bold: true, bg: 'userMessageBackground' } : {}),
  };
}
function navigation(v: ViewState) {
  const buttons = screens.map((screen, i) =>
    button(
      ' ' + (i < 9 ? i + 1 + ' ' : '') + tabs[screen] + ' ',
      'tab:' + screen,
      screen === v.screen
    )
  );
  const current = screens.indexOf(v.screen);
  let first = 0,
    last = buttons.length;
  const span = () => buttons.slice(first, last).reduce((sum, b) => sum + b.text.length, 0);
  while (last - first > 1 && span() > v.width) {
    if (current - first > last - 1 - current) first++;
    else last--;
  }
  if (span() > v.width) return [button(fit(tabs[v.screen], v.width), 'tab:' + v.screen, true)];
  return buttons.slice(first, last);
}

/** Shared row layout for the terminal and Claude pane. */
export function screenRows(v: ViewState): ScreenRow[] {
  const { width, height } = v;
  if (!height || !width) return [];
  const rows: ScreenRow[] = [];
  const add = (key: string, ...segments: ScreenSegment[]) => rows.push({ key, segments });
  const badge = 'Approvals (' + v.pendingCount + ')';
  const label = fit(width >= badge.length + 6 ? badge : 'A ' + v.pendingCount, width);
  const left = width - label.length;
  add(
    'title',
    { text: fit('Argos', left).padEnd(left), color: 'claude', bold: true },
    button(label, 'tab:approvals', v.pendingCount > 0)
  );
  add('tabs', ...navigation(v));
  const workspace = privateTab(v.screen) && !v.selectedId && !v.draft;
  const records = visibleItems(v);
  const split = splitView(v);
  const listWidth = split ? Math.floor(width * 0.42) : width;
  const detail = details(v);
  const empty = v.items[v.screen] === undefined ? 'Not loaded' : 'No entries';
  for (let i = 0; i < bodyHeight(v); i++) {
    if (workspace) {
      const lines = queryTab(v.screen)
        ? [queryTabs[v.screen], 'Choose a connection in the local terminal']
        : [tabs[v.screen], 'Open in the local terminal'];
      add('body:' + i, { text: fit(lines[i] ?? '', width), bold: i === 0 });
      continue;
    }
    const parts: ScreenSegment[] = [];
    if (split || v.focus === 'list') {
      const index = v.scroll + i;
      const item = records[index];
      const active = !!item && item.id === v.selectedId;
      const title = item
        ? (active ? '› ' : '  ') +
          printable(item.name) +
          (item.summary ? ' · ' + printable(item.summary) : '')
        : i === 0
          ? empty
          : '';
      const text = fit(title, listWidth);
      parts.push(item ? button(text, 'row:' + index, active) : { text, dim: true });
      if (split) parts.push({ text: ' '.repeat(listWidth - cells(text)) + ' │ ', dim: true });
    }
    if (split || v.focus !== 'list') {
      const line = i + v.detailScroll;
      const text = detail[line] ?? '';
      parts.push({
        text: fit(printable(text), split ? width - listWidth - 3 : width),
        bold: line === 0,
      });
    }
    add('body:' + i, ...parts);
  }
  const controls: ScreenSegment[] = [];
  let remaining = width;
  function control(label: string, key: string) {
    if (label.length > remaining) return;
    controls.push(button(label, 'key:' + key));
    remaining -= label.length;
  }
  if (v.screen === 'approvals' && v.selectedId) control('v Review ', 'v');
  if (workspace) control('↵ Open ', 'enter');
  else control('m Manage ', 'm');
  control('← ', 'left');
  control('→ ', 'right');
  if (v.focus === 'detail' || v.returnTo) control('Esc Back ', 'escape');
  if (workspace) control('m Manage ', 'm');
  if (!workspace && v.focus !== 'draft') {
    control('↑ ', 'up');
    control('↓ ', 'down');
    if (v.focus === 'list') control('Enter Details ', 'enter');
  }
  if (v.selectedId && (v.screen === 'queries' || v.screen === 'pins')) control('p Pin ', 'p');
  if (v.selectedId && (v.screen === 'queries' || v.screen === 'results')) {
    control('[ Prev ', '[');
    control('] Next ', ']');
  }
  if (v.screen === 'editor' && v.draft.trim()) control('r Run ', 'r');
  control('A Approvals', 'a');
  add('keys', ...controls);
  return rows.slice(0, height);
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
