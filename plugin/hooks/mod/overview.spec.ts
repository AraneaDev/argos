import { afterEach, expect, it } from 'vitest'
import { fakePort, ENV_PATH } from './__tests__/fake-port'
import { reset, PANE } from './state'
import { stopPolling, startPolling } from './loaders'
import { overviewItems } from './overview'
import { readOverview } from './cli'
import { managedHandlers } from './actions'
import { screenFrame } from '../shared/model'

afterEach(() => {
  stopPolling()
  reset({})
})

const at = new Date(2026, 11, 17, 14, 2).getTime()
const overview = {
  strict: false,
  queries: [
    { key: 'q1', at, connection: 'yci_acc', client: 'MCP', operation: 'SELECT', tables: ['orders', 'customers'], status: 'ok', rowCount: 12, elapsedMs: 34, cached: false, truncated: false, pinned: true },
    { key: 'q2', at: at - 60000, connection: 'ydp', client: 'Editor', operation: 'UPDATE', tables: [], status: 'failed', rowCount: 0, elapsedMs: 5, cached: false, truncated: false, pinned: false },
  ],
  connections: [
    { id: 'c1', name: 'yci_acc', lastAt: at, total: 7, errors: 1, schema: { tables: 42, views: 3, refreshedAt: at, stale: true } },
    { id: 'c2', name: 'ydp', lastAt: null, total: 0, errors: 0, schema: null },
  ],
  audit: [{ key: 'a1', at: new Date(at).toISOString(), action: 'import', decision: 'authorized', connection: 'yci_acc' }],
}

it('turns the overview into rows for each private tab', () => {
  const items = overviewItems(overview as never, at)
  expect(items.queries?.map(i => i.name + ' · ' + i.summary)).toEqual([
    '14:02 yci_acc · SELECT orders, customers',
    '14:01 ydp · UPDATE · failed',
  ])
  expect(items.queries?.[0]?.details).toEqual(expect.arrayContaining(['12 rows · 34 ms · ok', 'Client MCP', 'Pinned']))
  expect(items.pins?.map(i => i.id)).toEqual(['q1'])
  expect(items.activity?.map(i => i.name + ' · ' + i.summary)).toEqual(['yci_acc · last used 14:02', 'ydp · not used yet'])
  expect(items.activity?.[0]?.details).toEqual(expect.arrayContaining(['7 queries · 1 failed', '14:02 SELECT orders, customers']))
  expect(items.schema?.map(i => i.name + ' · ' + i.summary)).toEqual(['yci_acc · 42 tables · 3 views · stale', 'ydp · no snapshot'])
  expect(items.audit?.map(i => i.name + ' · ' + i.summary)).toEqual(['14:02 import · authorized · yci_acc'])
})

it('Strict mode leaves the private tabs empty and says why', () => {
  const items = overviewItems({ strict: true }, at)
  expect(items).toEqual({ queries: [], results: [], pins: [], activity: [], schema: [], audit: [] })
})

it.each([['{"strict":false}'], ['not json'], ['[]']])('refuses a malformed overview %s', async stdout => {
  const port = fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: () => ({ exitCode: 0, stdout }),
  })
  await expect(readOverview(port.io)).rejects.toThrow()
})

it('leaves out a malformed record and keeps the rest', async () => {
  const stdout = JSON.stringify({ ...overview, queries: [{ key: 1 }, ...overview.queries], connections: [{ id: 'x', name: 'n', lastAt: 'x', total: 0, errors: 0, schema: null }, ...overview.connections] })
  const port = fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: () => ({ exitCode: 0, stdout }),
  })
  const read = await readOverview(port.io)
  if (read.strict) throw Error('Expected Standard')
  expect(read.queries.map(q => q.key)).toEqual(['q1', 'q2'])
  expect(read.connections.map(c => c.id)).toEqual(['c1', 'c2'])
})

