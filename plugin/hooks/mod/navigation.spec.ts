import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { fakePort } from './__tests__/fake-port'
import { managedHandlers } from './actions'
import { initialView, type Screen, type ScreenItem } from '../shared/model'
import { reduce, screenCommand } from '../shared/reduce'

it('replays the standalone navigation fixture through managed pane presses', async () => {
  const scenario: { screens: Screen[], records: ScreenItem[], keys: string[], intents: string[] } =
    JSON.parse(readFileSync('tests/fixtures/managed-navigation.json', 'utf8'))
  const port = fakePort()
  let view = initialView(48, 9)
  for (const screen of scenario.screens)
    view = reduce(view, { type: 'refresh', screen, items: scenario.records })
  view = reduce(view, { type: 'draft', value: 'SELECT 1' })
  await port.io.state.managed.update(() => view)
  const bindings: Record<string, string> = { j: 'down', k: 'up', h: 'left', l: 'right', b: 'escape', d: 'enter' }
  const intents = []
  const screens = []
  for (const key of scenario.keys) {
    const intent = screenCommand(view, key)
    if (intent) intents.push(intent.type)
    managedHandlers(port.io, view).press('hotkey:' + (bindings[key] ?? key))
    await port.advance()
    view = await port.io.state.managed.read()
    screens.push(view.screen)
  }
  expect(intents).toEqual(scenario.intents)
  expect(new Set(screens)).toEqual(new Set([...scenario.screens, 'editor', 'approvals']))
  expect(view).toMatchObject({ screen: 'connections', selectedId: 'one', focus: 'list', draft: 'SELECT 1' })
})
