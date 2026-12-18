import { layoutFrame } from '../ui/frame.js';
import { alertFrame, type ScreenItem, type ViewState } from '../ui/model.js';
import { terminalLayout } from './layout.js';
import { paintBody } from './paint.js';

/** Replace the active display until a deliberate review, queue or defer key. */
export function renderAlert(view: ViewState, item: ScreenItem) {
  const { width } = terminalLayout(view.width);
  return paintBody(layoutFrame(alertFrame(view, item), width, view.height, 'terminal'), view.width);
}
