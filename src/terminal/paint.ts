import type { Segment } from '../ui/kit/parts.js';
import { ink } from '../ui/ink.js';
import type { ScreenRow } from '../ui/model.js';
import { terminalLayout } from './layout.js';
import { paintSegment } from './theme.js';

const clear = '\x1b[H\x1b[2J';

/** One styled line per shared row. Neighbouring pieces that look alike share one style. */
export function paintRows(rows: ScreenRow[]): string[] {
  const plain = process.env.NO_COLOR !== undefined;
  return rows.map((row) => {
    const runs: Segment[] = [];
    // A row's closing padding on bare ground says nothing: leave it out. Spaces in text stay.
    const tail = row.segments[row.segments.length - 1];
    const padded = tail && !tail.fill && /^ +$/.test(tail.text);
    for (const segment of padded ? row.segments.slice(0, -1) : row.segments) {
      const next = ink(segment);
      // Without colours the open tab has no ground of its own, so it gets brackets.
      if (plain && segment.role === 'tab') next.text = next.text.replace(/^ (.*) $/, '[$1]');
      // Nor does the selected row, so its edge has to differ from a panel's.
      if (plain && segment.fill !== 'selected') next.text = next.text.replace(/^▎$/, '│');
      const last = runs[runs.length - 1];
      if (last && last.tone === next.tone && last.fill === next.fill && last.bold === next.bold)
        last.text += next.text;
      else runs.push(next);
    }
    return runs.map(paintSegment).join('');
  });
}

/** Each row inset like every other terminal screen, without clearing first. */
export function paintBody(rows: ScreenRow[], columns: number): string {
  const { inset } = terminalLayout(columns);
  return paintRows(rows)
    .map((line) => inset + line)
    .join('\r\n');
}

/** A whole screen: clear, then the inset rows. */
export function paintScreen(rows: ScreenRow[], columns: number): string {
  return clear + paintBody(rows, columns);
}
