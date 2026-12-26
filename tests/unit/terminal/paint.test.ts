import { paintBody, paintRows, paintScreen } from '../../../src/terminal/paint.js';
import type { ScreenRow } from '../../../src/ui/model.js';

const rows: ScreenRow[] = [
  { key: 'title', segments: [{ text: 'Connections', role: 'heading' }] },
  {
    key: 'body:0',
    segments: [
      {
        text: '▎ analytics',
        role: 'selected',
        fill: 'selected',
        press: { id: 'row:0', label: '▎ analytics' },
      },
      { text: ' │ ', role: 'divider' },
      { text: 'sqlite', role: 'plain' },
    ],
  },
];

describe('paintRows', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('styles a selected segment with the highlight colours', () => {
    process.env.TERM = 'xterm-256color';
    process.env.COLORTERM = 'truecolor';
    delete process.env.NO_COLOR;
    const [, body] = paintRows(rows);
    expect(body).toContain('\x1b[1;38;2;237;243;246;48;2;22;53;45m▎ analytics\x1b[0m');
  });

  it('draws plain text under NO_COLOR and keeps the selection marker', () => {
    process.env.NO_COLOR = '1';
    const [title, body] = paintRows(rows);
    expect(title).toBe('Connections');
    expect(body).toBe('▎ analytics │ sqlite');
  });
});

describe('paintScreen', () => {
  it('clears the screen and insets each line by two spaces from 46 columns', () => {
    process.env.NO_COLOR = '1';
    const screen = paintScreen(rows, 80);
    expect(screen.startsWith('\x1b[H\x1b[2J')).toBe(true);
    for (const line of screen.slice('\x1b[H\x1b[2J'.length).split('\r\n'))
      expect(line.startsWith('  ')).toBe(true);
  });

  it('uses no inset below 46 columns', () => {
    process.env.NO_COLOR = '1';
    const screen = paintScreen(rows, 40);
    expect(screen.slice('\x1b[H\x1b[2J'.length).startsWith('Connections')).toBe(true);
  });
});

describe('paintBody', () => {
  it('insets the rows without clearing the screen', () => {
    process.env.NO_COLOR = '1';
    const body = paintBody(rows, 80);
    expect(body).not.toContain('\x1b[2J');
    expect(body.split('\r\n')[0]).toBe('  Connections');
  });
});

describe('trailing padding', () => {
  it('trims plain padding at the end of a row but keeps a selected bar', () => {
    process.env.NO_COLOR = '1';
    const [plain, selected] = paintRows([
      {
        key: 'a',
        segments: [
          { text: 'text ', role: 'plain' },
          { text: '   ', role: 'plain' },
        ],
      },
      { key: 'b', segments: [{ text: '▎ item  ', role: 'selected', fill: 'selected' }] },
    ]);
    expect(plain).toBe('text ');
    expect(selected).toBe('▎ item  ');
  });
});

describe('the open tab', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });
  const line = () =>
    paintRows([
      {
        key: 'nav',
        segments: [
          { text: ' 1 Queries ', role: 'tab', fill: 'selected' },
          { text: ' 2 Schema ', role: 'plain' },
        ],
      },
    ])[0];
  it('has a ground of its own, in the nearest of 256 colours without truecolor', () => {
    delete process.env.NO_COLOR;
    process.env.TERM = 'xterm-256color';
    process.env.COLORTERM = 'truecolor';
    expect(line()).toContain('48;2;22;53;45m 1 Queries ');
    delete process.env.COLORTERM;
    delete process.env.WT_SESSION;
    // A grey: the palette has no dark green, and the nearest match is a bright teal.
    expect(line()).toMatch(/48;5;23[2-7]m 1 Queries /);
  });
  it('gets the full colours in Windows Terminal, which does not set COLORTERM', () => {
    delete process.env.NO_COLOR;
    delete process.env.COLORTERM;
    process.env.TERM = 'xterm-256color';
    process.env.WT_SESSION = 'a';
    expect(line()).toContain('48;2;22;53;45m 1 Queries ');
  });
  it('gets brackets of the same width under NO_COLOR', () => {
    process.env.NO_COLOR = '1';
    expect(line()).toBe('[1 Queries] 2 Schema ');
  });
});
