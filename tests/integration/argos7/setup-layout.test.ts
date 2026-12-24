import { stripVTControlCharacters } from 'node:util';
import { renderSetup, moveSetup } from '../../../src/terminal/setup.js';
import { renderInformation } from '../../../src/terminal/menu.js';
import { setupSections, type Menu } from '../../../src/ui/menu.js';
import { cells } from '../../../src/ui/model.js';

const page: Menu = {
  step: 'home',
  title: 'Manage connections',
  items: [
    ...setupSections.map((section) => ({ key: section, label: 'Open ' + section, section })),
    ...Array.from({ length: 20 }, (_, i) => ({
      key: String(i),
      label: 'Database ' + i,
      section: 'Connections' as const,
      database: {
        name: 'DB' + i + '\x1b[2J資料'.repeat(10),
        status: 'sqlite · Disabled · Ungrouped',
      },
      description: 'Untested',
    })),
  ],
};

const noColor = process.env.NO_COLOR;
afterEach(() => {
  if (noColor === undefined) delete process.env.NO_COLOR;
  else process.env.NO_COLOR = noColor;
});

test.each([
  [16, 5],
  [24, 6],
  [38, 9],
  [56, 11],
  [67, 13],
  [84, 24],
  [160, 42],
])('setup keeps selection and keyboard hints on screen at %ix%i', (width, height) => {
  for (const at of [0, 2, 5, 14, 25]) {
    // Without colours the selected row alone keeps the thick edge.
    process.env.NO_COLOR = '1';
    const raw = renderSetup(page, at, width, height, 'Saved offline', 2, 'Protected');
    expect(raw).not.toContain('\x1b[2J');
    const frame = stripVTControlCharacters(raw);
    const lines = frame.split('\r\n');
    expect(lines.length).toBeLessThanOrEqual(height);
    expect(lines.filter((l) => l.includes('▎ '))).toHaveLength(1);
    for (const line of lines) expect(cells(line)).toBeLessThanOrEqual(width);
    expect(frame.replace('▎  ', '▎ ')).toContain(at >= 6 ? '▎ DB' + (at - 6) : '▎ Open');
    // The sections share one tab row: all of them from 120 columns, the current one always.
    if (width >= 120) for (const section of setupSections) expect(frame).toContain(section);
  }
});
test('setup navigates between sections and stays on actual action keys within the current section', () => {
  expect(moveSetup(page, 0, 'down')).toBe(6);
  expect(moveSetup(page, 6, 'up')).toBe(0);
  expect(moveSetup(page, 0, 'end')).toBe(25);
  expect(moveSetup(page, 25, 'right')).toBe(1);
  expect(moveSetup(page, 1, 'down')).toBe(1);
  expect(moveSetup(page, 1, '4')).toBe(3);
  expect(moveSetup(page, 5, 'tab')).toBe(0);
  expect(moveSetup(page, 0, 'left')).toBe(5);
  expect(moveSetup(page, 0, 'enter')).toBeUndefined();
});
test('read-only connection information scrolls through all lines and escapes terminal codes', () => {
  const lines = ['First', 'Second', 'Third', 'Fourth', 'Last\x1b[2J'];
  const first = renderInformation('Permissions', lines, -1, 40, 5);
  expect(first.text).toContain('First');
  expect(first.text).not.toContain('Last');
  const last = renderInformation('Permissions', lines, Infinity, 40, 5);
  expect(last.start).toBe(2);
  expect(stripVTControlCharacters(last.text)).toContain('Last\\u001b[2J');
  expect(stripVTControlCharacters(last.text)).toContain('esc: back');
});

test('a wide setup screen lists the sections in its tab row and the position in its header', () => {
  const lines = stripVTControlCharacters(renderSetup(page, 8, 120, 30, '', 0, 'Standard')).split(
    '\r\n'
  );
  const tabs = lines.find((l) => setupSections.every((section) => l.includes(section)));
  expect(tabs).toBeDefined();
  expect(lines.join('\n')).toContain('4 of 21');
});

test('a narrow setup screen puts the sections in one row', () => {
  const lines = stripVTControlCharacters(renderSetup(page, 8, 50, 24, '', 0, 'Standard')).split(
    '\r\n'
  );
  expect(lines.some((l) => l.includes(' 1 Connections '))).toBe(true);
  expect(lines.some((l) => l.includes('│'))).toBe(false);
});

test.each([
  [70, 24],
  [50, 24],
])('a narrow setup screen still describes the selected entry at %ix%i', (width, height) => {
  const empty: Menu = {
    ...page,
    items: setupSections.map((section) => ({ key: section, label: 'Open ' + section, section })),
  };
  const first = stripVTControlCharacters(renderSetup(empty, 0, width, height, '', 0, 'Protected'));
  expect(first.replace(/\s+/g, ' ')).toContain('No databases yet.');
  const listed = stripVTControlCharacters(renderSetup(page, 6, width, height, '', 0, 'Protected'));
  expect(listed).toContain('Untested');
});
