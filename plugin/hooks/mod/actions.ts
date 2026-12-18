/**
 * What the person's presses and keystrokes on the pane do: the press table
 * ({@link PRESSES}), the fields' keystrokes, and where the focus ring goes.
 * Each handler swallows its own failure, as one that outlives the session (a
 * teardown under it) must.
 */
import { alertPress, reviewApproval } from './management'
import { approvalAlert, type ViewState } from '../shared/model'
import { pressAction as sharedPress, reduce } from '../shared/reduce'
import { nextSchemaConnection } from '../shared/insight'
import type { RenderSurface } from 'claude-code'

import type { Port } from './port'
import { mod } from './state'
/**
 * What the pane's elements do: a press (a Button, by its id, from the surface
 * it came from), and a keystroke or Enter in a field (by the field's id).
 * Handed in by the hooks module, so drawing imports none of the actions.
 */
export type Handlers = {
  press: (id: string, surface?: RenderSurface) => void
  type: (field: string, value: string) => void
  submit: (field: string, value: string) => void
}

export function managedHandlers(io: Port, drawn: ViewState): Handlers {
  return {
    press(id) {
      const target = id === 'pending' ? 'tab:approvals' : id.replace(/^hotkey:/, 'key:')
      const alert = approvalAlert(drawn)
      if (alert) {
        void alertPress(io, alert.id, target.replace(/^key:/, '')).catch(() => undefined)
        return
      }
      // Any use beyond the answer to the popup makes the pane the person's.
      mod.popup.open = false
      if (target === 'key:v' && drawn.screen === 'approvals' && drawn.selectedId) {
        void reviewApproval(io, drawn.selectedId).catch(() => undefined)
        return
      }
      if (target === 'key:n' && drawn.screen === 'schema') {
        // The next connection's tables replace this one's on the next poll.
        const next = nextSchemaConnection(drawn)
        if (next) void io.state.managed.update(v => ({ ...v, schemaConnection: next, detail: undefined })).catch(() => undefined)
        return
      }
      const action = sharedPress(drawn, target)
      if (!action) return
      void io.state.managed.update(current => {
        if (current.screen !== drawn.screen) return current
        return reduce(reduce(current, { type: 'resize', width: drawn.width, height: drawn.height }), action)
      }).catch(() => undefined)
    },
    type() {},
    submit() {},
  }
}

/** The pane's name for a key `ui.key` hands over, when the pane acts on it: arrows, Enter and Escape. */
export function paneKey(event: { key: string; ctrl?: true; meta?: true; shift?: true }): 'up' | 'down' | 'left' | 'right' | 'enter' | 'escape' | null {
  if (event.ctrl || event.meta || event.shift) return null
  if (event.key === 'return' || event.key === 'enter') return 'enter'
  return (['up', 'down', 'left', 'right', 'escape'] as const).find(k => k === event.key) ?? null
}

/** Whether Escape means Back here. At the top it is left to Claude Code, which returns the focus to the prompt. */
export function escapeIsBack(view: ViewState): boolean {
  return !!approvalAlert(view) || view.focus === 'detail' || !!view.returnTo
}
