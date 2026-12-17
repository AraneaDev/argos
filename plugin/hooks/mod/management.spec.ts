import { afterEach, expect, it, vi } from 'vitest'
import { fakePort, ENV_PATH } from './__tests__/fake-port'
import { reset } from './state'
import { managedHandlers } from './actions'
import { drawManaged } from './render'
import { initialView } from '../shared/model'
import { reduce } from '../shared/reduce'

afterEach(() => reset({}))
it('offers a local review for the selected revision with no credential or proof in the pane', async () => {
  const port = fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: () => ({ exitCode: 0, stdout: '{"opened":true,"secret":"canary"}' }),
  })
  const view = reduce(initialView(40, 8), { type: 'refresh', screen: 'connections', items: [{ id: 'abc', name: 'Demo', revision: 4 }] })
  await port.io.state.managed.update(() => view)
  const press = async (key: string) => {
    managedHandlers(port.io, await port.io.state.managed.read()).press('hotkey:' + key)
    await port.advance()
  }
  await press('m')
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const tree = await drawManaged(port.io, ui, 'terminal', { bodyColumns: 40, scroll: { bodyRows: 8 } })
  expect(JSON.stringify(tree)).toContain('Manage')
  await press('escape')
  expect(port.runs).toEqual([])
  await press('m')
  managedHandlers(port.io, await port.io.state.managed.read()).press('manage:test')
  await port.advance()
  expect(port.runs[0]?.argv).toEqual(['/node', '/cli', 'pane-helper', 'manage', '/private', 'test:abc:4'])
  expect(JSON.stringify(await port.io.state.managed.read())).not.toContain('canary')
})
it('fails closed without terminal handoff and shows how to continue', async () => {
  const port = fakePort({ files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) }, run: () => ({ exitCode: 1, stdout: 'canary' }) })
  const toast = vi.spyOn(port.io.ui, 'toast')
  const view = initialView()
  await port.io.state.managed.update(() => view)
  managedHandlers(port.io, view).press('hotkey:m')
  await port.advance()
  managedHandlers(port.io, await port.io.state.managed.read()).press('hotkey:enter')
  await port.advance()
  expect(toast).toHaveBeenLastCalledWith(expect.stringContaining('argos tui --managed-home'))
  expect(JSON.stringify(toast.mock.calls)).not.toContain('canary')
})

it('stages ordinary fields, drops a pasted URI and hands over a real terminal with no input in arguments', async () => {
  const port = fakePort({ files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) } })
  const run = vi.spyOn(port.io.process, 'run')
  const press = async (id: string) => {
    managedHandlers(port.io, await port.io.state.managed.read()).press(id)
    await port.advance()
  }
  await press('hotkey:m')
  await press('manage:sqlite')
  await press('manage:name')
  const handlers = managedHandlers(port.io, await port.io.state.managed.read())
  handlers.submit('ordinary:name', 'mysql://user:canary@host/db')
  await port.advance()
  expect(JSON.stringify(await port.io.state.managed.read())).not.toContain('canary')
  handlers.submit('ordinary:name', 'Read replica')
  await port.advance()
  await press('manage:local')
  expect(run).toHaveBeenCalledWith(['/node', '/cli', 'pane-helper', 'manage', '/private', 'sqlite'], {
    terminal: true,
    env: { ARGOS_PUBLIC_DRAFT: JSON.stringify({ name: 'Read replica' }) },
  })
  expect((await port.io.state.managed.read()).launcher).toBeUndefined()
})

