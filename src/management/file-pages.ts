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
  home: (hint?: string) => Page
) {
  let pending: ReturnType<typeof importForm> | undefined;
  function cancel() {
    pending?.cancel();
    pending = undefined;
  }
  function legacy(path: string): Page {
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
    ];
  }
  return { actions, cancel };
}
