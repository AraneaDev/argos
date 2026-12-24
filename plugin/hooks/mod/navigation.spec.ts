import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { fakePort } from './__tests__/fake-port'
import { drawManaged } from './render'
import { initialView, type Screen, type ScreenItem } from '../shared/model'
import * as shared from '../shared/reduce'
import { terminalKey } from '../../../src/terminal/run'
import { COLOURS } from '../shared/kit/colours'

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
  const scenario: { screens: Screen[], records: ScreenItem[], keys: string[] } =
    JSON.parse(readFileSync('tests/fixtures/managed-navigation.json', 'utf8'))
  const port = fakePort()
  let view = initialView(48, 9)
  for (const screen of scenario.screens)
    view = shared.reduce(view, { type: 'refresh', screen, items: scenario.records })
  await port.io.state.managed.update(() => view)
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const terminalTrace = []
  const paneTrace = []
  for (const key of scenario.keys) {
    const tree = await drawManaged(port.io, ui, 'terminal', { bodyColumns: 48, scroll: { bodyRows: 9 } })
    expect(press(tree, key), key).toBe(true)
    await port.advance()
    view = terminalKey(view, key)
    terminalTrace.push(view)
    paneTrace.push(await port.io.state.managed.read())
  }
  // The pane and the terminal end every step in the same view.
  expect(paneTrace).toEqual(terminalTrace)
  expect(port.runs).toEqual([])
})

it('offers no query actions on any tab', async () => {
  const port = fakePort()
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const view = shared.reduce(initialView(), { type: 'refresh', screen: 'queries', items: [{ id: 'one', name: 'Demo' }] })
  for (const screen of ['queries', 'schema', 'activity', 'audit'] as const) {
    const current = shared.reduce(shared.reduce(view, { type: 'open', screen }), { type: 'move', by: 1 })
    await port.io.state.managed.update(() => current)
    const tree = await drawManaged(port.io, ui, 'terminal', { bodyColumns: 120 })
    for (const label of ['p Pin', '[ Prev', '] Next', 'r Run', 'o Open']) expect(press(tree, label), label).toBe(false)
  }
  expect(port.runs).toEqual([])
})

it('offers private review, denial and later from an automatic prompt without leaking input', async () => {
  const port = fakePort({ run: () => ({ exitCode: 0, stdout: '' }) })
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const draw = () => drawManaged(port.io, ui, 'terminal', { bodyColumns: 54, scroll: { bodyRows: 10 } })
  const receive = (id: string) => port.io.state.managed.update(v => shared.reduce(v, { type: 'refresh', screen: 'approvals', pendingCount: 1, items: [{ id, name: 'Pending' }] }))
  const first = '11111111-2222-4333-8444-555555555555'
  const second = '22222222-2222-4333-8444-555555555555'
  await receive(first)
  const alert = await draw()
  expect(JSON.stringify(alert)).toContain('Approval required')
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
})

it('colours what can be pressed, so the open tab, the marked row and the keys stand out', async () => {
  const port = fakePort({ cells: { look: { theme: 'dark', depth: 'full', canScroll: true } } })
  const view = shared.reduce(initialView(100, 24), { type: 'refresh', screen: 'connections', items: [{ id: 'one', name: 'shop' }] })
  await port.io.state.managed.update(() => view)
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const tree = await drawManaged(port.io, ui, 'terminal', { bodyColumns: 100, scroll: { bodyRows: 24 } })
  const { accent, good, quiet, selected, text } = COLOURS.dark
  type Node = { type?: string, props?: { label?: string, children?: unknown, color?: string, bold?: boolean } }
  const buttons: Node[] = []
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!node || typeof node !== 'object') return
    const n = node as Node
    if (n.props?.label !== undefined) buttons.push(n)
    walk(n.props?.children)
  }
  walk(tree)
  // A Button ignores colours of its own: only the Text inside it can carry them.
  const drawn = (label: string) => {
    const child = buttons.filter(b => b.props!.label!.includes(label)).map(b => [b.props!.children].flat()[0] as Node | undefined).find(c => c?.props)
    return child?.props
  }
  expect(drawn('3 Connections')).toMatchObject({ color: accent, bold: true, backgroundColor: selected })
  expect(drawn('shop')).toMatchObject({ color: text, bold: true, backgroundColor: selected })
  // A key and what it does are one button in two colours.
  const key = [drawn('enter: details')!.children].flat() as Node[]
  expect(key.map(piece => piece.props)).toMatchObject([{ color: accent, children: 'enter: ' }, { color: quiet, children: 'details' }])
  expect(drawn('no approvals waiting')).toMatchObject({ color: good })
})
