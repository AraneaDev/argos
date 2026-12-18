import { terminalLayout } from './layout.js';
import { layoutFrame } from '../ui/frame.js';
import { menuFrame, setupSections, type Menu, type SetupSection } from '../ui/menu.js';
import { paintBody } from './paint.js';

const rowsFor = (menu: Menu, section: SetupSection) =>
  menu.items.flatMap((item, i) => (item.section === section ? [i] : []));

/** The cursor always points at the actual service choice, even after changing sections. */
export function moveSetup(menu: Menu, at: number, key: string): number | undefined {
  const section = menu.items[at]?.section;
  if (!section) return undefined;
  const index = setupSections.indexOf(section);
  const delta = ['left', 'shift+tab', 'h'].includes(key)
    ? -1
    : ['right', 'tab', 'l'].includes(key)
      ? 1
      : 0;
  if (delta || /^[1-6]$/.test(key)) {
    const target = delta
      ? (index + delta + setupSections.length) % setupSections.length
      : Number(key) - 1;
    return rowsFor(menu, setupSections[target])[0] ?? at;
  }
  const rows = rowsFor(menu, section);
  const current = rows.indexOf(at);
  const moves: Record<string, number> = {
    j: 1,
    down: 1,
    k: -1,
    up: -1,
    pagedown: 8,
    pageup: -8,
    home: -current,
    end: rows.length,
  };
  if (Object.hasOwn(moves, key))
    return rows[Math.max(0, Math.min(rows.length - 1, current + moves[key]))];
  return undefined;
}

/** Render the active setup section with a sidebar when all six sections fit. */
export function renderSetup(
  menu: Menu,
  at: number,
  width: number,
  height: number,
  notice: string,
  pending: number,
  mode: string
) {
  const { width: w } = terminalLayout(width);
  const frame = menuFrame(menu, at, { notice, authenticated: true, pending, queue: false, mode });
  return paintBody(layoutFrame(frame, w, height, 'terminal'), width);
}
