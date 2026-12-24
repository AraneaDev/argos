import { purgeRecording } from '../activity/recording.js';
import { randomUUID } from 'node:crypto';
import type { Runtime } from '../migration/recovery.js';
import { RequestError } from '../service/protocol.js';
import type { createDiagnostics } from '../management/diagnostics.js';
import { checkText } from '../management/connections.js';
import {
  apply,
  back,
  field,
  grouped,
  link,
  recordingWarning,
  type Control,
  type Page,
} from '../management/pages.js';
import {
  builtins,
  loadProfile,
  operations,
  validProfile,
  type Decision,
  type PermissionProfile,
} from '../policy/evaluate.js';
import { hasRestrictions, levels } from '../policy/objects.js';

const labels: Record<Decision, string> = {
  allow: 'Allow',
  deny: 'Deny',
  approve: 'Require approval',
};
const actions = { allow: 'Allow', exclude: 'Exclude' };
function summary(profile: PermissionProfile) {
  const { name, rules, objects } = profile;
  return [
    'Permission profile · ' + name,
    ...operations.map((op) => op + ' · ' + labels[rules[op]]),
    ...levels.flatMap((level) =>
      (['allow', 'exclude'] as const).map(
        (key) =>
          actions[key] +
          ' ' +
          level +
          ' · ' +
          (objects[level][key].join(', ') || (key === 'allow' ? 'all' : 'none'))
      )
    ),
    ...(hasRestrictions(objects)
      ? [
          'Exclusions override allowlists. Only simple reads of verified base tables and filtered discovery.',
          'Writes, views, nested queries, routines and dynamic SQL are blocked under object restrictions.',
        ]
      : []),
    'Select only, adapter limits and database grants still apply. The editor always stays read-only.',
  ];
}

/** Protected management pages. Each navigation creates a new proposal captured by its own controls. */
export function policyPages(
  runtime: Runtime,
  service: ReturnType<typeof createDiagnostics>,
  home: () => Page
) {
  const { stores } = runtime;

  const load = (id: string) => loadProfile(stores.config, id);
  const catalog = () => [
    ...builtins,
    ...stores.config.entries('policy:').map(([key]) => load(key.slice(7))),
  ];
  function index(): Page {
    return {
      title: 'Permission profiles',
      hint: 'Duplicate a template, then assign it in Edit connection',
      items: [
        ...catalog().map((profile) => link(profile.name, () => editor(profile))),
        field('New profile from Read-only', '', (name) => duplicate(builtins[0], name)),
        back(home),
      ],
    };
  }
  function duplicate(profile: PermissionProfile, name: string) {
    return editor({ ...profile, id: randomUUID(), revision: 0, name: name.trim() });
  }
  function editor(profile: PermissionProfile): Page {
    const fixed = builtins.some((p) => p.id === profile.id);
    const { name, rules, objects } = profile;
    const items: Control[] = [];
    if (!fixed) {
      items.push(
        profileSave(service, runtime, {
          kind: 'policy',
          profile,
          catalog,
          valid: validProfile,
          summary: summary(profile),
          index,
        }),
        field('Name', name, (value) => editor({ ...profile, name: value.trim() }))
      );
    }
    items.push(field('Duplicate', '', (name) => duplicate(profile, name)));
    for (const op of operations) {
      items.push(
        ...grouped('Operations', [
          link(op + ' · ' + labels[rules[op]], () =>
            fixed
              ? editor(profile)
              : {
                  title: op,
                  items: [
                    ...(['allow', 'deny', 'approve'] as const).map((value) =>
                      link(labels[value], () =>
                        editor({ ...profile, rules: { ...rules, [op]: value } })
                      )
                    ),
                    back(() => editor(profile)),
                  ],
                }
          ),
        ])
      );
    }
    if (!fixed) {
      for (const level of levels)
        for (const key of ['allow', 'exclude'] as const) {
          items.push(
            ...grouped('Objects', [
              field(actions[key] + ' ' + level, objects[level][key].join(', '), (value) => {
                const patterns = value.trim() ? value.split(',').map((p) => p.trim()) : [];
                const updated = {
                  ...profile,
                  objects: { ...objects, [level]: { ...objects[level], [key]: patterns } },
                };
                if (!validProfile(updated)) throw Error('Check name and patterns');
                return editor(updated);
              }),
            ])
          );
        }
      items.push(
        ...grouped('Objects', [
          link('Pattern help', () => ({
            title: 'Object patterns',
            information: [
              'Separate patterns with commas. Use * for any text and ? for one character.',
              'Optional qualifiers · schema.table.column, table.column or column',
              'Use catalog spelling. SQLite ignores ASCII case.',
              'Empty allowlists allow all. Exclusions always win.',
              'Object rules block writes, routines, views and complex reads.',
            ],
            items: [back(() => editor(profile))],
          })),
        ])
      );
    }
    items.push(back(index));
    return {
      title: name,
      hint: fixed
        ? 'Built-in · duplicate to customize'
        : 'Comma lists · * and ? · empty allows all',
      items,
    };
  }
  return {
    index,
    options: () =>
      catalog()
        .filter((p) => p.id !== 'read-only')
        .map(({ id, name }) => ({ id, name })),
    review: (id: string) =>
      id === 'legacy' ? ['Choose a profile before enabling.'] : summary(load(id)),
  };
}

/** Both types of shared profile must invalidate exactly the connections in the review. */
export function profileSave<T extends { id: string; name: string; revision: number }>(
  service: ReturnType<typeof createDiagnostics>,
  runtime: Runtime,
  options: {
    kind: 'policy' | 'redaction';
    profile: T;
    catalog: () => readonly T[];
    valid: (p: T) => boolean;
    summary: string[];
    index: () => Page;
  }
) {
  const { connections } = service;
  const { stores } = runtime;
  const { kind, profile, catalog, valid, summary, index } = options;
  const { name, id } = profile;
  const affected = connections
    .list()
    .filter((row) => (kind === 'policy' ? row.policyId : row.redactionId) === id);
  const revision = connections.revision();
  return apply(
    'Save profile',
    'policy',
    [
      ...recordingWarning(affected.length > 0),
      ...summary,
      'Affected connections · ' + affected.length,
      ...affected.map((row) => row.name + ' · ' + row.id + ' · revision ' + row.revision),
    ],
    () => {
      checkText(name);
      if (!valid(profile)) throw Error('Invalid profile');
      const normalized = (value: string) => value.normalize('NFKC').toLowerCase().trim();
      stores.transaction(() => {
        // Navigation can capture a newer global revision while the draft still has old rules.
        const profiles = catalog();
        const stored = profiles.find((p) => p.id === id);
        if (connections.revision() !== revision || (stored?.revision ?? 0) !== profile.revision)
          throw new RequestError('stale');
        if (profiles.some((p) => p.id !== id && normalized(p.name) === normalized(name)))
          throw Error('Review profile again');
        const next = revision + 1;
        stores.config.set(kind + ':' + id, { ...profile, revision: next });
        for (const row of affected) {
          stores.config.set('connection:' + row.id, { ...row, revision: next });
        }
        purgeRecording(
          stores,
          affected.map((r) => r.id)
        );
        stores.config.set('revision', next);
      });
      service.invalidate(affected.map((row) => row.id));
      return index();
    }
  );
}
