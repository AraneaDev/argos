import { terminalLayout } from './layout.js';
import { frameRoom, frameText, layoutFrame, type Frame } from '../ui/frame.js';
import { reviewLines } from '../ui/menu.js';
import { cells, fit, printable } from '../ui/model.js';
import { paintBody } from './paint.js';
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
  const { width: w } = terminalLayout(width);
  const frame: Frame = {
    title: prompt.masked ? 'Private input' : 'Edit field',
    status: prompt.masked ? 'Hidden' : 'Single line',
    nav: [],
    list: [],
    scroll: 0,
    details: [],
    detailScroll: 0,
    focus: 'detail',
    // The hint shows only when the field keeps its room.
    ...(height >= 10
      ? {
          notice: {
            text: prompt.masked ? 'Typed characters stay hidden.' : '← → Move cursor · Home / End',
            warning: false,
          },
        }
      : {}),
    bindings: [
      { action: 'enter', label: 'OK' },
      { action: 'escape', label: 'Cancel' },
      { action: 'ctrl+u', label: 'Clear' },
    ],
  };
  const room = frameRoom(frame, w, height);
  const text = frameText(w, height);
  // With room to spare the field stands apart from its name.
  const air = room >= 5 ? 1 : 0;
  const input = inputLines(prompt, text - 3, Math.max(1, room - 1 - air));
  frame.details = [
    { value: fit(printable(prompt.label), text) },
    ...(air ? [{ value: ' ' }] : []),
    ...input.map((line, i) => ({
      value: (i === 0 ? '› ' : '  ') + line,
      parts: [
        { text: i === 0 ? '› ' : '  ', role: 'accent' as const },
        { text: line, role: 'plain' as const },
      ],
    })),
  ];
  return paintBody(layoutFrame(frame, w, height), width);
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
  const { width: w } = terminalLayout(width);
  const body = decisionLines(review.lines, frameText(w, height));
  const base = (final: boolean): Frame => ({
    title: 'Review ' + (review.page + 1) + '/' + (review.last + 1),
    status: final ? 'Your decision' : 'Read all pages',
    statusState: final ? 'look' : 'neutral',
    nav: [],
    list: [],
    scroll: 0,
    details: [],
    detailScroll: 0,
    focus: 'detail',
    bindings: final
      ? [
          { action: 'y', label: 'Confirm' },
          { action: 'n', label: 'Cancel' },
          ...(review.page > 0 ? [{ action: 'up', label: 'Previous' }] : []),
        ]
      : [
          { action: 'enter', label: 'Next' },
          { action: 'up', label: 'Previous' },
          { action: 'escape', label: 'Cancel' },
        ],
  });
  // Both footers must leave the same room, so a page never depends on which one shows.
  const size = Math.max(
    1,
    Math.min(frameRoom(base(true), w, height), frameRoom(base(false), w, height))
  );
  review.last = Math.max(0, Math.ceil(body.length / size) - 1);
  const first = review.page * size;
  const frame = base(review.page === review.last);
  frame.details = body.slice(first, first + size).map((value) => ({ value, role: 'plain' }));
  return paintBody(layoutFrame(frame, w, height), width);
}
