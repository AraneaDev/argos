import type { PluginOptions, PluginState, Timer } from 'claude-code'
import { NO_LOOK } from '../shared/kit/look'
import { initialView } from '../shared/model'
import type { CliAnswer, CliEnv } from './cli'

export const PANE = 'argos'
/** The request shown above the prompt while the pane is closed. Never its SQL or parameters. */
export type Popup = PluginState['argos']['popup'] & object
export const INITIAL = { managed: initialView(), popup: null as Popup | null, look: NO_LOOK }

function initialRegistration() {
  return {
    /** Whether `/argos` is registered; until it is, retries run on a timer and at each turn's end. */
    registered: false,
    /** The pending registration retry, if any. */
    timer: null as Timer | null,
    /** Whether a refused registration was logged this load: once is enough. */
    failureLogged: false,
  }
}

function initialPopup() {
  return {
    /** Argos calls running now. */
    calls: 0,
    timer: null as Timer | null,
    /** Requests the person put off, or opened from the pane. */
    seen: new Set<string>(),
    /** Requests announced by a toast because the popup was out of sight. */
    said: new Set<string>(),
    /** The request whose popup opened the pane. */
    opened: null as string | null,
  }
}

export const mod = {
  registration: initialRegistration(),
  popup: initialPopup(),
  cli: { env: null as Promise<CliAnswer<CliEnv>> | null },
  generations: { register: 0 },
}

export function reset(_options: PluginOptions): void {
  mod.generations.register++
  mod.registration.timer?.cancel()
  mod.registration = initialRegistration()
  mod.popup.timer?.cancel()
  mod.popup = initialPopup()
  mod.cli.env = null
}
