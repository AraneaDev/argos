import { beforeEach, expect, it, vi } from 'vitest'

import { fakePort, ENV_PATH } from './__tests__/fake-port'
import { stopPolling } from './loaders'
import { ARGOS_CALL, watchCall } from './popup'
import { managedHandlers } from './actions'
import { runCommand } from './session'
import { mod, reset } from './state'

const id = '11111111-2222-4333-8444-555555555555'
const snapshot = { serviceId: 'owner', sequence: 1, kind: 'snapshot', pendingCount: 0, connections: [] as unknown[], approvals: [] as unknown[] }
const waiting = () => ({ ...snapshot, pendingCount: 1, approvals: [{ id, deadline: Date.now() + 60_000, title: 'DELETE on shop', client: 'Claude Code' }] })

function fixture() {
  let reply: object = snapshot
  const port = fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: argv => ({ exitCode: 0, stdout: JSON.stringify(argv[3] === 'changes' ? reply : null) }),
  })
  return { port, answer: (value: object) => void (reply = value) }
}

beforeEach(() => {
  stopPolling()
  reset({})
})

it('watches only the tools of an Argos server', () => {
  for (const name of ['mcp__argos__sql_query', 'mcp__shop-argos__sql_batch_query']) expect(ARGOS_CALL.test(name)).toBe(true)
  for (const name of ['Bash', 'mcp__other__sql_query', 'mcp__argos__else']) expect(ARGOS_CALL.test(name)).toBe(false)
})

it('starts nothing for a call that ends quickly', async () => {
  const { port } = fixture()
  await watchCall(port.io)()
  await port.advance(5000)
  expect(port.runs).toEqual([])
  expect(port.pending()).toBe(0)
})

it('opens on the waiting request and closes with the call', async () => {
  const { port, answer } = fixture()
  const done = watchCall(port.io)
  await port.advance(1000)
  expect(port.opened).toEqual([])
  answer(waiting())
  await port.advance(1000)
  await port.advance(1000)
  expect(port.opened).toEqual(['argos'])
  expect(await port.io.state.managed.read()).toMatchObject({ alerts: [id], pendingCount: 1 })
  answer(snapshot)
  await done()
  expect(port.closed).toEqual(['argos'])
  await port.advance(5000)
  expect(port.pending()).toBe(0)
})

it('keeps a pane the person opened or started to use', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  let done = watchCall(port.io)
  await port.advance(1000)
  await port.io.state.managed.update(view => ({ ...view, screen: 'approvals' }))
  await done()
  expect(port.closed).toEqual([])

  await port.io.ui.close({ id: 'argos' })
  port.closed.length = 0
  await runCommand(port.io, '')
  done = watchCall(port.io)
  await port.advance(1000)
  await done()
  expect(port.closed).toEqual([])
})

it('shows a request once, also when the person closed the popup', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  await port.io.ui.close({ id: 'argos' })
  await port.advance(3000)
  await port.advance(3000)
  expect(port.opened).toEqual(['argos'])
  await done()
})

it('says how to open the pane where a popup does not fit', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const panes = port.io.ui.panes
  port.io.ui.panes = async () => (await panes()).map((pane: object) => ({ ...pane, isPlaced: false }))
  const toast = vi.spyOn(port.io.ui, 'toast')
  const done = watchCall(port.io)
  await port.advance(1000)
  expect(toast).toHaveBeenCalledWith('Argos needs your approval. Type /argos to review it.')
  expect(port.closed).toEqual(['argos'])
  expect(mod.popup.open).toBe(false)
  await done()
})

it('ignores a service that does not answer', async () => {
  const { port } = fixture()
  vi.spyOn(port.io.process, 'run').mockRejectedValue(Error('gone'))
  const done = watchCall(port.io)
  await port.advance(1000)
  await port.advance(1000)
  await done()
  expect(port.opened).toEqual([])
  expect(port.pending()).toBe(0)
})

it('takes the popup away when the call ends while it is opening', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const done = watchCall(port.io)
  const { open } = port.io.ui
  port.io.ui.open = async (args: Parameters<typeof open>[0]) => {
    const result = await open(args)
    await done()
    return result
  }
  await port.advance(1000)
  await port.advance(1000)
  expect(port.opened).toEqual(['argos'])
  expect(port.closed).toEqual(['argos'])
  expect(mod.popup.open).toBe(false)
  expect(port.pending()).toBe(0)
})

it('leaves the pane when the person asks for it while the popup is opening', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const done = watchCall(port.io)
  const { open } = port.io.ui
  let asked = false
  port.io.ui.open = async (args: Parameters<typeof open>[0]) => {
    if (!asked) {
      asked = true
      await runCommand(port.io, '')
    }
    return open(args)
  }
  await port.advance(1000)
  await done()
  expect(port.closed).toEqual([])
})

it('keeps the popup after Later and any other key', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  await port.advance(1000)
  const press = async (key: string) => {
    managedHandlers(port.io, await port.io.state.managed.read()).press('hotkey:' + key)
    await port.advance(0)
  }
  await press('escape')
  expect(mod.popup.open).toBe(true)
  await press('down')
  await done()
  expect(port.closed).toEqual([])
})

it('does not repeat a request the person saw in their own pane', async () => {
  const { port, answer } = fixture()
  await runCommand(port.io, '')
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  await port.advance(1000)
  await runCommand(port.io, '')
  await port.advance(3000)
  expect(port.opened).toEqual(['argos'])
  await done()
})

it('says nothing about a request whose call has ended', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const done = watchCall(port.io)
  const { panes } = port.io.ui
  port.io.ui.panes = async () => {
    if ((await panes()).length) await done()
    return panes()
  }
  const toast = vi.spyOn(port.io.ui, 'toast')
  await port.advance(1000)
  expect(port.closed).toEqual(['argos'])
  expect(toast).not.toHaveBeenCalledWith('Argos needs your approval. Type /argos to review it.')
})

it('an old call leaves the popup of a newer one alone after a reload', async () => {
  const { port, answer } = fixture()
  const old = watchCall(port.io)
  reset({})
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  expect(mod.popup.open).toBe(true)
  await old()
  expect(port.closed).toEqual([])
  await done()
  expect(port.closed).toEqual(['argos'])
})
