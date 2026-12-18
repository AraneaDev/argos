import { initialView, type ViewState } from '../../../src/ui/model.js';
import { reduce } from '../../../src/ui/reduce.js';

const queries = (...ids: string[]) => ({
  type: 'refresh' as const,
  screen: 'queries' as const,
  items: ids.map((id) => ({ id, name: id })),
});
const start = () =>
  reduce(reduce(initialView(100, 24), { type: 'open', screen: 'queries' }), queries('b', 'a'));
const selected = (v: ViewState) => v.selectedId;

describe('the selection on Queries', () => {
  it('moves along with a new query from the newest one', () => {
    expect(selected(reduce(start(), queries('c', 'b', 'a')))).toBe('c');
    expect(selected(reduce(start(), queries('e', 'd', 'c', 'b', 'a')))).toBe('e');
  });
  it('stays on an older query', () => {
    const older = reduce(start(), { type: 'move', by: 1 });
    expect(selected(reduce(older, queries('c', 'b', 'a')))).toBe('a');
  });
  it('stays while the details are being read', () => {
    const reading = reduce(start(), { type: 'enter' });
    const next = reduce(reading, queries('c', 'b', 'a'));
    expect([next.selectedId, next.focus]).toEqual(['b', 'detail']);
  });
  it('moves along while another tab is open', () => {
    const away = reduce(start(), { type: 'open', screen: 'schema' });
    const back = reduce(reduce(away, queries('c', 'b', 'a')), { type: 'open', screen: 'queries' });
    expect(selected(back)).toBe('c');
    const older = reduce(reduce(start(), { type: 'move', by: 1 }), {
      type: 'open',
      screen: 'schema',
    });
    const kept = reduce(reduce(older, queries('c', 'b', 'a')), { type: 'open', screen: 'queries' });
    expect(selected(kept)).toBe('a');
  });
  it('leaves the other tabs on the selected row', () => {
    const items = (...ids: string[]) => ids.map((id) => ({ id, name: id }));
    let v = reduce(initialView(100, 24), { type: 'open', screen: 'audit' });
    v = reduce(v, { type: 'refresh', screen: 'audit', items: items('b', 'a') });
    v = reduce(v, { type: 'refresh', screen: 'audit', items: items('c', 'b', 'a') });
    expect(selected(v)).toBe('b');
  });
});
