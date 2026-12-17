import { encryptedBackup, checkDestination, protection } from '../storage/bootstrap.js';
import { RequestError } from '../service/protocol.js';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { createImporter, type ImportPreview } from '../migration/import.js';
import type { Destination, Runtime } from '../migration/recovery.js';
import { importForm } from '../ui/import.js';
import type { Connections } from './connections.js';
import { previewExport, previewRestore, restoreExport } from './export.js';
import { apply, back, describe, field, link, type Page } from './pages.js';

/** Show settings under their connection, without the generated IDs used for consent. */
function importReview(preview: Omit<ImportPreview, 'confirmationIds'>) {
  return [
    preview.warnings[0],
    'INI file · ' + preview.path,
    'Working directory · ' + preview.legacyCwd,
    ...preview.shared.map((row) => 'Already shared · ' + row.name),
    ...preview.connections.flatMap(({ name, config, providers }, i) => [
      '',
      'Connection ' + (i + 1) + ' of ' + preview.connections.length + ' · ' + name,
      ...describe(config, '  '),
      ...describe(providers, '  Credential store / '),
    ]),
    '',
    'Global settings',
    ...describe(preview.security, '  Security / '),
    ...describe(preview.extension, '  Extension / '),
    ...preview.unsupported.map((option) => 'Ignored setting · ' + option),
    'Original history · ' + preview.history,
    ...preview.warnings.slice(1),
  ];
}

