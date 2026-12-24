/**
 * The session's life as the mod follows it: registering `/argos`, start-up,
 * the end of a turn, and the `/argos` command with the pane it toggles.
 */
import type { UiPane } from 'claude-code'

import { startPolling, stopPolling } from './loaders'
import { cliEnv, readUpdate } from './cli'
import type { Port } from './port'
import { INITIAL, mod, PANE } from './state'

/** What `/argos` answers to anything it does not take. */
const USAGE = 'Usage: /argos to toggle the Argos pane.'

/** How long to wait before each retry of a refused registration, in milliseconds; after the last, turn ends retry. */
const REGISTER_RETRY_MS = [500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000] as const

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/**
 * Registers `/argos`; false when the engine refuses, as it does when no
 * session is bound in the process yet (the moment after a hot reload). The
 * first refusal leaves one debug line.
 */
export async function registerCommand(io: Port): Promise<boolean> {
  if (mod.registration.registered) return true
  try {
    await io.command.register({ name: 'argos', description: 'Toggle Argos connections, settings, activity and approvals' })
    mod.registration.registered = true
    return true
  } catch (err) {
    if (!mod.registration.failureLogged) {
      mod.registration.failureLogged = true
      void Promise.resolve(io.ui.log(`argos: could not register /argos yet, retrying (${message(err)})`, { to: 'debug' })).catch(() => undefined)
    }
    return false
  }
}

/** Retries a refused registration after the `attempt`-th delay, then the next; past the last, the end of a turn tries again. */
export function retryRegister(io: Port, attempt: number, gen = mod.generations.register): void {
  const delay = REGISTER_RETRY_MS[attempt]
  if (delay === undefined || mod.registration.registered || gen !== mod.generations.register) return
  try {
    mod.registration.timer = io.clock.after(delay, () => {
      mod.registration.timer = null
      if (gen !== mod.generations.register) return
      void registerCommand(io)
        .then(done => (done ? undefined : retryRegister(io, attempt + 1, gen)))
        .catch(() => undefined)
    })
  } catch {
    mod.registration.timer = null
  }
}

/** Reset the public snapshot each time the pane opens. */
export async function openPane(io: Port): Promise<string | null> {
  const env = await cliEnv(io)
  if (!env.ok) return env.reason
  const look = await io.look()
  await io.state.look.update(() => look)
  await io.state.managed.update(() => INITIAL.managed)
  await io.state.popup.update(() => null)
  try {
    await io.ui.open({ id: PANE, title: 'Argos', backgroundColor: 'transparent' })
  } catch {
    try {
      await io.ui.open({ id: PANE, title: 'Argos' })
    } catch {
      return 'no surface'
    }
  }
  startPolling(io)
  return null
}

/** Whether the pane is open now. */
async function paneOpen(io: Port): Promise<boolean> {
  const panes = (await io.ui.panes().catch(() => [])) as UiPane[]
  return panes.some((pane: UiPane) => pane.id === PANE)
}

/** `/argos` toggles the pane. Never throws: a failure is said as the command's answer. */
export async function runCommand(io: Port, args: string): Promise<string> {
  try {
    if (args.trim() !== '') return USAGE
    if (await paneOpen(io)) {
      await io.ui.close({ id: PANE })
      stopPolling()
      return 'Argos pane closed.'
    }
    const failed = await openPane(io)
    return failed === null ? 'Argos pane opened.' : `argos: the pane could not be opened (${failed})`
  } catch {
    return 'argos: pane unavailable'
  }
}

/** A turn of the main loop has ended: a registration still refused once the timed retries ran out is asked for again. */
export async function endTurn(io: Port, agentId: string | undefined): Promise<void> {
  if (agentId !== undefined) return
  if (!mod.registration.registered && mod.registration.timer === null) await registerCommand(io)
}

/** Says once per session start that there is a newer Argos. Updating itself happens in a terminal. */
export async function announceUpdate(io: Port): Promise<void> {
  const update = await readUpdate(io)
  if (update === null) return
  const how = update.installable ? 'Run argos in a terminal to update.' : 'See argos.aranea.dev/install.html to update.'
  await io.ui.toast(`Argos ${update.version} is available. ${how}`)
}
