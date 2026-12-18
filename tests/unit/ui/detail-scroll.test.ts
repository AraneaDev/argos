import { layoutFrame } from '../../../src/ui/frame.js';
import { initialView, screenFrame, type ViewState } from '../../../src/ui/model.js';
import { reduce } from '../../../src/ui/reduce.js';

const lines = Array.from({ length: 40 }, (_, i) => 'line' + i);
const long = 'word '.repeat(60) + 'summary-end';

function shown(v: ViewState, surface: 'pane' | 'terminal') {
  const width = surface === 'terminal' && v.width >= 46 ? v.width - 4 : v.width;
  return layoutFrame(screenFrame({ ...v, width }, surface), width, v.height, surface)
    .map((r) => r.segments.map((s) => s.text).join(''))
    .join('\n');
}

describe.each([
  [60, 12],
  [80, 24],
  [80, 12],
  [120, 30],
  [40, 9],
])('details at %ix%i', (width, height) => {
  it.each(['pane', 'terminal'] as const)(
    'End reaches the last line and Home the first on the %s',
    (surface) => {
      let v = reduce(initialView(width, height), {
        type: 'refresh',
        screen: 'connections',
        items: [{ id: 'a', name: 'Demo', summary: long, details: lines }],
      });
      v = reduce(v, { type: 'select', id: 'a' });
      v = reduce(v, { type: 'move', by: Number.MAX_SAFE_INTEGER });
      expect(shown(v, surface)).toContain('line39');
      v = reduce(v, { type: 'move', by: -1 });
      v = reduce(v, { type: 'move', by: -Number.MAX_SAFE_INTEGER });
      expect(shown(v, surface)).toContain('Demo');
    }
  );
  it('every line is reachable one step at a time on the pane', () => {
    let v = reduce(initialView(width, height), {
      type: 'refresh',
      screen: 'connections',
      items: [{ id: 'a', name: 'Demo', summary: long, details: lines }],
    });
    v = reduce(v, { type: 'select', id: 'a' });
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) {
      for (const m of shown(v, 'pane').matchAll(/line\d+|summary-end/g)) seen.add(m[0]);
      v = reduce(v, { type: 'move', by: 1 });
    }
    expect(seen.size).toBe(41);
  });
});
