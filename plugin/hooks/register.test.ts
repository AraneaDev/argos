import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, RenderPropsOf } from 'claude-code'

const ENV = { node: '/usr/bin/node', cli: '/opt/argos/dist/cli.js', home: '/private' }

type Fixed = { exitCode: number; stdout: string; stderr?: string } | { throws: string }
type Answer = Fixed | (() => Fixed)

/**
 * Stands in for the engine beneath the mod: the install's argos.env.json
 * (or none), the argos CLI by subcommand, the panes the engine holds open,
 * and the commands registered. A process that is not the CLI fails the test
 * where the mod runs it.
 */
function world(on: On, options: { env?: string | null; answers?: Record<string, Answer>; call?: Promise<void> } = {}) {
  const clock = mock.clock(on)
  const runs: string[][] = []
  const opened: string[] = []
  const closed: string[] = []
  const registered: string[] = []
  const panes = new Set<string>()
  const env = options.env === undefined ? JSON.stringify(ENV) : options.env
  const answers: Record<string, Answer> = {
    'pane-helper': { exitCode: 0, stdout: JSON.stringify({ kind: 'snapshot', serviceId: 'owner', sequence: 1, pendingCount: 0, connections: [{ id: 'one', name: 'Demo', revision: 1 }] }) },
    ...options.answers,
  }
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('command.register', (_$, e) => {
    registered.push(e.name)
    return { value: { command: e.name } }
  })
  on('fs.read', (_$, e) => {
    // A file that is not there: the engine refuses the read, and `$.fs.read` rejects.
    if (env === null || !String(e.path).endsWith('/hooks/argos.env.json')) return { deny: `ENOENT: ${e.path}` }
    return { value: env }
  })
  on('process.run', (_$, e) => {
    runs.push([...e.argv])
    expect(e.argv[0], `a process the test world does not stand in for: ${e.argv.join(' ')}`).toBe(ENV.node)
    expect(e.argv[1]).toBe(ENV.cli)
    expect(e.argv.slice(2, 5)).toEqual(['pane-helper', 'changes', '/private'])
    const given = answers[String(e.argv[2])]
    const answer = typeof given === 'function' ? given() : given
    expect(answer, `a subcommand the world does not answer: ${e.argv[2]}`).toBeDefined()
    // A command that cannot start: the engine refuses the call, and `$.process.run` rejects.
    if (answer === undefined || 'throws' in answer) return { deny: answer?.throws ?? 'no answer' }
    return { value: { stderr: '', isStdoutTruncated: false, isStderrTruncated: false, ...answer } }
  })
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    panes.add(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_$, e) => {
    closed.push(e.id)
    panes.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({ value: [...panes].map(id => ({ id, title: 'Argos', isShown: true, isFocused: false, isPlaced: true })) }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.focus', () => ({}))
  on('tool.call', async () => {
    await options.call
    return { result: { text: 'ok' } }
  })
  const toasts: string[] = []
  const copied: string[] = []
  on('ui.toast', (_$, e) => {
    toasts.push(String(e.text))
    return { value: undefined }
  })
  on('ui.copy', (_$, e) => {
    copied.push(String(e.text))
    return { value: { isCopied: true } }
  })
  return { clock, toasts, copied, runs, opened, closed, registered }
}

const START = { cwd: '/work', surface: 'terminal', isInteractive: true } as const

const PANE_PROPS = {
  title: 'Argos',
  isFocused: false,
  bodyColumns: 100,
  placement: 'dock',
  scroll: { offset: 0, bodyRows: 40 },
  view: {},
} as RenderPropsOf['Pane']

async function mountPane($: Engine, surface: 'terminal' | 'desktop' = 'terminal', bodyColumns = 100) {
  return $.ui.mount({ plugin: 'argos', surface, component: 'Pane', requestId: 'argos', props: { ...PANE_PROPS, bodyColumns } })
}

/** The person typing `/argos <args>`. */
async function slash($: Engine, args = '') {
  return $.command.run({ command: 'argos', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })
}

describe('/argos', () => {
  test('registers itself at session start', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    expect(w.registered).toContain('argos')
  })

  test('refuses an older installation without invoking any legacy process', async ($, on) => {
    const w = world(on, {env: JSON.stringify({node: ENV.node, cli: ENV.cli, config: '/legacy.ini'})})
    await $.session.start(START)
    expect((await slash($)).text).toContain('install-plugin')
    await w.clock.settle()
    expect(w.runs).toHaveLength(0)
  })

  test('closes the pane when it is open, and reads the connections again on the next open', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await slash($)
    await w.clock.settle()
    expect((await slash($)).text).toBe('Argos pane closed.')
    expect(w.closed).toEqual(['argos'])
    await slash($)
    await w.clock.settle()
    expect(w.runs.filter(r => r[2] === 'pane-helper')).toHaveLength(2)
  })

  test('answers anything else with its usage', async ($, on) => {
    world(on)
    await $.session.start(START)
    expect((await slash($, 'inspect x')).text).toContain('Usage: /argos')
  })
})

