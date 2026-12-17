import { cells, initialView, screenRows, type ViewState } from '../../../src/ui/model.js';
import { keyAction, pressAction, reduce, screenCommand } from '../../../src/ui/reduce.js';

function key(view: ViewState, name: string) {
  const action = keyAction(view, name);
  if (!action) throw Error('Missing binding ' + name);
  return reduce(view, action);
}
function lines(view: ViewState) {
  return screenRows(view).map((row) => row.segments.map((segment) => segment.text).join(''));
}
const items = Array.from({ length: 20 }, (_, i) => ({
  id: String(i),
  name: '東京 👩🏽‍💻 ' + i,
  revision: i + 1,
}));
const before = key(
  reduce(initialView(100, 9), { type: 'refresh', screen: 'connections', items }),
  'down'
);

test('split view collapses to list and detail while preserving the visible selection', () => {
  expect(lines(before).join(' ')).toContain('Revision 2');
  const afterResize = reduce(before, { type: 'resize', width: 22, height: 6 });
  expect(afterResize.selectedId).toBe(before.selectedId);
  expect(lines(afterResize).join(' ')).not.toContain('Revision');
  expect(lines(key(afterResize, 'enter')).join(' ')).toContain('Revision 2');
  const moved = key(afterResize, 'end');
  expect(moved.scroll).toBeGreaterThan(0);
  expect(lines(moved).join(' ')).toContain(items.at(-1)?.name);
  for (const width of [0, 1, 7, 21, 56, 85, 140]) {
    for (const height of [0, 1, 4, 10]) {
      const rows = lines(reduce(moved, { type: 'resize', width, height }));
      expect(rows.length).toBeLessThanOrEqual(height);
      expect(rows.every((line) => cells(line) <= width)).toBe(true);
    }
  }
});
test('refresh tracks identity and closes vanished detail', () => {
  const refreshed = reduce(before, {
    type: 'refresh',
    screen: 'connections',
    items: [...items].reverse(),
  });
  expect(refreshed.selectedId).toBe(before.selectedId);
  expect(lines(refreshed).join(' ')).toContain('Revision 2');
  const empty = reduce(key(refreshed, 'enter'), {
    type: 'refresh',
    screen: 'connections',
    items: [],
  });
  expect(empty.selectedId).toBeNull();
  expect(empty.focus).toBe('list');
});
test('escape controls, keep graphemes whole and never authorize from a preview', () => {
  expect(cells('界é👩🏽‍💻🇳🇱')).toBe(7);
  const unsafe = '\x1b]52;abc\x07\r\n\x9b\u202e';
  const view = key(
    reduce(before, {
      type: 'refresh',
      screen: 'approvals',
      items: [{ id: unsafe, name: unsafe, details: [unsafe] }],
      pendingCount: 1,
    }),
    'a'
  );
  for (const character of ['\x1b', '\x9b', '\u202e'])
    expect(JSON.stringify(screenRows(view))).not.toContain(character);
  expect(lines(view).join(' ')).toContain('\\u001b');
  expect(key(view, 'enter').focus).toBe('detail');
  expect(pressAction(view, 'approve')).toBeNull();
});
test('approval shortcut restores the unfinished editor and selected record', () => {
  const draft = reduce(key(before, '3'), { type: 'draft', value: 'select 42' });
  const waiting = reduce(draft, {
    type: 'refresh',
    screen: 'approvals',
    items: [],
    pendingCount: 1,
  });
  expect(lines(waiting).join(' ')).toContain('Approvals (1)');
  const back = key(key(waiting, 'a'), 'escape');
  expect(back.screen).toBe('editor');
  expect(back.draft).toBe(draft.draft);
  expect(key(back, '4').selectedId).toBe(before.selectedId);
});

test('narrow pane buttons reach every screen, anchored commands use the selected id', () => {
  let view = initialView(18, 7);
  const visited = new Set<string>();
  for (let i = 0; i < 12; i++) {
    visited.add(view.screen);
    const next = screenRows(view)
      .flatMap((row) => row.segments)
      .find((s) => s.press?.id === 'key:right');
    const action = pressAction(view, next?.press?.id ?? '');
    if (!action) throw Error('Missing next button');
    view = reduce(view, action);
  }
  expect(visited.size).toBe(12);
  const queries = key(reduce(before, { type: 'refresh', screen: 'queries', items }), '1');
  const selected = key(queries, 'down');
  expect(screenCommand(selected, ']')).toEqual({
    type: 'page',
    screen: 'queries',
    id: '1',
    direction: 1,
  });
  expect(screenCommand(selected, 'p')).toEqual({ type: 'pin', screen: 'queries', id: '1' });
  expect(screenCommand(key(selected, 'a'), 'p')).toBeNull();
});

test('Approvals stays last and deferred requests do not steal focus on later polls', () => {
  const view = initialView(80, 14);
  expect(key(key(view, '1'), 'left').screen).toBe('approvals');
  const first = '11111111-2222-4333-8444-555555555555';
  const second = '22222222-2222-4333-8444-555555555555';
  const poll = (v: ViewState, ...ids: string[]) =>
    reduce(v, {
      type: 'refresh',
      screen: 'approvals',
      items: ids.map((id) => ({ id, name: 'Pending' })),
      pendingCount: ids.length,
    });
  const alert = poll(view, first);
  expect(alert.alerts).toEqual([first]);
  const later = reduce(alert, { type: 'dismiss', id: first });
  expect(poll(later, first).alerts).toEqual([]);
  expect(poll(later, first, second).alerts).toEqual([second]);
  expect(poll(alert, second).alerts).toEqual([second]);
  expect(poll(alert).alerts).toEqual([]);
  expect(key(later, 'a').selectedId).toBe(first);
});
