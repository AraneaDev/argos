/**
 * The hooks module: the session state's atoms, the engine port the mod's
 * modules reach the engine through (see `mod/port.ts` for why), and the
 * hooks, each wired to what `mod/` does. The engine loads this file and
 * every file it imports from the plugin.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { escapeIsBack, managedHandlers, paneKey } from './mod/actions'
import { cliEnv } from './mod/cli'
import { startPolling, stopPolling } from './mod/loaders'
import { ARGOS_CALL, drawPopup, sayHidden, watchCall } from './mod/popup'
import type { Port } from './mod/port'
import { drawManaged, failurePane } from './mod/render'
import { announceUpdate, endTurn, registerCommand, retryRegister, runCommand, openPane } from './mod/session'
import { INITIAL, mod, PANE, reset } from './mod/state'

// Each atom starts as ./mod/state says: the engine takes `read` and `update` only on atoms declared in this file.
const managed = atom({ plugin: 'argos', key: 'managed' } as const, INITIAL.managed)
const popup = atom({ plugin: 'argos', key: 'popup' } as const, INITIAL.popup)
/**
 * The engine as the mod's modules reach it, from this dispatch's `$`. The
 * engine follows `$` only into functions of this file and takes `read` and
 * `update` only on an atom declared here, so every call the modules make is
 * spelled out once below, and every atom is handed over as a cell.
 */
function portOf($: EngineInterface): Port {
  return {
    clock: { after: (ms, run) => $.clock.after(ms, run) },
    ui: {
      log: (text, options) => $.ui.log(text, options),
      toast: text => $.ui.toast(text),
      focus: args => $.ui.focus(args),
      panes: () => $.ui.panes(),
      open: args => $.ui.open(args),
      close: args => $.ui.close(args),
    },
    process: { run: (argv, options) => $.process.run(argv, options) },
    fs: { read: path => $.fs.read(path) },
    command: { register: args => $.command.register(args) },
    plugin: { root: $.plugin.root },
    state: {
      managed: { read: () => read($, managed), update: change => update($, managed, change) },
      popup: { read: () => read($, popup), update: change => update($, popup, change) },
    },
  }
}

export const register: Register = (on, options) => {
  stopPolling()
  if (options.enabled === false) return
  reset(options)
  const openOnStart = options.openPaneOnStart === true

  on('session.start', async ($, e, next) => {
    const io = portOf($)
    const env = await cliEnv(io)
    // A refused registration (no session bound yet, after a hot reload) is retried; start-up goes on regardless.
    const gen = ++mod.generations.register
    mod.registration.timer?.cancel()
    mod.registration.timer = null
    if (!(await registerCommand(io))) retryRegister(io, 0, gen)
    // A start-up that outlives the session (torn down under it) fails quietly, never as a stray rejection.
    if (env.ok) {
      if (openOnStart) $.clock.after(0, () => void openPane(io).catch(() => undefined))
      else if ((await io.ui.panes()).some((pane: { id: string }) => pane.id === PANE)) startPolling(io)
      // Never waited for: looking for a new version must not hold up the start.
      $.clock.after(2000, () => void announceUpdate(io).catch(() => undefined))
    } else if (openOnStart) $.ui.toast(env.reason)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await endTurn(portOf($), e.agentId).catch(() => undefined)
    return result
  })

  // With the pane closed, a call that waits for approval shows a popup above the prompt. Watching never changes the call.
  on('tool.call', { tool: ARGOS_CALL }, async ($, e, next) => {
    const done = watchCall(portOf($))
    try {
      return await next(e)
    } finally {
      await done().catch(() => undefined)
    }
  }).catch(($, e, next) => next(e))

  // runCommand says its own failures; a hook that fails anyway answers rather than leave /argos unanswered.
  on('command.run', { command: 'argos' }, async ($, e) => {
    const io = portOf($)
    return { text: await runCommand(io, e.args) }
  }).catch(() => ({ text: 'argos: the command failed' }))

  // Arrows, Enter and Escape in the focused pane act as in the terminal. Escape at the top is
  // left to Claude Code, which hands the focus back to the prompt.
  on('ui.key', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const key = paneKey(e)
    if (!key) return next(e)
    const io = portOf($)
    const drawn = await io.state.managed.read()
    if (key === 'escape' && !escapeIsBack(drawn)) return next(e)
    managedHandlers(io, drawn).press('hotkey:' + key)
    return {}
  }).catch(($, e, next) => next(e))

  // Nothing in drawing throws into the session: a draw that fails anyway is one dim line saying why.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const io = portOf($)
    return drawManaged(io, $.ui.resolve(e), e.surface, e.props)
  }).catch(($, e) => failurePane(managedHandlers(portOf($), INITIAL.managed), $.ui.resolve(e), e.props?.bodyColumns ?? 40, e.surface === 'terminal', 'the draw failed'))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const io = portOf($)
    const request = await io.state.popup.read()
    if (!request) return next(e)
    if (e.props.hasSurvey || e.props.isCollapsed) {
      sayHidden(io, request.id)
      return next(e)
    }
    return drawPopup(io, $.ui.resolve(e), request, e.props.bodyColumns)
  }).catch(($, e, next) => next(e))
}
