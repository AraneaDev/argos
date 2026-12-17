import { terminalLayout } from './layout.js';
import { setupSections, type Menu, type SetupSection } from '../ui/menu.js';
import { cells, fit, printable } from '../ui/model.js';
import { pad, wrap } from './menu.js';
import {
  heading,
  header,
  keyHint,
  secondary,
  highlight,
  divider,
  muted,
  warning,
} from './theme.js';

const help: Record<SetupSection, string> = {
  Connections: 'Add a database or select one to edit, test or enable it.',
  Groups: 'Organize related connections.',
  Security: 'Protect local settings and database access.',
  Redaction: 'Mask private columns before results reach a client.',
  Files: 'Choose an absolute path. Existing files are never overwritten.',
  Activity: 'Inspect past requests and choose what Argos records.',
};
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
  const item = menu.items[at];
  const section = item.section!;
  const rows = rowsFor(menu, section);
  const index = rows.indexOf(at);
  const selected = setupSections.indexOf(section);
  const split = width >= 56 && height >= 11;
  const { inset, width: w } = terminalLayout(width);
  const nav = split ? (w >= 80 ? 21 : 17) : 0;
  const content = w - nav - (split ? 3 : 0);
  const count = menu.items.filter((row) => row.database).length;
  const status = notice || menu.hint;
  const slot = selected + 1 + '/' + setupSections.length;
  const lines: string[] = [];
  if (split) {
    const summary = count + ' saved   ·   ' + mode;
    lines.push(header(menu.title, w, summary), divider('─'.repeat(w)));
  } else {
    lines.push(heading(fit(slot + ' ' + section, w)));
  }
  if (status) lines.push(warning(fit(printable(status), w)));
  const shortcuts =
    w >= 60
      ? '1–6 Sections   ↑↓ Select   Enter Open   x Lock   q Close'
      : w >= 40
        ? '←→ Section   ↑↓ Move   Enter Open   q Quit'
        : w >= 27
          ? '←→ Section  ↑↓ Move  Enter'
          : '←→  ↑↓  Enter  q';
  const foot = [keyHint(fit(shortcuts, w))];
  if (split) foot.unshift(divider('─'.repeat(w)));
  if (height >= 12 && w >= 46)
    foot.push(
      keyHint(
        fit(
          'i Import   p Redaction   a Approvals' +
            (pending ? ' (' + pending + ')' : '') +
            '   r Refresh',
          w
        )
      )
    );
  const room = height - lines.length - foot.length;
  const body: string[] = [];
  if (split) {
    const position = index + 1 + ' of ' + rows.length;
    body.push(header(section, content, position, false));
    if (room >= 9) body.push('');
  }
  const selectedHelp = item.database
    ? item.database.name + ' · ' + item.database.status + ' · ' + item.description
    : section === 'Connections' && !count && index === 0
      ? 'No databases yet. Press Enter to add one or i to import an INI file.'
      : (item.description ?? help[section]);
  const detail = wrap(selectedHelp, content, room >= 10 ? 3 : 2);
  const showDescription = room - body.length >= 5;
  const capacity = Math.max(1, room - body.length - (showDescription ? 1 + detail.length : 0));
  const start = Math.max(0, Math.min(rows.length - capacity, index - Math.floor(capacity / 2)));
  for (const i of rows.slice(start, start + capacity)) {
    const row = menu.items[i];
    const label = printable(row.database?.name ?? row.label);
    const info = row.database?.status.split(' · ').slice(0, 2).join(' · ');
    const tag = info && content >= 32 ? '  ' + printable(info) + ' ' : '';
    const text = pad(
      fit((i === at ? '› ' : '  ') + label, content - cells(tag)),
      content - cells(tag)
    );
    body.push(i === at ? highlight(text + tag) : text + secondary(tag));
  }
  if (showDescription) body.push('', ...detail.map(muted));
  const offset = room >= 9 ? 1 : 0;
  for (let i = 0; i < room; i++) {
    let left = '';
    if (split) {
      const n = i - offset;
      const name = setupSections[n];
      const label = name
        ? (n === selected ? '▸ ' : '  ') + (n + 1) + ' ' + name
        : i === 0
          ? '  SETUP'
          : '';
      const text = pad(label, nav);
      left = (n === selected ? heading(text) : n < 0 ? secondary(text) : text) + divider(' │ ');
    }
    lines.push(left + (body[i] ?? ''));
  }
  return [...lines, ...foot].map((line) => inset + line).join('\r\n');
}
