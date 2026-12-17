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
  function index(saved?: string): Page {
    return {
      title: 'Redaction profiles',
      hint: saved
        ? 'Saved · assign in Edit connection'
        : 'Create a profile or open one to inspect its rules',
      items: [
        link('Create profile from template', templates),
        ...catalog().map((p) =>
          link(p.name + (templateIds.includes(p.id) ? ' · built-in' : ' · edit'), () => editor(p))
        ),
        back(home),
      ],
    };
  }
  function templates(): Page {
    return {
      title: 'Choose a starting profile',
      hint: 'Select a template and name your copy',
      items: [
        ...templateIds.map(load).map((p) =>
          link(
            p.name +
              ' · ' +
              (p.allow ? 'allowlisted columns only' : p.rules.length + ' masking rules'),
            () => ({
              title: 'Create from ' + p.name,
              hint: 'Give your new profile a unique name',
              items: [duplicate(p, 'New profile name'), back(templates)],
            })
          )
        ),
        back(index),
      ],
    };
  }
  function duplicate(profile: RedactionProfile, label = 'Duplicate as new profile') {
    return field(label, '', (value) =>
      editor({ ...profile, id: randomUUID(), revision: 0, name: value.trim() }, true)
    );
  }
  function editor(profile: RedactionProfile, dirty = false): Page {
    if (!validRedaction(profile)) throw Error('Check profile name and rules');
    const fixed = templateIds.includes(profile.id);
    const { name, rules, allow } = profile;
    const here = () => editor(profile, dirty);
    const update = (patch: Partial<RedactionProfile>) => editor({ ...profile, ...patch }, true);
    const items: Control[] = [];
    if (fixed) items.push(duplicate(profile));
    else {
      if (allow)
        items.push(
          field('Allowed columns', allow.join(', '), (value) =>
            update({ allow: value.trim() ? value.split(',').map((p) => p.trim()) : [] })
          )
        );
      if (rules.length < 100)
        items.push(
          field('Add rule · column pattern, e.g. *phone*', '', (pattern) =>
            editRule(pattern.trim(), rules.length)
          )
        );
    }
    items.push(link('Preview sample', () => preview(profile, dirty)));
    if (!fixed) {
      items.push(
        profileSave(service, runtime, {
          kind: 'redaction',
          profile,
          catalog,
          valid: validRedaction,
          summary: summary(profile),
          index: () => index(name),
        }),
        field('Name', name, (value) => update({ name: value.trim() })),
        link('Strict allowlist · ' + (allow ? 'on' : 'off'), () =>
          update({ allow: allow ? null : [] })
        )
      );
      if (!dirty) items.push(duplicate(profile));
    }
    items.push(
      link('Rules and limitations', () => ({
        title: 'Pattern help',
        hint: 'First matching rule wins',
        items: [...limits.map((s) => link(s, here)), back(here)],
      }))
    );
    function editRule(pattern: string, i: number): Page {
      const set = (rule: Rule) => {
        const copy = rules.slice();
        copy[i] = rule;
        return update({ rules: copy });
      };
      return {
        title: pattern,
        hint:
          i < rules.length
            ? 'Edit rule · ' + describe(rules[i])
            : 'Choose how to handle matching columns',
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
                ...(i > 0
                  ? [
                      link('Move first', () =>
                        update({ rules: [rules[i], ...rules.filter((_, k) => k !== i)] })
                      ),
                    ]
                  : []),
                link('Delete rule', () => update({ rules: rules.filter((_, k) => k !== i) })),
              ]
            : []),
          back(here),
        ],
      };
    }
    items.push(
      ...rules.map((r, i) =>
        fixed
          ? link(describe(r), () => ({
              title: describe(r),
              hint: 'Read-only rule · duplicate the profile to edit',
              items: [duplicate(profile), back(here)],
            }))
          : link('Edit · ' + describe(r), () => editRule(r.pattern, i))
      ),
      back(() =>
        dirty
          ? {
              title: 'Unsaved changes',
              hint: name,
              items: [{ ...back(here), label: 'Keep editing' }, link('Discard changes', index)],
            }
          : index()
      )
    );
    return {
      title: (fixed ? 'Template · ' : 'Edit profile · ') + name,
      hint: fixed
        ? 'Read-only · ' +
          (allow ? 'no columns allowed until customized' : 'duplicate to edit rules')
        : (dirty ? 'Unsaved' : 'Editing') +
          ' · ' +
          (allow?.length === 0
            ? 'No columns allowed yet'
            : rules.length + ' rules · first match wins'),
      items,
    };
  }
  function preview(profile: RedactionProfile, dirty: boolean, extra = ''): Page {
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
    const here = () => preview(profile, dirty, extra);
    return {
      title: 'Preview · ' + profile.name,
      hint: 'Synthetic value Example0042 · profile only',
      items: [
        field('Try column name', extra, (value) => preview(profile, dirty, value)),
        ...Object.keys(sample).map((label) => {
          const name = result.names.get(label)!;
          const action = result.transformed.find((t) => t.label === name)?.action;
          const outcome = (action ?? 'clear') + ' · ' + (result.rows[0][name] ?? 'omitted');
          return link(label + ' · ' + outcome, () => ({
            title: 'Sample · ' + label,
            hint: 'Example0042 → ' + outcome,
            items: [link('Return to profile', () => editor(profile, dirty)), back(here)],
          }));
        }),
        back(() => editor(profile, dirty)),
      ],
    };
  }
  return {
    index,
    templates,
    options: () => catalog().map(({ id, name }) => ({ id, name })),
    review: (id?: string, reveal = false) => [
      ...summary(load(id)),
      reveal
        ? 'Temporary reveal enabled · fresh authentication required · live originals up to 30 seconds.'
        : 'Temporary reveal disabled.',
    ],
  };
}
