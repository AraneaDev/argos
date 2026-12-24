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
  grouped,
  link,
  recordingWarning,
  timeOf,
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
/** What each action on a connection does. */
const actionHelp = {
  test: 'Connect once and check each step.',
  enable: 'Let clients use this connection under its policy. Its query history is deleted.',
  disable: 'Stop all access. The settings stay, its query history is deleted.',
  'clear-cache': 'Discard the cached results of this connection.',
};

/**
 *
 */
export function managementController(
  runtime: Runtime,
  service: ReturnType<typeof createDiagnostics>,
  lifetime: AbortSignal,
  encrypted = false,
  session: string = randomUUID()
): Controller {
  const { connections, references } = service;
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
      const { label, field, masked, back, verb, section, description, database, group, tag } =
        control;
      return {
        key,
        label,
        field,
        masked,
        back,
        verb,
        section,
        description,
        database,
        group,
        tag,
        confirm: !!control.prepare,
      };
    });
    return {
      step: page.step,
      information: page.information,
      title: page.title,
      hint: page.hint,
      tiles: page.tiles,
      about: page.about,
      items,
      guarded: pageGuard ? true : undefined,
    };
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
      ? (status.ok ? 'Passed' : 'Failed') + ' · ' + timeOf(status.observedAt) + ' UTC'
      : 'Untested';
  }
  function home(hint = '', savedId?: string): Page {
    files.cancel();
    credentials.cancel();
    const { list } = form.view();
    return {
      title: 'Manage connections',
      step: 'home',
      hint,
      items: [
        {
          section: 'Connections',
          ...link('New connection', types),
          description:
            'Choose a database type and save offline. You can test it before enabling access.',
        },
        {
          section: 'Connections',
          ...uri(),
          description: 'Start from a connection string. Select credentials separately.',
        },
        ...list.items.connections!.map(({ id, name, summary }): Control => ({
          section: 'Connections',
          ...link(name + ' · ' + summary + ' · ' + observation(id), () => details(id)),
          database: { name, status: summary ?? '', saved: id === savedId },
          description: observation(id),
        })),
        {
          section: 'Groups',
          ...field('New group', '', (name) => {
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
          description: 'Create a group to organize related databases.',
        },
        {
          section: 'Groups',
          ...link('Groups', groups),
          description: 'Review the members before testing, enabling or disabling a whole group.',
        },
        {
          section: 'Security',
          ...link('Credentials and SSH', credentials.index),
          description: 'Manage database logins, SSH keys and tunnel settings.',
        },
        {
          section: 'Security',
          ...link('Permission profiles', policies.index),
          description: 'Choose which operations are allowed, denied or require approval.',
        },
        {
          section: 'Redaction',
          ...link('Redaction profiles', redactions.index),
          description: 'Inspect rules, edit a saved profile or preview masking on sample data.',
        },
        {
          section: 'Redaction',
          ...link('Create profile from template', redactions.templates),
          description:
            'Start with a built-in profile. Assign the saved copy in the connection editor.',
        },
        ...files.actions().map((action): Control => ({ ...action, section: 'Files' })),
        {
          section: 'Activity',
          ...link('Recording · ' + recordings.label(null), recordings.index),
          description: 'Choose what to store in query history.',
        },
        {
          section: 'Activity',
          ...link('Activity', () => activity.page()),
          description: 'Inspect recent activity for your connections.',
        },
        {
          section: 'Activity',
          ...link('Security audit', () => audit()),
          description: 'Review access, approvals and security changes.',
        },
        {
          section: 'Connections',
          ...link('Schema explorer', () => schema.index()),
          description: 'Browse tables and columns on a permitted connection.',
        },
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
      {
        ...link('Edit', () => edit({ type: 'edit', id })),
        description: 'Change the server, policy or limits.',
      },
      {
        ...link('Duplicate', () => edit({ type: 'duplicate', id })),
        description: 'Start a new connection from this one.',
      },
    ];
    for (const kind of ['test', row.enabled ? 'disable' : 'enable', 'clear-cache'] as const) {
      if (focus && kind !== focus) continue;
      items.push({
        ...apply(
          quickActions[kind],
          'test' === kind ? 'test' : kind === 'clear-cache' ? 'cache' : 'connection',
          [
            row.name,
            ...recordingWarning(kind === 'enable' || kind === 'disable'),
            'Revision ' + row.revision,
            ...describe({ id, policy: row.policyId, settings: row.config, limits: row.extension }),
            ...(kind === 'enable'
              ? [...policies.review(row.policyId), ...redactions.review(row.redactionId)]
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
        ),
        description: actionHelp[kind],
      });
    }
    if (focus) items.splice(0, 2);
    const inspect = (label: string, description: string, lines: () => string[]) => ({
      ...link(label, () => ({
        title: label + ' · ' + row.name,
        information: lines(),
        items: [back(() => details(id, focus))],
      })),
      description,
    });
    const checks = status.checks ?? [];
    return {
      title: row.name + ' · ' + (row.enabled ? 'Enabled' : 'Disabled'),
      hint: row.config.type + ' · ' + observation(id),
      items: [
        ...grouped('Actions', items),
        ...grouped('Rules and results', [
          ...(checks.length
            ? [
                inspect('Test results', 'What each step of the last test found.', () =>
                  checks.map((c) => c.stage + ' · ' + c.status)
                ),
              ]
            : []),
          {
            ...link('Recording · ' + recordings.label(id), () => recordings.choices(id)),
            description: 'What Argos keeps of each query here.',
          },
          inspect('Redaction rules', 'The columns that are masked in results.', () =>
            redactions.review(row.redactionId)
          ),
          inspect('Permissions', 'What clients may do on this connection.', () =>
            policies.review(row.policyId)
          ),
          inspect('Connection settings', 'Every saved setting, without passwords.', () =>
            describe({
              policy: row.policyId,
              config: row.config,
              limits: row.extension,
              security: row.security,
            })
          ),
        ]),
        back(home),
      ],
    };
  }
  type Section = 'TLS' | 'Azure login' | 'SSH tunnel' | 'Query limits' | 'Legacy redaction';
  async function edit(intent?: ConnectionIntent, section?: Section) {
    if (intent) await form.dispatch(intent);
    return editor(section);
  }
  function editor(section?: Section): Page {
    const { editor: draft, notice, list } = form.view();
    if (!draft) throw Error('No draft');
    const slots = (['database', 'ssh'] as const).filter(
      (slot) => slot === 'ssh' || draft.adapter !== 'sqlite'
    );
    const named = (id?: string) =>
      draft.available.find((option) => option.id === id)?.name ?? 'None';
    const valueOf = (key: string) => draft.fields.find((f) => f.key === key)?.value;
    const here = () => editor(section);
    const labels: Record<string, string> = {
      groupId: 'Group',
      sshProfileId: 'SSH profile',
      policyId: 'Permission profile',
      redactionId: 'Redaction profile',
      select_only: 'SELECT only',
      require_readonly_role: 'Require read-only role',
      ssl: 'Use TLS',
      ssl_verify: 'Verify certificate',
      timeout: 'Connection timeout (ms)',
      azure_tenant_id: 'Tenant ID',
      azure_config_dir: 'Azure CLI directory',
      ssh_host: 'SSH host',
      ssh_port: 'SSH port',
      ssh_username: 'SSH username',
      ssh_local_host: 'Local bind address',
      ssh_host_fingerprint: 'Host fingerprint',
      ssh_strict_host_key_checking: 'Verify host key',
      redaction_enabled: 'Apply legacy rules',
      redaction_rules: 'Legacy patterns',
      redaction_log_access: 'Log redacted access',
      redaction_audit_queries: 'Audit redacted queries',
      redaction_case_sensitive: 'Case sensitive',
      redaction_replacement_text: 'Replacement text',
      query_timeout: 'Query timeout (ms)',
      max_group_bys: 'Max GROUP BY clauses',
    };
    const fieldTitle = (key: string, label: string) =>
      labels[key] ?? label[0].toUpperCase() + label.slice(1);
    const refs = references.catalog().credentials;
    const credential = (slot: 'database' | 'ssh'): Control => {
      const title = slot === 'database' ? 'Database credential' : 'SSH credential';
      return link(title + ' · ' + named(draft.credentials[slot]?.id), () => ({
        title,
        hint: 'Create credentials under Credentials and SSH.',
        items: [
          link('None', () => edit({ type: 'credential', slot }, section)),
          ...refs
            .filter((c) => c.slot === slot)
            .map((c) =>
              link(c.name + ' · ' + c.ref.provider, () =>
                edit({ type: 'credential', slot, ref: c.ref }, section)
              )
            ),
          back(here),
        ],
      }));
    };
    const fieldControl = ({
      key,
      label,
      value,
      kind,
      options,
    }: (typeof draft.fields)[number]): Control => {
      const title = fieldTitle(key, label);
      const set = (value: string) => edit({ type: 'set', field: key, value }, section);
      let choices = options;
      if (key === 'authentication') {
        choices = [
          { id: '', name: 'Default (password)' },
          { id: 'sql', name: 'Password' },
          { id: 'azure-cli', name: 'Azure CLI' },
        ];
      } else if (kind === 'boolean') {
        choices = [
          { id: 'false', name: 'No' },
          { id: 'true', name: 'Yes' },
        ];
        if (key !== 'enabled') choices.push({ id: '', name: 'Default' });
      }
      if (!choices) return field(title, value, set);
      const current = choices.find((o) => o.id === value)?.name ?? value;
      const rows = choices.map((o) => link(o.name, () => set(o.id)));
      return link(title + ' · ' + current, () => ({
        title,
        hint: 'Current selection · ' + current,
        items: [...rows, back(here)],
      }));
    };
    const sections: Record<Section, string> = {
      TLS: 'Keep TLS and certificate verification on for network connections.',
      'Azure login': 'Match the selected database credential. Azure CLI requires verified TLS.',
      'SSH tunnel': 'Use a shared SSH profile or set the host, username and credential here.',
      'Query limits': 'Control result size, timeouts and query complexity.',
      'Legacy redaction': 'Imported rules still apply. Use Redaction profile for reusable rules.',
    };
    const category = (key: string): Section | undefined => {
      if (key.startsWith('redaction_')) return 'Legacy redaction';
      if (key.startsWith('ssh_') || key === 'local_port') return 'SSH tunnel';
      if (key.startsWith('max_') || key === 'query_timeout' || key === 'timeout')
        return 'Query limits';
      if (key === 'ssl' || key === 'ssl_verify') return 'TLS';
      if (key.startsWith('azure_') || key === 'authentication') return 'Azure login';
      return undefined;
    };
    const items: Control[] = [];
    if (section) {
      if (section === 'SSH tunnel') items.push(credential('ssh'));
      items.push(...draft.fields.filter((f) => category(f.key) === section).map(fieldControl), {
        ...back(() => editor()),
        label: 'Back to connection',
      });
      return { title: section, hint: sections[section], items };
    }
    const basics = ['name', 'file', 'host', 'port', 'database', 'username'];
    for (const key of basics) {
      const f = draft.fields.find((f) => f.key === key);
      if (f) items.push(fieldControl(f));
    }
    if (draft.adapter !== 'sqlite') items.push(credential('database'));
    items.push({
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
                (f) =>
                  fieldTitle(f.key, f.label) +
                  ' · ' +
                  (f.options?.find((o) => o.id === f.value)?.name ?? f.value)
              ),
            ...slots.map((slot) => slot + ' credential · ' + named(draft.credentials[slot]?.id)),
            ...describe(draft.credentials),
            ...redactions.review(draft.fields.find((f) => f.key === 'redactionId')!.value),
            ...policies.review(draft.fields.find((f) => f.key === 'policyId')!.value),
            ...(draft.fields.some((f) => f.key === 'enabled' && f.value === 'true')
              ? ['All clients can access this connection under its policy.']
              : []),
          ],
          run: async () => {
            await save();
            await form.dispatch({ type: 'cancel' });
            return home('Saved offline', draft.id);
          },
        };
      },
    });

    const basic = items.length;
    for (const f of draft.fields) {
      if (basics.includes(f.key) || category(f.key)) continue;
      if (f.key === 'sshProfileId' && draft.adapter === 'sqlite') continue;
      items.push(fieldControl(f));
    }
    const summaries: Partial<Record<Section, string>> = {
      TLS:
        valueOf('ssl') === 'true'
          ? valueOf('ssl_verify') === 'false'
            ? 'Not verified'
            : 'On'
          : valueOf('ssl') === 'false'
            ? 'Off'
            : 'Default',
      'Azure login': valueOf('authentication') === 'azure-cli' ? 'Azure CLI' : 'Password',
      'SSH tunnel': valueOf('ssh_host') || (valueOf('sshProfileId') ? 'Shared profile' : 'None'),
      'Legacy redaction': valueOf('redaction_enabled') === 'true' ? 'On' : 'Off',
    };
    for (const name of Object.keys(sections) as Section[]) {
      if (!draft.fields.some((f) => category(f.key) === name)) continue;
      if (
        name === 'SSH tunnel' &&
        draft.adapter === 'sqlite' &&
        !draft.credentials.ssh &&
        !draft.fields.some((f) => category(f.key) === name && f.value)
      )
        continue;
      const summary = summaries[name];
      items.push(link(name + (summary ? ' · ' + summary : ''), () => editor(name)));
    }

    const all = [
      ...grouped('Connection', items.slice(0, basic)),
      ...grouped('Access and limits', items.slice(basic)),
    ];
    all.push(
      back(async () => {
        await form.dispatch({ type: 'cancel' });
        return home();
      })
    );
    return {
      title: 'Edit · ' + draft.adapter,
      step: 'connection',
      hint:
        notice ||
        (draft.adapter === 'sqlite'
          ? 'Use an absolute file path or enter :memory:'
          : 'Enter the server details and choose a credential. Save without connecting.'),
      items: all,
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
    async read(operation, input, signal, guard) {
      signal.throwIfAborted();
      if (operation.startsWith('approval-')) return reviewer.read(operation, input);
      reviewer.clear();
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
