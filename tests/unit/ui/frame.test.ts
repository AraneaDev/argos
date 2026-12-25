import {
  frameColumns,
  frameRoom,
  keyName,
  layoutFrame,
  popupRows,
  type Frame,
} from '../../../src/ui/frame.js';
import { cells, type ScreenRow } from '../../../src/ui/model.js';

const work = ['Queries', 'Schema', 'Editor', 'Connections', 'Pins', 'Results'];
const manage = ['Settings', 'Security', 'Credentials', 'Audit', 'Activity', 'Approvals'];
const nav = [...work, ...manage].map((label, i) => ({
  id: 'tab:' + label.toLowerCase(),
  label: (i < 9 ? i + 1 + ' ' : '') + label,
  current: label === 'Connections',
}));

function frame(overrides: Partial<Frame> = {}): Frame {
  return {
    title: 'Connections',
    nav,
    listTitle: 'Enabled connections',
    position: '1 of 3',
    list: [
      { id: 'row:0', label: 'analytics', tag: 'sqlite', selected: true },
      { id: 'row:1', label: 'catalog', tag: 'sqlite', selected: false },
      { id: 'row:2', label: 'inventory', tag: 'sqlite', selected: false },
    ],
    scroll: 0,
    details: [{ value: 'analytics' }, { label: 'Revision', value: '1' }],
    detailScroll: 0,
    focus: 'list',
    bindings: [
      { action: 'up', label: 'Move' },
      { action: 'enter', label: 'Open' },
      { action: 'm', label: 'Manage' },
      { action: 'a', label: 'Approvals' },
    ],
    ...overrides,
  };
}

const text = (row: ScreenRow) => row.segments.map((s) => s.text).join('');
const width = (row: ScreenRow) => cells(text(row));
const all = (rows: ScreenRow[]) => rows.flatMap((r) => r.segments);

describe('frameColumns', () => {
  it('gives the list 40 percent, between 28 and 64 cells, and the details the rest', () => {
    expect(frameColumns(120, true)).toEqual({ list: 48, details: 70 });
    expect(frameColumns(72, true)).toEqual({ list: 28, details: 42 });
    expect(frameColumns(240, true)).toEqual({ list: 64, details: 174 });
  });
  it('shows only the list below 72 columns or without details', () => {
    expect(frameColumns(71, true)).toEqual({ list: 71, details: 0 });
    expect(frameColumns(120, false)).toEqual({ list: 120, details: 0 });
  });
});

