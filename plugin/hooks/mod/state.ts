import type { PluginOptions, Timer } from 'claude-code'
import { initialView } from '../shared/model'
import type { CliAnswer, CliEnv } from './cli'

export const PANE = 'argos'
export const INITIAL = { managed: initialView() }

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
    /** Requests already shown once. */
    seen: new Set<string>(),
    /** Whether the open pane came up by itself. */
    open: false,
    /** Whether it is being opened now. Whoever opens it also takes it away when the call has ended. */
    opening: false,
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
