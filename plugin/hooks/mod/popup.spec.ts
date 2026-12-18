import { beforeEach, expect, it, vi } from 'vitest'

import { fakePort, ENV_PATH } from './__tests__/fake-port'
import { stopPolling } from './loaders'
import { ARGOS_CALL, popupPress, sayHidden, watchCall } from './popup'
import { managedHandlers } from './actions'
import { runCommand } from './session'
import { reset } from './state'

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

const shown = (port: ReturnType<typeof fakePort>) => port.io.state.popup.read()
const helpers = (port: ReturnType<typeof fakePort>) => port.runs.filter(r => r.argv[3] === 'manage').map(r => r.argv[5])

it('shows the waiting request without opening the pane, and goes with the call', async () => {
  const { port, answer } = fixture()
  const done = watchCall(port.io)
  await port.advance(1000)
  expect(await shown(port)).toBe(null)
  answer(waiting())
  await port.advance(1000)
  expect(await shown(port)).toMatchObject({ id, name: 'DELETE on shop', more: 0 })
  await done()
  expect(await shown(port)).toBe(null)
  expect(port.opened).toEqual([])
  await port.advance(5000)
  expect(port.pending()).toBe(0)
})

it('goes when the request is decided while the call still runs', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  answer(snapshot)
  await port.advance(1000)
  expect(await shown(port)).toBe(null)
  await done()
})

it('opens the pane with the keys on it, so the request can be decided there', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  const toast = vi.spyOn(port.io.ui, 'toast')
  await popupPress(port.io, id, 'pane')
  expect(port.opened).toEqual(['argos'])
  // Claude Code refuses the keys while the popup still holds them, so they are asked for after it has gone.
  const panes = port.io.ui.panes
  await port.advance(100)
  expect(port.openedWith.at(-1)).toMatchObject({ id: 'argos', focus: true })
  port.io.ui.panes = async () => (await panes()).map((pane: object) => ({ ...pane, isFocused: true }))
  await port.advance(100)
  const asked = port.opened.length
  await port.advance(100)
  expect(port.opened.length).toBe(asked)
  expect(await shown(port)).toBe(null)
  await port.advance(1000)
  expect(await port.io.state.managed.read()).toMatchObject({ alerts: [id] })
  expect(toast).not.toHaveBeenCalled()
  expect(await shown(port)).toBe(null)
  await done()
  expect(port.closed).toEqual([])
})

it('hands the review or the denial of the drawn request to a private terminal', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  await popupPress(port.io, id, 'review')
  await popupPress(port.io, id, 'deny')
  expect(helpers(port)).toEqual(['approval:' + id, 'approval-deny:' + id])
  expect(port.opened).toEqual([])
  // Left without a decision, the request still waits.
  expect(await shown(port)).toMatchObject({ id })
  await done()
})

it('stays away after Later, but shows the next request', async () => {
  const { port, answer } = fixture()
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  await popupPress(port.io, id, 'later')
  expect(await shown(port)).toBe(null)
  await port.advance(1000)
  expect(await shown(port)).toBe(null)
  const other = id.replace('1111', '2222')
  const both = waiting()
  both.approvals.push({ ...both.approvals[0]!, id: other })
  answer(both)
  await port.advance(1000)
  expect(await shown(port)).toMatchObject({ id: other, more: 1 })
  await done()
})

it('leaves an open pane to show the request, and comes back when it closes undecided', async () => {
  const { port, answer } = fixture()
  await runCommand(port.io, '')
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  await port.advance(1000)
  expect(await shown(port)).toBe(null)
  await runCommand(port.io, '')
  await port.advance(1000)
  expect(await shown(port)).toMatchObject({ id })
  await done()
})

it('does not repeat a request put off in the pane', async () => {
  const { port, answer } = fixture()
  await runCommand(port.io, '')
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  await port.advance(1000)
  managedHandlers(port.io, await port.io.state.managed.read()).press('hotkey:escape')
  await port.advance(1000)
  await runCommand(port.io, '')
  await port.advance(1000)
  expect(await shown(port)).toBe(null)
  await done()
})

it('says once how to get there when the popup cannot be seen', () => {
  const { port } = fixture()
  const toast = vi.spyOn(port.io.ui, 'toast')
  sayHidden(port.io, id)
  sayHidden(port.io, id)
  expect(toast.mock.calls).toEqual([['Argos needs your approval. Type /argos to review it.']])
})

it('ignores a service that does not answer', async () => {
  const { port } = fixture()
  vi.spyOn(port.io.process, 'run').mockRejectedValue(Error('gone'))
  const done = watchCall(port.io)
  await port.advance(1000)
  await port.advance(1000)
  await done()
  expect(await shown(port)).toBe(null)
  expect(port.pending()).toBe(0)
})

it('shows nothing when the call ends during the look', async () => {
  const { port } = fixture()
  const done = watchCall(port.io)
  port.io.process.run = (async () => {
    await done()
    return { exitCode: 0, stdout: JSON.stringify(waiting()), stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
  }) as never
  await port.advance(1000)
  expect(await shown(port)).toBe(null)
  expect(port.pending()).toBe(0)
})

it('an old call leaves the popup of a newer one alone after a reload', async () => {
  const { port, answer } = fixture()
  const old = watchCall(port.io)
  reset({})
  answer(waiting())
  const done = watchCall(port.io)
  await port.advance(1000)
  await old()
  expect(await shown(port)).toMatchObject({ id })
  await done()
  expect(await shown(port)).toBe(null)
})