describe('layoutFrame', () => {
  it('fills every row of a wide frame to the exact width with the footer last', () => {
    const rows = layoutFrame(frame(), 140, 24);
    expect(rows).toHaveLength(24);
    for (const row of rows) expect(width(row)).toBe(140);
    expect(rows[rows.length - 1].key).toBe('keys');
  });
  it('marks the selected entry with an edge and the current tab with its role', () => {
    const rows = layoutFrame(frame(), 140, 24);
    const selected = all(rows).find((s) => s.press?.id === 'row:0');
    expect(selected?.role).toBe('selected');
    const row = rows.find((r) => r.segments.includes(selected!))!;
    expect(text(row).startsWith('▎')).toBe(true);
    expect(selected?.fill).toBe('selected');
    const nav = rows.find((r) => r.key === 'nav')!;
    expect(nav.segments.find((s) => s.press?.id === 'tab:connections')?.role).toBe('tab');
  });
  it('adds the details column exactly at 72 columns without widening a row', () => {
    for (const w of [71, 72, 109, 110]) {
      const rows = layoutFrame(frame(), w, 24);
      for (const row of rows) expect(width(row)).toBe(w);
      const details = rows.some((r) => text(r).includes('Revision'));
      expect(details).toBe(w >= 72);
    }
  });
  it('always puts the views in the tab row, never in a sidebar', () => {
    for (const w of [60, 140]) {
      const rows = layoutFrame(frame(), w, 24);
      expect(all(rows).some((s) => s.text.trim() === 'WORK')).toBe(false);
      const row = rows.find((r) => r.key === 'nav');
      expect(row?.segments.some((s) => s.press?.id === 'tab:connections')).toBe(true);
    }
  });
  it('keeps every row exact at every size, tiles and grid included', () => {
    const rich = frame({
      about: '2 connections',
      status: 'unlocked',
      tiles: [
        { value: '12', label: 'queries' },
        { value: '1', label: 'failed', tone: 'bad' },
        { value: '4', label: 'connections' },
      ],
      details: [
        { value: 'SELECT 1' },
        { value: 'Result', section: { right: '1–2 of 2' } },
        {
          value: '',
          grid: {
            columns: Array.from({ length: 30 }, (_, i) => 'column_' + i),
            rows: [Array.from({ length: 30 }, () => 'x'.repeat(10000))],
          },
        },
      ],
    });
    for (const w of [16, 40, 60, 80, 120, 200])
      for (const h of [5, 10, 20, 50]) {
        const rows = layoutFrame(rich, w, h);
        expect(rows.length).toBeLessThanOrEqual(h);
        for (const row of rows) expect(width(row)).toBe(w);
      }
  });
  it('names the result rows on screen, not the rows it holds', () => {
    const result = (detailScroll = 0) =>
      frame({
        list: [],
        detailScroll,
        focus: 'detail',
        details: [
          { value: 'SELECT n FROM t' },
          { value: 'Result', section: { total: '250' } },
          {
            value: '',
            grid: { columns: ['n'], rows: Array.from({ length: 20 }, (_, i) => ['row' + (i + 1)]) },
          },
        ],
      });
    for (const [height, scroll] of [
      [14, 0],
      [20, 0],
      [20, 8],
      [20, 99],
      [60, 0],
    ]) {
      const drawn = layoutFrame(result(scroll), 60, height).map(text);
      const shown = drawn.flatMap((line) => /row(\d+)/.exec(line)?.[1] ?? []);
      const title = drawn.find((line) => line.includes('◇ Result'));
      if (title && shown.length) expect(title).toContain(shown[0] + '–' + shown.at(-1) + ' of 250');
    }
    const top = layoutFrame(result(), 60, 20).map(text).join('\n');
    expect(top).toMatch(/RESULT {2}1–\d+ of 250/);
    expect(top).not.toContain('row20');
  });
  it('shows the tiles from 18 rows and the status pinned to the right edge', () => {
    const tiled = frame({ status: 'unlocked', tiles: [{ value: '12', label: 'queries' }] });
    expect(layoutFrame(tiled, 100, 17).some((r) => r.key.startsWith('tiles'))).toBe(false);
    const rows = layoutFrame(tiled, 100, 18);
    expect(rows.some((r) => text(r).includes('12'))).toBe(true);
    expect(text(rows[0]).endsWith('  ● unlocked')).toBe(true);
  });
  it('sanitises and clips user text in narrow columns', () => {
    const odd = '名前\u202e\x1b[31m' + 'x'.repeat(200);
    const rows = layoutFrame(
      frame({
        list: [{ id: 'row:0', label: odd, tag: odd, selected: true }],
        details: [{ value: odd }],
      }),
      110,
      24
    );
    for (const row of rows) {
      expect(width(row)).toBe(110);
      expect(text(row)).not.toMatch(/[\x1b\u202e]/);
    }
  });
  it('names keys the same on both surfaces and makes each key pressable', () => {
    const footer = (surface: 'terminal' | 'pane') =>
      layoutFrame(frame(), 140, 24).find((r) => r.key === 'keys')!;
    expect(text(footer('terminal'))).toContain('↑: move');
    expect(text(footer('terminal'))).toContain('enter: open');
    expect(text(footer('pane'))).toContain('↑: move');
    expect(text(footer('pane'))).toContain('enter: open');
    const key = footer('pane').segments.find((s) => s.press?.id === 'key:enter');
    expect(key?.role).toBe('accent');
    const terminalKey = footer('terminal').segments.find((s) => s.press?.id === 'key:enter');
    expect(terminalKey?.text).toBe('enter: ');
    // What the key does is quiet, and pressable too.
    const label = footer('terminal').segments.find((s) => s.text === 'open');
    expect(label).toMatchObject({ role: 'muted', press: { id: 'key:enter' } });
  });
  it('drops bindings from the end to fit a narrow footer', () => {
    const rows = layoutFrame(frame(), 40, 24);
    const footer = rows.find((r) => r.key === 'keys')!;
    expect(width(footer)).toBe(40);
    expect(text(footer)).toContain('↑: move');
    expect(text(footer)).not.toContain('approvals');
  });
  it('shows keys without labels below 32 columns so every key stays reachable', () => {
    // The arrow and Enter names need one column more than the old k and d: 19 fits every key.
    const rows = layoutFrame(frame(), 19, 24);
    const footer = rows.find((r) => r.key === 'keys')!;
    expect(width(footer)).toBe(19);
    const keys = footer.segments.flatMap((s) => (s.press ? [s.press.id] : []));
    expect([...new Set(keys)]).toEqual(['key:up', 'key:enter', 'key:m', 'key:a']);
    expect(text(footer).trim()).toMatch(/^↑ move +enter {2}m {2}a$/);
  });
  it('joins a binding without a label to the next one', () => {
    const rows = layoutFrame(
      frame({
        bindings: [
          { action: 'left', label: '' },
          { action: 'right', label: 'Tabs' },
        ],
      }),
      80,
      24
    );
    const footer = rows.find((r) => r.key === 'keys')!;
    expect(text(footer).trim()).toBe('←→: tabs');
    expect(footer.segments.filter((s) => s.press).map((s) => s.press!.id)).toEqual([
      'key:left',
      'key:right',
      'key:right',
    ]);
  });
  it('draws the current tab as a chip', () => {
    const rows = layoutFrame(frame(), 80, 24);
    const nav = rows.find((r) => r.key === 'nav')!;
    expect(nav.segments.find((s) => s.role === 'tab')).toMatchObject({
      text: ' 4 Connections ',
      fill: 'selected',
    });
  });
  it('heads the details column with its title', () => {
    const rows = layoutFrame(frame({ detailsTitle: 'Details' }), 90, 24);
    const heading = all(rows).find((s) => s.text.trim() === 'DETAILS');
    expect(heading?.role).toBe('heading');
  });
  it('keeps the selected entry visible whatever the scroll says', () => {
    const list = Array.from({ length: 50 }, (_, i) => ({
      id: 'row:' + i,
      label: 'item' + i,
      selected: i === 49,
    }));
    const rows = layoutFrame(frame({ list, scroll: 0 }), 60, 10);
    expect(rows.some((r) => text(r).includes('▎ item49'))).toBe(true);
  });
  it('shows details in place of the list when a narrow frame focuses them', () => {
    const rows = layoutFrame(frame({ focus: 'detail' }), 60, 24);
    expect(rows.some((r) => text(r).includes('Revision'))).toBe(true);
    expect(rows.some((r) => text(r).includes('catalog'))).toBe(false);
  });
});