/** A review captures exactly the bytes to write or restore. Never overwrite another file. */
export function filePages(
  runtime: Runtime,
  connections: Connections,
  home: (hint?: string) => Page,
  encrypted: boolean
) {
  let pending: ReturnType<typeof importForm> | undefined;
  function cancel() {
    pending?.cancel();
    pending = undefined;
  }
  function legacy(path: string): Page {
    if (!isAbsolute(path)) throw Error('Absolute path required');
    let cwd = dirname(path),
      destination: Destination = 'vault';
    const leave = { ...back(home), label: 'Back to connections' };
    const settings = { ...back(() => page()), label: 'Back to settings' };
    function page(hint = 'For relative paths, use the folder where the old client ran.'): Page {
      cancel();
      return {
        title: 'Import INI · 1/2',
        step: 'import-options',
        hint,
        items: [
          { ...link('Preview import', previewImport), verb: 'Preview' },
          field('INI file', path, (value) => {
            if (!isAbsolute(value))
              return page('Enter an absolute file path. The file selection is unchanged.');
            path = value;
            return page();
          }),
          field('Working directory', cwd, (value) => {
            if (!isAbsolute(value))
              return page('Use an absolute folder path. The working directory is unchanged.');
            cwd = value;
            return page('Folder set for relative paths. Preview to check the resolved paths.');
          }),
          {
            verb: 'Switch',
            ...link(
              'Secret provider · ' +
                (destination === 'vault' ? 'vault (Argos)' : 'native (OS keychain)'),
              () => {
                destination = destination === 'vault' ? 'native' : 'vault';
                return page(
                  destination === 'vault'
                    ? 'Passwords and SSH secrets will use the Argos vault.'
                    : 'Passwords and SSH secrets will use your OS keychain.'
                );
              }
            ),
          },
          leave,
        ],
      };
    }
    async function previewImport(): Promise<Page> {
      cancel();
      const form = importForm(createImporter(runtime, destination, cwd));
      pending = form;
      const result = await form.preview(path).catch(() => undefined);
      if (!result)
        return page('Cannot read this INI. Check the file path, permissions and settings.');
      const { confirmationIds, ...preview } = result;
      if (preview.mapped) {
        cancel();
        return {
          title: 'Already imported',
          hint: 'Open your connections to review or enable them. Nothing has changed.',
          items: [leave, link('Change import settings', () => page())],
        };
      }
      const issues = [
        ...preview.conflicts,
        ...preview.unsupported
          .filter((key) => key !== 'mcp_configurable' && key !== 'extension.debug')
          .map((key) => 'Unsupported setting · ' + key),
      ];
      if (issues.length) {
        cancel();
        const issue = (index: number): Page => ({
          title: 'Import blocked · ' + (index + 1) + '/' + issues.length,
          hint: issues[index],
          items: [
            ...(index + 1 < issues.length ? [link('Next issue', () => issue(index + 1))] : []),
            settings,
            ...(index > 0 ? [link('Previous issue', () => issue(index - 1))] : []),
            link('Back to connections', home),
          ],
        });
        return issue(0);
      }
      if (
        !runtime.providers.vault.unlocked &&
        preview.connections.some(
          ({ providers }) => providers.database === 'vault' || providers.ssh === 'vault'
        )
      ) {
        cancel();
        return {
          title: 'Import INI · vault required',
          step: 'import-vault',
          hint: 'This file contains secrets. Open the vault or choose the OS keychain in settings.',
          items: [link('Retry preview', previewImport), settings],
        };
      }
      return {
        title: 'Review INI · 2/2',
        step: 'import-review',
        hint:
          preview.connections.length +
          ' will start disabled · ' +
          preview.shared.length +
          ' already shared. Enter to review.',
        items: [
          apply('Import after review', 'import', importReview(preview), async (signal) => {
            try {
              await form.confirm(confirmationIds, signal);
            } catch {
              signal.throwIfAborted();
              // A failed commit consumes the review. Offer a fresh preview, never a retry of the write.
              return page('Import failed. Check the file and secret provider, then preview again.');
            }
            return home('Import complete · review before enabling');
          }),
          settings,
        ],
      };
    }
    return page();
  }
  function actions() {
    return [
      field('Import INI · absolute path', '', legacy),
      field('Export · new absolute path', '', (path) => {
        if (!isAbsolute(path)) throw Error('Absolute path required');
        const data = previewExport(connections);
        return {
          title: 'Export configuration',
          items: [
            apply(
              'Write export',
              'export',
              [path, 'Includes settings and reference IDs only.', ...describe(JSON.parse(data))],
              () => {
                writeFileSync(path, data, { flag: 'wx', mode: 0o600 });
                return home('Configuration exported');
              }
            ),
            back(home),
          ],
        };
      }),
      field('Restore · absolute path', '', (path) => {
        if (!isAbsolute(path) || !statSync(path).isFile() || statSync(path).size > 1024 * 1024)
          throw Error('Check export file');
        const data = readFileSync(path, 'utf8');
        const bundle = previewRestore(connections, data);
        const revision = connections.revision();
        return {
          title: 'Restore configuration',
          items: [
            apply(
              'Restore disabled',
              'restore',
              [path, 'All restored connections remain disabled.', ...describe(bundle)],
              async () => {
                await restoreExport(connections, data, revision);
                return home('Restored disabled');
              }
            ),
            back(home),
          ],
        };
      }),
      field('Encrypted backup · new absolute directory', '', (destination) => {
        checkDestination(destination);
        const expected = connections.revision();
        return {
          title: 'Encrypted backup',
          items: [
            apply(
              'Create encrypted copy',
              'storage-backup',
              [
                destination,
                ...protection,
                'Excludes recorded queries, results, pins and drafts. External credentials stay with their provider.',
                encrypted
                  ? 'Original home remains active.'
                  : 'Original home remains plaintext and active. Retain or remove it separately.',
                'To restore, select the verified copy as a separate managed home.',
              ],
              async (signal, values) => {
                await encryptedBackup(
                  runtime.stores,
                  destination,
                  values.storagePassword,
                  signal,
                  () => {
                    if (connections.revision() !== expected) throw new RequestError('stale');
                  }
                );
                return home('Verified encrypted copy · original still active');
              },
              ['storagePassword']
            ),
            back(home),
          ],
        };
      }),
    ];
  }
  return { actions, cancel, legacy };
}
