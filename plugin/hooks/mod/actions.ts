/**
 * What the person's presses and keystrokes on the pane do: the press table
 * ({@link PRESSES}), the fields' keystrokes, and where the focus ring goes.
 * Each handler swallows its own failure, as one that outlives the session (a
 * teardown under it) must.
 */
import { alertPress, launcherPress, submitOrdinary } from './management'
import { approvalAlert, privateTab, type ViewState } from '../shared/model'
import { pressAction as sharedPress, reduce, screenCommand, unavailable } from '../shared/reduce'
import type { RenderSurface } from 'claude-code'

import type { Port } from './port'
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
      if (drawn.launcher || target === 'key:m' || (target === 'key:enter' && privateTab(drawn.screen) && !drawn.selectedId) || (target === 'key:o' && privateTab(drawn.screen)) || (target === 'key:v' && drawn.screen === 'approvals' && drawn.selectedId)) {
        void launcherPress(io, drawn, target).catch(() => undefined)
        return
      }
      if (target === 'key:n' && drawn.screen === 'schema') {
        // The next connection's tables replace this one's on the next poll.
        const ids = (drawn.items.connections ?? []).map(c => c.id)
        const at = ids.indexOf(drawn.schemaConnection ?? '')
        const next = ids[(at + 1) % Math.max(1, ids.length)]
        if (next) void io.state.managed.update(v => ({ ...v, schemaConnection: next, detail: undefined })).catch(() => undefined)
        return
      }
      const command = target.startsWith('key:') ? screenCommand(drawn, target.slice(4)) : null
      if (command) {
        void Promise.resolve(io.ui.toast(unavailable(command))).catch(() => undefined)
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
    submit(field, value) {
      void submitOrdinary(io, drawn, field, value).catch(() => undefined)
    },
  }
}
