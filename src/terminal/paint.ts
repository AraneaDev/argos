import type { Role } from '../ui/frame.js';
import type { ScreenRow } from '../ui/model.js';
import { terminalLayout } from './layout.js';
import { accent, divider, heading, highlight, muted, secondary, warning } from './theme.js';

const clear = '\x1b[H\x1b[2J';
const styles: Record<Role, (text: string) => string> = {
  heading,
  accent,
  secondary,
  muted,
  divider,
  warning,
  selected: highlight,
  plain: (text) => text,
};

/** One styled line per shared row. Neighbouring pieces in one role share one style. */
export function paintRows(rows: ScreenRow[]): string[] {
  return rows.map((row) => {
    const runs: { role: Role; text: string }[] = [];
    for (const { text, role = 'plain' } of row.segments) {
      const last = runs[runs.length - 1];
      if (last?.role === role) last.text += text;
      else runs.push({ role, text });
    }
    return runs.map(({ role, text }) => styles[role](text)).join('');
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
