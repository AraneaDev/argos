/**
 * What the person's presses and keystrokes on the pane do: the press table
 * ({@link PRESSES}), the fields' keystrokes, and where the focus ring goes.
 * Each handler swallows its own failure, as one that outlives the session (a
 * teardown under it) must.
 */
import { alertPress, launcherPress, submitOrdinary } from './management'
import { approvalAlert, type ViewState } from '../shared/model'
import { pressAction as sharedPress, reduce } from '../shared/reduce'
import { nextSchemaConnection } from '../shared/insight'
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
      if (drawn.launcher || target === 'key:m' || (target === 'key:v' && drawn.screen === 'approvals' && drawn.selectedId)) {
        void launcherPress(io, drawn, target).catch(() => undefined)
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
    submit(field, value) {
      void submitOrdinary(io, drawn, field, value).catch(() => undefined)
    },
  }
}