describe('frame options for management', () => {
  const setup = (overrides: Partial<Frame> = {}) =>
    frame({
      nav: ['Connections', 'Groups', 'Security', 'Redaction', 'Files', 'Activity'].map(
        (name, i) => ({
          id: 'section:' + name,
          label: i + 1 + ' ' + name,
          current: i === 0,
        })
      ),
      ...overrides,
    });
  it('shows every section in the tab row when it fits, and the current one when it does not', () => {
    const joined = layoutFrame(setup(), 110, 11).map(text).join('\n');
    for (const name of ['Connections', 'Groups', 'Security', 'Redaction', 'Files', 'Activity'])
      expect(joined).toContain(name);
    const narrow = layoutFrame(setup(), 40, 11);
    for (const row of narrow) expect(width(row)).toBe(40);
    expect(text(narrow.find((r) => r.key === 'nav')!)).toContain('Connections');
  });
  it('wraps a long notice onto two rows when there is room', () => {
    const notice = {
      text: 'For relative paths, use the folder where the old client ran.',
      warning: false,
    };
    const rows = layoutFrame(frame({ notice }), 40, 22);
    const lines = rows
      .filter((r) => r.key.startsWith('notice'))
      .map(text)
      .filter((t) => t.trim());
    expect(lines).toHaveLength(2);
    expect(lines.join(' ').replace(/\s+/g, ' ').trim()).toBe(notice.text);
  });
  it('wraps unlabelled detail lines instead of clipping them', () => {
    const value =
      'Choose a database type and save offline. You can test it before enabling access.';
    const rows = layoutFrame(frame({ details: [{ value: 'Help' }, { value }] }), 110, 24);
    const joined = rows.map(text).join(' ').replace(/\s+/g, ' ');
    expect(joined).toContain('before enabling access.');
  });
});

describe('small frames', () => {
  it('keeps the selection visible above a notice', () => {
    const list = Array.from({ length: 5 }, (_, i) => ({
      id: 'row:' + i,
      label: 'item' + i,
      selected: i === 3,
    }));
    const rows = layoutFrame(
      frame({ nav: [], list, notice: { text: 'Saved offline', warning: true } }),
      24,
      6
    );
    expect(rows.some((r) => text(r).includes('▎ item3'))).toBe(true);
  });
  it('hides tags below 32 columns so the label keeps its room', () => {
    const rows = layoutFrame(
      frame({
        nav: [],
        list: [{ id: 'row:0', label: 'Preview import', tag: 'Next →', selected: true }],
      }),
      16,
      5
    );
    expect(rows.map(text).join('')).toContain('▎ Preview im');
    expect(rows.map(text).join('')).not.toContain('Next');
  });
});

