import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { managementController } from '../../../src/management/controller.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { openRuntime } from '../../../src/service/runtime.js';
import type { Menu } from '../../../src/ui/menu.js';

test('connection forms start with the endpoint, keep advanced settings grouped and preserve draft edits', async () => {
  const home = mkdtempSync(join(tmpdir(), 'argos-editor-'));
  const runtime = await openRuntime(home);
  const service = createDiagnostics(runtime);
  const signal = new AbortController().signal;
  const controller = managementController(runtime, service, signal);
  let page: Menu;
  const labels = () => page.items.map((i) => i.label.split(' · ')[0]);
  const pick = async (label: string, value?: string) => {
    const item = page.items[labels().indexOf(label)];
    if (!item) throw Error('Missing ' + label + ' in ' + labels().join(', '));
    page = (await controller.read(
      'choose',
      value === undefined ? { key: item.key } : { key: item.key, value },
      signal
    )) as Menu;
  };
  try {
    page = (await controller.read('menu', 'sqlite', signal)) as Menu;
    expect(labels().slice(0, 3)).toEqual(['Name', 'File', 'Save offline']);
    expect(labels()).not.toContain('SSH profile');
    expect(labels()).not.toContain('TLS');
    expect(labels()).not.toContain('Azure login');
    await pick('Name', 'Sample');
    await pick('File', ':memory:');
    await pick('Query limits');
    await pick('Max rows', '125');
    expect(page.title).toBe('Query limits');
    await pick('Back to connection');
    expect(page.items[1].label).toContain(':memory:');
    await pick('Legacy redaction');
    await pick('Case sensitive');
    await pick('Yes');
    expect(page.title).toBe('Legacy redaction');
    await pick('Back to connection');
    const key = page.items[labels().indexOf('Save offline')].key;
    const plan = controller.prepare('apply', { key });
    expect(JSON.stringify(plan.review)).toContain('125');
    expect(service.connections.list()).toHaveLength(0);
    for (const type of ['mysql', 'postgresql', 'mssql']) {
      page = (await controller.read('menu', type, signal)) as Menu;
      expect(labels().slice(0, 6)).toEqual([
        'Name',
        'Host',
        'Port',
        'Database',
        'Username',
        'Database credential',
      ]);
      expect(labels()).toEqual(
        expect.arrayContaining(['SSH profile', 'Permission profile', 'Redaction profile'])
      );
      expect(labels().includes('Azure login')).toBe(type !== 'mysql');
      await pick('TLS');
      expect(labels()).toEqual(expect.arrayContaining(['Use TLS', 'Verify certificate']));
      await pick('Back to connection');
      await pick('SSH tunnel');
      expect(labels()).toEqual(
        expect.arrayContaining(['SSH credential', 'SSH host', 'Host fingerprint'])
      );
      await pick('Back to connection');
      if (type !== 'mysql') {
        await pick('Azure login');
        await pick('Authentication');
        await pick('Azure CLI');
        expect(page.title).toBe('Azure login');
        await pick('Back to connection');
        expect(page.items.find((i) => i.label.startsWith('Azure login'))?.label).toContain(
          'Azure CLI'
        );
      }
    }
  } finally {
    await service.close();
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
});
