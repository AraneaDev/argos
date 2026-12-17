import { frameColumns, layoutFrame, type Frame } from '../../../src/ui/frame.js';
import { cells, initialView, screenFrame, type ScreenRow } from '../../../src/ui/model.js';
import { menuFrame, SETUP_GROUP, setupSections, type Menu } from '../../../src/ui/menu.js';
import { renderInformation } from '../../../src/terminal/menu.js';
import { renderSetup } from '../../../src/terminal/setup.js';
import { stripVTControlCharacters } from 'node:util';

const text = (r: ScreenRow) => r.segments.map((s) => s.text).join('');
const width = (r: ScreenRow) => cells(text(r));
const base = (o: Partial<Frame> = {}): Frame => ({
  title: 'Connections',
  nav: [],
  list: [],
  scroll: 0,
  details: [],
  detailScroll: 0,
  focus: 'list',
  bindings: [{ action: 'q', label: 'Close' }],
  ...o,
});

test('a labelled detail line never overflows a narrow column', () => {
  for (const w of [1, 3, 5, 8, 12]) {
    const f = base({
      details: [{ label: 'Connection\u202e', value: 'analytics' }],
      focus: 'detail',
    });
    for (const row of layoutFrame(f, w, 9, 'terminal')) expect(width(row)).toBe(w);
  }
});

test('a notice never pushes out the only list row', () => {
  const f = base({
    list: [{ id: 'a', label: 'Host', selected: true }],
    notice: { text: 'Public fields only', warning: false },
  });
  expect(layoutFrame(f, 40, 3, 'terminal').map(text).join('\n')).toContain('› Host');
});

test('the list heading and position stay when the list overflows', () => {
  const list = Array.from({ length: 40 }, (_, i) => ({
    id: 'r' + i,
    label: 'db' + i,
    selected: i === 2,
  }));
  const f = base({ list, listTitle: 'Connections', position: '3 of 40' });
  expect(layoutFrame(f, 60, 20, 'terminal').map(text).join('\n')).toContain('3 of 40');
});

test('the approvals count survives a narrow title by dropping the title count first', () => {
  const f = base({ count: 12, status: 'Approvals (2)' });
  expect(text(layoutFrame(f, 30, 9, 'pane')[0])).toContain('Approvals (2)');
});

test('the default sidebar width is the width the main screens draw', () => {
  const v = initialView(120, 24);
  const rows = layoutFrame(screenFrame(v, 'pane'), 120, 24, 'pane');
  const body = rows.find((r) => r.key === 'body:0')!;
  expect(text(body).indexOf(' │ ')).toBe(frameColumns(120, 24, true).sidebar);
});

test('pending approvals stay in a narrow management footer', () => {
  const page: Menu = {
    step: 'home',
    title: 'Manage connections',
    items: setupSections.map((section) => ({ key: section, label: 'Open ' + section, section })),
  };
  const shown = stripVTControlCharacters(renderSetup(page, 0, 50, 24, '', 2, 'Protected'));
  expect(shown).toContain('Approvals (2)');
});

test('the setup sidebar uses the shared group heading', () => {
  const page: Menu = {
    step: 'home',
    title: 'Manage connections',
    items: setupSections.map((section) => ({ key: section, label: 'Open ' + section, section })),
  };
  const f = menuFrame(page, 0, { notice: '', authenticated: true, pending: 0, queue: false });
  expect(new Set(f.nav.map((n) => n.group))).toEqual(new Set([SETUP_GROUP]));
});

test('every information line is reachable when the footer wraps', () => {
  const lines = Array.from({ length: 30 }, (_, i) => 'l' + i);
  let start = 0;
  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const panel = renderInformation('Info', lines, start, 12, 14);
    for (const m of stripVTControlCharacters(panel.text).matchAll(/l\d+/g)) seen.add(m[0]);
    start = panel.start + 1;
  }
  expect(seen.size).toBe(30);
});
