import { readFileSync, mkdtempSync, cpSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fakePort, ENV_PATH } from './__tests__/fake-port'
import { reset, PANE } from './state'
import { startPolling, stopPolling, refreshView } from './loaders'
import { drawManaged } from './render'
import { managedHandlers } from './actions'
import { screenRows } from '../shared/model'
import type { Row } from '../lib/types'

afterEach(() => {
  stopPolling()
  reset({})
})

it('ships the portable layout and reducer inside a detached plugin', async () => {
  const root = mkdtempSync(join(tmpdir(), 'argos-plugin-'))
  try {
    cpSync('plugin', root, { recursive: true })
    for (const name of ['model', 'reduce', 'frame']) {
      const file = join(root, 'hooks/shared', name + '.ts')
      expect(readFileSync(file, 'utf8')).toBe(readFileSync('src/ui/' + name + '.ts', 'utf8').replace(/from '\.\/([\w-]+)\.js'/g, "from './$1'"))
    }
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})

function fixture() {
  const snapshot = { serviceId: 'owner', sequence: 3, kind: 'snapshot', pendingCount: 0, connections: [{ id: 'one', name: 'DB\x1b\u202e', revision: 1, password: 'canary' }] }
  const port = fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: () => ({ exitCode: 0, stdout: JSON.stringify(snapshot) }),
  })
  return { ...port, snapshot }
}

it('replaces a missed revision, renders safe text and captures the pressed identity', async () => {
  const port = fixture()
  await port.io.ui.open({ id: PANE, title: 'Argos' })
  await refreshView(port.io, 0)
  const before = await port.io.state.managed.read()
  expect(JSON.stringify(before)).not.toContain('canary')
  const rows: Row[] = screenRows(before)
  for (const segment of rows.flatMap(row => row.segments)) {
    expect(segment.text).not.toMatch(/[\x1b\u202e]/)
    expect(segment.press?.label ?? '').not.toMatch(/[\x1b\u202e]/)
  }
  const ui = { Box: 'Box', Text: 'Text', Button: 'Button', Input: 'Input' } as never
  const tree = await drawManaged(port.io, ui, 'terminal', { bodyColumns: 80 })
  expect(JSON.stringify(tree)).toContain('DB')
  expect(JSON.stringify(tree)).toContain('d Details')
  expect(JSON.stringify(tree)).not.toContain('Enter Details')
  expect(JSON.stringify(tree)).not.toContain('Input')
  port.snapshot.sequence = 12
  port.snapshot.connections[0]!.id = 'two'
  await refreshView(port.io, 3)
  expect(port.runs[1]?.argv).toEqual(['/node', '/cli', 'pane-helper', 'changes', '/private', 'owner', '3'])
  managedHandlers(port.io, before).press('row:0')
  await port.advance()
  expect(await port.io.state.managed.read()).toMatchObject({ selectedId: 'two', focus: 'list' })
})

it('polls and requests focus during a waiting call, then stops on external close', async () => {
  const port = fixture()
  const focus = vi.spyOn(port.io.ui, 'focus')
  const toast = vi.spyOn(port.io.ui, 'toast')
  await port.io.ui.open({ id: PANE, title: 'Argos' })
  startPolling(port.io)
  await port.advance()
  port.snapshot.pendingCount = 1
  Object.assign(port.snapshot, { approvals: [{ id: '11111111-2222-4333-8444-555555555555', deadline: 1800000000000 }] })
  await port.advance(1000)
  const view = await port.io.state.managed.read()
  expect(view.pendingCount).toBe(1)
  expect(focus).toHaveBeenCalledWith({ requestId: PANE, key: 'key:v' })
  expect(toast).toHaveBeenCalledOnce()
  await port.io.ui.close({ id: PANE })
  await port.advance(1000)
  expect(port.runs).toHaveLength(2)
  expect(port.pending()).toBe(0)
})

