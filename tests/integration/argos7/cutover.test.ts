import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { createImporter } from '../../../src/migration/import.js';
import { storageMode } from '../../../src/storage/bootstrap.js';
import { openRuntime } from '../../../src/service/runtime.js';

const cli = resolve('src/cli.ts');
const mcp = resolve('src/index.ts');
const setup = resolve('src/setup.ts');
const ini = '[database.legacy]\ntype=sqlite\nfile=data.db\n';
let dir: string, home: string, env: Record<string, string>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'argos-cutover-'));
  home = join(dir, '.argos7');
  env = {
    PATH: process.env.PATH!,
    HOME: dir,
    USERPROFILE: dir,
    ARGOS_SERVICE_IDLE_MS: '150',
    NODE_OPTIONS: '--import=' + pathToFileURL(resolve('tests/fixtures/ts-loader.mjs')).href,
  };
  writeFileSync(join(dir, 'config.ini'), ini, { mode: 0o600 });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(...args: string[]) {
  const {
    status: exitCode,
    stdout,
    stderr,
    error,
  } = spawnSync(process.execPath, args, {
    cwd: dir,
    env: { ...process.env, ...env },
    timeout: 12000,
    encoding: 'utf8',
    input: '',
  });
  if (error) throw error;
  return { exitCode, stdout, stderr };
}

test.each([[cli, 'serve'], [mcp]])(
  'unmapped path fails before protocol startup through %s',
  (...args) => {
    const unmapped = run(...args, '--managed-home', home, '--config', 'config.ini');
    expect([unmapped.exitCode !== 0, unmapped.stdout]).toEqual([true, '']);
    expect(unmapped.stderr).toMatch(/argos setup --config/);
    expect(existsSync(home)).toBe(false);
    expect(readFileSync(join(dir, 'config.ini'), 'utf8')).toBe(ini);
  },
  15000
);

test('both stdio aliases share a confirmed mapping and reject a second unknown source', async () => {
  const db = new DatabaseSync(join(dir, 'data.db'));
  db.exec('CREATE TABLE sample(id INTEGER PRIMARY KEY)');
  db.close();
  const runtime = await openRuntime(home);
  const importer = createImporter(runtime, 'vault', dir);
  const preview = await importer.previewImport(join(dir, 'config.ini'));
  await importer.commitImport(preview, preview.confirmationIds);
  const id = preview.connections[0].id;
  const service = createDiagnostics(runtime);
  expect(service.connections.get(id).enabled).toBe(false);
  service.connections.setEnabled(id, true, 1);
  await service.close();
  runtime.close();
  writeFileSync(join(dir, 'config.ini'), 'unusable now');
  writeFileSync(join(dir, 'other.ini'), ini);
  const clients = [
    new Client({ name: 'one', version: '1' }),
    new Client({ name: 'two', version: '1' }),
  ];
  const starts = [
    [cli, 'serve'],
    [mcp, '--config=config.ini'],
  ];
  try {
    await Promise.all(
      clients.map(async (client, i) => {
        await client.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: starts[i],
            cwd: dir,
            env,
            stderr: 'pipe',
          })
        );
        const names = (await client.listTools()).tools.map((t) => t.name);
        expect(names).toContain('sql_query');
        expect(names).not.toContain('sql_get_config');
        const list = await client.callTool({ name: 'sql_list_databases', arguments: {} });
        expect(JSON.stringify(list.content)).toContain(id);
      })
    );
    const unmapped = run(cli, 'serve', '--config', 'other.ini');
    expect([unmapped.exitCode !== 0, unmapped.stdout]).toEqual([true, '']);
    expect(unmapped.stderr).toMatch(/argos setup --config/);
    expect(run(cli, 'doctor')).toMatchObject({ exitCode: 0 });
    const json = run(cli, 'connections');
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout)).toEqual([{ id, name: 'legacy', revision: 2 }]);
    const schema = run(cli, 'schema', 'legacy', '--refresh');
    expect(schema.exitCode).toBe(0);
    expect(JSON.parse(schema.stdout).tables).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'sample' })])
    );
    expect(run(cli, 'schema', 'legacy', '--config', 'other.ini')).toMatchObject({
      exitCode: 1,
      stdout: '',
    });
  } finally {
    await Promise.all(clients.map((c) => c.close()));
  }
  expect(readFileSync(join(dir, 'config.ini'), 'utf8')).toBe('unusable now');
  expect(existsSync(join(dir, '.argos'))).toBe(false);
}, 30000);