describe('tight frames', () => {
  const sections = ['Connections', 'Groups', 'Security', 'Redaction', 'Files', 'Activity'];
  const setup = frame({
    nav: sections.map((name, i) => ({
      id: 'section:' + name,
      label: i + 1 + ' ' + name,
      current: i === 0,
    })),
    notice: { text: 'Saved offline', warning: true },
  });
  it('gives the title priority over the status', () => {
    const rows = layoutFrame(
      frame({ title: 'Management locked', status: '1 of 2', nav: [] }),
      23,
      9
    );
    expect(text(rows[0])).toContain('Management locked');
    expect(text(rows[0])).not.toContain('1 of 2');
  });
  it('moves bindings that do not fit onto a second footer row when the frame is tall enough', () => {
    const bindings = ['Move', 'Edit', 'Back', 'Close', 'Lock', 'Save', 'Approvals (1)'].map(
      (label, i) => ({
        action: 'abcdefg'[i],
        label,
      })
    );
    const rows = layoutFrame(frame({ bindings }), 60, 20);
    const footer = rows.slice(-2).map(text).join(' ');
    expect(footer).toContain('g: approvals (1)');
    expect(rows).toHaveLength(20);
    for (const row of rows) expect(width(row)).toBe(60);
  });
});

describe('frameRoom', () => {
  it('counts the body rows layoutFrame will draw', () => {
    for (const [w, h] of [
      [40, 9],
      [80, 20],
      [30, 5],
      [140, 40],
    ]) {
      const f = frame({
        nav: [],
        list: [],
        details: Array.from({ length: 200 }, (_, i) => ({ value: 'line ' + i })),
        notice: { text: 'Read all pages', warning: false },
      });
      const rows = layoutFrame(f, w, h);
      expect(frameRoom(f, w, h)).toBe(rows.filter((r) => r.key.startsWith('body:')).length);
    }
  });
});

describe('detail roles', () => {
  it('lets a detail line keep its own role instead of the heading', () => {
    const rows = layoutFrame(
      frame({ nav: [], list: [], details: [{ value: 'decision', role: 'plain' }] }),
      40,
      9
    );
    const seg = rows.flatMap((r) => r.segments).find((s) => s.text.startsWith('decision'));
    expect(seg?.role).toBe('plain');
  });
});

describe('padding', () => {
  it('pads an unlabelled detail line with a separate all-space segment', () => {
    const rows = layoutFrame(
      frame({ nav: [], list: [], details: [{ value: 'end ', role: 'plain' }] }),
      40,
      9
    );
    const row = rows.find((r) => r.segments.some((s) => s.text === 'end '))!;
    expect(row.segments[row.segments.length - 1].text).toMatch(/^ +$/);
  });
});

describe('empty lists', () => {
  it('shows the empty text when there is neither a list nor details', () => {
    const rows = layoutFrame(
      frame({ nav: [], list: [], details: [], empty: 'No entries' }),
      80,
      12
    );
    expect(rows.map(text).join('\n')).toContain('No entries');
  });
});

describe('details below the list', () => {
  const below = frame({
    nav: [],
    list: [{ id: 'a', label: 'prod-db', selected: true }],
    details: [{ value: 'prod-db' }, { value: 'Enabled · mysql · host db.example.com' }],
    focus: 'list',
    detailsBelow: true,
  });
  it('draws the details under the list when there is no details column', () => {
    const rows = layoutFrame(below, 60, 16);
    expect(rows.map(text).join('\n')).toContain('host db.example.com');
    for (const row of rows) expect(width(row)).toBe(60);
  });
  it('keeps them in the column when there is one', () => {
    const rows = layoutFrame(below, 100, 16);
    expect(rows.filter((r) => text(r).includes('host db.example.com'))).toHaveLength(1);
    const line = rows.map(text).find((t) => t.includes('host db'))!;
    expect(line.indexOf('Enabled')).toBeGreaterThan(frameColumns(100, true).list);
  });
  it('gives the list priority when room is short', () => {
    const rows = layoutFrame(below, 60, 5);
    expect(rows.map(text).join('\n')).toContain('prod-db');
  });
});

describe('very narrow windows', () => {
  it('keeps every row exact down to one column', () => {
    const list = frame({ notice: { text: 'Saved offline', warning: true } });
    const bare = frame({ list: [], details: [], empty: 'Nothing here' });
    const arrows = [
      { action: 'up', label: '' },
      { action: 'down', label: 'Move' },
    ];
    for (const f of [list, bare, frame({ focus: 'detail', bindings: arrows })])
      for (let w = 1; w < 30; w++)
        for (const h of [1, 4, 9, 12, 20, 34])
          for (const row of layoutFrame(f, w, h)) expect(width(row)).toBe(w);
  });
});

