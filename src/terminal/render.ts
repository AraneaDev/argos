import { terminalLayout } from './layout.js';
import { layoutFrame } from '../ui/frame.js';
import { screenFrame, type ViewState } from '../ui/model.js';
import { paintScreen } from './paint.js';

export const enterTerminal = '\x1b[?1049h\x1b[?25l\x1b[?2004h';
export const leaveTerminal = '\x1b[H\x1b[2J\x1b[0m\x1b[?2004l\x1b[?25h\x1b[?1049l';
const clear = '\x1b[H\x1b[2J';

/** A tab screen in the shared frame, drawn with the terminal theme. */
export function render(view: ViewState, editing: boolean, notice: string) {
  if (!view.height || !view.width) return clear;
  const { width } = terminalLayout(view.width);
  const layout = { ...view, width };
  const frame = screenFrame(layout, 'terminal');
  if (editing) frame.bindings = [{ action: 'escape', label: 'Finish draft' }];
  if (notice && !editing) frame.notice = { text: notice, warning: true };
  return paintScreen(layoutFrame(frame, width, view.height, 'terminal'), view.width);
}
