import { schemaPages } from '../ui/schema.js';
import { randomUUID } from 'node:crypto';
import type { Runtime } from '../migration/recovery.js';
import type { Controller } from '../policy/session.js';
import { RequestError } from '../service/protocol.js';
import { adapters, connectionForm, type ConnectionIntent } from '../ui/connections.js';
import { auditPages } from '../ui/audit.js';
import { activityPages, recordingControls } from '../ui/activity.js';
import { redactionPages } from '../ui/redaction.js';
import { policyPages } from '../ui/policies.js';
import { quickControls } from '../ui/diagnostics.js';
import { launchTarget, ordinaryDraft, quickActions, type Menu } from '../ui/menu.js';
import { checkText, type BulkAction } from './connections.js';
import type { createDiagnostics } from './diagnostics.js';
import {
  apply,
  back,
  describe,
  field,
  link,
  recordingWarning,
  type Control,
  type Page,
} from './pages.js';
import { credentialPages } from './credential-pages.js';
import { filePages } from './file-pages.js';

function record(input: unknown, ...keys: string[]): asserts input is Record<string, unknown> {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((k) => !keys.includes(k))
  )
    throw Error('Invalid input');
}

/** Each socket gets a private form, one current page and single-page action keys. */
export function managementController(
  runtime: Runtime,
  service: ReturnType<typeof createDiagnostics>,
  lifetime: AbortSignal,
  encrypted = false,
  session: string = randomUUID()
): Controller {
  const { connections, references } = service;
  service.disclosure.attach(lifetime);
  const reviewer = service.approvals.reviewer(lifetime);
  const recordings = recordingControls(service, home);
  const activity = activityPages(service, home, recordings);
  const schema = schemaPages(service, session, home);
  const audit = auditPages(runtime.stores.config, service.retention, home);
  const redactions = redactionPages(runtime, service, home);
  const policies = policyPages(runtime, service, home);
  const form = connectionForm(connections, () => ({
    ...references.catalog(),
    policies: policies.options(),
    redactions: redactions.options(),
  }));
  const files = filePages(runtime, connections, home, encrypted);
  const credentials = credentialPages(references, home, runtime.providers);
  const controls = quickControls(service);
  let current = new Map<string, Control>();
  let revision = 0;
  let pageGuard: AbortSignal | undefined;
  lifetime.addEventListener(
    'abort',
    () => {
      current.clear();
      schema.cancel();
      files.cancel();
      credentials.cancel();
      form.discard();
    },
    { once: true }
  );
  function display(page: Page, guard?: (signal: AbortSignal) => void): Menu {
    lifetime.throwIfAborted();
    pageGuard = page.guard;
    if (pageGuard) guard?.(pageGuard);
    revision = connections.revision();
    current = new Map();
    const items = page.items.map((control) => {
      const key = randomUUID();
      current.set(key, control);
      const { label, field, masked, back } = control;
      return { key, label, field, masked, back, confirm: !!control.prepare };
    });
    return { title: page.title, hint: page.hint, items, guarded: pageGuard ? true : undefined };
  }
  function lookup(input: unknown, write: boolean) {
    record(input, ...(write ? ['key'] : ['key', 'value']));
    const action = typeof input.key === 'string' && current.get(input.key);
    if (
      !action ||
      !!action.prepare !== write ||
      (action.field === undefined
        ? Object.hasOwn(input, 'value')
        : typeof input.value !== 'string' || input.value.length > 65536)
    )
      throw Error('Invalid control');
    if (connections.revision() !== revision) throw new RequestError('stale');
    return { action, value: input.value as string };
  }
  function observation(id: string) {
    const status = service.last(id);
    return status.observedAt
      ? (status.ok ? 'Passed' : 'Failed') + ' · ' + status.observedAt
      : 'Untested';
  }
  function home(hint = 'Save offline · Test only on request'): Page {
    files.cancel();
    credentials.cancel();
    const { list } = form.view();
    return {
      title: 'Manage connections',
      hint,
      items: [
        link('New connection', types),
        ...list.items.connections!.map(({ id, name, summary }) =>
          link(name + ' · ' + summary + ' · ' + observation(id), () => details(id))
        ),
        field('New group', '', (name) => {
          checkText(name);
          return {
            title: 'New group',
            items: [
              apply('Create group', 'connection', [name], () => {
                connections.createGroup(name, revision);
                return home('Group created');
              }),
              back(home),
            ],
          };
        }),
        link('Groups', groups),
        link('Credentials and SSH', credentials.index),
        link('Permission profiles', policies.index),
        link('Redaction profiles', redactions.index),
        uri(),
        ...files.actions(),
        link('Recording · ' + recordings.label(null), recordings.index),
        link('Activity', () => activity.page()),
        link('Security audit', () => audit()),
        link('Schema explorer', () => schema.index()),
      ],
    };
  }
  function uri() {
    return field(
      'Paste URI · password discarded',
      '',
      (value) => edit({ type: 'uri', value }),
      true
    );
  }
  function types(): Page {
    return {
      title: 'Choose adapter',
      items: [
        ...adapters.map((adapter) => link(adapter, () => edit({ type: 'new', adapter }))),
        uri(),
        back(home),
      ],
    };
  }
  function details(id: string, focus?: string): Page {
    const row = connections.get(id);
    const status = controls.view(id);
    const items: Control[] = [
      link('Edit', () => edit({ type: 'edit', id })),
      link('Duplicate', () => edit({ type: 'duplicate', id })),
    ];
    for (const kind of ['test', row.enabled ? 'disable' : 'enable', 'clear-cache'] as const) {
      if (focus && kind !== focus) continue;
      items.push(
        apply(
          quickActions[kind],
          'test' === kind ? 'test' : kind === 'clear-cache' ? 'cache' : 'connection',
          [
            row.name,
            ...recordingWarning(kind === 'enable' || kind === 'disable'),
            'Revision ' + row.revision,
            ...describe({ id, policy: row.policyId, settings: row.config, limits: row.extension }),
            ...(kind === 'enable'
              ? [
                  ...policies.review(row.policyId),
                  ...redactions.review(row.redactionId, row.allowReveal),
                ]
              : []),
            ...(kind === 'enable'
              ? ['All clients can access this connection under its policy.']
              : []),
          ],
          async (signal) => {
            await controls.dispatch({ id, kind, revision: status.revision });
            signal.throwIfAborted();
            return details(id);
          }
        )
      );
    }
    if (focus) items.splice(0, 2);
    return {
      title: row.name + ' · ' + (row.enabled ? 'Enabled' : 'Disabled'),
      hint: observation(id),
      items: [
        ...items,
        back(home),
        ...(status.checks ?? []).map((c) => link(c.stage + ' · ' + c.status, () => details(id))),
        link('Recording · ' + recordings.label(id), () => recordings.choices(id)),
        ...redactions
          .review(row.redactionId, row.allowReveal)
          .map((line) => link(line, () => details(id))),
        ...policies.review(row.policyId).map((line) => link(line, () => details(id))),
        ...describe({
          policy: row.policyId,
          config: row.config,
          limits: row.extension,
          security: row.security,
        }).map((line) => link(line, () => details(id))),
      ],
    };
  }
  async function edit(intent?: ConnectionIntent) {
    if (intent) await form.dispatch(intent);
    return editor();
  }
  function editor(): Page {
    const { editor: draft, notice, list } = form.view();
    if (!draft) throw Error('No draft');
    const slots = (['database', 'ssh'] as const).filter(
      (slot) => slot === 'ssh' || draft.adapter !== 'sqlite'
    );
    const named = (id?: string) =>
      draft.available.find((option) => option.id === id)?.name ?? 'None';
    const items: Control[] = draft.fields.map(({ key, label, value, kind, options }) => {
      const title =
        (
          {
            groupId: 'group',
            sshProfileId: 'SSH profile',
            policyId: 'Permission profile',
            redactionId: 'Redaction profile',
            allowReveal: 'Allow temporary reveal',
          } as Record<string, string>
        )[key] ?? label;
      const set = (value: string) => edit({ type: 'set', field: key, value });
      const choices =
        options ??
        (kind === 'boolean'
          ? ['true', 'false', ...(key === 'enabled' ? [] : [''])].map((id) => ({
              id,
              name: id || 'Default',
            }))
          : undefined);
      if (!choices) return field(title, value, set);
      return link(title + ' · ' + (choices.find((o) => o.id === value)?.name ?? value), () => ({
        title,
        items: [...choices.map((o) => link(o.name, () => set(o.id))), back(editor)],
      }));
    });
    const refs = references.catalog().credentials;
    items.splice(
      1,
      0,
      ...slots.map((slot) => {
        const title = slot === 'database' ? 'Database credential' : 'SSH credential';
        return link(title + ' · ' + named(draft.credentials[slot]?.id), () => ({
          title,
          hint: 'Create credentials from the main menu',
          items: [
            link('None', () => edit({ type: 'credential', slot })),
            ...refs
              .filter((c) => c.slot === slot)
              .map((c) =>
                link(c.name + ' · ' + c.ref.provider, () =>
                  edit({ type: 'credential', slot, ref: c.ref })
                )
              ),
            back(editor),
          ],
        }));
      })
    );
    items.unshift({
      label: 'Save offline',
      prepare() {
        const save = form.prepareSave();
        return {
          action: 'connection',
          review: [
            'Save offline',
            ...recordingWarning(list.items.connections!.some((row) => row.id === draft.id)),
            draft.adapter,
            'ID ' + draft.id,
            ...draft.fields
              .filter((f) => f.value)
              .map(
                (f) => f.label + ' · ' + (f.options?.find((o) => o.id === f.value)?.name ?? f.value)
              ),
            ...slots.map((slot) => slot + ' credential · ' + named(draft.credentials[slot]?.id)),
            ...describe(draft.credentials),
            ...redactions.review(
              draft.fields.find((f) => f.key === 'redactionId')!.value,
              draft.fields.find((f) => f.key === 'allowReveal')!.value === 'true'
            ),
            ...policies.review(draft.fields.find((f) => f.key === 'policyId')!.value),
            ...(draft.fields.some((f) => f.key === 'enabled' && f.value === 'true')
              ? ['All clients can access this connection under its policy.']
              : []),
          ],
          run: async () => {
            await save();
            await form.dispatch({ type: 'cancel' });
            return home('Saved offline');
          },
        };
      },
    });

    items.push(
      back(async () => {
        await form.dispatch({ type: 'cancel' });
        return home();
      })
    );
    return {
      title: 'Edit · ' + draft.adapter,
      hint: notice || 'Select to change · s Save · Esc Cancel',
      items,
    };
  }
  function groups(): Page {
    return {
      title: 'Groups',
      items: [
        ...[{ name: 'Ungrouped', id: undefined }, ...connections.groups()].map(({ name, id }) =>
          link(name, () => {
            const bulk = (action: BulkAction) => {
              const review = connections.reviewGroup(id, action);
              return apply(
                action[0].toUpperCase() + action.slice(1) + ' group',
                action === 'test' ? 'test' : 'connection',
                [
                  name,
                  ...recordingWarning(action !== 'test' && review.members.length > 0),
                  ...describe(review.members),
                  ...(action === 'enable' ? ['All clients share enabled connections.'] : []),
                ],
                async (signal) => {
                  const results = await connections.bulk(review, signal);
                  return {
                    title: name + ' · ' + action,
                    items: [
                      back(groups),
                      ...results.map((result) =>
                        link(
                          connections.get(result.id).name +
                            ' · ' +
                            (result.ok ? 'OK' : (result.reason ?? result.status ?? 'Failed')) +
                            (action === 'test' ? ' · ' + observation(result.id) : ''),
                          () => details(result.id)
                        )
                      ),
                    ],
                  };
                }
              );
            };
            return {
              title: name,
              items: [bulk('enable'), bulk('disable'), bulk('test'), back(groups)],
            };
          })
        ),
        back(home),
      ],
    };
  }
  async function start(input: unknown): Promise<Page> {
    if (typeof input === 'string') input = { target: input };
    record(input, 'target', 'draft', 'legacyPath');
    if (typeof input.target !== 'string') throw Error('Invalid location');
    const { kind, id, revision: expected } = launchTarget(input.target);
    if (input.legacyPath !== undefined) {
      if (kind !== 'import' || typeof input.legacyPath !== 'string')
        throw Error('Invalid import path');
      checkText(input.legacyPath);
      return files.legacy(input.legacyPath);
    }
    const draft = ordinaryDraft(input.draft ?? {});
    await form.dispatch({ type: 'cancel' });
    if (id && connections.get(id).revision !== expected) throw new RequestError('stale');
    const adapter = adapters.find((type) => type === kind);
    if (adapter || (id && (kind === 'edit' || kind === 'duplicate'))) {
      if (adapter) await form.dispatch({ type: 'new', adapter });
      else await form.dispatch({ type: kind as 'edit' | 'duplicate', id: id! });
      for (const [field, value] of Object.entries(draft))
        await form.dispatch({ type: 'set', field, value });
      return editor();
    }
    if (id) return details(id, kind);
    if (kind === 'schema') return schema.index();
    if (kind === 'activity') return activity.page();
    if (kind === 'audit') return audit();
    if (kind === 'recording') return recordings.index();
    if (kind === 'redaction') return redactions.index();
    if (kind === 'policies') return policies.index();
    if (kind === 'credentials') return credentials.index();
    if (kind === 'groups') return groups();
    if (kind === 'uri') return { title: 'Import connection URI', items: [uri(), back(home)] };
    if (kind === 'import' || kind === 'export' || kind === 'restore')
      return { title: 'Configuration files', items: [...files.actions(), back(home)] };
    return home();
  }
  return {
    staleMenu: () => pageGuard?.aborted,
    reviewId: reviewer.reviewId,
    revealId: recordings.revealId,
    clearReveals() {
      reviewer.clear();
      recordings.clearReveal();
      service.disclosure.clear();
    },
    async read(operation, input, signal, guard) {
      signal.throwIfAborted();
      if (operation.startsWith('approval-')) return reviewer.read(operation, input);
      reviewer.clear();
      if (operation.startsWith('activity-')) {
        guard?.(signal);
        return recordings.read(operation, input, guard);
      }
      guard?.(signal);
      if (operation === 'menu') {
        schema.cancel();
        current = new Map();
        const page = await start(input);
        signal.throwIfAborted();
        return display(page, guard);
      }
      if (operation !== 'choose') throw Error('Invalid navigation');
      const { action, value } = lookup(input, false);
      if (action.field !== undefined && !action.masked) checkText(value);
      const page = await action.next!(value, signal);
      signal.throwIfAborted();
      return display(page, guard);
    },
    prepare(operation, input) {
      if (operation.startsWith('approval-')) return reviewer.prepare(operation, input);
      reviewer.clear();
      if (operation.startsWith('activity-')) return recordings.prepare(operation, input);
      if (operation === 'reveal' && typeof input === 'string')
        return service.disclosure.prepareReveal(input);
      if (operation !== 'apply') throw Error('Invalid operation');
      const { action } = lookup(input, true);
      const snapshot = current;
      const expected = revision;
      const plan = action.prepare!();
      return {
        ...plan,
        async run(signal, answers) {
          signal.throwIfAborted();
          if (snapshot !== current || connections.revision() !== expected)
            throw new RequestError('stale');
          const page = await plan.run(signal, answers);
          signal.throwIfAborted();
          return display(page);
        },
      };
    },
  };
}