describe('openPaneOnStart', () => {
  test('opens the pane when the session starts', { options: { openPaneOnStart: true } }, async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await w.clock.settle()
    expect(w.opened).toEqual(['argos'])
    expect(w.runs.filter(r => r[2] === 'pane-helper')).toHaveLength(1)
  })

  test('leaves it shut otherwise', async ($, on) => {
    const w = world(on)
    await $.session.start(START)
    await w.clock.settle()
    expect(w.opened).toEqual([])
    expect(w.runs).toHaveLength(0)
  })
})

describe('managed pane', () => {
  test('renders a safe snapshot and routes presses without invoking legacy commands', async ($, on) => {
    const w = world(on, {
      env: JSON.stringify({ node: ENV.node, cli: ENV.cli, home: '/private' }),
      answers: { 'pane-helper': { exitCode: 0, stdout: JSON.stringify({ kind: 'snapshot', serviceId: 'owner', sequence: 1, pendingCount: 0, connections: [{ id: 'one', name: '管理\u001b', revision: 1 }] }) } },
    })
    await $.session.start(START)
    await slash($)
    await w.clock.settle()
    const ui = await mountPane($)
    expect(String((await ui.find({ key: 'row:0' }))?.props.label)).toContain('管理\\u001b')
    await ui.press({ key: 'hotkey:a' })
    expect(await ui.find({ key: 'row:0' })).toBeUndefined()
    await ui.press({ key: 'key:escape' })
    expect(await ui.find({ key: 'row:0' })).toBeDefined()
    await slash($)
    expect(w.closed).toEqual(['argos'])
    expect(w.runs[0]?.[2]).toBe('pane-helper')
  })
})

describe('colours', () => {
  /** What decides the look: the theme picked in Claude Code, in a terminal with full colour. */
  function themed(on: On, theme: string) {
    on('config.list', () => ({ value: [{ key: 'theme', value: theme }] }))
    on('config.set', (_$, e) => ({ value: e.value }))
    on('env.get', (_$, e) => ({ value: e.name === 'COLORTERM' ? 'truecolor' : undefined }))
    on('session.version', () => ({ value: { version: '2.1.358' } }))
  }
  const nameColour = async (ui: Awaited<ReturnType<typeof mountPane>>) =>
    (await ui.findAll({ type: 'Text' })).find(node => String(node.props.children ?? node.children) === 'argos')?.props.color

  test('follow the theme, also when it changes while the pane is open', async ($, on) => {
    const w = world(on)
    themed(on, 'dark')
    await $.session.start(START)
    await slash($)
    await w.clock.settle()
    const ui = await mountPane($)
    expect(await nameColour(ui)).toBe('#edf3f6')
    await $.config.set({ key: 'theme', value: 'light' })
    expect(await nameColour(ui)).toBe('#08090b')
    // A theme the house style has no colours for: Claude Code's own.
    await $.config.set({ key: 'theme', value: 'dark-ansi' })
    expect(await nameColour(ui)).toBe('text')
  })
})

describe('approval popup', () => {
  const id = '11111111-2222-4333-8444-555555555555'
  const props = { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 12 }, view: {} } as RenderPropsOf['AbovePrompt']

  test('says what waits and that it can be approved in the pane or a terminal', async ($, on) => {
    let finish = () => undefined as void
    const w = world(on, {
      call: new Promise<void>(resolve => { finish = resolve }),
      answers: { 'pane-helper': () => ({ exitCode: 0, stdout: JSON.stringify({ kind: 'snapshot', serviceId: 'owner', sequence: 1, pendingCount: 1, connections: [], approvals: [{ id, deadline: Date.now() + 60_000, title: 'DELETE on shop', client: 'MCP' }] }) }) },
    })
    await $.session.start(START)
    const call = $.tool.call({ tool: 'mcp__argos__sql_query', input: {} } as never)
    await w.clock.advance(1000)
    const ui = await $.ui.mount({ plugin: 'argos', surface: 'terminal', component: 'AbovePrompt', props })
    expect(await ui.find({ type: 'Text', text: /DELETE on shop · Asked by an MCP client/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Approve in the Argos pane, or run argos in a terminal\./ })).toBeDefined()
    expect(w.opened).toEqual([])
    await ui.press({ key: 'popup:pane' })
    expect(w.opened).toEqual(['argos'])
    finish()
    await call
  })
})
