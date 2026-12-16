import { cells, screenRows, type ViewState } from '../ui/model.js';

export const enterTerminal = '\x1b[?1049h\x1b[?25l\x1b[?2004h';
export const leaveTerminal = '\x1b[H\x1b[2J\x1b[0m\x1b[?2004l\x1b[?25h\x1b[?1049l';

/** All record text passes through the portable layout's control escaping. */
export function render(view: ViewState, editing: boolean, notice: string) {
  const lines = screenRows(view).map((row) => {
    if (row.key === 'keys') {
      const hint = editing
        ? 'Esc Finish draft'
        : notice || (view.screen === 'editor' ? 'i Edit  q Quit' : 'q Quit');
      let remaining = view.width - hint.length;
      const controls = editing
        ? []
        : row.segments.filter((segment) => (remaining -= cells(segment.text)) >= 1);
      return (controls.map((s) => s.text).join('') + ' ' + hint).trimEnd().slice(0, view.width);
    }
    return row.segments
      .map((s) =>
        s.bg ? '\x1b[7m' + s.text + '\x1b[0m' : s.bold ? '\x1b[1m' + s.text + '\x1b[0m' : s.text
      )
      .join('');
  });
  return '\x1b[H\x1b[2J' + lines.join('\r\n');
}
