import type { PluginOptions, Timer } from 'claude-code'
import { initialView, paneScreens } from '../shared/model'
import type { CliAnswer, CliEnv } from './cli'

export const PANE = 'argos'
// The pane offers only the tabs that show data; the terminal keeps every tab.
export const INITIAL = { managed: { ...initialView(), tabs: paneScreens } }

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


export const mod = {
  registration: initialRegistration(),
  cli: { env: null as Promise<CliAnswer<CliEnv>> | null },
  generations: { register: 0 },
}

export function reset(_options: PluginOptions): void {
  mod.generations.register++
  mod.registration.timer?.cancel()
  mod.registration = initialRegistration()
  mod.cli.env = null
}