it('drops a helper that outlives the open pane and resumes with a fresh snapshot', async () => {
  const port = fixture()
  await port.io.ui.open({ id: PANE, title: 'Argos' })
  let release!: () => void
  const blocked = new Promise<void>(resolve => {
    release = resolve
  })
  vi.spyOn(port.io.process, 'run').mockImplementationOnce(async () => {
    await blocked
    return { exitCode: 0, stdout: JSON.stringify({ ...port.snapshot, pendingCount: 9 }) }
  })
  startPolling(port.io)
  await port.advance()
  stopPolling()
  startPolling(port.io)
  await port.advance()
  release()
  await port.advance()
  expect((await port.io.state.managed.read()).pendingCount).toBe(0)
  expect(port.pending()).toBe(1)
  expect(port.runs[0]?.argv).toEqual(['/node', '/cli', 'pane-helper', 'changes', '/private'])
})

it('announces an outage once, drops stale data and recovers with a snapshot', async () => {
  const port = fixture()
  const toast = vi.spyOn(port.io.ui, 'toast')
  await port.io.ui.open({ id: PANE, title: 'Argos' })
  startPolling(port.io)
  await port.advance()
  vi.spyOn(port.io.process, 'run').mockRejectedValueOnce(Error('secret')).mockRejectedValueOnce(Error('secret'))
  await port.advance(1000)
  await port.advance(1000)
  expect(toast).toHaveBeenCalledOnce()
  expect(toast).toHaveBeenCalledWith('Argos service unavailable')
  expect((await port.io.state.managed.read()).items).toEqual({})
  await port.advance(1000)
  expect((await port.io.state.managed.read()).items.connections).toHaveLength(1)
})

it('projects only pending IDs and deadlines, reports replacement and keeps a public draft across review', async () => {
  const port = fixture()
  await port.io.ui.open({ id: PANE, title: 'Argos' })
  const toast = vi.spyOn(port.io.ui, 'toast')
  const run = vi.spyOn(port.io.process, 'run')
  const deadline = Date.now() + 60000
  const send = async (id: string) => {
    run.mockResolvedValueOnce({ exitCode: 0, stdout: JSON.stringify({ ...port.snapshot, pendingCount: 1, approvals: [{ id, deadline, sql: 'canary' }] }) })
    await refreshView(port.io, 3)
  }
  await send('11111111-2222-4333-8444-555555555555')
  const id = '22222222-2222-4333-8444-555555555555'
  await send(id)
  const before = await port.io.state.managed.read()
  expect(before.items.approvals?.[0]?.id).toBe(id)
  expect(JSON.stringify(before)).not.toContain('canary')
  expect(toast).toHaveBeenCalledTimes(2)
  const press = async (key: string) => {
    managedHandlers(port.io, await port.io.state.managed.read()).press('hotkey:' + key)
    await port.advance()
  }
  await press('a')
  await press('v')
  expect(port.runs.at(-1)?.argv.slice(-2)).toEqual(['/private', 'approval:' + id])
  const launcher = { at: 1, target: 'sqlite', fields: { name: 'unsaved' } }
  await port.io.state.managed.update(v => ({ ...v, launcher }))
  await press('a')
  expect(port.runs.at(-1)?.argv.at(-1)).toBe('approvals')
  expect((await port.io.state.managed.read()).launcher).toEqual(launcher)
})

it('rejects a stale install with an INI, including mixed environment metadata', async () => {
  const { cliEnv } = await import('./cli')
  for (const extra of [{ config: '/legacy.ini' }, { config: '/legacy.ini', home: '/private' }]) {
    reset({})
    const port = fakePort({ files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', ...extra }) } })
    expect((await cliEnv(port.io)).ok).toBe(false)
    expect(port.runs).toEqual([])
  }
})

it('opens setup on a fresh empty snapshot without launching a privileged session', async () => {
  const port = fixture()
  port.snapshot.connections = []
  port.snapshot.sequence = 0
  await port.io.ui.open({id:PANE,title:'Argos'})
  await refreshView(port.io,0)
  expect((await port.io.state.managed.read()).launcher).toEqual({at:0})
  expect(port.runs).toHaveLength(1)
})