describe('groups in a list', () => {
  const entry = (label: string, group?: string, selected = false) => ({
    id: label,
    label,
    aligned: true,
    selected,
    ...(group ? { group } : {}),
  });
  const list = [
    entry('Edit', 'Actions', true),
    entry('Test', 'Actions'),
    entry('Recording · SQL only', 'Rules'),
    entry('TLS · On', 'Rules'),
    entry('Back'),
  ];
  const grouped = frame({ nav: [], listTitle: undefined, list, details: [], bindings: [] });
  it('puts each group under its title and lines up what follows the names', () => {
    const drawn = layoutFrame(grouped, 60, 20).map(text);
    expect(drawn.some((row) => row.trim() === 'ACTIONS')).toBe(true);
    expect(drawn.some((row) => row.trim() === 'RULES')).toBe(true);
    const at = (name: string, value: string) =>
      drawn.find((row) => row.includes(name))!.indexOf(value);
    expect(at('Recording', 'SQL only')).toBe(at('TLS', 'On'));
  });
  it('leaves the names as they are when a value would not fit lined up', () => {
    const long = [
      entry('Idle minutes · 5', 'Mode', true),
      entry('Strict · Verify each change', 'Mode'),
    ];
    const drawn = layoutFrame({ ...grouped, list: long }, 34, 20).map(text);
    expect(drawn.join('\n')).toContain('Strict · Verify each change');
  });
  it('keeps the selected entry in view at every height', () => {
    for (let height = 4; height < 20; height++)
      for (let at = 0; at < list.length; at++) {
        const rows = layoutFrame(
          { ...grouped, list: list.map((item, i) => ({ ...item, selected: i === at })) },
          60,
          height
        );
        expect(rows).toHaveLength(height);
        expect(rows.some((r) => text(r).startsWith('▎'))).toBe(true);
      }
  });
});

describe('the popup above the prompt', () => {
  const request = {
    name: 'DELETE on shop',
    summary: 'Asked by Claude',
    more: 2,
    expires: 'expires in 1:59',
  };
  it('says what waits and keeps every key at every width', () => {
    for (const w of [24, 40, 60, 100]) {
      const rows = popupRows(request, w);
      for (const row of rows) expect(width(row)).toBe(w);
      const pressed = all(rows).flatMap((s) => (s.press ? [s.press.hotkey] : []));
      expect(pressed).toEqual(['p', 'v', 'n', 'l']);
    }
    expect(popupRows(request, 100).map(text).join('\n')).toContain('2 more waiting');
  });
});

describe('keyName', () => {
  it('names arrows, Enter and Escape', () => {
    expect(keyName('down')).toBe('↓');
    expect(keyName('escape')).toBe('esc');
    expect(keyName('m')).toBe('m');
  });

  describe('a list that is cut off', () => {
    const entries = (n: number, at: number, group?: (i: number) => string) =>
      Array.from({ length: n }, (_, i) => ({
        id: 'row:' + i,
        label: 'entry ' + i + '.',
        selected: i === at,
        ...(group ? { group: group(i) } : {}),
      }));
    const shown = (at: number, height: number, group?: (i: number) => string) =>
      layoutFrame(
        frame({ nav: [], list: entries(20, at, group), details: [], scroll: at }),
        60,
        height
      ).map(text);
    const count = (rows: string[]) => rows.filter((row) => /entry \d+\./.test(row)).length;
    const hint = (rows: string[], arrow: string) =>
      Number(rows.map((row) => row.match(`^ *(\\d+) more ${arrow} *$`)?.[1]).find(Boolean) ?? 0);

    it('says how many entries are above and below', () => {
      for (const group of [undefined, (i: number) => (i < 7 ? 'First' : 'Second')])
        for (const height of [12, 16, 20])
          for (let at = 0; at < 20; at++) {
            const rows = shown(at, height, group);
            expect(rows.some((row) => row.includes('entry ' + at + '.'))).toBe(true);
            expect(hint(rows, '↑') + count(rows) + hint(rows, '↓')).toBe(20);
          }
      expect(hint(shown(0, 16), '↑')).toBe(0);
      expect(hint(shown(0, 16), '↓')).toBeGreaterThan(0);
      expect(hint(shown(19, 16), '↑')).toBeGreaterThan(0);
      expect(hint(shown(19, 16), '↓')).toBe(0);
    });

    it('says nothing when the whole list is there', () => {
      expect(shown(0, 40).join('\n')).not.toContain(' more ');
    });
  });
});
