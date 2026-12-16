import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { openStores } from '../../../src/storage/stores.js';
import { paneHelper } from '../../../src/cli/helper.js';

test.each([
  ['tool'],
  ['status'],
  ['changes', '/tmp', 'cursor'],
  ['changes', 'relative'],
  ['changes', '/tmp', 'owner', '-1'],
])('rejects unknown or malformed pane requests %s', async (...args) => {
  await expect(paneHelper(args)).rejects.toThrow('Unsupported pane request');
});

test('the installed CLI proxy returns only enabled names, IDs, revisions and a public cursor', async () => {
  const home = mkdtempSync(join(tmpdir(), 'argos-pane-'));
  try {
    const stores = await openStores(home);
    stores.config.set('revision', 7);
    stores.config.set('connection:abc', {
      name: 'visible',
      enabled: true,
      revision: 1,
      password: 'canary',
    });
    stores.config.set('connection:def', { name: 'disabled', enabled: false, revision: 2 });
    stores.close();
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [resolve('src/cli.ts'), 'pane-helper', 'changes', home],
      {
        cwd: home,
        env: {
          ...process.env,
          NODE_OPTIONS: '--import=' + pathToFileURL(resolve('tests/fixtures/ts-loader.mjs')).href,
          ARGOS_SERVICE_IDLE_MS: '150',
        },
        timeout: 9000,
      }
    );
    expect(JSON.parse(stdout)).toEqual({
      serviceId: expect.any(String),
      sequence: 7,
      pendingCount: 0,
      kind: 'snapshot',
      connections: [{ id: 'abc', name: 'visible', revision: 1 }],
    });
  } finally {
    await delay(700);
    rmSync(home, { recursive: true, force: true });
  }
});
