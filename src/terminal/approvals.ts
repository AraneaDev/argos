import { heading, keyHint } from './theme.js';
import type { LocalClient } from '../service/protocol.js';
import { request } from '../service/router.js';
import type { ReviewPage } from '../ui/approvals.js';
import { interactive, type Challenge, type Answers } from '../ui/security.js';

/** One protected page at a time, outside ordinary screen and form state. */
export function approvalViewer(
  client: LocalClient,
  paint: () => void,
  consent: (c: Challenge, signal: AbortSignal) => Promise<Answers | null>
) {
  let page: ReviewPage | undefined;
  let finish: ((next: boolean) => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  let width = 0,
    height = 0,
    generation = 0;
  let viewing: string | undefined;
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
    const prompt = (challenge: Challenge) => consent(challenge, signal);
    try {
      let next = (await interactive(
        client,
        'approval-inspect',
        { id, width, height },
        prompt,
        signal
      )) as ReviewPage;
      while (true) {
        signal.throwIfAborted();
        if (
          version !== generation ||
          next.expires <= Date.now() ||
          next.lines.length > height - 2 ||
          next.lines.some((line) => line.length >= width || /[^ -~]/.test(line))
        )
          throw Error('Cancelled');
        viewing = id;
        const { index, count, token } = next;
        const advance = await new Promise<boolean>((resolve) => {
          finish = resolve;
          page = next;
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
          await interactive(client, 'approval-approve', { id, token }, prompt, signal);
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
      const next = last ? key === 'y' : ['j', 'enter', 'down', 'pagedown', 'space'].includes(key);
      if (next || key === 'escape' || key === 'n') {
        finish?.(next);
        finish = undefined;
        page = undefined;
        paint();
      }
      return true;
    },
    render(columns: number, rows: number) {
      if (viewing && (width !== columns || height !== rows)) cancel();
      width = columns;
      height = rows;
      if (!page) return;
      return [
        heading('Input ' + (page.index + 1) + '/' + page.count + ' (JSON)'),
        ...page.lines,
        keyHint(page.index + 1 === page.count ? 'y Finish review / n Cancel' : 'j Next / n Cancel'),
      ].join('\r\n');
    },
  };
}