test('encryption setup failure preserves the owner and directs users to a fresh home', () => {
  home = mkdtempSync(join(dir, 'interrupted-'));
  const lock = join(home, 'service.lock');
  const owner = new DatabaseSync(lock);
  owner.exec('BEGIN IMMEDIATE');
  const before = readdirSync(home);
  try {
    const result = run(
      '--input-type=module',
      '-e',
      `process.stdin.isTTY = process.stdout.isTTY = true;
     const {startSetup} = await import('${pathToFileURL(resolve('src/setup/cli.ts')).href}');
     await startSetup(['--encrypt', '--managed-home', process.argv[1]]);`,
      home
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      'argos setup --encrypt --managed-home /absolute/new/private/home'
    );
    expect(result.stderr).toContain('repeat the same --managed-home path');
    expect(result.stderr).not.toMatch(/omit --encrypt/i);
    expect(readdirSync(home)).toEqual(before);
    const contender = new DatabaseSync(lock);
    try {
      expect(() => contender.exec('BEGIN IMMEDIATE')).toThrow(/locked/);
    } finally {
      contender.close();
    }
  } finally {
    owner.close();
  }
});

test('an owner racing encryption setup keeps its lock and sees recovery', () => {
  const result = run(
    '--input-type=module',
    '-e',
    `import fs from 'node:fs';
     import {syncBuiltinESMExports} from 'node:module';
     import {DatabaseSync} from 'node:sqlite';
     import {basename} from 'node:path';
     import assert from 'node:assert/strict';
     const write = fs.writeFileSync;
     let owner;
     fs.writeFileSync = (file, ...args) => {
       if (basename(file) === 'service.lock') {
         owner = new DatabaseSync(file);
         owner.exec('BEGIN IMMEDIATE');
       }
       write(file, ...args);
     };
     syncBuiltinESMExports();
     const {reserveEncryption, storageMode} = await import('${pathToFileURL(resolve('src/storage/bootstrap.ts')).href}');
     await assert.rejects(reserveEncryption(process.argv[1]), {code: 'EEXIST'});
     assert.equal(storageMode(process.argv[1]), 'recovery');
     owner.exec('COMMIT');
     owner.close();`,
    home
  );
  expect(result.exitCode).toBe(0);
  expect(existsSync(join(home, 'storage.kdf'))).toBe(false);
  expect(existsSync(join(home, 'argos.db'))).toBe(false);
});

test.each([
  [1, 'recovery'],
  [2, 'recovery'],
  [3, 'setup'],
] as const)('a crash after reservation write %i leaves encryption intent', (step, mode) => {
  const result = run(
    '--input-type=module',
    '-e',
    `import fs from 'node:fs';
     import {syncBuiltinESMExports} from 'node:module';
     const write = fs.writeFileSync;
     let remaining = ${step};
     fs.writeFileSync = (...args) => { write(...args); if (!--remaining) process.exit(42); };
     syncBuiltinESMExports();
     const {reserveEncryption} = await import('${pathToFileURL(resolve('src/storage/bootstrap.ts')).href}');
     await reserveEncryption(process.argv[1]);`,
    home
  );
  expect(result.exitCode).toBe(42);
  expect(storageMode(home)).toBe(mode);
});

test('retired commands and unattended setup cannot mutate or disclose local state', () => {
  for (const args of [
    [setup, '--template=minimal'],
    [cli, 'setup', '--config', 'config.ini'],
    [cli, 'install-plugin', '--config=config.ini'],
    ...['connections', 'schema', 'query', 'history', 'result', 'pin', 'unpin', 'pins'].map(
      (name) => [cli, name, '--sql', 'canary']
    ),
  ]) {
    const result = run(...args);
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain('canary');
  }
  expect(readFileSync(join(dir, 'config.ini'), 'utf8')).toBe(ini);
  expect(existsSync(home)).toBe(false);
  expect(existsSync(join(dir, '.argos'))).toBe(false);
}, 20000);

test('setup aliases, registration and plugin preview work without a configuration or service', () => {
  for (const args of [[setup, '--help'], [cli, 'setup', '--help'], [cli]]) {
    const result = run(...args);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('claude mcp add argos -- argos serve');
    expect(result.stdout).not.toMatch(/--template|--sql/);
  }
  const install = run(cli, 'install-plugin');
  expect(install.exitCode).toBe(0);
  expect(install.stdout).toContain(join(dir, '.argos7-plugin'));
  expect(install.stdout).not.toContain('config.ini');
  expect(existsSync(home)).toBe(false);
  expect(existsSync(join(dir, '.argos7-plugin'))).toBe(false);
});
