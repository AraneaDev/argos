import { paintBody, paintRows, paintScreen } from '../../../src/terminal/paint.js';
import type { ScreenRow } from '../../../src/ui/model.js';

const rows: ScreenRow[] = [
  { key: 'title', segments: [{ text: 'Connections', role: 'heading' }] },
  {
    key: 'body:0',
    segments: [
      { text: '› analytics', role: 'selected', press: { id: 'row:0', label: '› analytics' } },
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
    process.env.COLORTERM = 'truecolor';
    delete process.env.NO_COLOR;
    const [, body] = paintRows(rows);
    expect(body).toContain('\x1b[1;38;2;177;185;249;48;2;48;48;48m› analytics\x1b[0m');
  });

  it('draws plain text under NO_COLOR and keeps the selection marker', () => {
    process.env.NO_COLOR = '1';
    const [title, body] = paintRows(rows);
    expect(title).toBe('Connections');
    expect(body).toBe('› analytics │ sqlite');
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
      { key: 'b', segments: [{ text: '› item  ', role: 'selected' }] },
    ]);
    expect(plain).toBe('text ');
    expect(selected).toBe('› item  ');
  });
});

describe('the open tab and the approvals badge', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });
  it('are coloured text without a fill, which some themes make unreadable', () => {
    process.env.COLORTERM = 'truecolor';
    delete process.env.NO_COLOR;
    const [line] = paintRows([
      {
        key: 'x',
        segments: [
          { text: '1 Queries', role: 'tab' },
          { text: 'Approvals (0)', role: 'badge' },
        ],
      },
    ]);
    expect(line).toContain('1 Queries');
    expect(line).not.toContain('48;2;');
  });
});
