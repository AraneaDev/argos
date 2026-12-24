import type { Choice, Menu } from '../ui/menu.js';
import type { Controller } from '../policy/session.js';
import type { SensitiveAction } from '../ui/security.js';

type Plan = ReturnType<Controller['prepare']>;
export type Next = Page | Promise<Page>;
export interface Page {
  information?: string[];
  step?: Menu['step'];
  guard?: AbortSignal;
  title: string;
  hint?: string;
  tiles?: Menu['tiles'];
  about?: Menu['about'];
  items: Control[];
}
export interface Control extends Omit<Choice, 'key' | 'confirm'> {
  next?: (value: string, signal: AbortSignal) => Next;
  prepare?: () => Omit<Plan, 'run'> & { run: (...args: Parameters<Plan['run']>) => Next };
}

/** Include this in the confirmation whenever existing connection revisions will change. */
export function recordingWarning(affected: boolean) {
  return affected
    ? [
        'This change permanently deletes query history, results, pins, drafts and caches for the affected connections.',
      ]
    : [];
}

/** The same entries under a title of their own. */
export const grouped = (group: string, items: Control[]): Control[] =>
  items.map((item) => ({ ...item, group }));
/** An event's time, as every list shows it. */
export const timeOf = (at: string | number) =>
  new Date(at).toISOString().slice(0, 19).replace('T', ' ');

/** One event: its facts beside `items`, with a way to scroll them in a window that is too small. */
export function factPage(page: Page & { about: NonNullable<Menu['about']> }): Page {
  const information = page.about.map((fact) => fact.label + ' · ' + fact.value);
  const full = () => ({
    guard: page.guard,
    title: page.title,
    information,
    items: [back(() => page)],
  });
  return { ...page, items: [link('Read in full', full), ...page.items] };
}

/** Ordinary navigation and field changes never publish to a store. */
export const link = (label: string, next: () => Next): Control => ({ label, next });
export const back = (next: () => Next): Control => ({ ...link('Back', next), back: true });
export const field = (
  label: string,
  value: string,
  next: NonNullable<Control['next']>,
  masked = false
): Control => ({
  label: label + (value ? ' · ' + value : ''),
  field: value,
  next,
  masked,
});
/** Only this kind of control may commit, after a fresh bound challenge. */
export const apply = (
  label: string,
  action: SensitiveAction,
  review: string[],
  run: ReturnType<NonNullable<Control['prepare']>>['run'],
  fields?: Plan['fields']
): Control => ({
  label,
  prepare: () => ({ action, review: [label, ...review], run, fields }),
});

/** Format allowlisted metadata and settings as individual review lines. */
export function describe(data: object, prefix = ''): string[] {
  return Object.entries(data).flatMap(([key, value]): string[] => {
    if (value === undefined || value === '') return [];
    const name = prefix + key.replaceAll('_', ' ');
    if (value && typeof value === 'object') return describe(value, name + ' / ');
    return [name + ' · ' + String(value)];
  });
}
