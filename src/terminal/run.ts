import type { StorageStatus } from '../ui/security.js';
import { terminalManagement, type Location } from './management.js';
import { emitKeypressEvents, type Key } from 'node:readline';
import { PassThrough } from 'node:stream';
import type { LocalClient } from '../service/protocol.js';
import { request, type Operations } from '../service/router.js';
import { renderAlert } from './alert.js';
import { approvalAlert, approvalItem, initialView, type ViewState } from '../ui/model.js';
import { keyAction, reduce } from '../ui/reduce.js';
import { insightLoader, nextSchemaConnection, type Detail, type Overview } from '../ui/insight.js';
import { enterTerminal, leaveTerminal, render } from './render.js';

const aliases = new Map(
  Object.entries({ h: 'left', l: 'right', d: 'enter', b: 'escape', return: 'enter' })
);
/** Map one navigation key. The terminal, like the pane, only shows what the agent ran. */
export function terminalKey(view: ViewState, key: string): ViewState {
  if (key === 'n' && view.screen === 'schema') {
    const next = nextSchemaConnection(view);
    return next ? { ...view, schemaConnection: next, detail: undefined } : view;
  }
  const action = keyAction(view, aliases.get(key) ?? key);
  return action ? reduce(view, action) : view;
}

interface TerminalIO {
  input: NodeJS.ReadableStream & {
    isTTY: boolean;
    isRaw: boolean;
    readableFlowing: boolean | null;
    setRawMode(raw: boolean): unknown;
  };
  output: NodeJS.WritableStream & { isTTY: boolean; columns: number; rows: number };
}

/** Probe storage before starting ordinary changes polling or accepting pane suggestions. */
export async function runManagedTerminal(
  client: LocalClient,
  io: TerminalIO = { input: process.stdin, output: process.stdout },
  location?: Location
) {
  if (!io.input.isTTY || !io.output.isTTY) throw Error('Interactive terminal required');
  const mode = await request(client, 'storage.status', null);
  return runTerminal(client, io, location, mode);
}

