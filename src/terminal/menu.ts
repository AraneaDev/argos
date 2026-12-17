import { terminalLayout } from './layout.js';
import { layoutFrame } from '../ui/frame.js';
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
  return paintBody(layoutFrame(frame, w, height, 'terminal'), width);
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
  const body = reviewLines(lines, w - 1);
  const size = Math.max(1, height - 2 - (height >= 9 ? 2 : 0));
  const start = Math.min(Math.max(0, body.length - size), Math.max(0, offset));
  const position =
    w >= 32 ? start + 1 + '–' + Math.min(start + size, body.length) + ' of ' + body.length : '';
  const rows = layoutFrame(
    {
      title,
      ...(position ? { status: position } : {}),
      nav: [],
      list: [],
      scroll: 0,
      details: body.map((value) => ({ value })),
      detailScroll: start,
      focus: 'detail',
      bindings: [
        { action: 'up', label: '' },
        { action: 'down', label: 'Scroll' },
        { action: 'escape', label: 'Back' },
      ],
    },
    w,
    height,
    'terminal'
  );
  return { start, text: paintBody(rows, width) };
}
