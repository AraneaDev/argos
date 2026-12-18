/**
 * The one management step the pane offers: handing a pending approval to a
 * local terminal. Everything else in Manage lives in `argos` alone.
 */
import { reduce } from '../shared/reduce'
import { approvalAlert, printable } from '../shared/model'
import type { Port } from './port'
import { cliEnv } from './cli'

/** Approvals are decided in a local terminal, after sign-in: the pane only hands the request over. */
export async function local(io: Port, target: string) {
  const env = await cliEnv(io)
  if (!env.ok || !env.value.home) return void io.ui.toast('Managed Argos installation required')
  const { node, cli, home } = env.value
  try {
    const result = await io.process.run([node, cli, 'pane-helper', 'manage', home, target], { terminal: true, env: { ARGOS_PUBLIC_DRAFT: '{}' } })
    if (result.exitCode === 0 || result.exitCode === 130) return
  } catch {
    /* Terminal handoff unavailable. Keep management locked. */
  }
  await io.ui.toast('Run argos tui --managed-home ' + printable(home) + ' in a local terminal and press a then v')
}

/** `v` on the Approvals tab: review the selected request in a local terminal. */
export function reviewApproval(io: Port, id: string) {
  return local(io, 'approval:' + id)
}

// Bind each button to the request that was drawn, even if polling replaces it mid-press.
export async function alertPress(io: Port, id: string, pressed: string) {
  // The shared alert names Later by its action, escape; the pane shows it as b.
  const key = pressed === 'escape' ? 'b' : pressed
  if (!['v', 'n', 'b', 'a'].includes(key)) return
  let accepted = false
  const next = await io.state.managed.update(current => {
    accepted = approvalAlert(current)?.id === id
    if (!accepted) return current
    return { ...current, alerts: key === 'a' ? [] : current.alerts?.slice(1) }
  })
  if (!accepted || key === 'b') return
  if (key === 'a') {
    await io.state.managed.update(current => reduce(current, { type: 'open', screen: 'approvals' }))
    return
  }
  return local(io, (key === 'n' ? 'approval-deny:' : 'approval:') + id)
}
