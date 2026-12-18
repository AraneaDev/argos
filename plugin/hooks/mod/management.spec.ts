import { afterEach, expect, it, vi } from 'vitest'
import { fakePort, ENV_PATH } from './__tests__/fake-port'
import { reset } from './state'
import { escapeIsBack, managedHandlers, paneKey } from './actions'
import { drawManaged } from './render'
import { initialView } from '../shared/model'
import { reduce } from '../shared/reduce'

afterEach(() => reset({}))
const pending = '11111111-2222-4333-8444-555555555555'
const env = { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) }
const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never

it('offers no management in the pane: m does nothing and Manage is never drawn', async () => {
  const port = fakePort({ files: env, run: () => ({ exitCode: 0, stdout: '' }) })
  const view = reduce(initialView(60, 12), { type: 'refresh', screen: 'connections', items: [{ id: 'abc', name: 'Demo', revision: 4 }] })
  await port.io.state.managed.update(() => view)
  managedHandlers(port.io, view).press('hotkey:m')
  await port.advance()
  expect(await port.io.state.managed.read()).toEqual(view)
  expect(port.runs).toEqual([])
  const tree = JSON.stringify(await drawManaged(port.io, ui, 'terminal', { bodyColumns: 60, scroll: { bodyRows: 12 } }))
  expect(tree).not.toContain('Manage ')
  expect(tree).not.toContain('"m"')
})

it('hands the selected approval to a local terminal, and fails closed with a hint', async () => {
  const port = fakePort({ files: env, run: () => ({ exitCode: 1, stdout: 'canary' }) })
  const toast = vi.spyOn(port.io.ui, 'toast')
  const view = reduce(reduce(initialView(), { type: 'refresh', screen: 'approvals', pendingCount: 1, items: [{ id: pending, name: 'Pending' }] }), { type: 'open', screen: 'approvals' })
  await port.io.state.managed.update(() => view)
  managedHandlers(port.io, await port.io.state.managed.read()).press('hotkey:v')
  await port.advance()
  expect(port.runs[0]?.argv).toEqual(['/node', '/cli', 'pane-helper', 'manage', '/private', 'approval:' + pending])
  expect(toast).toHaveBeenLastCalledWith(expect.stringContaining('argos tui --managed-home'))
  expect(JSON.stringify(toast.mock.calls)).not.toContain('canary')
})

it('takes arrows, Enter and Escape without modifiers', () => {
  expect(['up', 'down', 'left', 'right', 'escape'].map(key => paneKey({ key }))).toEqual(['up', 'down', 'left', 'right', 'escape'])
  expect(paneKey({ key: 'return' })).toBe('enter')
  expect(paneKey({ key: 'up', shift: true })).toBeNull()
  expect(paneKey({ key: 'up', ctrl: true })).toBeNull()
  expect(paneKey({ key: 'j' })).toBeNull()
  expect(paneKey({ key: 'tab' })).toBeNull()
})

it('lets Escape go back from details but leaves it to Claude Code at the top', () => {
  const view = reduce(initialView(), { type: 'refresh', screen: 'connections', items: [{ id: 'abc', name: 'Demo', revision: 4 }] })
  expect(escapeIsBack(view)).toBe(false)
  expect(escapeIsBack(reduce(view, { type: 'enter' }))).toBe(true)
})

it('moves through the list with the arrow keys as the terminal does', async () => {
  const port = fakePort({ files: env })
  const view = reduce(initialView(60, 12), { type: 'refresh', screen: 'connections', items: [{ id: 'a', name: 'A', revision: 1 }, { id: 'b', name: 'B', revision: 1 }] })
  await port.io.state.managed.update(() => view)
  const first = (await port.io.state.managed.read()).selectedId
  managedHandlers(port.io, await port.io.state.managed.read()).press('hotkey:' + paneKey({ key: 'down' }))
  await port.advance()
  const moved = (await port.io.state.managed.read()).selectedId
  expect(moved).not.toBe(first)
  managedHandlers(port.io, await port.io.state.managed.read()).press('hotkey:' + paneKey({ key: 'right' }))
  await port.advance()
  expect((await port.io.state.managed.read()).screen).not.toBe(view.screen)
})
