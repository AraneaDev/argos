import { terminalLayout } from './layout.js';
import { reviewLines } from '../ui/menu.js';
import { cells, fit, printable } from '../ui/model.js';
import { heading, keyHint, header, divider } from './theme.js';

interface Prompt {
  label: string;
  value: string;
  suffix: string;
  masked: boolean;
}
interface Review {
  lines: string[];
  page: number;
  last: number;
}

function layout(width: number, height: number) {
  const full = width >= 36 && height >= 10;
  const { inset, width: w } = terminalLayout(width);
  const rule = divider('─'.repeat(w));
  function title(text: string, badge: string) {
    return header(text, w, cells(text + badge) + (w >= 52 ? 10 : 0) + 3 <= w ? badge : '');
  }
  return {
    full,
    w,
    rule,
    title,
    frame: (lines: string[]) => lines.map((line) => inset + line).join('\r\n'),
  };
}

/** Keep the caret visible as the viewport moves. Masked input never enters the layout. */
function inputLines(prompt: Prompt, width: number, height: number) {
  if (prompt.masked) return [prompt.value ? '••••' : '[hidden]'];
  const before = reviewLines([prompt.value + '▏'], width);
  const cursor = before.length - 1;
  const after = reviewLines([before.pop()! + prompt.suffix], width);
  const lines = before.concat(after);
  const start = Math.max(0, Math.min(lines.length - height, cursor - Math.floor(height / 2)));
  return lines.slice(start, start + height);
}

/** Keep input controls adjacent to the field, even on a tall terminal. */
export function renderPrompt(prompt: Prompt, width: number, height: number) {
  if (width < 16 || height < 5) return fit('Enlarge terminal', width);
  const { full, w, rule, title, frame } = layout(width, height);
  const label = printable(prompt.label);
  const hint = prompt.masked ? 'Private input' : 'Edit field';
  const lines = full
    ? [title(hint, prompt.masked ? 'Hidden' : 'Single line'), rule, '', heading(fit(label, w))]
    : [heading(fit(label, w))];
  const footer =
    w >= 36
      ? 'Enter OK · Esc Cancel · Ctrl+U Clear'
      : w >= 21
        ? 'Enter OK · Esc Cancel'
        : 'Enter OK · Esc';
  const showClear = w < 36 && height >= 6;
  const room = height - lines.length - (full ? 3 : 1) - Number(showClear);
  const body = inputLines(prompt, w - 3, room);
  lines.push(...body.map((line, i) => (i === 0 ? keyHint('› ') : '  ') + line));
  if (full) {
    lines.push(rule);
    lines.push(keyHint(fit(footer, w)));
    lines.push(
      fit(prompt.masked ? 'Typed characters stay hidden.' : '← → Move cursor · Home / End', w)
    );
  } else lines.push(keyHint(footer));
  if (showClear) lines.push(keyHint('Ctrl+U Clear'));
  return frame(lines);
}

// Break prose at spaces while preserving every character, including indentation.
// Long paths and identifiers still wrap at display-cell boundaries.
function decisionLines(lines: string[], width: number) {
  return lines.flatMap((line) => {
    const wrapped: string[] = [];
    let current = '';
    let used = 0;
    for (const word of printable(line).match(/[^ ]+ *| +/g) ?? []) {
      const length = cells(word);
      if (used && used + length > width) {
        wrapped.push(current);
        current = '';
        used = 0;
      }
      if (length > width) {
        const parts = reviewLines([word], width);
        current = parts.pop()!;
        used = cells(current);
        for (const part of parts) wrapped.push(part);
      } else {
        current += word;
        used += length;
      }
    }
    wrapped.push(current);
    return wrapped;
  });
}

/** Page boundaries must include every escaped decision line, including long unbroken values. */
export function renderReview(review: Review, width: number, height: number) {
  if (width < 16 || height < 5) {
    review.last = Infinity;
    return fit('Enlarge terminal', width);
  }
  const { full, w, rule, title, frame } = layout(width, height);
  const body = decisionLines(review.lines, w - 1);
  const size = height - (full ? 4 : 2);
  review.last = Math.max(0, Math.ceil(body.length / size) - 1);
  const first = review.page * size;
  const final = review.page === review.last;
  const lines = [
    title(
      'Review ' + (review.page + 1) + '/' + (review.last + 1),
      final ? 'Your decision' : 'Read all pages'
    ),
  ];
  if (full) lines.push(rule);
  lines.push(...body.slice(first, first + size));
  if (full) lines.push(rule);
  const hint = final
    ? w >= 38 && review.page > 0
      ? 'y Confirm · n Cancel · ↑ Previous'
      : w >= 20
        ? 'y Confirm · n Cancel'
        : 'y Confirm · n No'
    : w >= 38
      ? 'Enter Next · ↑ Previous · Esc Cancel'
      : w >= 26
        ? 'j Next · k Prev · n Cancel'
        : '↓ Next ↑ Prev n';
  lines.push(keyHint(hint));
  return frame(lines);
}
