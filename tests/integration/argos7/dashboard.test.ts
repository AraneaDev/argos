import { stripVTControlCharacters } from 'node:util';
import { render } from '../../../src/terminal/render.js';
import { cells, initialView, screens, tabs, type ViewState } from '../../../src/ui/model.js';
import { reduce } from '../../../src/ui/reduce.js';

function lines(view: ViewState, notice = '') {
  return stripVTControlCharacters(render(view, false, notice)).split('\r\n');
}

test('the connections dashboard distinguishes loading from empty and points to management', () => {
  const view = initialView(67, 13);
  expect(lines(view).join('\n')).toContain('Loading');
  const empty = reduce(view, { type: 'refresh', screen: 'connections', items: [] });
  const display = lines(empty).join('\n');
  expect(display).toContain('No enabled connections');
  expect(display).toContain('m Manage');
  expect(display).toContain('Import INI');
  expect(display).not.toContain('Enter Details');
});

test('each tab explains the applicable launch key without color or placeholder text', () => {
  const original = process.env.NO_COLOR;
  process.env.NO_COLOR = '1';
  try {
    for (const screen of screens) {
      const view = reduce(initialView(), { type: 'open', screen });
      const output = render(view, false, '');
      expect(output).not.toMatch(/\x1b\[\d+m|Not loaded/);
      expect(output).toContain(tabs[screen] + ']');
      expect(output).toContain('m Manage');
      if (['queries', 'pins', 'results', 'editor', 'schema', 'audit', 'activity'].includes(screen))
        expect(output).toContain('Enter Open');
    }
  } finally {
    if (original === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = original;
  }
});

test.each([
  [1, 1],
  [24, 5],
  [40, 10],
  [67, 13],
  [72, 12],
  [118, 32],
])('dashboard fits %ix%i with a full list, controls and notifications', (width, height) => {
  const view = reduce(initialView(width, height), {
    type: 'refresh',
    screen: 'connections',
    items: Array.from({ length: 50 }, (_, i) => ({
      id: String(i),
      name: 'DB' + i + '\x1b[2J資料'.repeat(12),
      revision: i,
    })),
  });
  for (const by of [0, 20, 49]) {
    const moved = reduce(view, { type: 'move', by });
    const frame = lines(moved);
    expect(frame.length).toBeLessThanOrEqual(height);
    for (const row of frame) expect(cells(row)).toBeLessThanOrEqual(width);
    if (height > 3) expect(frame.join('')).toContain('› DB' + by);
  }
  const unsafe = render(view, false, 'bad\x1b[4J');
  expect(unsafe).not.toContain('\x1b[4J');
});

test('wide list keeps the selected record anchored while entering details', () => {
  const view = reduce(initialView(90, 14), {
    type: 'refresh',
    screen: 'connections',
    items: [{ id: 'one', name: 'Orders', revision: 4 }],
  });
  const list = lines(view);
  expect(list.join(' ')).toContain('Enabled connections');
  expect(list.join(' ')).toContain('› Orders');
  const detail = lines(reduce(view, { type: 'enter' }));
  expect(detail.join(' ')).toContain('› Details');
  expect(detail.join(' ')).toContain('Revision 4');
  expect(detail.join(' ')).toContain('Esc Back');
  expect(detail).toHaveLength(14);
  expect(detail.every((row) => cells(row) <= 90)).toBe(true);
});
