import {
  initialView,
  screenFrame,
  screenRows,
  paneScreens,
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

test('the nav lists all twelve screens in order, grouped into work and manage', () => {
  const frame = screenFrame(connections(initialView(120, 30)), 'pane');
  expect(frame.nav.map((n) => n.id)).toEqual(screens.map((s) => 'tab:' + s));
  expect(frame.nav.map((n) => n.group)).toEqual([
    ...Array(6).fill('WORK'),
    ...Array(6).fill('MANAGE'),
  ]);
  expect(frame.nav.filter((n) => n.current).map((n) => n.id)).toEqual(['tab:connections']);
});

test('bindings offer the same actions the old footer did', () => {
  const view = connections(initialView(120, 30));
  const actions = screenFrame(view, 'pane').bindings.map((b) => b.action);
  expect(actions).toEqual(
    expect.arrayContaining(['m', 'left', 'right', 'up', 'down', 'enter', 'a'])
  );
  expect(screenFrame(view, 'terminal').bindings.map((b) => b.action)).toContain('q');
  expect(actions).not.toContain('q');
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
  expect(text('terminal')).toContain('Inspect recent activity.');
});

test('the pane offers only the tabs that show data, and its keys follow that row', () => {
  const v: ViewState = { ...initialView(140, 30), tabs: paneScreens };
  expect(screenFrame(v, 'pane').nav.map((tab) => tab.label)).toEqual([
    '1 Queries',
    '2 Schema',
    '3 Connections',
    '4 Pins',
    '5 Audit',
    '6 Activity',
    '7 Approvals',
  ]);
  expect(keyAction(v, '4')).toEqual({ type: 'open', screen: 'pins' });
  expect(keyAction(v, '8')).toBeNull();
  expect(keyAction({ ...v, screen: 'approvals' }, 'right')).toEqual({
    type: 'open',
    screen: 'queries',
  });
  // A tab the pane does not offer cannot be opened, not even from stale state.
  expect(reduce(v, { type: 'open', screen: 'editor' }).screen).toBe('connections');
  // The terminal keeps every tab.
  expect(screenFrame(initialView(140, 30), 'terminal').nav).toHaveLength(screens.length);
});
