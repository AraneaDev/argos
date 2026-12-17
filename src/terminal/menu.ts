import { terminalLayout } from './layout.js';
import { cells, fit, printable } from '../ui/model.js';
import { reviewLines, type Choice, type Menu } from '../ui/menu.js';

import { header, keyHint, secondary, highlight, divider, muted, warning } from './theme.js';
export const pad = (text: string, width: number) =>
  text + ' '.repeat(Math.max(0, width - cells(text)));

/** Wrap guidance to a fixed number of rows. Decision reviews use lossless pagination. */
export function wrap(text: string, width: number, limit: number) {
  const lines: string[] = [];
  let rest = printable(text);
  while (cells(rest) > width && lines.length + 1 < limit) {
    const clipped = fit(rest, width).slice(0, -1);
    const space = clipped.lastIndexOf(' ');
    const part = space > width / 2 ? clipped.slice(0, space) : clipped;
    lines.push(part);
    rest = rest.slice(part.length).trimStart();
  }
  return [...lines, fit(rest, width)];
}

function verb(item?: Choice) {
  if (item?.back) return 'Back';
  if (item?.confirm) return 'Review';
  if (item?.field !== undefined) return 'Edit';
  return item?.verb ?? 'Open';
}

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
  const { inset, width: w } = terminalLayout(width);
  const full = height >= 10 && w >= 32;
  const wide = w >= 52;
  const home = menu.step === 'home';
  const current = menu.items[at];
  const count = menu.items.length;
  const position = count > 0 && w >= 32 ? at + 1 + ' of ' + count : '';
  const lines = [header(printable(menu.title), w, position)];
  const hint = notice || menu.hint;
  if (full) lines.push(divider('─'.repeat(w)));
  if (hint)
    for (const line of wrap(hint, w, full ? 2 : 1))
      lines.push(notice ? warning(line) : muted(line));
  if (full) lines.push('');
  const keys = [
    '↑↓ Move',
    'Enter ' + verb(current),
    menu.items.some((i) => i.back) ? 'Esc Back' : 'Esc Close',
    'q Close',
  ];
  if (authenticated && !queue) keys.push('x Lock');
  const more: string[] = [];
  if (home) more.push('p Redaction', 'r Refresh');
  if (authenticated && !queue && (home || pending))
    more.push('a Approvals' + (pending ? ' (' + pending + ')' : ''));
  if (menu.items.some((i) => i.label === 'Save offline')) more.unshift('s Save');
  while (keys.length > 3 && cells(keys.join('   ')) > w) keys.pop();
  const footer = [w < 32 ? '↑↓ Enter Esc q' : keys.join('   ')];
  if (full && more.length) {
    while (more.length > 1 && cells(more.join('   ')) > w) more.splice(1, 1);
    footer.push(more.join('   '));
  }
  const size = Math.max(1, height - lines.length - footer.length - (full ? 1 : 0));
  const start = Math.max(0, Math.min(count - size, at - Math.floor(size / 2)));
  for (const [offset, item] of menu.items.slice(start, start + size).entries()) {
    const selected = start + offset === at;
    const label = printable(item.label);
    const action = verb(item);
    const tag =
      action === 'Open' || action === 'Back' ? '' : action === 'Preview' ? 'Next →' : action;
    const end = wide && tag && cells(label) + tag.length + 6 <= w ? '  ' + tag + ' ' : '';
    const text = fit((selected ? '› ' : '  ') + label, w - cells(end));
    const row = pad(text, w - cells(end));
    lines.push(selected ? highlight(row + end) : row + secondary(end));
  }
  if (full) {
    while (lines.length < height - footer.length - 1) lines.push('');
    lines.push(divider('─'.repeat(w)));
  }
  for (const line of footer) lines.push(keyHint(fit(line, w)));
  return lines.map((line) => inset + line).join('\r\n');
}

/** Read-only inspection has a scroll position and a single way back. */
export function renderInformation(
  title: string,
  lines: string[],
  offset: number,
  width: number,
  height: number
) {
  const { inset, width: w } = terminalLayout(width);
  const body = reviewLines(lines, w - 1);
  const size = height - 2;
  const start = Math.min(Math.max(0, body.length - size), Math.max(0, offset));
  const position =
    w >= 32
      ? '  ' + (start + 1) + '–' + Math.min(start + size, body.length) + ' of ' + body.length
      : '';
  const result = [
    header(printable(title), w, position),
    ...body.slice(start, start + size),
    keyHint(fit(w >= 33 ? '↑↓ Scroll   Enter or Esc Back' : '↑↓ Move Esc Back', w)),
  ];
  return { start, text: result.map((line) => inset + line).join('\r\n') };
}
