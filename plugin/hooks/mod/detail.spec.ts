import { afterEach, expect, it } from 'vitest'
import { fakePort, ENV_PATH } from './__tests__/fake-port'
import { reset, PANE } from './state'
import { stopPolling, startPolling } from './loaders'
import { managedHandlers } from './actions'
import { cells, screenRows } from '../shared/model'
import { overviewItems, queryLines } from '../shared/insight'

afterEach(() => {
  stopPolling()
  reset({})
})

const at = Date.now()
const q = (key: string, minutes: number, extra = {}) => ({ key, at: at - minutes * 60000, connection: 'shop_db', connectionId: 'c1', client: 'MCP', operation: 'SELECT', tables: ['user_onboarding'], status: 'ok', rowCount: 3, elapsedMs: 42, cached: false, truncated: false, ...extra })
const overview = {
  strict: false,
  queries: [q('new', 0), q('old', 5)],
  connections: [
    { id: 'c1', name: 'shop_db', lastAt: at, total: 2, errors: 0, schema: { tables: 2, views: 0, refreshedAt: at, stale: false } },
    { id: 'c2', name: 'crm', lastAt: null, total: 0, errors: 0, schema: null },
  ],
  audit: [],
}
const changes = { serviceId: 'o', sequence: 1, kind: 'snapshot', pendingCount: 0, connections: [{ id: 'c1', name: 'shop_db', revision: 1 }, { id: 'c2', name: 'crm', revision: 1 }] }
const newest = { kind: 'query', sql: 'SELECT user_email, step\nFROM dbo.user_onboarding', columns: ['user_email', 'step'], rows: [['a@example.com', '4'], ['b@example.com', '4'], ['c@example.com', '4']], rowCount: 3, latest: true, transformed: [] }
const older = { kind: 'query', sql: 'SELECT COUNT(*) FROM dbo.user_sessions', columns: [], rows: [], rowCount: 3, latest: false, transformed: [] }
const tables = { kind: 'schema', refreshedAt: at, stale: false, tables: [{ schema: 'dbo', name: 'user_onboarding', kind: 'table', columns: 4 }, { schema: 'dbo', name: 'user_sessions', kind: 'table', columns: 11 }] }
const table = { ...tables, table: { schema: 'dbo', name: 'user_onboarding', columns: [{ name: 'user_oid', type: 'NVARCHAR(64)', nullable: false, key: 'PK' }, { name: 'user_email', type: 'NVARCHAR(255)', nullable: false, key: '' }], out: [], in: [{ from: 'user_sessions.user_oid', to: 'user_oid' }] } }

function port(requests: string[] = []) {
  return fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: argv => {
      if (argv[3] === 'overview') return { exitCode: 0, stdout: JSON.stringify(overview) }
      if (argv[3] !== 'detail') return { exitCode: 0, stdout: JSON.stringify(changes) }
      requests.push(argv[5]!)
      const r = JSON.parse(argv[5]!)
      const reply = r.kind === 'query' ? (r.key === 'new' ? newest : older) : r.connection === 'c2' ? { none: true } : r.table ? table : tables
      return { exitCode: 0, stdout: JSON.stringify(reply) }
    },
  })
}
const text = async (p: ReturnType<typeof port>) => screenRows(await p.io.state.managed.read(), 'pane').map(r => r.segments.map(s => s.text).join('')).join('\n')
async function open(p: ReturnType<typeof port>, screen: 'queries' | 'schema', width = 120, height = 40) {
  await p.io.ui.open({ id: PANE, title: 'Argos' })
  await p.io.state.managed.update(v => ({ ...v, width, height, screen }))
  startPolling(p.io)
  for (let i = 0; i < 4; i++) await p.advance(1000)
}

it('shows the newest query in full with its result grid and tiles', async () => {
  const p = port()
  await open(p, 'queries')
  const shown = await text(p)
  expect(shown).toContain('SELECT user_email, step')
  expect(shown).toContain('FROM dbo.user_onboarding')
  expect(shown).toContain('RESULT  1–')
  expect(shown).toMatch(/USER_EMAIL\s+STEP/)
  expect(shown).toContain('c@example.com')
  expect(shown).toMatch(/QUERIES[\s\S]*2 today/)
  expect(shown).not.toMatch(/local terminal/i)
  for (const row of shown.split('\n')) expect(cells(row)).toBe(120)
})

it('shows an older query in full, without rows, and says how to see them', async () => {
  const p = port()
  await open(p, 'queries')
  managedHandlers(p.io, await p.io.state.managed.read()).press('key:down')
  for (let i = 0; i < 3; i++) await p.advance(1000)
  const shown = await text(p)
  expect(shown).toContain('SELECT COUNT(*) FROM dbo.user_sessions')
  expect(shown).toContain('Rows are shown for the newest query only')
  expect(shown).not.toContain('c@example.com')
})

it('says how many rows a write changed, and never suggests running it again', () => {
  for (const [n, words] of [[1, '1 row changed'], [3, '3 rows changed'], [0, '0 rows changed']] as const) {
    const shown = JSON.stringify(queryLines(q('w', 0, { operation: 'DELETE', rowCount: n }) as never, { ...older, sql: 'DELETE FROM orders WHERE id = ?', rowCount: n } as never, at))
    expect(shown).toContain(words)
    expect(shown).not.toContain('Ask Claude to run')
  }
  const listed = overviewItems({ ...overview, queries: [q('w', 0, { operation: 'UPDATE', rowCount: 2 })] } as never, at)
  expect(listed.queries?.[0]?.details).toEqual(expect.arrayContaining(['2 rows changed · 42 ms · ok']))
})

it('lists the tables of a connection and a table with keys, types and relations', async () => {
  const requests: string[] = []
  const p = port(requests)
  await open(p, 'schema')
  let shown = await text(p)
  expect(shown).toContain('TABLES  1 of ')
  expect(shown).toContain('user_sessions')
  expect(shown).toContain('USER_ONBOARDING · COLUMNS')
  expect(shown).toMatch(/PK\s+user_oid\s+NVARCHAR\(64\)\s+not null/)
  expect(shown).toContain('in   user_sessions.user_oid → user_oid')
  managedHandlers(p.io, await p.io.state.managed.read()).press('key:n')
  for (let i = 0; i < 3; i++) await p.advance(1000)
  expect(requests.some(r => JSON.parse(r).connection === 'c2')).toBe(true)
  shown = await text(p)
  expect(shown).not.toContain('USER_ONBOARDING · COLUMNS')
  expect(shown).toContain('No schema snapshot yet') // crm has no snapshot: the tab says so, never stale data
})

it('fills a narrow, short pane without overflowing a row', async () => {
  const p = port()
  await open(p, 'queries', 60, 16)
  for (const row of (await text(p)).split('\n')) expect(cells(row)).toBe(60)
})
