import { alertLines, cells, fit, type ScreenItem, type ViewState } from '../ui/model.js';
import { heading, keyHint, secondary, divider } from './theme.js';
import { terminalLayout } from './layout.js';

/** Replace the active display until a deliberate review, queue or defer key. */
export function renderAlert(view: ViewState, item: ScreenItem) {
  const { width, inset } = terminalLayout(view.width);
  const hints =
    width >= 46
      ? ['v Review   n Deny   Esc Later   a Queue']
      : width >= 26
        ? ['v Review  n Deny  b Later']
        : ['v View  n Deny', 'b Later'];
  const border = width >= 32 && view.height >= 7;
  const content = width - (border ? 4 : 0);
  const lines = alertLines(view, item).slice(
    0,
    Math.max(1, view.height - hints.length - (border ? 3 : 0))
  );
  const result: string[] = [];
  const row = (line: string, style: (s: string) => string) => {
    const text = fit(line, content);
    result.push(
      border
        ? divider('│ ') +
            style(text) +
            ' '.repeat(Math.max(0, content - cells(text))) +
            divider(' │')
        : style(text)
    );
  };
  if (border) result.push(divider('┌' + '─'.repeat(width - 2) + '┐'));
  lines.forEach((s, i) => row(s, i === 0 ? heading : i === 1 ? secondary : (t) => t));
  if (border) result.push(divider('├' + '─'.repeat(width - 2) + '┤'));
  for (const hint of hints) row(hint, keyHint);
  if (border) result.push(divider('└' + '─'.repeat(width - 2) + '┘'));
  return result
    .slice(0, view.height)
    .map((line) => inset + line)
    .join('\r\n');
}
