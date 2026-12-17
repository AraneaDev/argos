import { approvalId, queryTab, cells, fit, printable, type ScreenRow } from './model.js';
import type { Binding, Frame } from './frame.js';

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
  items: Choice[];
}

/** Narrow screens keep the focused control visible and accept the same keys. */
export function menuRows(
  menu: Menu,
  at: number,
  width: number,
  height: number,
  footer: string
): ScreenRow[] {
  const size = Math.max(1, height - 3);
  const start = Math.max(0, at - size + 1);
  const rows: ScreenRow[] = [];
  const row = (key: string, text: string, active = false, id?: string) => {
    const label = fit(printable(text), width);
    rows.push({
      key,
      segments: [
        {
          text: label,
          ...(active ? { bg: 'userMessageBackground', bold: true } : {}),
          ...(id ? { press: { id, label } } : {}),
        },
      ],
    });
  };
  row('title', menu.title, true);
  row('hint', menu.hint ?? '');
  menu.items
    .slice(start, start + size)
    .forEach(({ key, label }, i) =>
      row(key, (i + start === at ? '› ' : '  ') + label, i + start === at, 'manage:' + key)
    );
  row('keys', footer);
  return rows.slice(0, height);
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
  if (queryTab(target) || target === 'approvals') return { kind };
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

/** The management home: its sections in the sidebar, the current section's entries listed. */
function setupFrame(menu: Menu, at: number, state: MenuState): Frame {
  const item = menu.items[at];
  const section = item.section!;
  const rows = menu.items.flatMap((row, i) => (row.section === section ? [i] : []));
  const count = menu.items.filter((row) => row.database).length;
  const help = item.database
    ? item.database.status + ' · ' + (item.description ?? '')
    : section === 'Connections' && !count && rows.indexOf(at) === 0
      ? 'No databases yet. Press Enter to add one or i to import an INI file.'
      : (item.description ?? setupHelp[section]);
  const notice = state.notice || menu.hint;
  return {
    title: menu.title,
    status: count + ' saved · ' + (state.mode ?? ''),
    nav: setupSections.map((name, i) => ({
      id: 'section:' + name,
      label: i + 1 + ' ' + name,
      current: name === section,
      group: 'SETUP',
    })),
    sidebarFrom: 52,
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
    details: [{ value: item.database?.name ?? section }, { value: help }],
    detailScroll: 0,
    focus: 'list',
    ...(notice ? { notice: { text: notice, warning: !!state.notice } } : {}),
    bindings: [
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
  };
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
    nav: [],
    list: menu.items.map((item, i) => {
      const action = menuVerb(item);
      const tag =
        action === 'Open' || action === 'Back' ? '' : action === 'Preview' ? 'Next →' : action;
      return {
        id: 'manage:' + item.key,
        label: item.label,
        ...(tag ? { tag } : {}),
        selected: i === at,
      };
    }),
    scroll: 0,
    details: [],
    detailScroll: 0,
    focus: 'list',
    ...(notice ? { notice: { text: notice, warning: !!state.notice } } : {}),
    bindings,
  };
}