/** The caller owns the client. A pending refresh must never delay restoration. */
export async function runTerminal(
  client: LocalClient,
  { input, output }: TerminalIO = { input: process.stdin, output: process.stdout },
  location?: Location,
  mode: StorageStatus = 'plain'
): Promise<void> {
  if (!input.isTTY || !output.isTTY) throw Error('Interactive terminal required');
  let opening = mode !== 'open' && mode !== 'plain';
  const raw = input.isRaw;
  const flowing = input.readableFlowing;
  const keys = new PassThrough();
  emitKeypressEvents(keys);
  let view = initialView(output.columns, output.rows);
  let pasting = false;
  const stop = new AbortController();
  const finished = new Promise<void>((resolve) =>
    stop.signal.addEventListener('abort', () => resolve(), { once: true })
  );
  const quit = () => stop.abort();
  const management = terminalManagement(client, paint, stop.signal);
  let visibleAlert: string | undefined;
  // The last frame written. Polls repaint every second: writing an unchanged frame,
  // which starts by clearing the screen, makes the terminal blink.
  let shown = '';
  function show(frame: string) {
    if (frame === shown) return;
    shown = frame;
    output.write(frame);
  }
  function paint() {
    visibleAlert = undefined;
    if (stop.signal.aborted) return;
    if (disconnected) {
      show('\x1b[H\x1b[2JLocal service disconnected. Press Enter to exit.');
      return;
    }
    if ((location || opening) && !management.active()) {
      quit();
      return;
    }
    const alert = management.canAlert() ? approvalAlert(view) : undefined;
    if (alert) {
      visibleAlert = alert.id;
      show('\x1b[H\x1b[2J' + renderAlert(view, alert));
      return;
    }
    show(
      management.active()
        ? '\x1b[H\x1b[2J' + management.render(view.width, view.height)
        : render(view)
    );
  }
  function resize() {
    management.resetReview();
    view = reduce(view, { type: 'resize', width: output.columns, height: output.rows });
    shown = '';
    paint();
  }
  function keypress(text: string | undefined, key: Key) {
    if (stop.signal.aborted) return;
    if (!pasting && key.ctrl && key.name === 'c') {
      quit();
      return;
    }
    if (key.name === 'paste-start') {
      pasting = true;
      return;
    }
    if (key.name === 'paste-end') {
      pasting = false;
      return;
    }
    // Readline marks a standalone Escape as meta, just like Alt shortcuts.
    const bareEscape = !pasting && key.name === 'escape' && key.sequence === '\x1b';
    if ((pasting && !management.active()) || (key.meta && !bareEscape)) return;
    const name = key.ctrl
      ? 'ctrl+' + key.name
      : key.shift && key.name === 'tab'
        ? 'shift+tab'
        : (key.name ?? text ?? '');
    if (disconnected) {
      // Hold the raw terminal while the user finishes typing. Pasted returns cannot release it.
      if (name === 'return' || name === 'enter') quit();
      return;
    }
    if (visibleAlert) {
      const id = visibleAlert;
      if (pasting || !['a', 'b', 'escape', 'v', 'n', 'q', 'x'].includes(name)) return;
      if (name === 'a') view = { ...view, alerts: [] };
      else if (name !== 'x') view = reduce(view, { type: 'dismiss', id });
      if (name === 'b' || name === 'escape') return paint();
      if (name === 'v' || name === 'n') return management.reviewAlert(id, name === 'n');
      if (name === 'x' && !management.active()) return;
    }
    if (management.active()) {
      management.press(name, text, pasting);
      return;
    }
    if (name === 'v' && view.screen === 'approvals' && view.selectedId) {
      management.open({ target: 'approval:' + view.selectedId });
      return;
    }
    if (name === 'm') {
      management.open({ target: 'home' });
      return;
    }
    if (name === 'q') return quit();
    view = terminalKey(view, name);
    paint();
    void insight.poll().then(paint);
  }
  // The same overview and details the pane shows, from the same service requests.
  const insight = insightLoader(
    {
      overview: () => request(client, 'pane.overview', null, stop.signal) as Promise<Overview>,
      detail: async (input) =>
        (await request(client, 'pane.detail', input, stop.signal)) as Detail | null,
      failure: () => 'the Argos service did not answer',
    },
    {
      read: () => view,
      update: (change) => {
        view = change(view);
      },
    }
  );
  let cursor: Operations['changes']['input'] = null;
  let disconnected = false;
  let timer: NodeJS.Timeout | undefined;
  async function refresh() {
    try {
      if (opening) {
        await request(client, 'storage.status', null, stop.signal);
        if (!stop.signal.aborted) timer = setTimeout(() => void refresh(), 1000);
        return;
      }
      const reply = await request(client, 'changes', cursor, stop.signal);
      if (stop.signal.aborted) return;
      cursor = { serviceId: reply.serviceId, sequence: reply.sequence };
      if (reply.kind === 'snapshot') {
        view = reduce(view, {
          type: 'refresh',
          screen: 'connections',
          items: reply.connections.map(({ id, name, revision }) => ({ id, name, revision })),
        });
      }
      const pending = reply.approvals ?? [];
      // The private menu removes a decided request before the public list sees the next poll.
      const displayed = view.items.approvals;
      const publicChanged =
        displayed?.length !== pending.length ||
        pending.some(({ id }, index) => id !== displayed[index].id);
      const menuChanged = management.pending(pending);
      await management.check(reply.kind === 'snapshot' ? reply.connections : undefined);
      if (stop.signal.aborted) return;
      if (reply.kind === 'snapshot' || publicChanged || menuChanged) {
        view = reduce(view, {
          type: 'refresh',
          screen: 'approvals',
          items: pending.map(approvalItem),
          pendingCount: pending.length,
        });
      }
      await insight.poll();
      if (stop.signal.aborted) return;
      paint();
      timer = setTimeout(() => void refresh(), 1000);
    } catch {
      if (!stop.signal.aborted) {
        disconnected = true;
        if (management.disconnect()) paint();
        else quit();
      }
    }
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  try {
    for (const signal of signals) process.on(signal, quit);
    input.on('end', quit).on('error', quit);
    output.on('resize', resize).on('error', quit);
    input.setRawMode(true);
    if (input === process.stdin && !input.isRaw) throw Error('Raw terminal required');
    output.write(enterTerminal);
    if (opening)
      management.storage(
        mode,
        () => {
          opening = false;
        },
        location
      );
    else if (!location) paint();
    keys.on('keypress', keypress);
    input.pipe(keys);
    if (location && !opening) management.open(location);
    void refresh();
    await finished;
    if (disconnected) throw Error('Local service disconnected');
  } finally {
    clearTimeout(timer);
    input.unpipe(keys);
    keys.off('keypress', keypress).destroy();
    input.off('end', quit).off('error', quit);
    output.off('resize', resize).off('error', quit);
    for (const signal of signals) process.off(signal, quit);
    if (flowing === true) input.resume();
    else input.pause();
    try {
      input.setRawMode(raw);
    } finally {
      output.write(leaveTerminal);
    }
  }
}
