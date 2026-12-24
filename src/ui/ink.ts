import type { Segment } from './kit/parts.js';
import type { Role } from './frame.js';
import type { ScreenSegment } from './model.js';

/** What each role looks like. A segment with a tone of its own keeps that. */
const roles: Record<Role, Pick<Segment, 'tone' | 'bold'>> = {
  heading: { tone: 'second', bold: true },
  accent: { tone: 'accent' },
  secondary: { tone: 'quiet' },
  muted: { tone: 'quiet' },
  divider: { tone: 'quiet' },
  warning: { tone: 'look' },
  selected: { tone: 'text', bold: true },
  plain: {},
  tab: { tone: 'accent', bold: true },
  good: { tone: 'good' },
  bad: { tone: 'wrong' },
};

/** A segment of the shared layout as the kit paints it, for the pane and the terminal alike. */
export function ink({ text, role = 'plain', tone, fill, bold }: ScreenSegment): Segment {
  const look = { ...roles[role], ...(tone ? { tone } : {}), ...(bold ? { bold } : {}) };
  // Quiet text needs a lighter grey on the selected row.
  if (fill === 'selected' && look.tone === 'quiet') look.tone = 'quietSelected';
  return { text, ...look, ...(fill ? { fill } : {}) };
}
