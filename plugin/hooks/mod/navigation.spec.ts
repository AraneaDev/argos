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
  for (const [screen, label, key] of [
    ['queries', 'p Pin', 'p'], ['queries', '[ Prev', '['], ['queries', '] Next', ']'], ['editor', 'r Run', 'r'],
  ] as const) {
    const current = shared.reduce({ ...view, draft: 'SELECT 1' }, { type: 'open', screen })
    await port.io.state.managed.update(() => current)
    const tree = await drawManaged(port.io, ui, 'terminal', { bodyColumns: 120 })
    expect(press(tree, label), label).toBe(true)
    await port.advance()
    expect(toast).toHaveBeenLastCalledWith(terminalKey(current, key).notice)
    expect(await port.io.state.managed.read()).toEqual(current)
  }
  expect(toast).toHaveBeenCalledTimes(4)
  expect(port.runs).toEqual([])
})
