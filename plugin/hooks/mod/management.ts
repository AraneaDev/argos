import { reduce } from '../shared/reduce'
import { adapterNames, launchTarget, ordinaryDraft, ordinaryFields, quickActions, sections, setupHelp, setupSections, SETUP_GROUP, type SetupSection } from '../shared/menu'
import { layoutFrame, type Frame } from '../shared/frame'
import { paneRows } from '../lib/roles'
import { approvalAlert, fit, printable, privateTab, selectedItem, type ViewState } from '../shared/model'
import type { Row } from '../lib/types'
import type { Port } from './port'
import { cliEnv } from './cli'

/** Where each management entry sits in the six sections the terminal's setup screen uses. */
const sectionOf: Record<string, SetupSection> = {
  groups: 'Groups',
  credentials: 'Security',
  policies: 'Security',
  security: 'Security',
  redaction: 'Redaction',
  import: 'Files',
  uri: 'Files',
  export: 'Files',
  restore: 'Files',
  recording: 'Activity',
  activity: 'Activity',
  audit: 'Activity',
  schema: 'Connections',
}
type Item = { key: string; label: string; section: SetupSection }

/** Persist public, validated suggestions only. Local review always uses a new socket. */
function choices(view: ViewState): { title: string; hint: string; items: Item[] } {
  const { target, fields } = view.launcher!
  if (target) {
    const { kind, id } = launchTarget(target)
    // The public list omits the adapter. Only the name is common to every connection.
    const available = id ? ['name'] : ordinaryFields.filter(key => key === 'name' || (kind === 'sqlite') === (key === 'file'))
    const items: Item[] = [
      ...available.map(key => ({ key, label: key + ' · ' + (fields?.[key] ?? 'unchanged'), section: 'Connections' as const })),
      { key: 'local', label: 'Continue in local terminal', section: 'Connections' },
    ]
    return { title: 'Manage · ' + kind, hint: 'Public fields only · no secrets', items }
  }
  const row = selectedItem(view)
  const all: Item[] = [
    { key: 'home', label: 'Manage all · including disabled', section: 'Connections' },
    ...(view.screen === 'connections' && row?.revision !== undefined
      ? Object.entries(quickActions)
          .filter(([key]) => key !== 'enable')
          .map(([key, label]) => ({ key, label: label + ' · ' + row.name, section: 'Connections' as const }))
      : []),
    ...adapterNames.map(key => ({ key, label: 'New ' + key, section: 'Connections' as const })),
    ...Object.entries(sections)
      .slice(1)
      .map(([key, label]) => ({ key, label, section: sectionOf[key] ?? 'Connections' })),
  ]
  // In section order, so moving down walks one section after the next.
  const items = setupSections.flatMap(section => all.filter(item => item.section === section))
  return { title: 'Manage Argos', hint: 'Local sign-in and review required', items }
}

/** The launcher as a shared frame: the sections beside the current section's entries. */
export function launcherFrame(view: ViewState): Frame {
  const { title, hint, items } = choices(view)
  const at = Math.max(0, Math.min(items.length - 1, view.launcher!.at))
  const current = items[at]!
  const present = setupSections.filter(section => items.some(item => item.section === section))
  const list = items.filter(item => item.section === current.section)
  return {
    title,
    nav: present.length > 1 ? present.map(section => ({ id: 'section:' + section, label: section, current: section === current.section, group: SETUP_GROUP })) : [],
    sidebarFrom: 52,
    listTitle: current.section,
    position: list.indexOf(current) + 1 + ' of ' + list.length,
    list: list.map(item => ({ id: 'manage:' + item.key, label: item.label, selected: item === current })),
    scroll: 0,
    // A draft describes itself; the section help is for choosing what to do.
    details: view.launcher!.target ? [{ value: title }, { value: hint }] : [{ value: current.section }, { value: setupHelp[current.section] }],
    detailScroll: 0,
    focus: 'list',
    notice: { text: hint, warning: false },
    bindings: [
      { action: 'up', label: '' },
      { action: 'down', label: 'Move' },
      { action: 'enter', label: 'Select' },
      { action: 'escape', label: 'Back' },
      ...(view.pendingCount ? [{ action: 'a', label: 'Approvals (' + view.pendingCount + ')' }] : []),
    ],
  }
}

export function launcherRows(view: ViewState): Row[] {
  const { editing, fields } = view.launcher!
  if (editing) {
    return [
      { key: 'title', segments: [{ text: fit('Public field · ' + editing, view.width), bold: true }] },
      { key: 'hint', segments: [{ text: fit('No secrets or URIs · Enter to finish', view.width) }] },
      { key: 'edit', segments: [{ text: '', field: { id: 'ordinary:' + editing, value: fields?.[editing] ?? '', placeholder: editing } }] },
      { key: 'cancel', segments: [{ text: 'Cancel', press: { id: 'key:escape', label: 'Cancel' } }] },
    ]
  }
  return paneRows(layoutFrame(launcherFrame(view), view.width, view.height, 'pane'))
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
  if (!launcher && (key === 'enter' || key === 'o') && privateTab(view.screen)) return local(io, view.screen, {})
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
  if (id.startsWith('section:')) {
    const first = items.findIndex(item => 'section:' + item.section === id)
    if (first >= 0) await set({ ...launcher, at: first })
    return
  }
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
