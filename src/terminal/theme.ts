import { ansi } from '../ui/kit/ansi.js';
import type { Segment } from '../ui/kit/parts.js';
import type { Role } from '../ui/frame.js';
import { ink } from '../ui/ink.js';

// The house style's dark colours: the terminal keeps its own background, so the dashboard is
// made for a dark one. A terminal without truecolor gets the nearest of the 256 colours.
const rich = () => /^(truecolor|24bit)$/iu.test(process.env.COLORTERM ?? '');

/** One piece of a line, painted. NO_COLOR leaves the text alone. */
export const paintSegment = (segment: Segment): string =>
  ansi([segment], rich() ? 'dark' : 'dark256', { noColor: process.env.NO_COLOR !== undefined });

const style = (role: Role) => (text: string) => paintSegment(ink({ text, role }));
export const heading = style('heading');
export const accent = style('accent');
export const muted = style('muted');
export const good = style('good');
export const bad = style('bad');
