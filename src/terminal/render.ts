import { terminalLayout } from './layout.js';
import {
  cells,
  splitView,
  details,
  fit,
  printable,
  privateTab,
  queryTab,
  queryTabs,
  screenRows,
  tabs,
  visibleItems,
  type ViewState,
} from '../ui/model.js';
import { header, heading, keyHint, highlight, divider, muted, warning } from './theme.js';

export const enterTerminal = '\x1b[?1049h\x1b[?25l\x1b[?2004h';
export const leaveTerminal = '\x1b[H\x1b[2J\x1b[0m\x1b[?2004l\x1b[?25h\x1b[?1049l';
const clear = '\x1b[H\x1b[2J';

function guide({ screen, items }: ViewState) {
  if (queryTab(screen)) return [queryTabs[screen], 'Enter Open   Choose a connection to continue.'];
  switch (screen) {
    case 'connections':
      return items.connections === undefined
        ? ['Loading connections…']
        : [
            'No enabled connections',
            'm Manage   Add or enable a connection.',
            'Moving from Argos 6? Choose Import INI in management.',
          ];
    case 'approvals':
      return items.approvals === undefined
        ? ['Loading approvals…']
        : ['No entries awaiting approval', 'New requests appear here automatically.'];
    case 'settings':
      return [
        'Connection settings',
        'm Manage   Edit connections, permissions and redaction rules.',
      ];
    case 'credentials':
      return ['Credentials and SSH', 'm Manage   Set up database and SSH credentials.'];
    case 'security':
      return ['Security and vault', 'm Manage   Change sign-in settings or unlock the vault.'];
    case 'schema':
      return ['Schema explorer', 'Enter Open   Browse tables, columns and relationships.'];
    case 'activity':
      return ['Activity', 'Enter Open   Inspect recent activity.'];
    case 'audit':
      return ['Security audit', 'Enter Open   Review security events.'];
  }
}

function shortcuts(v: ViewState, width: number) {
  const hints = ['m Manage'];
  if (privateTab(v.screen)) hints.unshift('Enter Open');
  if (v.selectedId && v.screen === 'approvals') hints.unshift('v Review');
  if (v.focus === 'detail' || v.returnTo) hints.unshift('Esc Back');
  if (v.selectedId && v.focus === 'list') hints.push('Enter Details');
  hints.push('←→ Tabs');
  if (v.selectedId) hints.push(v.focus === 'detail' ? '↑↓ Scroll' : '↑↓ Move');
  if (v.screen !== 'approvals') hints.push('a Approvals');
  while (hints.length > 1 && cells([...hints, 'q Quit'].join('   ')) > width) hints.pop();
  if (cells(hints[0]) + 9 <= width) hints.push('q Quit');
  return hints.join('   ');
}

/** Keep the same scroll window as the reducer, using spare rows for separators. */
export function render(view: ViewState, editing: boolean, notice: string) {
  if (!view.height || !view.width) return clear;
  const { inset, width } = terminalLayout(view.width);
  const count = visibleItems(view).length;
  const badge = width >= 28 ? 'a Approvals (' + view.pendingCount + ')' : 'a ' + view.pendingCount;
  const title = tabs[view.screen] + (count ? '  ·  ' + count : '');
  const top = header(title, width, fit(badge, width), width - badge.length >= 24);
  const layout = { ...view, width };
  const rows = screenRows(layout);
  const nav =
    rows[1]?.segments
      .map((s) => {
        if (!s.bg) return muted(s.text);
        return highlight(s.text.startsWith(' ') ? '[' + s.text.trim() + ']' : s.text);
      })
      .join('') ?? '';
  const lines = [top, nav];
  const body = Math.max(0, view.height - 3);
  const drawRule = body >= 6 && count <= body - 2 && details(view).length <= body - 2;
  const separator = divider('─'.repeat(width));
  if (drawRule) lines.push(separator);
  const size = drawRule ? body - 2 : body;
  if (!count && !view.draft) {
    const hints = guide(view);
    if (size > hints.length) lines.push('');
    for (const [i, text] of hints.slice(0, size).entries()) {
      const line = fit(text, width);
      lines.push(i ? line : heading(line));
    }
  } else {
    const split = splitView(layout);
    const listWidth = split ? Math.floor(width * 0.42) : width;
    const label = view.screen === 'connections' ? 'Enabled connections' : 'Pending approvals';
    const showLabels =
      drawRule &&
      Math.max(count, details(view).length) < size &&
      width >= 34 &&
      (view.screen === 'connections' || view.screen === 'approvals');
    if (showLabels) {
      const detailLabel = view.focus === 'detail' ? '› Details' : 'Details';
      lines.push(
        heading(
          split
            ? label.padEnd(listWidth) + ' │ ' + detailLabel
            : view.focus === 'detail'
              ? detailLabel
              : label
        )
      );
    }
    for (const row of rows.slice(2, 2 + size - Number(showLabels))) {
      const [first, , detail] = row.segments;
      if (first.bg) {
        const selected = highlight(first.text + ' '.repeat(listWidth - cells(first.text)));
        lines.push(
          selected +
            (split ? divider(' │ ') + (detail.bold ? heading(detail.text) : detail.text) : '')
        );
      } else {
        lines.push(
          row.segments
            .map((s) => (s.bold ? heading(s.text) : s.dim ? divider(s.text) : s.text))
            .join('')
        );
      }
    }
  }
  while (lines.length < view.height - (drawRule ? 2 : 1)) lines.push('');
  if (drawRule) lines.push(separator);
  const hint = editing ? 'Esc Finish draft' : printable(notice) || shortcuts(view, width);
  lines.push((notice && !editing ? warning : keyHint)(fit(hint, width)));
  return (
    clear +
    lines
      .slice(0, view.height)
      .map((line) => inset + line)
      .join('\r\n')
  );
}
