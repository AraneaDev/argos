import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { openStores } from '../../../src/storage/stores.js';
import { paneHelper, projectDetail, projectOverview } from '../../../src/cli/helper.js';

test.each([
  ['tool'],
  ['status'],
  ['changes', '/tmp', 'cursor'],
  ['changes', 'relative'],
  ['changes', '/tmp', 'owner', '-1'],
  ['overview'],
  ['overview', 'relative'],
  ['overview', '/tmp', 'extra'],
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

test('the overview projection copies known fields only, including nested ones', () => {
  const query = {
    key: 'k',
    at: 1,
    connection: 'Demo',
    client: 'MCP',
    operation: 'SELECT',
    tables: ['orders'],
    status: 'ok',
    rowCount: 2,
    elapsedMs: 3,
    cached: false,
    truncated: false,
    pinned: true,
    sql: 'select secret',
  };
  const reply = {
    strict: false,
    session: 'leak',
    queries: [query],
    connections: [
      {
        id: 'abc',
        name: 'Demo',
        lastAt: 1,
        total: 4,
        errors: 1,
        password: 'canary',
        schema: { tables: 2, views: 1, refreshedAt: 5, stale: false, names: ['orders'] },
      },
    ],
    audit: [
      {
        key: 'a',
        at: '2026-12-17T10:00:00.000Z',
        action: 'import',
        decision: 'authorized',
        session: 'leak',
      },
    ],
  };
  const projected = projectOverview(reply as never);
  expect(JSON.stringify(projected)).not.toMatch(/secret|leak|canary|names/);
  expect(projected).toEqual({
    strict: false,
    queries: [{ ...query, sql: undefined }].map(({ sql: _sql, ...rest }) => rest),
    connections: [
      {
        id: 'abc',
        name: 'Demo',
        lastAt: 1,
        total: 4,
        errors: 1,
        schema: { tables: 2, views: 1, refreshedAt: 5, stale: false },
      },
    ],
    audit: [{ key: 'a', at: '2026-12-17T10:00:00.000Z', action: 'import', decision: 'authorized' }],
  });
  expect(projectOverview({ strict: true, queries: [] } as never)).toEqual({ strict: true });
});

test('the installed CLI proxy returns an empty overview for a fresh home', async () => {
  const home = mkdtempSync(join(tmpdir(), 'argos-pane-'));
  try {
    (await openStores(home)).close();
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [resolve('src/cli.ts'), 'pane-helper', 'overview', home],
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
      strict: false,
      queries: [],
      connections: [],
      audit: expect.any(Array),
    });
  } finally {
    await delay(700);
    rmSync(home, { recursive: true, force: true });
  }
});

test('the detail projection copies named fields only', () => {
  const query = projectDetail({
    kind: 'query',
    sql: 'SELECT 1',
    columns: ['a'],
    rows: [['1']],
    rowCount: 1,
    latest: true,
    transformed: [],
    session: 'secret',
  } as never);
  expect(query).toEqual({
    kind: 'query',
    sql: 'SELECT 1',
    columns: ['a'],
    rows: [['1']],
    rowCount: 1,
    latest: true,
    transformed: [],
  });
  const schema = projectDetail({
    kind: 'schema',
    refreshedAt: 1,
    stale: false,
    tables: [{ schema: 'main', name: 't', kind: 'table', columns: 1, extra: 'x' }],
    table: {
      schema: 'main',
      name: 't',
      columns: [{ name: 'c', type: 'INT', nullable: false, key: 'PK', ddl: 'x' }],
      out: [],
      in: [],
    },
  } as never);
  expect(JSON.stringify(schema)).not.toMatch(/extra|ddl/);
  expect(projectDetail({ strict: true, sql: 'x' } as never)).toEqual({ strict: true });
  expect(projectDetail(null)).toBeNull();
});
