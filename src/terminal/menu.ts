import { terminalLayout } from './layout.js';
import { frameRoom, frameText, layoutFrame, type Frame } from '../ui/frame.js';
import { menuFrame, reviewLines, type Menu } from '../ui/menu.js';
import { paintBody } from './paint.js';

/** A terminal has a single focus. Only the active control gets a selection bar. */
export function renderMenu(
  menu: Menu,
  at: number,
  width: number,
  height: number,
  notice: string,
  authenticated: boolean,
  pending: number,
  queue: boolean
) {
  const { width: w } = terminalLayout(width);
  const frame = menuFrame(menu, at, { notice, authenticated, pending, queue });
  return paintBody(layoutFrame(frame, w, height), width);
}

/** Read-only inspection has a scroll position and a single way back. */
export function renderInformation(
  title: string,
  lines: string[],
  offset: number,
  width: number,
  height: number
) {
  const { width: w } = terminalLayout(width);
  const body = reviewLines(lines, frameText(w, height));
  const frame: Frame = {
    title,
    nav: [],
    list: [],
    scroll: 0,
    details: body.map((value) => ({ value, role: 'plain' })),
    detailScroll: 0,
    focus: 'detail',
    bindings: [
      { action: 'up', label: '' },
      { action: 'down', label: 'Scroll' },
      { action: 'escape', label: 'Back' },
    ],
  };
  // The frame decides the rows: a footer that wraps leaves fewer for the text.
  const size = Math.max(1, frameRoom(frame, w, height));
  const start = Math.min(Math.max(0, body.length - size), Math.max(0, offset));
  frame.detailScroll = start;
  if (w >= 32)
    frame.status = start + 1 + '–' + Math.min(start + size, body.length) + ' of ' + body.length;
  return { start, text: paintBody(layoutFrame(frame, w, height), width) };
}
