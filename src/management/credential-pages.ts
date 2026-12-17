import type { Runtime } from '../migration/recovery.js';
import { referenceForm } from '../ui/references.js';
import { sshFields } from './connections.js';
import type { References, CredentialInput, SshProfile } from './references.js';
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

/** Credential values only travel in the answer to an authenticated challenge. */
export function credentialPages(
  manager: References,
  home: () => Page,
  registry: Pick<Runtime['providers'], 'capabilities'>
) {
  const form = referenceForm(manager);
  type Slot = 'database' | 'ssh';
  function index(): Page {
    form.cancel();
    const { credentials, profiles } = form.view();
    return {
      title: 'Credentials and SSH',
      items: [
        link('New database credential', () => providers('database')),
        link('New SSH credential', () => providers('ssh')),
        link('New SSH profile', () => profile()),
        ...credentials.map((c) =>
          link(c.name + ' · ' + c.slot + ' · ' + c.ref.provider, () => details(c.id))
        ),
        ...profiles.map((p) => link(p.name + ' · SSH profile', () => details(p.id))),
        back(home),
      ],
    };
  }
  function details(id: string): Page {
    const { target, connections, profiles } = manager.review(id);
    const remove: Control = {
      label: 'Remove',
      prepare() {
        const { token, ...impact } = form.review(id);
        return {
          action: 'credential',
          review: ['Remove reference', ...describe(impact)],
          run: async () => {
            await form.confirm(token);
            return index();
          },
        };
      },
    };
    return {
      title: target.name,
      hint: connections.length + ' connections · ' + profiles.length + ' SSH profiles',
      items: [
        'slot' in target
          ? link('Replace', () => ({
              title: 'Replace ' + target.name,
              hint: 'Existing credential stays until removed',
              items: [
                ...form
                  .view()
                  .credentials.filter((c) => c.id !== id && c.slot === target.slot)
                  .map((c): Control => ({
                    label: c.name + ' · ' + c.ref.provider,
                    prepare() {
                      const { token, ...impact } = form.review(id, c.ref);
                      return {
                        action: 'credential',
                        review: [
                          'Reassign to ' + c.name,
                          'Old credential retained',
                          ...recordingWarning(impact.connections.length > 0),
                          ...describe(impact),
                        ],
                        run: async () => {
                          await form.confirm(token);
                          return index();
                        },
                      };
                    },
                  })),
                back(() => details(id)),
              ],
            }))
          : link('Edit profile', () => profile(target)),
        ...(connections.length || profiles.length ? [] : [remove]),
        back(index),
        ...connections.map((c) =>
          link(c.name + ' · ' + (c.enabled ? 'Enabled' : 'Disabled'), () => details(id))
        ),
        ...profiles.map((p) => link(p.name + ' · SSH profile', () => details(p.id))),
      ],
    };
  }
  type Capabilities = Awaited<ReturnType<typeof registry.capabilities>>;
  function providers(slot: Slot, status?: Capabilities): Page {
    const labels = status && {
      vault: status.vault ? 'unlocked' : 'locked or uninitialized',
      native: status.native ? 'read check passed' : 'unavailable',
      environment: 'reference only',
      'ssh-agent': status['ssh-agent'] ? 'socket variable set' : 'socket variable unset',
      'azure-cli': status['azure-cli'] ? 'CLI found' : 'CLI not found',
    };
    const names: (keyof Capabilities)[] = [
      'vault',
      'native',
      'environment',
      slot === 'ssh' ? 'ssh-agent' : 'azure-cli',
    ];
    return {
      title: 'Choose ' + slot + ' provider',
      hint: status
        ? 'Service prerequisites only · sign-in and keys unchecked'
        : 'Select offline or check local prerequisites',
      items: [
        ...names.map((provider) =>
          link(labels ? provider + ' · ' + labels[provider] : provider, () =>
            credential(slot, provider)
          )
        ),
        link('Check providers', async () => providers(slot, await registry.capabilities())),
        back(index),
      ],
    };
  }
  function credential(slot: Slot, provider: string): Page {
    const values: Record<string, string> = {};
    const stored = provider === 'native' || provider === 'vault';
    const revision = form.view().revision;
    function page(): Page {
      const change = (title: string) =>
        field(title, values[title] ?? '', (value) => {
          values[title] = value;
          return page();
        });
      const key = slot === 'ssh' && values.method === 'Private key path';
      const azure = provider === 'azure-cli';
      const toggle = (name: string, a: string, b: string) =>
        link((values[name] ?? a) + ' · switch', () => {
          values[name] = values[name] === b ? a : b;
          return page();
        });
      const fields: Control[] = [change('Name')];
      if (stored && slot === 'ssh')
        fields.push(toggle('method', 'SSH password', 'Private key path'));
      if (provider === 'environment') fields.push(change('Variable name'));
      if (azure)
        fields.push(
          toggle('adapter', 'postgresql', 'sqlserver'),
          change('Tenant ID'),
          change('Azure directory')
        );
      return {
        title: provider + ' · ' + slot,
        hint: stored ? 'Enter the secret after review' : 'Reference only',
        items: [
          ...fields,
          apply(
            'Create credential',
            'credential',
            [
              slot,
              provider,
              ...describe(values),
              ...(key ? ['Secret is an absolute SSH key path'] : []),
            ],
            async (signal, { secret, passphrase }) => {
              let input: CredentialInput;
              if (provider === 'native' || provider === 'vault') {
                input = {
                  provider,
                  value:
                    slot === 'database'
                      ? secret!
                      : key
                        ? { ssh_private_key: secret!, ssh_passphrase: passphrase ?? '' }
                        : { ssh_password: secret! },
                };
              } else if (provider === 'ssh-agent') input = { provider };
              else if (azure)
                input = {
                  provider: 'azure-cli',
                  adapter: values.adapter === 'sqlserver' ? 'sqlserver' : 'postgresql',
                  azure_tenant_id: values['Tenant ID'] || undefined,
                  azure_config_dir: values['Azure directory'] || undefined,
                };
              else input = { provider: 'environment', name: values['Variable name'] };
              await form.createCredential(values.Name, slot, input, revision, signal);
              signal.throwIfAborted();
              return index();
            },
            stored ? (key ? ['secret', 'passphrase'] : ['secret']) : []
          ),
          back(() => providers(slot)),
        ],
      };
    }
    return page();
  }
  function profile(existing?: SshProfile & { id: string }): Page {
    const { credentials, revision } = form.view();
    let name = existing?.name ?? '',
      credential = existing?.credential;
    const settings: Record<string, string | number | boolean> = { ...existing?.settings };
    function page(): Page {
      const label = credentials.find((c) => c.id === credential?.id)?.name ?? 'Choose';
      const save: Control = {
        label: existing ? 'Update profile' : 'Create profile',
        prepare() {
          if (!credential) throw Error('Missing credential');
          const proposal = { name, credential, settings };
          if (existing) {
            const { token, ...impact } = form.review(existing.id, proposal);
            return {
              action: 'credential',
              review: [
                'Update SSH profile',
                ...recordingWarning(impact.connections.length > 0),
                ...describe(impact),
              ],
              run: async () => {
                await form.confirm(token);
                return index();
              },
            };
          }
          return {
            action: 'credential',
            review: ['Create SSH profile', ...describe(proposal)],
            run: () => {
              form.createProfile(proposal, revision);
              return index();
            },
          };
        },
      };
      return {
        title: 'SSH profile',
        items: [
          field('Name', name, (value) => {
            name = value;
            return page();
          }),
          link('Credential · ' + label, () => ({
            title: 'SSH credential',
            items: [
              ...credentials
                .filter((c) => c.slot === 'ssh')
                .map((c) =>
                  link(c.name + ' · ' + c.ref.provider, () => {
                    credential = c.ref;
                    return page();
                  })
                ),
              back(page),
            ],
          })),
          ...sshFields.map((k) =>
            field(k.replaceAll('_', ' '), String(settings[k] ?? ''), (value) => {
              if (!value) delete settings[k];
              else if (k === 'ssh_port' || k === 'local_port') {
                if (!/^\d+$/.test(value)) throw Error('Invalid port');
                settings[k] = Number(value);
              } else if (k === 'ssh_strict_host_key_checking') {
                if (!['true', 'false'].includes(value)) throw Error('Invalid option');
                settings[k] = value === 'true';
              } else settings[k] = value;
              return page();
            })
          ),
          save,
          back(index),
        ],
      };
    }
    return page();
  }
  return { index, cancel: form.cancel };
}
