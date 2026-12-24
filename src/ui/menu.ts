import { approvalId, cells, fit, printable } from './model.js';
import type { Binding, DetailLine, Frame, Tile } from './frame.js';

export const setupSections = [
  'Connections',
  'Groups',
  'Security',
  'Redaction',
  'Files',
  'Activity',
] as const;
export type SetupSection = (typeof setupSections)[number];

export interface Choice {
  section?: SetupSection;
  description?: string;
  database?: { name: string; status: string; saved?: boolean };

  verb?: 'Preview' | 'Switch';
  /** Entries of one group stand together under this title. */
  group?: string;
  /** What stands at the right of the entry. */
  tag?: string;
  label: string;
  key: string;
  field?: string;
  masked?: boolean;
  confirm?: boolean;
  back?: boolean;
}
export interface Menu {
  information?: string[];
  step?: 'home' | 'connection' | 'import-options' | 'import-review' | 'import-vault';
  guarded?: boolean;
  title: string;
  hint?: string;
  /** What the page is about, shown beside its entries. */
  about?: { label: string; value: string }[];
  /** The figures the page leads with. */
  tiles?: Tile[];
  items: Choice[];
}

/** Wrap the whole decision, including escaped controls. Never elide the tail. */
export function reviewLines(lines: string[], width: number) {
  const result: string[] = [];
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  for (const line of lines) {
    let part = '',
      used = 0;
    for (const { segment } of segmenter.segment(printable(line))) {
      const n = cells(segment);
      if (used + n > width) {
        result.push(part);
        part = '';
        used = 0;
      }
      part += segment;
      used += n;
    }
    result.push(part);
  }
  return result;
}

export const adapterNames = ['sqlite', 'mysql', 'mssql', 'postgresql'] as const;
export const quickActions = {
  edit: 'Edit',
  duplicate: 'Duplicate',
  test: 'Test',
  disable: 'Disable',
  enable: 'Enable',
  'clear-cache': 'Clear cache',
};
export const sections = {
  home: 'Manage connections',
  groups: 'Groups',
  credentials: 'Credentials and SSH',
  policies: 'Permission profiles',
  redaction: 'Redaction profiles',
  security: 'Security and vault',
  import: 'Import INI',
  uri: 'Paste URI',
  export: 'Export',
  restore: 'Restore',
  recording: 'Recording',
  activity: 'Activity',
  audit: 'Security audit',
  schema: 'Schema explorer',
};
export const ordinaryFields = ['name', 'file', 'host', 'port', 'database', 'username'] as const;
export type OrdinaryDraft = Partial<Record<(typeof ordinaryFields)[number], string>>;

/** Public suggestions only. Do not accept credentials, URI strings or arbitrary field names. */
export function ordinaryDraft(input: unknown): OrdinaryDraft {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid draft');
  for (const [key, value] of Object.entries(input)) {
    if (
      !ordinaryFields.some((field) => field === key) ||
      typeof value !== 'string' ||
      value.length > 512 ||
      (!/^[\p{L}\p{N}_. /\\-]*$/u.test(value) && !(key === 'file' && value === ':memory:')) ||
      (key === 'port' && !/^\d{1,5}$/.test(value)) ||
      /private key/i.test(value)
    )
      throw Error('Use local entry');
  }
  return input as OrdinaryDraft;
}

/** Untrusted start location. Authority is established separately on a fresh socket. */
export function launchTarget(target: string) {
  const [kind = '', id, revision, ...extra] = target.split(':');
  if (target === 'approvals') return { kind };
  if (
    (kind === 'approval' || kind === 'approval-deny') &&
    id &&
    approvalId(id) &&
    target === kind + ':' + id
  )
    return { kind, id };
  if (
    !id &&
    target === kind &&
    (Object.hasOwn(sections, kind) || adapterNames.some((type) => type === kind))
  )
    return { kind };
  if (
    Object.hasOwn(quickActions, kind) &&
    id &&
    /^[-\w]{1,128}$/.test(id) &&
    /^\d+$/.test(revision ?? '') &&
    Number.isSafeInteger(Number(revision)) &&
    !extra.length
  )
    return { kind, id, revision: Number(revision) };
  throw Error('Invalid location');
}

/** What each management section is for, shown beside its entries. */
export const setupHelp: Record<SetupSection, string> = {
  Connections: 'Add a database or select one to edit, test or enable it.',
  Groups: 'Organize related connections.',
  Security: 'Protect local settings and database access.',
  Redaction: 'Mask private columns before results reach a client.',
  Files: 'Choose an absolute path. Existing files are never overwritten.',
  Activity: 'Inspect past requests and choose what Argos records.',
};

/** What Enter does on a management entry. */
export function menuVerb(item?: Choice) {
  if (item?.back) return 'Back';
  if (item?.confirm) return 'Review';
  if (item?.field !== undefined) return 'Edit';
  return item?.verb ?? 'Open';
}

export interface MenuState {
  notice: string;
  authenticated: boolean;
  pending: number;
  queue: boolean;
  /** Storage mode, shown in the setup header. */
  mode?: string;
}

/** An entry's name in capitals over what there is to say about it. */
const titled = (item: Choice, text: string): DetailLine[] => [
  { value: item.label.split(' · ')[0].toUpperCase() },
  { value: ' ' },
  { value: text },
];

/**
 * Beside the entries: what the page is about, else help with the entry. All entries of a page
 * with help have the panel, so the list keeps its place while you move.
 */
