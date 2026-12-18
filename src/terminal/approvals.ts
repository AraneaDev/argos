import type { LocalClient } from '../service/protocol.js';
import { request } from '../service/router.js';
import type { ReviewPage } from '../ui/approvals.js';
import { frameRoom, layoutFrame, type Frame, type Role } from '../ui/frame.js';
import { expiresIn } from '../ui/model.js';
import { terminalLayout } from './layout.js';
import { paintBody } from './paint.js';
import { interactive, type Challenge, type Answers } from '../ui/security.js';

/** The service sends pages of `height - 2` lines, each shorter than `width`. */
const PAGE = { rows: 2, columns: 1 };
function reviewFrame(page?: ReviewPage): Frame {
  const last = page && page.index + 1 === page.count;
  return {
    title:
      'Review request' + (page && page.count > 1 ? ' ' + (page.index + 1) + '/' + page.count : ''),
    status: page && expiresIn(page.expires),
    statusRole: 'warning',
    nav: [],
    list: [],
    scroll: 0,
    details: [],
    detailScroll: 0,
    focus: 'detail',
    bindings: [
      { action: 'n', label: 'Cancel' },
      last ? { action: 'y', label: 'Approve once' } : { action: 'j', label: 'Next page' },
    ],
  };
}
/** Colour only: the text of a line is never changed. Reviewed input always follows a `|`, `:` or label. */
function split(line: string, first: boolean): { text: string; role: Role }[] {
  if (first) return [{ text: line, role: 'heading' }];
  const label =
    /^(?: {2}[|:] | {2}Parameter \d+ {2}|Statement \d+ of \d+|[A-Z][a-z]+ +)/.exec(line)?.[0] ?? '';
  return [
    { text: label, role: 'secondary' },
    { text: line.slice(label.length), role: 'plain' },
  ];
}

/** `y` counts after this long without any key, so a sentence or a held key cannot approve.
 * Longer than the usual wait before a keyboard starts to repeat. */
const SETTLE_MS = 1000;

/** One protected page at a time, outside ordinary screen and form state. */
export function approvalViewer(
  client: LocalClient,
  paint: () => void,
  answer: (c: Challenge, signal: AbortSignal) => Promise<Answers | null>
) {
  let page: ReviewPage | undefined;
  let finish: ((next: boolean) => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  let width = 0,
    height = 0,
    generation = 0;
  let viewing: string | undefined;
  let since = 0;
  function cancel() {
    generation++;
    clearTimeout(timer);
    viewing = undefined;
    finish?.(false);
    finish = undefined;
    page = undefined;
  }
  async function approve(id: string, signal: AbortSignal) {
    const version = generation;
    const confirmed = async (challenge: Challenge) =>
      challenge.fields.length ? answer(challenge, signal) : {};
    try {
      let next = (await interactive(
        client,
        'approval-inspect',
        { id, width: width + PAGE.columns, height: height + PAGE.rows },
        confirmed,
        signal
      )) as ReviewPage;
      while (true) {
        signal.throwIfAborted();
        if (
          version !== generation ||
          next.expires <= Date.now() ||
          next.lines.length > height ||
          next.lines.some((line) => line.length > width || /[^ -~]/.test(line))
        )
          throw Error('Cancelled');
        viewing = id;
        const { index, count, token } = next;
        const advance = await new Promise<boolean>((resolve) => {
          finish = resolve;
          page = next;
          since = performance.now();
          timer = setTimeout(
            () => {
              cancel();
              paint();
            },
            Math.max(0, next.expires - Date.now())
          );
          paint();
        });
        clearTimeout(timer);
        next.lines.length = 0;
        signal.throwIfAborted();
        if (!advance || version !== generation) throw Error('Cancelled');
        if (index + 1 === count) {
          viewing = undefined;
          // The last page was the review. Ask again only for a password.
          await interactive(client, 'approval-approve', { id, token }, confirmed, signal);
          return;
        }
        next = (await request(
          client,
          'management.read',
          { operation: 'approval-next', input: { id, token } },
          signal
        )) as ReviewPage;
      }
    } finally {
      if (version === generation) cancel();
      if (!signal.aborted)
        await request(
          client,
          'management.read',
          { operation: 'approval-close', input: null },
          signal
        ).catch(() => undefined);
    }
  }
  return {
    approve,
    cancel,
    id: () => viewing,
    resize() {
      cancel();
    },
    press(key: string) {
      if (!page) return false;
      const last = page.index + 1 === page.count;
      const settled = performance.now() - since >= SETTLE_MS;
      since = performance.now();
      if (last && key === 'y' && !settled) return true;
      const next = last ? key === 'y' : ['j', 'enter', 'down', 'pagedown', 'space'].includes(key);
      if (next || key === 'escape' || key === 'n') {
        finish?.(next);
        finish = undefined;
        page = undefined;
        paint();
      }
      return true;
    },
    /** Takes the whole window. The text width and the rows between the rules size a page. */
    render(columns: number, rows: number) {
      const { width: available } = terminalLayout(columns);
      const room = frameRoom(reviewFrame(), available, rows, 'terminal');
      if (viewing && (width !== available || height !== room)) cancel();
      width = available;
      height = room;
      if (!page) return;
      const { index, lines } = page;
      const drawn = layoutFrame(reviewFrame(page), available, rows, 'terminal').map((row) => {
        if (!row.key.startsWith('body:')) return row;
        const at = Number(row.key.slice(5));
        return { ...row, segments: split(lines[at] ?? '', index === 0 && at === 0) };
      });
      return paintBody(drawn, columns);
    },
  };
}