it('says on the tab why the overview failed, and never points at a terminal', async () => {
  const port = fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: argv => argv[3] === 'overview' ? { exitCode: 1, stdout: '' } : { exitCode: 0, stdout: JSON.stringify({ serviceId: 'o', sequence: 1, kind: 'snapshot', pendingCount: 0, connections: [] }) },
  })
  await port.io.ui.open({ id: PANE, title: 'Argos' })
  startPolling(port.io)
  await port.advance()
  for (const screen of ['queries', 'results', 'editor', 'pins', 'schema', 'activity', 'audit'] as const) {
    await port.io.state.managed.update(v => ({ ...v, screen }))
    await port.advance(1000)
    const text = JSON.stringify(screenFrame(await port.io.state.managed.read(), 'pane').details)
    expect(text, screen).not.toMatch(/local terminal/i)
    if (screen !== 'editor') expect(text, screen).toContain('Could not load · the Argos service did not answer')
  }
})

function fixture() {
  const changes = { serviceId: 'owner', sequence: 3, kind: 'snapshot', pendingCount: 0, connections: [{ id: 'c1', name: 'yci_acc', revision: 1 }] }
  return fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: argv => ({ exitCode: 0, stdout: JSON.stringify(argv[3] === 'overview' ? overview : changes) }),
  })
}
const overviewRuns = (port: ReturnType<typeof fixture>) => port.runs.filter(run => run.argv[3] === 'overview').length

it('loads the overview only while a private tab is open', async () => {
  const port = fixture()
  await port.io.ui.open({ id: PANE, title: 'Argos' })
  startPolling(port.io)
  await port.advance()
  await port.advance(1000)
  expect(overviewRuns(port)).toBe(0)
  await port.io.state.managed.update(v => ({ ...v, screen: 'activity' }))
  await port.advance(1000)
  expect(overviewRuns(port)).toBe(1)
  const view = await port.io.state.managed.read()
  expect(view.items.activity?.map(i => i.name)).toEqual(['yci_acc', 'ydp'])
  const frame = screenFrame(view, 'pane')
  expect(frame.list.map(row => row.label)).toEqual(overviewItems(overview as never, Date.now()).activity.map(i => i.name + ' · ' + i.summary))
  // A listed tab shows its data in the pane and offers no hand-off to a terminal.
  expect(frame.bindings.map(b => b.action)).not.toContain('o')
  await port.advance(1000)
  expect(overviewRuns(port)).toBe(1)
  for (let i = 0; i < 4; i++) await port.advance(1000)
  expect(overviewRuns(port)).toBe(2)
})

it('o hands a private tab with rows over to the local terminal', async () => {
  const port = fixture()
  await port.io.ui.open({ id: PANE, title: 'Argos' })
  startPolling(port.io)
  await port.advance()
  await port.io.state.managed.update(v => ({ ...v, screen: 'queries' }))
  await port.advance(1000)
  const view = await port.io.state.managed.read()
  managedHandlers(port.io, view).press('hotkey:o')
  await port.advance()
  expect(port.runs.find(run => run.argv[3] === 'manage')?.argv.slice(3)).toEqual(['manage', '/private', 'queries'])
})

it('says the storage is locked on every tab, and recovers once it is unlocked', async () => {
  let locked = true
  const changes = { serviceId: 'o', sequence: 1, kind: 'snapshot', pendingCount: 0, connections: [{ id: 'c1', name: 'yci_acc', revision: 1 }] }
  const port = fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: argv => (locked ? { exitCode: 75, stdout: '' } : { exitCode: 0, stdout: JSON.stringify(argv[3] === 'overview' ? overview : changes) }),
  })
  await port.io.ui.open({ id: PANE, title: 'Argos' })
  startPolling(port.io)
  await port.advance()
  for (const screen of ['connections', 'queries', 'activity', 'approvals'] as const) {
    await port.io.state.managed.update(v => ({ ...v, screen }))
    await port.advance(1000)
    const text = JSON.stringify(screenFrame(await port.io.state.managed.read(), 'pane').details)
    expect(text, screen).toContain('Storage locked')
    expect(text, screen).toContain('argos tui')
  }
  locked = false
  await port.io.state.managed.update(v => ({ ...v, screen: 'connections' }))
  await port.advance(1000)
  const view = await port.io.state.managed.read()
  expect(view.locked).toBeFalsy()
  expect(screenFrame(view, 'pane').list.map(row => row.label)).toEqual(['yci_acc'])
})
