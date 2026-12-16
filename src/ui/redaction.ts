import { randomUUID } from 'node:crypto';
import type { Runtime } from '../migration/recovery.js';
import type { createDiagnostics } from '../management/diagnostics.js';
import { back, field, link, type Control, type Page } from '../management/pages.js';
import {
  loadRedaction,
  templateIds,
  validRedaction,
  type RedactionProfile,
  type Rule,
} from '../policy/disclosure.js';
import { profileSave } from './policies.js';

const limits = [
  'Aliases and computed values can hide source columns. Use database grants for isolation.',
  'Rules match column labels without regard to case. First match wins. * matches any text and ? one character.',
  'Strict checks the exact allowed names first. Empty allows none. Legacy rules still apply.',
  'Pseudonyms change on restart. Protected input needs temporary reveal for approval.',
];
function describe(rule: Rule) {
  return (
    rule.pattern +
    ' · ' +
    rule.action +
    (rule.action === 'last' ? ' ' + rule.count : rule.action === 'replace' ? ' ' + rule.text : '')
  );
}
function summary(p: RedactionProfile) {
  return [
    'Redaction profile · ' + p.name,
    p.allow === null
      ? 'Columns · all before rules'
      : 'Allowed columns · ' + (p.allow.join(', ') || 'none'),
    ...p.rules.map(describe),
    ...limits,
  ];
}

/** No database access. Preview only synthetic values under the current draft. */
export function redactionPages(
  runtime: Runtime,
  service: ReturnType<typeof createDiagnostics>,
  home: () => Page
) {
  const { config } = runtime.stores;
  const load = (id?: string) => loadRedaction(config, id);
  const catalog = () => [
    ...templateIds.map(load),
    ...config.entries('redaction:').map(([key]) => load(key.slice(10))),
  ];
  function index(): Page {
    return {
      title: 'Redaction profiles',
      hint: 'Duplicate to customize · assign in Edit connection',
      items: [...catalog().map((p) => link(p.name, () => editor(p))), back(home)],
    };
  }
  function editor(profile: RedactionProfile): Page {
    if (!validRedaction(profile)) throw Error('Check profile name and rules');
    const fixed = templateIds.includes(profile.id);
    const { name, rules, allow } = profile;
    const here = () => editor(profile);
    const update = (patch: Partial<RedactionProfile>) => editor({ ...profile, ...patch });
    const items: Control[] = [
      field('Duplicate', '', (value) =>
        update({ id: randomUUID(), revision: 0, name: value.trim() })
      ),
      link('Preview sample', () => preview(profile)),
      link('Rules and limitations', () => ({
        title: 'Pattern help',
        items: [...limits.map((s) => link(s, here)), back(here)],
      })),
    ];
    if (!fixed) {
      items.unshift(
        profileSave(service, runtime, {
          kind: 'redaction',
          profile,
          catalog,
          valid: validRedaction,
          summary: summary(profile),
          index,
        })
      );
      items.push(
        field('Name', name, (value) => update({ name: value.trim() })),
        link('Strict allowlist · ' + (allow ? 'on' : 'off'), () =>
          update({ allow: allow ? null : [] })
        )
      );
      if (allow)
        items.push(
          field('Allowed columns', allow.join(', '), (value) =>
            update({ allow: value.trim() ? value.split(',').map((p) => p.trim()) : [] })
          )
        );
      items.push(
        field('Add rule · pattern', '', (pattern) => editRule(pattern.trim(), rules.length))
      );
    }
    function editRule(pattern: string, i: number): Page {
      const set = (rule: Rule) => {
        const copy = rules.slice();
        copy[i] = rule;
        return update({ rules: copy });
      };
      return {
        title: pattern,
        hint: 'First matching rule wins',
        items: [
          link('Mask', () => set({ action: 'mask', pattern })),
          link('Partial mask', () => set({ action: 'partial', pattern })),
          field('Last characters · 1 to 16', '', (count) =>
            set({ action: 'last', pattern, count: Number(count) })
          ),
          field('Replacement text', '', (text) => set({ action: 'replace', pattern, text })),
          link('Remove column', () => set({ action: 'remove', pattern })),
          link('Keyed pseudonym', () => set({ action: 'pseudonym', pattern })),
          ...(i < rules.length
            ? [
                field('Pattern', pattern, (value) => set({ ...rules[i], pattern: value.trim() })),
                link('Move first', () =>
                  update({ rules: [rules[i], ...rules.filter((_, k) => k !== i)] })
                ),
                link('Delete rule', () => update({ rules: rules.filter((_, k) => k !== i) })),
              ]
            : []),
          back(here),
        ],
      };
    }
    if (fixed) items.push(link(allow ? 'No columns allowed' : 'All columns before rules', here));
    items.push(
      ...rules.map((r, i) => link(describe(r), fixed ? here : () => editRule(r.pattern, i))),
      back(index)
    );
    return {
      title: name,
      hint: fixed ? 'Built-in · duplicate to customize' : 'First match wins · * and ?',
      items,
    };
  }
  function preview(profile: RedactionProfile, extra = ''): Page {
    const labels = new Set([
      'id',
      'password',
      'phone',
      'email',
      'name',
      ...(profile.allow ?? []),
      ...profile.rules.map((r) => r.pattern.replaceAll('*', '').replaceAll('?', 'x')),
      extra,
    ]);
    labels.delete('');
    const sample = Object.fromEntries(Array.from(labels, (label) => [label, 'Example0042']));
    const result = service.disclosure.preview(profile, [sample]);
    const here = () => preview(profile, extra);
    return {
      title: 'Preview · ' + profile.name,
      hint: 'Synthetic value Example0042 · profile only',
      items: [
        field('Try column name', extra, (value) => preview(profile, value)),
        ...Object.keys(sample).map((label) => {
          const name = result.names.get(label)!;
          const action = result.transformed.find((t) => t.label === name)?.action;
          return link(
            label + ' · ' + (action ?? 'clear') + ' · ' + (result.rows[0][name] ?? 'omitted'),
            here
          );
        }),
        back(() => editor(profile)),
      ],
    };
  }
  return {
    index,
    options: () => catalog().map(({ id, name }) => ({ id, name })),
    review: (id?: string, reveal = false) => [
      ...summary(load(id)),
      reveal
        ? 'Temporary reveal enabled · fresh authentication required · live originals up to 30 seconds.'
        : 'Temporary reveal disabled.',
    ],
  };
}
