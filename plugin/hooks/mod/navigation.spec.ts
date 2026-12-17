import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { fakePort } from './__tests__/fake-port'
import { drawManaged } from './render'
import { initialView, type Screen, type ScreenItem } from '../shared/model'
import * as shared from '../shared/reduce'
import { terminalKey } from '../../../src/terminal/run'

afterEach(() => { vi.restoreAllMocks() })

function press(tree: unknown, key: string): boolean {
  if (!tree || typeof tree !== 'object') return false
  if (Array.isArray(tree)) return tree.some(node => press(node, key))
  const { props } = tree as { props?: { label?: string, hotkey?: string, onPress?: (event: unknown) => void, children?: unknown } }
  if (props?.onPress && (props.hotkey === key || (!props.hotkey && key.length > 1 && props.label?.trim() === key))) {
    props.onPress({ surface: 'terminal' })
    return true
  }
  return press(props?.children, key)
}

it('matches standalone outcomes after each rendered managed hotkey', async () => {
  const scenario: { screens: Screen[], records: ScreenItem[], keys: string[], intents: string[] } =
    JSON.parse(readFileSync('tests/fixtures/managed-navigation.json', 'utf8'))
  const port = fakePort()
  let view = initialView(48, 9)
  for (const screen of scenario.screens)
    view = shared.reduce(view, { type: 'refresh', screen, items: scenario.records })
  view = shared.reduce(view, { type: 'draft', value: 'SELECT 1' })
  await port.io.state.managed.update(() => view)
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const toast = vi.spyOn(port.io.ui, 'toast')
  const blocked = vi.spyOn(shared, 'unavailable')
  const terminalTrace = []
  const paneTrace = []
  for (const key of scenario.keys) {
    const tree = await drawManaged(port.io, ui, 'terminal', { bodyColumns: 48, scroll: { bodyRows: 9 } })
    toast.mockClear()
    blocked.mockClear()
    expect(press(tree, key), key).toBe(true)
    await port.advance()
    const step = terminalKey(view, key)
    view = step.view
    terminalTrace.push(step)
    paneTrace.push({ view: await port.io.state.managed.read(), intent: blocked.mock.calls[0]?.[0] ?? null, notice: toast.mock.calls[0]?.[0] ?? '' })
    expect(toast).toHaveBeenCalledTimes(step.intent ? 1 : 0)
  }
  expect(terminalTrace).toEqual(paneTrace)
  expect(paneTrace.flatMap(step => step.intent ? [step.intent.type] : [])).toEqual(scenario.intents)
  expect(port.runs).toEqual([])
})

it('visible managed command buttons provide the same disabled feedback', async () => {
  const port = fakePort()
  const toast = vi.spyOn(port.io.ui, 'toast')
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const view = shared.reduce(initialView(), { type: 'refresh', screen: 'queries', items: [{ id: 'one', name: 'Demo' }] })
  // The pane's query rows are metadata only, so it offers no Pin, Prev or Next at all.
  const queries = shared.reduce({ ...view, draft: 'SELECT 1' }, { type: 'open', screen: 'queries' })
  await port.io.state.managed.update(() => queries)
  const listed = await drawManaged(port.io, ui, 'terminal', { bodyColumns: 120 })
  for (const label of ['p Pin', '[ Prev', '] Next']) expect(press(listed, label), label).toBe(false)
  for (const [screen, label, key] of [['editor', 'r Run', 'r']] as const) {
    const current = shared.reduce({ ...view, draft: 'SELECT 1' }, { type: 'open', screen })
    await port.io.state.managed.update(() => current)
    const tree = await drawManaged(port.io, ui, 'terminal', { bodyColumns: 120 })
    expect(press(tree, label), label).toBe(true)
    await port.advance()
    expect(toast).toHaveBeenLastCalledWith(terminalKey(current, key).notice)
    expect(await port.io.state.managed.read()).toEqual(current)
  }
  expect(toast).toHaveBeenCalledTimes(1)
  expect(port.runs).toEqual([])
})

it('offers private review, denial and later from an automatic prompt without leaking input or losing a draft', async () => {
  const port = fakePort({ run: () => ({ exitCode: 0, stdout: '' }) })
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const draw = () => drawManaged(port.io, ui, 'terminal', { bodyColumns: 54, scroll: { bodyRows: 10 } })
  const launcher = { at: 1, target: 'sqlite', fields: { name: 'unsaved' } }
  await port.io.state.managed.update(v => ({ ...v, launcher }))
  const receive = (id: string) => port.io.state.managed.update(v => shared.reduce(v, { type: 'refresh', screen: 'approvals', pendingCount: 1, items: [{ id, name: 'Pending' }] }))
  const first = '11111111-2222-4333-8444-555555555555'
  const second = '22222222-2222-4333-8444-555555555555'
  await receive(first)
  const alert = await draw()
  expect(JSON.stringify(alert)).toContain('Approval required')
  expect(JSON.stringify(alert)).not.toContain('unsaved')
  expect(press(alert, 'y')).toBe(false)
  expect(press(alert, 'b')).toBe(true)
  await port.advance()
  await receive(first)
  expect(JSON.stringify(await draw())).not.toContain('Approval required')
  await receive(second)
  expect(press(alert, 'n')).toBe(true)
  await port.advance()
  expect(port.runs).toHaveLength(0)
  expect(press(await draw(), 'v')).toBe(true)
  await port.advance()
  expect(port.runs.at(-1)?.argv.at(-1)).toBe('approval:' + second)
  await receive(first)
  expect(press(await draw(), 'n')).toBe(true)
  await port.advance()
  expect(port.runs.at(-1)?.argv.at(-1)).toBe('approval-deny:' + first)
  expect((await port.io.state.managed.read()).launcher).toEqual(launcher)
})
