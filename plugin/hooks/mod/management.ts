import { reduce } from '../shared/reduce'
import { adapterNames, launchTarget, menuRows, ordinaryDraft, ordinaryFields, quickActions, sections, type Menu } from '../shared/menu'
import { approvalAlert, fit, printable, privateTab, selectedItem, type ViewState } from '../shared/model'
import type { Row } from '../lib/types'
import type { Port } from './port'
import { cliEnv } from './cli'

/** Persist public, validated suggestions only. Local review always uses a new socket. */
function choices(view: ViewState): Menu {
  const { target, fields } = view.launcher!
  if (target) {
    const { kind, id } = launchTarget(target)
    // The public list omits the adapter. Only the name is common to every connection.
    const available = id ? ['name'] : ordinaryFields.filter(key => key === 'name' || (kind === 'sqlite') === (key === 'file'))
    return {
      title: 'Manage · ' + kind,
      hint: 'Public fields only · no secrets',
      items: [...available.map(key => ({ key, label: key + ' · ' + (fields?.[key] ?? 'unchanged') })), { key: 'local', label: 'Continue in local terminal' }],
    }
  }
  const row = selectedItem(view)
  return {
    title: 'Manage Argos',
    hint: 'Local sign-in and review required',
    items: [
      { key: 'home', label: 'Manage all · including disabled' },
      ...(view.screen === 'connections' && row?.revision !== undefined
        ? Object.entries(quickActions)
            .filter(([key]) => key !== 'enable')
            .map(([key, label]) => ({ key, label: label + ' · ' + row.name }))
        : []),
      ...adapterNames.map(key => ({ key, label: 'New ' + key })),
      ...Object.entries(sections)
        .slice(1)
        .map(([key, label]) => ({ key, label })),
    ],
  }
}

export function launcherRows(view: ViewState): Row[] {
  const { at, editing, fields } = view.launcher!
  const badge = 'a Approvals (' + view.pendingCount + ')'
  const rows: Row[] = menuRows(choices(view), at, view.width, view.height, (view.pendingCount ? badge + ' · ' : '') + 'k↑ j↓ d Select b Back')
  if (editing) {
    return [
      { key: 'title', segments: [{ text: fit('Public field · ' + editing, view.width), bold: true }] },
      { key: 'hint', segments: [{ text: fit('No secrets or URIs · Enter to finish', view.width) }] },
      { key: 'edit', segments: [{ text: '', field: { id: 'ordinary:' + editing, value: fields?.[editing] ?? '', placeholder: editing } }] },
      { key: 'cancel', segments: [{ text: 'Cancel', press: { id: 'key:escape', label: 'Cancel' } }] },
    ]
  }
  return rows
}

export async function submitOrdinary(io: Port, view: ViewState, field: string, value: string) {
  const key = view.launcher?.editing
  if (!key || field !== 'ordinary:' + key) return
  try {
    const fields = ordinaryDraft({ ...view.launcher?.fields, [key]: value })
    await io.state.managed.update(v => (v.launcher?.editing === key ? { ...v, launcher: { ...v.launcher, fields, editing: undefined } } : v))
  } catch {
    await io.ui.toast('Use the local terminal for other values')
  }
}

async function local(io: Port, target: string, fields: unknown) {
  const env = await cliEnv(io)
  if (!env.ok || !env.value.home) return void io.ui.toast('Managed Argos installation required')
  const { node, cli, home } = env.value
  try {
    const { id } = launchTarget(target)
    const validated = ordinaryDraft(fields ?? {})
    const draft = id ? { name: validated.name } : validated
    const result = await io.process.run([node, cli, 'pane-helper', 'manage', home, target], {
      terminal: true,
      env: { ARGOS_PUBLIC_DRAFT: JSON.stringify(draft) },
    })
    if (result.exitCode === 0 || result.exitCode === 130) {
      if (target !== 'approvals' && !target.startsWith('approval:') && !target.startsWith('approval-deny:')) await io.state.managed.update(v => ({ ...v, launcher: undefined }))
      return
    }
  } catch {
    /* Terminal handoff unavailable. Keep management locked. */
  }
  await io.ui.toast('Run argos tui --managed-home ' + printable(home) + ' in a local terminal and press ' + (target.startsWith('approval') ? 'a then v' : privateTab(target) ? 'Enter on the ' + target + ' tab' : 'm'))
}

export async function launcherPress(io: Port, view: ViewState, id: string) {
  const key = id.replace(/^key:/, '')
  const launcher = view.launcher
  const set = (next: ViewState['launcher']) => io.state.managed.update(v => ({ ...v, launcher: next }))
  if (launcher && key === 'a' && !launcher.editing) return local(io, 'approvals', {})
  if (!launcher && key === 'enter' && privateTab(view.screen)) return local(io, view.screen, {})
  if (!launcher && key === 'v' && view.screen === 'approvals' && view.selectedId) return local(io, 'approval:' + view.selectedId, {})
  if (!launcher) return void (await set({ at: 0 }))
  const { at, target, editing, fields } = launcher
  if (key === 'escape') {
    if (editing) await set({ ...launcher, editing: undefined })
    else await set(target ? { at: 0 } : undefined)
    return
  }
  if (editing) return
  const { items } = choices(view)
  if (key === 'up' || key === 'down') {
    await set({ ...launcher, at: Math.max(0, Math.min(items.length - 1, at + (key === 'up' ? -1 : 1))) })
    return
  }
  const chosen = key === 'enter' ? items[at] : items.find(item => 'manage:' + item.key === id)
  if (!chosen) return
  if (target) {
    if (chosen.key === 'local') return local(io, target, fields)
    await set({ ...launcher, editing: chosen.key })
    return
  }
  const row = selectedItem(view)
  const destination = Object.hasOwn(quickActions, chosen.key) ? chosen.key + ':' + row?.id + ':' + row?.revision : chosen.key
  if (adapterNames.some(a => a === chosen.key) || chosen.key === 'edit' || chosen.key === 'duplicate') {
    await set({ at: 0, target: destination })
    return
  }
  return local(io, destination, {})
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
    if (next.launcher) return local(io, 'approvals', {})
    await io.state.managed.update(current => reduce(current, { type: 'open', screen: 'approvals' }))
    return
  }
  return local(io, (key === 'n' ? 'approval-deny:' : 'approval:') + id, {})
}
