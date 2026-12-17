import {
  frameColumns,
  frameRoom,
  keyName,
  layoutFrame,
  type Frame,
} from '../../../src/ui/frame.js';
import { cells, type ScreenRow } from '../../../src/ui/model.js';

const work = ['Queries', 'Schema', 'Editor', 'Connections', 'Pins', 'Results'];
const manage = ['Settings', 'Security', 'Credentials', 'Audit', 'Activity', 'Approvals'];
const nav = [...work, ...manage].map((label, i) => ({
  id: 'tab:' + label.toLowerCase(),
  label: (i < 9 ? i + 1 + ' ' : '') + label,
  current: label === 'Connections',
  group: i < 6 ? 'WORK' : 'MANAGE',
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
  it('shows sidebar, list and details from 110 columns', () => {
    const c = frameColumns(110, 24, true);
    expect(c.sidebar).toBeGreaterThan(0);
    expect(c.list).toBeGreaterThan(0);
    expect(c.details).toBeGreaterThan(0);
  });
  it('folds the sidebar below 110 columns but keeps details from 72', () => {
    expect(frameColumns(109, 24, true).sidebar).toBe(0);
    expect(frameColumns(109, 24, true).details).toBeGreaterThan(0);
    expect(frameColumns(72, 24, true).details).toBeGreaterThan(0);
  });
  it('shows only the list below 72 columns', () => {
    const c = frameColumns(71, 24, true);
    expect(c.sidebar).toBe(0);
    expect(c.details).toBe(0);
  });
  it('folds the sidebar when the body is shorter than 14 rows', () => {
    expect(frameColumns(120, 16, true).sidebar).toBe(0);
    expect(frameColumns(120, 24, true).sidebar).toBeGreaterThan(0);
  });
  it('has no details column without details', () => {
    expect(frameColumns(120, 24, false).details).toBe(0);
  });
});

describe('layoutFrame', () => {
  it('fills every row of a wide frame to the exact width with the footer last', () => {
    const rows = layoutFrame(frame(), 140, 24, 'terminal');
    expect(rows).toHaveLength(24);
    for (const row of rows) expect(width(row)).toBe(140);
    expect(rows[rows.length - 1].key).toBe('keys');
  });
  it('marks the selected entry and shows the sidebar groups', () => {
    const rows = layoutFrame(frame(), 140, 24, 'terminal');
    const selected = all(rows).find((s) => s.press?.id === 'row:0');
    expect(selected?.role).toBe('selected');
    expect(selected?.text.startsWith('› ')).toBe(true);
    const headings = all(rows)
      .filter((s) => s.role === 'secondary')
      .map((s) => s.text.trim());
    expect(headings).toEqual(expect.arrayContaining(['WORK', 'MANAGE']));
  });
  it('switches columns exactly at 110 and 72 columns without widening a row', () => {
    for (const w of [109, 110, 71, 72]) {
      const rows = layoutFrame(frame(), w, 24, 'pane');
      for (const row of rows) expect(width(row)).toBe(w);
      const sidebar = all(rows).some((s) => s.text.trim() === 'WORK');
      expect(sidebar).toBe(w >= 110);
      const details = rows.some((r) => text(r).includes('Revision'));
      expect(details).toBe(w >= 72);
    }
  });
  it('puts the views in one nav row on a narrow frame', () => {
    const rows = layoutFrame(frame(), 60, 24, 'pane');
    expect(all(rows).some((s) => s.text.trim() === 'WORK')).toBe(false);
    const row = rows.find((r) => r.key === 'nav');
    expect(row?.segments.some((s) => s.press?.id === 'tab:connections')).toBe(true);
  });
  it('sanitises and clips user text in narrow columns', () => {
    const odd = '名前\u202e\x1b[31m' + 'x'.repeat(200);
    const rows = layoutFrame(
      frame({
        list: [{ id: 'row:0', label: odd, tag: odd, selected: true }],
        details: [{ value: odd }],
      }),
      110,
      24,
      'terminal'
    );
    for (const row of rows) {
      expect(width(row)).toBe(110);
      expect(text(row)).not.toMatch(/[\x1b\u202e]/);
    }
  });
  it('names keys per surface and makes each key pressable', () => {
    const footer = (surface: 'terminal' | 'pane') =>
      layoutFrame(frame(), 140, 24, surface).find((r) => r.key === 'keys')!;
    expect(text(footer('terminal'))).toContain('↑ Move');
    expect(text(footer('terminal'))).toContain('Enter Open');
    expect(text(footer('pane'))).toContain('k Move');
    expect(text(footer('pane'))).toContain('d Open');
    const key = footer('pane').segments.find((s) => s.press?.id === 'key:enter');
    expect(key?.role).toBe('accent');
    expect(key?.text).toBe('d Open');
    const terminalKey = footer('terminal').segments.find((s) => s.press?.id === 'key:enter');
    expect(terminalKey?.text).toBe('Enter');
  });
  it('drops bindings from the end to fit a narrow footer', () => {
    const rows = layoutFrame(frame(), 40, 24, 'terminal');
    const footer = rows.find((r) => r.key === 'keys')!;
    expect(width(footer)).toBe(40);
    expect(text(footer)).toContain('↑ Move');
    expect(text(footer)).not.toContain('Approvals');
  });
  it('shows keys without labels below 32 columns so every key stays reachable', () => {
    const rows = layoutFrame(frame(), 18, 24, 'pane');
    const footer = rows.find((r) => r.key === 'keys')!;
    expect(width(footer)).toBe(18);
    const keys = footer.segments.flatMap((s) => (s.press ? [s.press.id] : []));
    expect(keys).toEqual(['key:up', 'key:enter', 'key:m', 'key:a']);
    expect(text(footer).trim()).toBe('k Move  d  m  a');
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
      24,
      'terminal'
    );
    const footer = rows.find((r) => r.key === 'keys')!;
    expect(text(footer).trim()).toBe('←→ Tabs');
    expect(footer.segments.filter((s) => s.press).map((s) => s.press!.id)).toEqual([
      'key:left',
      'key:right',
    ]);
  });
  it('brackets the current tab in the terminal nav row', () => {
    const rows = layoutFrame(frame(), 80, 24, 'terminal');
    expect(text(rows.find((r) => r.key === 'nav')!)).toContain('[4 Connections]');
  });
  it('heads the details column with its title', () => {
    const rows = layoutFrame(frame({ detailsTitle: '› Details' }), 90, 24, 'terminal');
    const heading = all(rows).find((s) => s.text.trim() === '› Details');
    expect(heading?.role).toBe('heading');
  });
  it('keeps the selected entry visible whatever the scroll says', () => {
    const list = Array.from({ length: 50 }, (_, i) => ({
      id: 'row:' + i,
      label: 'item' + i,
      selected: i === 49,
    }));
    const rows = layoutFrame(frame({ list, scroll: 0 }), 60, 10, 'pane');
    expect(rows.some((r) => text(r).includes('› item49'))).toBe(true);
  });
  it('shows details in place of the list when a narrow frame focuses them', () => {
    const rows = layoutFrame(frame({ focus: 'detail' }), 60, 24, 'pane');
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
          group: 'SETUP',
        })
      ),
      sidebarFrom: 56,
      ...overrides,
    });
  it('shows a short sidebar from the width the frame asks for, wide enough for its labels', () => {
    const rows = layoutFrame(setup(), 56, 11, 'terminal');
    const joined = rows.map(text).join('\n');
    for (const name of ['Connections', 'Groups', 'Security', 'Redaction', 'Files', 'Activity'])
      expect(joined).toContain(name);
    for (const row of rows) expect(width(row)).toBe(56);
  });
  it('folds the sidebar when its entries do not fit the body', () => {
    expect(layoutFrame(setup(), 56, 7, 'terminal').some((r) => r.key === 'nav')).toBe(true);
  });
  it('wraps a long notice onto two rows when there is room', () => {
    const notice = {
      text: 'For relative paths, use the folder where the old client ran.',
      warning: false,
    };
    const rows = layoutFrame(frame({ notice }), 40, 16, 'terminal');
    const lines = rows.filter((r) => r.key.startsWith('notice')).map(text);
    expect(lines).toHaveLength(2);
    expect(lines.join(' ').replace(/\s+/g, ' ').trim()).toBe(notice.text);
  });
  it('wraps unlabelled detail lines instead of clipping them', () => {
    const value =
      'Choose a database type and save offline. You can test it before enabling access.';
    const rows = layoutFrame(
      frame({ details: [{ value: 'Help' }, { value }] }),
      110,
      24,
      'terminal'
    );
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
      6,
      'terminal'
    );
    expect(rows.some((r) => text(r).includes('› item3'))).toBe(true);
  });
  it('hides tags below 32 columns so the label keeps its room', () => {
    const rows = layoutFrame(
      frame({
        nav: [],
        list: [{ id: 'row:0', label: 'Preview import', tag: 'Next →', selected: true }],
      }),
      16,
      5,
      'terminal'
    );
    expect(rows.map(text).join('')).toContain('› Preview im');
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
      group: 'SETUP',
    })),
    sidebarFrom: 52,
    notice: { text: 'Saved offline', warning: true },
  });
  it('drops a lone sidebar heading before dropping an entry', () => {
    const joined = layoutFrame(setup, 52, 11, 'terminal').map(text).join('\n');
    for (const name of sections) expect(joined).toContain(name);
    expect(joined).not.toContain('SETUP');
  });
  it('gives the title priority over the status', () => {
    const rows = layoutFrame(
      frame({ title: 'Management locked', status: '1 of 2', nav: [] }),
      23,
      9,
      'terminal'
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
    const rows = layoutFrame(frame({ bindings }), 60, 20, 'terminal');
    const footer = rows.slice(-2).map(text).join(' ');
    expect(footer).toContain('g Approvals (1)');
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
        details: [],
        notice: { text: 'Read all pages', warning: false },
      });
      const rows = layoutFrame(f, w, h, 'terminal');
      expect(frameRoom(f, w, h, 'terminal')).toBe(
        rows.filter((r) => r.key.startsWith('body:')).length
      );
    }
  });
});

