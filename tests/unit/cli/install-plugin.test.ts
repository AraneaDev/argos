import { openStores } from '../../../src/storage/stores.js';
import {
  symlinkSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installPlugin, parseInstallArgs } from '../../../src/cli/install-plugin.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'argos-install-'));
  mkdirSync(join(root, 'plugin', '.claude-plugin'), { recursive: true });
  mkdirSync(join(root, 'plugin', 'hooks'));
  writeFileSync(join(root, 'plugin', '.claude-plugin', 'plugin.json'), '{"name":"argos"}');
  writeFileSync(join(root, 'plugin', 'hooks', 'hooks.json'), '{}');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function fixture(scope: 'local' | 'project' | 'user' = 'user') {
  return {
    scope,
    repoRoot: root,
    marketplace: join(root, 'private'),
    managedHome: join(root, 'managed'),
    execute: true,
    run: async () => 0,
    list: async () => [],
  };
}
test('preview names refresh commands without loading Claude or creating state', async () => {
  const run = jest.fn(),
    list = jest.fn();
  const out = await installPlugin({ ...fixture(), execute: false, run, list });
  expect(out.commands.flat()).toContain('--keep-data');
  expect(run).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  expect(existsSync(out.outDir)).toBe(false);
});
test('fresh install and upgrade replace the private copy and never touch the package or data', async () => {
  const opts = fixture('project');
  const calls: string[][] = [];
  const run = async (argv: string[]) => {
    calls.push(argv);
    return 0;
  };
  const { outDir } = await installPlugin({ ...opts, run });
  expect(outDir).toBe(opts.marketplace);
  expect(calls).toEqual([
    ['claude', 'plugin', 'marketplace', 'add', outDir, '--scope', 'project'],
    ['claude', 'plugin', 'install', 'argos@argos', '--scope', 'project', '--yes'],
  ]);
  const dest = join(outDir, 'plugins', 'argos');
  const manifest = JSON.parse(
    readFileSync(join(outDir, '.claude-plugin', 'marketplace.json'), 'utf8')
  );
  expect(manifest.owner.name).toBe('AraneaDev');
  expect(manifest.plugins).toEqual([{ name: 'argos', source: './plugins/argos' }]);
  writeFileSync(join(dest, 'hooks', 'stale.ts'), 'obsolete');
  calls.length = 0;
  await installPlugin({
    ...opts,
    run,
    list: async () => [{ id: 'argos@argos', scope: 'project', projectPath: process.cwd() }],
  });
  expect(calls[1]).toEqual([
    'claude',
    'plugin',
    'uninstall',
    'argos@argos',
    '--scope',
    'project',
    '--keep-data',
  ]);
  expect(calls[2]).toContain('install');
  expect(existsSync(join(dest, 'hooks', 'stale.ts'))).toBe(false);
  expect(existsSync(opts.managedHome)).toBe(false);
  expect(existsSync(join(root, '.plugin'))).toBe(false);
  expect(JSON.parse(readFileSync(join(dest, 'hooks', 'argos.env.json'), 'utf8'))).toEqual({
    node: process.execPath,
    cli: join(root, 'dist', 'cli.js'),
    home: opts.managedHome,
  });
});
test('refresh never uninstalls an unrelated project or scope', async () => {
  const { outDir } = await installPlugin(fixture());
  const folder = join(outDir, 'plugins', 'argos');
  const list = async () => [
    { id: 'argos@argos', scope: 'user', readFromFolder: folder },
    { id: 'argos@argos', scope: 'local', projectPath: root, installPath: folder },
  ];
  const result = await installPlugin({ ...fixture('local'), list });
  expect(result.commands.flat()).not.toContain('uninstall');
});
test('failed installation reports recovery steps', async () => {
  await expect(installPlugin({ ...fixture(), run: async () => 2 })).rejects.toThrow(
    /install-plugin/
  );
});
test('missing plugin leaves existing installation alone', async () => {
  rmSync(join(root, 'plugin'), { recursive: true });
  await expect(installPlugin(fixture())).rejects.toThrow(/plugin/);
});
test('parse accepts explicit home and rejects legacy or ambiguous paths', () => {
  expect(parseInstallArgs(['--managed-home', root, '--scope=local', '--execute'])).toEqual({
    execute: true,
    scope: 'local',
    managedHome: root,
  });
  for (const args of [
    ['--managed-home', 'relative'],
    ['--config', 'x.ini'],
    ['--config=ini'],
    ['--scope=unknown'],
    ['--scope', 'local', '--scope=user'],
  ])
    expect(() => parseInstallArgs(args)).toThrow();
});
test('a shared marketplace cannot be redirected to a different home behind another project', async () => {
  const opts = fixture('project');
  await installPlugin(opts);
  const readFromFolder = join(opts.marketplace, 'plugins', 'argos');
  const list = async () => [{ id: 'argos@argos', scope: 'user', readFromFolder }];
  await expect(installPlugin({ ...opts, list })).resolves.toBeDefined();
  const run = jest.fn();
  await expect(
    installPlugin({ ...opts, list, run, managedHome: join(root, 'other') })
  ).rejects.toThrow(/same managed home/);
  expect(run).not.toHaveBeenCalled();
  expect(
    JSON.parse(readFileSync(join(readFromFolder, 'hooks', 'argos.env.json'), 'utf8')).home
  ).toBe(opts.managedHome);
});
test.each(['missing directory', 'missing environment'])(
  'refuses another scope with %s before touching the marketplace',
  async (kind) => {
    const opts = fixture();
    const list = async () => [
      {
        id: 'argos@argos',
        scope: 'project',
        projectPath: root,
        ...(kind === 'missing environment' ? { installPath: join(root, 'plugin') } : {}),
      },
    ];
    const run = jest.fn(async () => 0);
    await expect(installPlugin({ ...opts, list, run })).rejects.toThrow(/registration/);
    expect(run).not.toHaveBeenCalled();
    expect(existsSync(opts.marketplace)).toBe(false);
  }
);
test.each(['inside', 'alias', 'ancestor'])(
  'rejects overlapping home before staging (%s)',
  async (kind) => {
    const opts = fixture();
    const alias = join(root, 'alias');
    symlinkSync(root, alias, 'junction');
    const managedHome =
      kind === 'ancestor'
        ? root
        : join(kind === 'alias' ? alias : root, 'private', 'plugins', 'argos', 'data');
    const run = jest.fn(async () => 0);
    await expect(installPlugin({ ...opts, managedHome, run })).rejects.toThrow(/overlap/);
    expect(run).not.toHaveBeenCalled();
    expect(existsSync(opts.marketplace)).toBe(false);
  }
);
test.each(['selected', 'other'])(
  'reinstall preserves a nested %s home even when it is absent from the registration',
  async (kind) => {
    const opts = fixture();
    await installPlugin(opts);
    const nested = join(opts.marketplace, 'plugins', 'argos', 'hooks', 'previous', 'data');
    const stores = await openStores(nested);
    stores.config.set('marker', 'preserved');
    stores.close();
    const run = jest.fn(async () => 0);
    await expect(
      installPlugin({ ...opts, managedHome: kind === 'selected' ? nested : opts.managedHome, run })
    ).rejects.toThrow(/overlap|store/);
    expect(run).not.toHaveBeenCalled();
    const reopened = await openStores(nested);
    try {
      expect(reopened.config.get('marker')).toBe('preserved');
    } finally {
      reopened.close();
    }
  }
);
test('a home reached through a link in the old plugin must remain reachable', async () => {
  const opts = fixture();
  await installPlugin(opts);
  const alias = join(opts.marketplace, 'plugins', 'argos', 'linked');
  const external = join(root, 'external');
  mkdirSync(external);
  symlinkSync(external, alias, 'junction');
  const managedHome = join(alias, 'data');
  const stores = await openStores(managedHome);
  stores.close();
  await expect(installPlugin({ ...opts, managedHome })).rejects.toThrow(/overlap/);
  expect(existsSync(join(managedHome, 'argos.db'))).toBe(true);
});
test('a chain of links crossing the plugin tree cannot be broken by refresh', async () => {
  const opts = fixture();
  const { outDir } = await installPlugin(opts);
  const external = join(root, 'external');
  const alias = join(root, 'alias');
  mkdirSync(external);
  symlinkSync(join(outDir, 'plugins', 'argos'), alias, 'junction');
  symlinkSync(external, join(alias, 'linked'), 'junction');
  const managedHome = join(alias, 'linked', 'data');
  const stores = await openStores(managedHome);
  stores.config.set('marker', 'preserved');
  stores.close();
  const run = jest.fn(async () => 0);
  await expect(installPlugin({ ...opts, managedHome, run })).rejects.toThrow(/link/);
  expect(run).not.toHaveBeenCalled();
  expect(existsSync(join(managedHome, 'argos.db'))).toBe(true);
  const reopened = await openStores(managedHome);
  try {
    expect(reopened.config.get('marker')).toBe('preserved');
  } finally {
    reopened.close();
  }
});
