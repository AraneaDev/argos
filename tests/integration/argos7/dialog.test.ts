import { stripVTControlCharacters } from 'node:util';
import { renderPrompt, renderReview } from '../../../src/terminal/dialog.js';
import { cells, printable } from '../../../src/ui/model.js';

function checked(frame: string, width: number, height: number) {
  const clean = stripVTControlCharacters(frame);
  const rows = clean.split('\r\n');
  expect(rows.length).toBeLessThanOrEqual(height);
  for (const row of rows) expect(cells(row)).toBeLessThanOrEqual(width);
  return clean;
}

test.each([
  [16, 5],
  [24, 6],
  [38, 9],
  [46, 10],
  [67, 13],
  [120, 35],
])('prompt and review respect %ix%i cells', (width, height) => {
  const prompt = {
    label: 'Working directory',
    value: '/tmp/資料'.repeat(20) + 'here',
    suffix: 'end\x1b[2J',
    masked: false,
  };
  const shown = checked(renderPrompt(prompt, width, height), width, height);
  expect(shown).toContain('▏');
  expect(shown).toMatch(/enter:? OK/);
  const hidden = checked(renderPrompt({ ...prompt, masked: true }, width, height), width, height);
  expect(hidden).toContain('••••');
  expect(hidden).not.toMatch(/資料|tmp|end/);
  expect(hidden).toEqual(
    stripVTControlCharacters(
      renderPrompt({ ...prompt, masked: true, value: '1', suffix: '' }, width, height)
    )
  );

  const review = {
    lines: Array.from({ length: 42 }, (_, i) => 'data-' + i + '界'),
    page: 0,
    last: Infinity,
  };
  const pages: string[] = [];
  do {
    const shown = checked(renderReview(review, width, height), width, height);
    expect(shown).toContain('Review ' + (review.page + 1) + '/');
    expect(/y:? confirm/.test(shown)).toBe(review.page === review.last);
    pages.push(shown);
  } while (++review.page <= review.last);
  for (const line of review.lines) expect(pages.filter((p) => p.includes(line))).toHaveLength(1);
});

test('review escapes controls and preserves the entire long decision across pages', () => {
  const line = 'db\x1b[2J\u202e · ' + '📂'.repeat(120) + 'end';
  const review = { lines: [line], page: 0, last: Infinity };
  let seen = '';
  do {
    const frame = checked(renderReview(review, 24, 6), 24, 6);
    seen += frame.split('\r\n').slice(1, -1).join('');
  } while (++review.page <= review.last);
  // The edge and the padding of the panel are not part of the text.
  expect(seen.replace(/[▎\s]/g, '')).toBe(printable(line).replace(/\s/g, ''));
});
test('editing preserves inline cursor context and makes clearing discoverable', () => {
  const prompt = { label: 'Working directory', value: '/var/', suffix: 'data', masked: false };
  const shown = checked(renderPrompt(prompt, 67, 13), 67, 13);
  expect(shown).toContain('/var/▏data');
  expect(shown).toContain('ctrl+u: clear');
  expect(shown).toContain('esc: cancel');
});
test('a short review wraps prose between words, with confirmation gated when too small', () => {
  const review = {
    lines: ['All clients share every enabled connection. Imports remain disabled until reviewed.'],
    page: 0,
    last: Infinity,
  };
  expect(renderReview(review, 67, 13)).toContain('disabled until reviewed.');
  expect(review.last).toBe(0);
  expect(renderReview(review, 15, 4)).not.toContain('confirm');
  expect(review.last).toBe(Infinity);
});

test.each([
  [80, 20],
  [140, 40],
  [40, 9],
])(
  'every line of a long review is shown exactly once across its pages at %ix%i',
  (width, height) => {
    const lines = Array.from({ length: 60 }, (_, i) => 'line ' + i);
    const review = { lines, page: 0, last: Infinity };
    const seen: string[] = [];
    do {
      const text = checked(renderReview(review, width, height), width, height);
      seen.push(...(text.match(/line \d+/g) ?? []));
      review.page++;
    } while (review.page <= review.last);
    expect(seen).toEqual(lines);
  }
);

test('a masked prompt never draws the typed value', () => {
  const text = checked(
    renderPrompt({ label: 'Passphrase', value: 'hunter2', suffix: '', masked: true }, 80, 20),
    80,
    20
  );
  expect(text).not.toContain('hunter2');
  expect(text).toContain('••••');
});