describe('detail roles', () => {
  it('lets a detail line keep its own role instead of the heading', () => {
    const rows = layoutFrame(
      frame({ nav: [], list: [], details: [{ value: 'decision', role: 'plain' }] }),
      40,
      9,
      'terminal'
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
      9,
      'terminal'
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
      12,
      'terminal'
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
    const rows = layoutFrame(below, 60, 16, 'terminal');
    expect(rows.map(text).join('\n')).toContain('host db.example.com');
    for (const row of rows) expect(width(row)).toBe(60);
  });
  it('keeps them in the column when there is one', () => {
    const rows = layoutFrame(below, 100, 16, 'terminal');
    expect(rows.filter((r) => text(r).includes('host db.example.com'))).toHaveLength(1);
    expect(rows.some((r) => text(r).includes('│') && text(r).includes('host db'))).toBe(true);
  });
  it('gives the list priority when room is short', () => {
    const rows = layoutFrame(below, 60, 5, 'terminal');
    expect(rows.map(text).join('\n')).toContain('prod-db');
  });
});

describe('keyName', () => {
  it('maps reserved keys for the pane and arrows for the terminal', () => {
    expect(keyName('down', 'terminal')).toBe('↓');
    expect(keyName('escape', 'terminal')).toBe('Esc');
    expect(keyName('down', 'pane')).toBe('j');
    expect(keyName('escape', 'pane')).toBe('b');
    expect(keyName('m', 'pane')).toBe('m');
  });
});