function aside(menu: Menu, current?: Choice): DetailLine[] {
  if (menu.about) return menu.about;
  if (!current || !menu.items.some((item) => item.description)) return [];
  const text = current.description ?? (current.back ? 'Go back to the page before this one.' : ' ');
  return titled(current, text);
}

/** The management home: its sections in the sidebar, the current section's entries listed. */
function setupFrame(menu: Menu, at: number, state: MenuState): Frame {
  const item = menu.items[at];
  const section = item.section!;
  const rows = menu.items.flatMap((row, i) => (row.section === section ? [i] : []));
  const count = menu.items.filter((row) => row.database).length;
  const help =
    section === 'Connections' && !count && rows.indexOf(at) === 0
      ? 'No databases yet. Press Enter to add one or i to import an INI file.'
      : (item.description ?? setupHelp[section]);
  const notice = state.notice || menu.hint;
  return {
    title: menu.title,
    status: count + ' saved' + (state.mode ? ' · ' + state.mode : ''),
    statusState: 'fine',
    nav: setupSections.map((name, i) => ({
      id: 'section:' + name,
      label: i + 1 + ' ' + name,
      current: name === section,
    })),
    detailsBelow: true,
    listTitle: section,
    position: rows.indexOf(at) + 1 + ' of ' + rows.length,
    list: rows.map((i) => {
      const row = menu.items[i];
      const info = row.database?.status.split(' · ').slice(0, 2).join(' · ');
      return {
        id: 'manage:' + row.key,
        label: row.database?.name ?? row.label,
        ...(info ? { tag: info } : {}),
        selected: i === at,
      };
    }),
    scroll: 0,
    details: item.database
      ? [
          { value: fit(printable(item.database.name), 60).toUpperCase() },
          { value: ' ' },
          { label: 'Status', value: item.database.status },
          { label: 'Last test', value: item.description ?? '' },
        ]
      : titled(item, help),
    detailScroll: 0,
    focus: 'list',
    ...(notice ? { notice: { text: notice, warning: !!state.notice } } : {}),
    bindings: pendingFirst(
      [
        { action: 'left', label: '' },
        { action: 'right', label: 'Section' },
        { action: 'up', label: '' },
        { action: 'down', label: 'Move' },
        { action: 'enter', label: 'Open' },
        { action: 'x', label: 'Lock' },
        { action: 'q', label: 'Close' },
        { action: 'i', label: 'Import' },
        { action: 'p', label: 'Redaction' },
        { action: 'a', label: 'Approvals' + (state.pending ? ' (' + state.pending + ')' : '') },
        { action: 'r', label: 'Refresh' },
      ],
      state.pending
    ),
  };
}

/**
 * Waiting approvals are time-bound: with any pending, the `a` key moves up to
 * follow the movement keys, so a narrow footer drops something else first.
 */
function pendingFirst(bindings: Binding[], pending: number): Binding[] {
  const approvals = bindings.find((b) => b.action === 'a');
  if (!pending || !approvals) return bindings;
  const rest = bindings.filter((b) => b !== approvals);
  const after = rest.findIndex((b) => b.action === 'down') + 1;
  return [...rest.slice(0, after), approvals, ...rest.slice(after)];
}

/** Any management menu as a shared frame. The home with sections gets the setup sidebar. */
export function menuFrame(menu: Menu, at: number, state: MenuState): Frame {
  if (menu.step === 'home' && menu.items[at]?.section && state.authenticated)
    return setupFrame(menu, at, state);
  const home = menu.step === 'home';
  const current = menu.items[at];
  const notice = state.notice || menu.hint;
  const bindings: Binding[] = [
    { action: 'up', label: '' },
    { action: 'down', label: 'Move' },
    { action: 'enter', label: menuVerb(current) },
    { action: 'escape', label: menu.items.some((i) => i.back) ? 'Back' : 'Close' },
    { action: 'q', label: 'Close' },
  ];
  if (state.authenticated && !state.queue) bindings.push({ action: 'x', label: 'Lock' });
  if (menu.items.some((i) => i.label === 'Save offline'))
    bindings.push({ action: 's', label: 'Save' });
  if (home) bindings.push({ action: 'p', label: 'Redaction' }, { action: 'r', label: 'Refresh' });
  if (state.authenticated && !state.queue && (home || state.pending))
    bindings.push({
      action: 'a',
      label: 'Approvals' + (state.pending ? ' (' + state.pending + ')' : ''),
    });
  return {
    title: menu.title,
    ...(menu.items.length ? { status: at + 1 + ' of ' + menu.items.length } : {}),
    bindings: pendingFirst(bindings, state.pending),
    nav: [],
    list: menu.items.map((item, i) => {
      const action = menuVerb(item);
      const tag =
        item.tag ??
        (action === 'Open' || action === 'Back' ? '' : action === 'Preview' ? 'Next →' : action);
      return {
        id: 'manage:' + item.key,
        label: item.label,
        ...(tag ? { tag } : {}),
        ...(item.group ? { group: item.group } : {}),
        aligned: true,
        selected: i === at,
      };
    }),
    scroll: 0,
    ...(menu.tiles?.length ? { tiles: menu.tiles } : {}),
    detailsBelow: true,
    details: aside(menu, current),
    detailScroll: 0,
    focus: 'list',
    ...(notice ? { notice: { text: notice, warning: !!state.notice } } : {}),
  };
}
