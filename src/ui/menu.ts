import { approvalId, queryTab, cells, fit, printable, type ScreenRow } from './model.js';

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
