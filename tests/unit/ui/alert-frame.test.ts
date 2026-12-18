import { alertFrame, initialView, screenRows, type ScreenItem } from '../../../src/ui/model.js';
import { layoutFrame } from '../../../src/ui/frame.js';

const item: ScreenItem = {
  id: 'c80d4f16-0000-4000-8000-000000000000',
  name: 'DELETE on shop\x1b[2J',
  summary: 'Asked by Claude Code',
  deadline: Date.now() + 90_000,
};
const view = { ...initialView(80, 12), pendingCount: 1 };

test('the approval alert is one shared frame with the decision keys', () => {
  const frame = alertFrame(view, item);
  expect(frame.title).toBe('Approval required');
  expect(frame.bindings.map((b) => b.action)).toEqual(['v', 'n', 'escape', 'a']);
  expect(frame.nav).toEqual([]);
});

test('the alert names the same keys in the pane and the terminal', () => {
  const text = (surface: 'pane' | 'terminal') =>
    layoutFrame(alertFrame(view, item), 80, 12, surface)
      .map((r) => r.segments.map((s) => s.text).join(''))
      .join('\n');
  expect(text('terminal')).toContain('Esc Later');
  expect(text('pane')).toContain('Esc Later');
  expect(text('pane')).toContain('DELETE on shop');
  expect(text('pane')).toContain('Asked by Claude Code');
  expect(text('pane')).toMatch(/expires in 1:(30|2\d)/);
  expect(text('pane')).not.toContain('\x1b');
  expect(screenRows).toBeDefined();
});
