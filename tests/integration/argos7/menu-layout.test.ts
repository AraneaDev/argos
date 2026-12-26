import { stripVTControlCharacters } from 'node:util';
import { renderSetup } from '../../../src/terminal/setup.js';
import { renderPrompt, renderReview } from '../../../src/terminal/dialog.js';
import { render } from '../../../src/terminal/render.js';
import { renderMenu, renderInformation } from '../../../src/terminal/menu.js';
import { cells, initialView } from '../../../src/ui/model.js';
import type { Menu } from '../../../src/ui/menu.js';

const page: Menu = {
  title: 'Import INI · 1/2',
  step: 'import-options',
  hint: 'For relative paths, use the folder where the old client ran.',
  items: [
    { key: '1', label: 'Preview import', verb: 'Preview' },
    { key: '2', label: 'INI file · /tmp/資料/\x1b[2Jclients.ini', field: '' },
    { key: '3', label: 'Working directory · /tmp/' + '資料'.repeat(60), field: '' },
    { key: '4', label: 'Secret provider · vault', verb: 'Switch' },
    { key: '5', label: 'Back to connections', back: true },
  ],
};
test.each([
  [16, 5],
  [24, 6],
  [38, 9],
  [46, 10],
  [67, 13],
  [120, 35],
])('management keeps exactly one focused control visible at %ix%i', (width, height) => {
  for (let at = 0; at < page.items.length; at++) {
    const frame = renderMenu(page, at, width, height, '', true, 1, false);
    expect(frame).not.toContain('\x1b[2J');
    const lines = stripVTControlCharacters(frame).split('\r\n');
    expect(lines.length).toBeLessThanOrEqual(height);
    for (const line of lines) expect(cells(line)).toBeLessThanOrEqual(width);
    const focus = lines.filter((line) => line.trimStart().startsWith('▎ '));
    expect(focus).toHaveLength(1);
    expect(focus[0]).toContain(page.items[at].label.slice(0, 8));
  }
});
test('action hints follow the current control and refresh is absent in a draft', () => {
  for (const [at, verb] of ['Preview', 'Edit', 'Edit', 'Switch', 'Back'].entries()) {
    const frame = renderMenu(page, at, 67, 13, '', true, 0, false);
    expect(stripVTControlCharacters(frame)).toContain('enter: ' + verb.toLowerCase());
    expect(frame).not.toContain('Refresh');
  }
});

test.each([40, 46, 67, 120, 314])(
  'setup, unlock and review share a stable left edge at %i columns',
  (width) => {
    const height = 16;
    const left = width >= 46 ? 2 : 0;
    const frames = [
      renderMenu(page, 0, width, height, '', true, 0, false),
      renderSetup(
        {
          title: 'Manage connections',
          step: 'home',
          items: [{ key: 'a', label: 'New connection', section: 'Connections' }],
        },
        0,
        width,
        height,
        '',
        0,
        'Standard'
      ),
      renderPrompt(
        { label: 'Storage passphrase', value: '', suffix: '', masked: true },
        width,
        height
      ),
      renderReview(
        { lines: ['Unlock storage for this service until it exits.'], page: 0, last: Infinity },
        width,
        height
      ),
      renderInformation('Connection settings', ['Example'], 0, width, height).text,
      render(initialView(width, height)),
    ];
    for (const frame of frames) {
      const clean = stripVTControlCharacters(frame);
      expect(clean.search(/\S/)).toBe(left);
      const rows = clean.split('\r\n');
      expect(Math.max(...rows.map(cells))).toBe(width - left);
      if (width >= 56 && rows.some((line) => line.includes('─'))) {
        expect(rows).toContain(' '.repeat(left) + '─'.repeat(width - 2 * left));
      }
    }
  }
);

test('the pane colours preserve the same controls and focus in every terminal mode', () => {
  const saved = { ...process.env };
  try {
    const draw = () => renderMenu(page, 0, 80, 16, '', true, 0, false);
    delete process.env.NO_COLOR;
    delete process.env.COLORTERM;
    delete process.env.WT_SESSION;
    process.env.TERM = 'xterm-256color';
    const basic = draw();
    expect(basic).toContain('\x1b[1;38;5;231margos');
    expect(basic).toContain('\x1b[38;5;145m');
    for (const mode of ['truecolor', '24bit']) {
      process.env.COLORTERM = mode;
      const rich = draw();
      expect(rich).toContain('\x1b[1;38;2;237;243;246margos');
      expect(rich).toContain('\x1b[38;2;139;150;166m');
      expect(rich).toContain('48;2;22;53;45m▎');
      expect(stripVTControlCharacters(rich)).toBe(stripVTControlCharacters(basic));
    }
    process.env.NO_COLOR = '1';
    expect(draw()).toBe(stripVTControlCharacters(basic));
  } finally {
    for (const key of ['NO_COLOR', 'COLORTERM', 'WT_SESSION', 'TERM']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test('a connection field names its own action and the way back in the footer', () => {
  const connection: Menu = {
    title: 'Edit · sqlite',
    step: 'connection',
    items: [
      { key: 'name', label: 'Name · scratch', field: '' },
      { key: 'save', label: 'Save offline', confirm: true },
      { key: 'back', label: 'Back', back: true },
    ],
  };
  const text = stripVTControlCharacters(renderMenu(connection, 0, 100, 20, '', true, 0, false));
  expect(text).toContain('enter: edit');
  expect(text).toContain('esc: back');
  expect(text).toContain('s: save');
});
