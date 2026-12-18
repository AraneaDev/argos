import {
  initialView,
  screenFrame,
  screenRows,
  screens,
  type ViewState,
} from '../../../src/ui/model.js';
import { keyAction, reduce } from '../../../src/ui/reduce.js';

const connections = (v: ViewState) =>
  reduce(reduce(v, { type: 'open', screen: 'connections' }), {
    type: 'refresh',
    screen: 'connections',
    items: ['analytics', 'catalog', 'inventory'].map((name, i) => ({
      id: name,
      name,
      revision: i + 1,
    })),
  });
const presses = (v: ViewState, key: string) =>
  screenRows(v)
    .filter((r) => r.key === key || (key === 'body' && r.key.startsWith('body:')))
    .flatMap((r) => r.segments.flatMap((s) => (s.press ? [s.press.id] : [])));

test('the nav lists all six screens in order, grouped into work and manage', () => {
  const frame = screenFrame(connections(initialView(120, 30)), 'pane');
  expect(frame.nav.map((n) => n.id)).toEqual(screens.map((s) => 'tab:' + s));
  expect(frame.nav.map((n) => n.group)).toEqual([
    ...Array(3).fill('WORK'),
    ...Array(3).fill('MANAGE'),
  ]);
  expect(frame.nav.filter((n) => n.current).map((n) => n.id)).toEqual(['tab:connections']);
});

test('bindings offer the same actions the old footer did, with Manage and Quit in the terminal only', () => {
  const view = connections(initialView(120, 30));
  const actions = screenFrame(view, 'pane').bindings.map((b) => b.action);
  expect(actions).toEqual(expect.arrayContaining(['left', 'right', 'up', 'down', 'enter', 'a']));
  expect(screenFrame(view, 'terminal').bindings.map((b) => b.action)).toEqual(
    expect.arrayContaining(['m', 'q'])
  );
  expect(actions).not.toContain('q');
  expect(actions).not.toContain('m');
});

test('the views sit in the tab row at every width', () => {
  expect(presses(connections(initialView(120, 30)), 'nav')).toContain('tab:schema');
  expect(presses(connections(initialView(80, 30)), 'nav')).toContain('tab:schema');
});

test('a private tab says it is loading in the pane and never points at a terminal', () => {
  const view = reduce(initialView(80, 24), { type: 'open', screen: 'activity' });
  const text = (surface: 'pane' | 'terminal') =>
    screenRows(view, surface)
      .map((r) => r.segments.map((s) => s.text).join(''))
      .join('\n');
  expect(text('pane')).toContain('Loading…');
  expect(text('pane')).not.toMatch(/local terminal/i);
  expect(text('terminal')).toContain('Loading…');
});

test('the pane and the terminal offer the same tabs, and the keys follow that row', () => {
  const v = initialView(140, 30);
  const labels = (surface: 'pane' | 'terminal') =>
    screenFrame(v, surface).nav.map((tab) => tab.label);
  expect(labels('pane')).toEqual([
    '1 Queries',
    '2 Schema',
    '3 Connections',
    '4 Activity',
    '5 Audit',
    '6 Approvals',
  ]);
  expect(labels('terminal')).toEqual(labels('pane'));
  expect(keyAction(v, '4')).toEqual({ type: 'open', screen: 'activity' });
  expect(keyAction(v, '7')).toBeNull();
  expect(keyAction({ ...v, screen: 'approvals' }, 'right')).toEqual({
    type: 'open',
    screen: 'queries',
  });
  expect(screens).toHaveLength(6);
});

test('a screen differs between pane and terminal only in Manage and Quit', () => {
  let v = reduce(initialView(120, 30), {
    type: 'refresh',
    screen: 'queries',
    items: [{ id: 'q', name: '20:32 shop_db', summary: 'SELECT users' }],
  });
  v = reduce(reduce(v, { type: 'open', screen: 'queries' }), { type: 'move', by: 1 });
  const { bindings: pane, ...paneFrame } = screenFrame(v, 'pane');
  const { bindings: terminal, ...terminalFrame } = screenFrame(v, 'terminal');
  expect(terminalFrame).toEqual(paneFrame);
  expect(terminal.map((b) => b.action).filter((a) => a !== 'm' && a !== 'q')).toEqual(
    pane.map((b) => b.action)
  );
  // The keys carry the same names on both surfaces.
  expect(terminal.filter((b) => b.action !== 'm' && b.action !== 'q')).toEqual(pane);
});