it.each(['edit', 'duplicate'])('offers only common fields for %s until the adapter is known', async kind => {
  const port = fakePort({ files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) } })
  const view = reduce(initialView(60, 14), { type: 'refresh', screen: 'connections', items: [{ id: 'abc', name: 'Demo', revision: 4 }] })
  await port.io.state.managed.update(() => view)
  const press = async (id: string) => {
    managedHandlers(port.io, await port.io.state.managed.read()).press(id)
    await port.advance()
  }
  await press('hotkey:m')
  await press('manage:' + kind)
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const tree = JSON.stringify(await drawManaged(port.io, ui, 'terminal', { bodyColumns: 60, scroll: { bodyRows: 14 } }))
  expect(tree).toContain('name ·')
  expect(tree).not.toMatch(/(file|host|port|database|username) ·/)
  await press('manage:host')
  expect((await port.io.state.managed.read()).launcher?.editing).toBeUndefined()
  await press('hotkey:down')
  await press('hotkey:enter')
  expect(port.runs[0]?.argv.at(-1)).toBe(kind + ':abc:4')
})

it.each(['queries', 'editor', 'pins', 'results', 'schema', 'activity', 'audit'] as const)('opens %s inside a private local terminal without taking any data back', async screen => {
  const port = fakePort({
    files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) },
    run: () => ({ exitCode: 0, stdout: 'private-value' }),
  })
  const run = vi.spyOn(port.io.process, 'run')
  const view = reduce(initialView(26, 7), { type: 'open', screen })
  await port.io.state.managed.update(() => view)
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const tree = JSON.stringify(await drawManaged(port.io, ui, 'terminal', { bodyColumns: 26, scroll: { bodyRows: 7 } }))
  expect(tree).toContain('d Open')
  managedHandlers(port.io, view).press('hotkey:enter')
  await port.advance()
  expect(run).toHaveBeenCalledWith(['/node', '/cli', 'pane-helper', 'manage', '/private', screen], { terminal: true, env: { ARGOS_PUBLIC_DRAFT: '{}' } })
  expect(JSON.stringify([...port.values])).not.toContain('private-value')
})

it('reaches every management target through the sidebar sections and their lists', async () => {
  const port = fakePort({ files: { [ENV_PATH]: JSON.stringify({ node: '/node', cli: '/cli', home: '/private' }) } })
  const view = reduce(initialView(120, 30), { type: 'refresh', screen: 'connections', items: [{ id: 'abc', name: 'Demo', revision: 4 }] })
  await port.io.state.managed.update(() => view)
  managedHandlers(port.io, view).press('hotkey:m')
  await port.advance()
  const ui = { Box: 'Box', Button: 'Button', Text: 'Text' } as never
  const draw = async () => JSON.stringify(await drawManaged(port.io, ui, 'terminal', { bodyColumns: 120, scroll: { bodyRows: 30 } }))
  const first = await draw()
  const sections = [...first.matchAll(/"section:([A-Za-z]+)"/g)].map(m => m[1]!)
  expect(new Set(sections)).toEqual(new Set(['Connections', 'Groups', 'Security', 'Redaction', 'Files', 'Activity']))
  const seen = new Set<string>()
  for (const section of new Set(sections)) {
    managedHandlers(port.io, await port.io.state.managed.read()).press('section:' + section)
    await port.advance()
    for (const m of (await draw()).matchAll(/"manage:([a-z-]+)"/g)) seen.add(m[1]!)
  }
  const expected = ['home', 'sqlite', 'mysql', 'mssql', 'postgresql', 'edit', 'duplicate', 'test', 'disable', 'clear-cache',
    'groups', 'credentials', 'policies', 'redaction', 'security', 'import', 'uri', 'export', 'restore', 'recording', 'activity', 'audit', 'schema']
  for (const key of expected) expect(seen, key).toContain(key)
  expect(seen).not.toContain('enable')
})

it('uses the shared section heading and describes the draft, not the section, while editing a new connection', async () => {
  const { launcherFrame } = await import('./management')
  const { SETUP_GROUP, setupHelp } = await import('../shared/menu')
  const view = { ...initialView(120, 30), launcher: { at: 0 } }
  expect(new Set(launcherFrame(view).nav.map(n => n.group))).toEqual(new Set([SETUP_GROUP]))
  const draft = launcherFrame({ ...view, launcher: { at: 0, target: 'sqlite' } })
  expect(JSON.stringify(draft.details)).not.toContain(setupHelp.Connections)
  expect(JSON.stringify(draft.details)).toContain('sqlite')
})
