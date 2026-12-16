import { encryptedBackup, checkDestination, protection } from '../storage/bootstrap.js';
import { RequestError } from '../service/protocol.js';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { createImporter } from '../migration/import.js';
import type { Destination, Runtime } from '../migration/recovery.js';
import { importForm } from '../ui/import.js';
import type { Connections } from './connections.js';
import { previewExport, previewRestore, restoreExport } from './export.js';
import { apply, back, describe, field, link, type Page } from './pages.js';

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
    function page(): Page {
      cancel();
      return {
        title: 'Import INI · legacy client',
        hint: 'Verify original working directory',
        items: [
          field('Working directory', cwd, (value) => {
            cwd = value;
            return page();
          }),
          link('Secret provider · ' + destination, () => {
            destination = destination === 'vault' ? 'native' : 'vault';
            return page();
          }),
          link('Preview', async () => {
            const form = importForm(createImporter(runtime, destination, cwd));
            pending = form;
            const { confirmationIds, ...preview } = await form.preview(path);
            return {
              title: 'Review INI',
              hint:
                preview.connections.length +
                ' disabled imports · ' +
                preview.shared.length +
                ' shared',
              items: [
                apply('Import after review', 'import', [...describe(preview)], async (signal) => {
                  await form.confirm(confirmationIds, signal);
                  return home('Import complete · review before enabling');
                }),
                back(page),
              ],
            };
          }),
          back(home),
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
