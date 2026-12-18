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
