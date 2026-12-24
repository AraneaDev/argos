import { terminalLayout } from './layout.js';
import { approvalViewer } from './approvals.js';
import type { PendingApproval } from '../ui/approvals.js';
import type { LocalClient } from '../service/protocol.js';
import { request, type Operations } from '../service/router.js';
import {
  interactive,
  type Challenge,
  type Answers,
  type StorageStatus,
  type Mode,
} from '../ui/security.js';
import { renderMenu, renderInformation } from './menu.js';
import { failureNotice } from './notice.js';
import { renderPrompt, renderReview } from './dialog.js';
import { moveSetup, renderSetup } from './setup.js';
import type { Choice, Menu, OrdinaryDraft, SetupSection } from '../ui/menu.js';
import { fit, printable } from '../ui/model.js';

type Status = Operations['management.status']['result'];
type Prompt = {
  label: string;
  value: string;
  suffix: string;
  masked: boolean;
  finish: (value: string | null) => void;
};
type Review = { lines: string[]; page: number; last: number; finish: (yes: boolean) => void };
export interface Location {
  target: string;
  draft?: OrdinaryDraft;
  legacyPath?: string;
}
const labels = {
  password: 'Management password',
  storagePassword: 'New storage passphrase',
  newPassword: 'New password',
  vaultPassword: 'Vault password',
  secret: 'Credential or SSH key path',
  passphrase: 'Passphrase (optional)',
};
const modes: Mode[] = ['standard', 'protected', 'strict'];
const title = (mode: Mode) => mode[0].toUpperCase() + mode.slice(1);
const modeLabel = ({ mode, idleMs }: Pick<Status, 'mode' | 'idleMs'>) =>
  title(mode) + (mode === 'standard' ? ' · no idle expiry' : ' · ' + idleMs / 60000 + ' min idle');
const entry = (label: string, key: string, description?: string): Choice => ({
  label,
  key,
  ...(description ? { description } : {}),
});
const back = { ...entry('Back', 'back'), back: true };
/** Where the entry chosen before is now: the same one, else one with the same name. */
function sameEntry(items: Choice[], previous: Choice) {
  const name = (item: Choice) => item.label.split(' · ')[0];
  const same = items.findIndex((i) => i.label === previous.label && i.tag === previous.tag);
  return same >= 0 ? same : items.findIndex((i) => name(i) === name(previous));
}

const empty: Menu = { title: 'Management', items: [] };

/** Private overlay on a single local socket. No answer or review enters shared state. */
export function terminalManagement(client: LocalClient, paint: () => void, signal: AbortSignal) {
  let active = false,
    busy = false,
    at = 0,
    notice = '';
  let infoLine = 0;
  let lastSection: SetupSection = 'Connections';
  let status: Status | undefined,
    menu = empty;
  let prompt: Prompt | undefined, review: Review | undefined;
  let action: AbortController | undefined;
  let location: Location = { target: 'home' };
  let idleMs = 300000;
  let revoked = false;
  let targeted = false;
  const viewer = approvalViewer(client, paint, answer);
  let approvals: PendingApproval[] = [];
  let suspended: { menu: Menu; at: number } | undefined;
  let queue: { id?: string } | undefined;
  let opening: (() => void) | undefined;
  function show(next: Menu, index = 0) {
    menu = next;
    infoLine = 0;
    at = Math.min(Math.max(0, next.items.length - 1), index);
    notice = '';
  }
  function cancel() {
    viewer.cancel();
    prompt?.finish(null);
    review?.finish(false);
    prompt = undefined;
    review = undefined;
  }
  function clear() {
    lastSection = 'Connections';
    queue = undefined;
    suspended = undefined;
    cancel();
    action?.abort();
    action = undefined;
    busy = false;
    status = undefined;
    location = { target: 'home' };
    show(empty);
    active = false;
    revoked = false;
  }
  signal.addEventListener('abort', clear, { once: true });
  function ask(label: string, value = '', masked = true) {
    return new Promise<string | null>((finish) => {
      prompt = { label, value, masked, finish, suffix: '' };
      paint();
    });
  }
  async function consent(challenge: Challenge, stop: AbortSignal) {
    const { action, review: data } = challenge;
    let lines: string[];
    if (Array.isArray(data) && data.every((line) => typeof line === 'string')) lines = data;
    else if (action === 'setup' || action === 'security') {
      const { mode, idleMs } = data as Status;
      lines = [
        modeLabel({ mode, idleMs }),
        mode === 'standard'
          ? 'No management password. Same-user processes can act.'
          : mode === 'strict'
            ? 'Password at sign-in and every change.'
            : 'Password at sign-in.',
        ...(action === 'security' ? ['Ends all management sessions.'] : []),
      ];
    } else if (data === null)
      lines = [
        action === 'login' ? 'Sign in to manage this local store' : action.replaceAll('-', ' '),
      ];
    else return null;
    if (stop.aborted || (queue && !queue.id)) return null;
    const yes = await new Promise<boolean>((finish) => {
      review = { lines, page: 0, last: Infinity, finish };
      paint();
    });
    return yes ? answer(challenge, stop) : null;
  }
  /** The passwords alone, for a step the person already confirmed. */
  async function answer({ fields, action }: Challenge, stop: AbortSignal) {
    if (stop.aborted) return null;
    const answers: Answers = {};
    for (const field of fields) {
      const value = await ask(
        field === 'storagePassword' && action === 'storage-unlock'
          ? 'Storage passphrase'
          : labels[field]
      );
      if (value === null || stop.aborted) return null;
      if (field === 'storagePassword' && (!value || value.length > 1024)) {
        notice = 'Enter a passphrase up to 1024 characters';
        return null;
      }
      if (
        (field === 'storagePassword' && action !== 'storage-unlock') ||
        field === 'newPassword' ||
        (field === 'vaultPassword' && action === 'vault-create')
      ) {
        const again = await ask(
          field === 'storagePassword' ? 'Repeat storage passphrase' : 'Repeat password'
        );
        if (again === null || stop.aborted) return null;
        if (value !== again) {
          notice = 'Passwords do not match';
          return null;
        }
      }
      answers[field] = value;
    }
    return answers;
  }
  function storage(mode: StorageStatus, ready: () => void, target?: Location) {
    active = true;
    opening = ready;
    if (target) {
      location = target;
      targeted = true;
    }
    const fresh = mode === 'setup';
    show(
      mode === 'recovery'
        ? {
            title: 'Storage locked · recovery required',
            items: [
              entry('Restore a complete backup including storage.kdf', ''),
              entry('Use a compatible runtime with AES-256-GCM and scrypt', ''),
              back,
            ],
          }
        : {
            title: 'Storage locked',
            hint: fresh
              ? 'Choose a separate passphrase'
              : 'Original passphrase required · no reset',
            items: [
              entry(
                fresh ? 'Create encrypted storage' : 'Unlock storage',
                fresh ? 'storage-setup' : 'storage-unlock'
              ),
              back,
            ],
          }
    );
    paint();
  }
  function settings() {
    show({
      title: status?.configured ? 'Change security' : 'Choose management security',
      hint: 'Choose how to protect management access.',
      items: [
        entry(
          'Standard · No password',
          'standard',
          'Anyone with your account on this computer can change settings and approve requests.'
        ),
        entry('Protected · Sign in once', 'protected', 'Put a password on settings and approvals.'),
        entry(
          'Strict · Verify each change',
          'strict',
          'Enter the password again for each sensitive action.'
        ),
        entry(
          'Idle minutes · ' + idleMs / 60000,
          'idle',
          'How long a session stays signed in without a key.'
        ),
        back,
      ],
    });
  }
  function locked() {
    if (!status?.configured) return settings();
    show({
      title: 'Management locked',
      hint: title(status.mode),
      items: [entry('Sign in', 'login'), back],
    });
  }
  function security() {
    const vault = !status!.vaultConfigured
      ? 'vault-create'
      : status!.vaultUnlocked
        ? 'vault-lock'
        : 'vault-unlock';
    show({
      title: 'Security and vault',
      hint: modeLabel(status!),
      items: [
        entry('Change mode or idle time', 'settings', 'Choose when Argos asks for the password.'),
        entry(
          vault === 'vault-create'
            ? 'Create vault'
            : vault === 'vault-lock'
              ? 'Lock vault'
              : 'Unlock vault',
          vault,
          'The vault keeps database and SSH passwords encrypted.'
        ),
        entry(
          'Lock all management sessions',
          'lock',
          'End every signed-in session, also in other terminals.'
        ),
        entry('Sign out here', 'logout', 'End the session in this terminal only.'),
        back,
      ],
    });
  }
  async function refresh(stop: AbortSignal) {
    const value = await request(client, 'management.status', null, stop);
    stop.throwIfAborted();
    status = value;
    idleMs = value.idleMs;
  }
  function received(page: Menu, previous?: Choice) {
    if (page.step === 'import-vault' && !status?.vaultUnlocked) {
      page.items.unshift(
        status?.vaultConfigured
          ? entry('Unlock vault and preview', 'vault-unlock')
          : entry('Create vault and preview', 'vault-create')
      );
    }
    if (page.step === 'home' || page.title === 'Manage connections') {
      const grouped = page.items.some((item) => item.section);
      page.items.splice(1, 0, {
        ...entry('Security and vault', 'security'),
        section: grouped ? 'Security' : undefined,
        description: 'Set sign-in requirements, lock sessions and manage the password vault.',
      });
      if (grouped) {
        const saved = page.items.findIndex((i) => i.database?.saved);
        if (saved >= 0) {
          lastSection = 'Connections';
          return show(page, saved);
        }
        if (menu.step === 'import-review') lastSection = 'Connections';
        const index = page.items.findIndex((i) => i.section === lastSection);
        return show(page, Math.max(0, index));
      }
    }
    const index =
      previous && page.step !== 'import-options' && menu.title === page.title
        ? sameEntry(page.items, previous)
        : 0;
    // Submitting a basic field should put Enter on the next field, not reopen the same one.
    if (
      page.step === 'connection' &&
      previous?.field !== undefined &&
      index >= 0 &&
      index < page.items.findIndex((i) => i.confirm)
    )
      return show(page, index + 1);
    show(page, Math.max(index, 0));
  }
  function list() {
    queue = {};
    const previous = menu.items[at]?.key;
    const items: Choice[] = approvals.map(({ id, title }) =>
      entry(printable(title) + ' · ' + id.slice(0, 8), 'approval:' + id)
    );
    items.push({ ...entry('Back', 'approval-back'), back: true });
    show(
      {
        title: 'Approvals',
        hint: approvals.length ? 'Select a request' : 'No pending requests',
        items,
      },
      Math.max(
        0,
        items.findIndex((i) => i.key === previous)
      )
    );
  }
  function decision(id: string, deny = false) {
    queue = { id };
    show(
      {
        title: printable(approvals.find((item) => item.id === id)?.title ?? 'Pending request'),
        hint: 'Request ' + id,
        items: [
          entry('Review request', 'inspect:' + id),
          entry('Deny request', 'deny:' + id),
          { ...entry('Back', 'approval-list'), back: true },
        ],
      },
      deny ? 1 : 0
    );
  }
  /** Straight to the review or the denial. The menu shows only when that was cancelled. */
  async function decide(id: string, deny: boolean, stop: AbortSignal) {
    decision(id, deny);
    await finish(id, deny, stop);
    leaveQueue();
    paint();
  }
  async function finish(id: string, deny: boolean, stop: AbortSignal) {
    if (deny)
      await interactive(
        client,
        'approval-deny',
        { id },
        (challenge) => consent(challenge, stop),
        stop
      );
    else await viewer.approve(id, stop);
    stop.throwIfAborted();
    approvals = approvals.filter((item) => item.id !== id);
  }
  function leaveQueue() {
    queue = undefined;
    if (!suspended) return clear();
    show(suspended.menu, suspended.at);
    suspended = undefined;
  }
  async function start(stop: AbortSignal) {
    await refresh(stop);
    if (
      !status?.authenticated &&
      status?.configured &&
      status.mode === 'standard' &&
      location.target.startsWith('approval')
    ) {
      // Standard has no password, so signing in would only be one more key before the review.
      await interactive(
        client,
        'login',
        null,
        async (challenge) => (challenge.fields.length ? consent(challenge, stop) : {}),
        stop
      );
      await refresh(stop);
    }
    if (!status?.authenticated) return locked();
    if (location.target === 'approvals') return list();
    if (location.target.startsWith('approval-deny:'))
      return decide(location.target.slice('approval-deny:'.length), true, stop);
    if (location.target.startsWith('approval:'))
      return decide(location.target.slice(9), false, stop);
    if (location.target === 'security') return security();
    const page = await request(
      client,
      'management.read',
      { operation: 'menu', input: location },
      stop
    );
    stop.throwIfAborted();
    location = { target: 'home' };
    received(page as Menu);
  }
  async function choose(item: Choice, stop: AbortSignal) {
    const { key } = item;
    if (opening) {
      if (key === 'back') return clear();
      if (!key) return;
      try {
        await interactive(client, key, null, (challenge) => consent(challenge, stop), stop);
      } catch (error) {
        stop.throwIfAborted();
        const mode = await request(client, 'storage.status', null, stop);
        stop.throwIfAborted();
        if (mode !== 'open') {
          const feedback = notice;
          storage(mode, opening);
          if (mode !== 'recovery')
            notice =
              feedback ||
              (error instanceof Error && error.message === 'Cancelled'
                ? 'Cancelled'
                : 'Storage locked · try again');
          return;
        }
      }
      stop.throwIfAborted();
      opening();
      opening = undefined;
      if (targeted) return start(stop);
      active = false;
      return;
    }
    if (queue) {
      if (key === 'approval-back') return leaveQueue();
      if (key === 'approval-list') return list();
      const [kind, id] = key.split(':');
      if (kind === 'approval') return decision(id);
      if (kind !== 'inspect' && kind !== 'deny') return;
      await finish(id, kind === 'deny', stop);
      list();
      notice = kind === 'inspect' ? 'Approved once' : 'Denied';
      return;
    }
    if (key === 'back') {
      if (!status?.authenticated) {
        clear();
        return;
      }
      location = { target: 'home' };
      return start(stop);
    }
    if (key === 'security') return security();
    if (key === 'settings') return settings();
    if (key === 'idle') {
      const value = await ask('Idle minutes · 1 to 1440', String(idleMs / 60000), false);
      if (value === null) return;
      if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 1440) {
        notice = 'Enter 1 to 1440';
        return;
      }
      idleMs = Number(value) * 60000;
      settings();
      at = Math.max(0, modes.indexOf(status!.mode));
      notice = 'Select a mode to apply the idle time.';
      return;
    }
    if (key === 'lock' || key === 'logout') {
      show(empty);
      await request(client, key === 'lock' ? 'management.lock' : 'management.logout', null, stop);
      location = { target: 'home' };
      return start(stop);
    }
    if (key === 'login' || modes.some((mode) => mode === key) || key.startsWith('vault-')) {
      const mode = modes.some((mode) => mode === key);
      await interactive(
        client,
        mode ? (status!.configured ? 'security' : 'setup') : key,
        mode ? { mode: key, idleMs } : null,
        (challenge) => consent(challenge, stop),
        stop
      );
      stop.throwIfAborted();
      if (key.startsWith('vault-')) {
        await refresh(stop);
        if (menu.step === 'import-vault' && status?.vaultUnlocked) {
          const retry = menu.items.find((i) => !i.key.startsWith('vault-') && !i.back);
          if (retry) return choose(retry, stop);
        }
        return security();
      }
      return start(stop);
    }
    if (item.confirm) {
      const result = await interactive(
        client,
        'apply',
        { key },
        (challenge) => consent(challenge, stop),
        stop
      );
      stop.throwIfAborted();
      return received(result as Menu);
    }
    const value =
      item.field !== undefined
        ? await ask(item.label.split(' · ')[0], item.field, !!item.masked)
        : undefined;
    if (value === null) return;
    const next = await request(
      client,
      'management.read',
      { operation: 'choose', input: { key, value } },
      stop
    );
    stop.throwIfAborted();
    if ((next as Menu).step === 'import-vault') await refresh(stop);
    received(next as Menu, item);
  }
  function run(task: (stop: AbortSignal) => Promise<void>) {
    if (busy) return;
    busy = true;
    notice = '';
    const controller = new AbortController();
    action = controller;
    const stop = controller.signal;
    void task(stop)
      .catch(async (error) => {
        if (stop.aborted) return;
        try {
          await refresh(stop);
          if (!status?.authenticated) {
            queue = undefined;
            suspended = undefined;
            locked();
          } else if (queue) {
            if (!queue.id) return;
            notice =
              error.message === 'Cancelled'
                ? 'Cancelled'
                : 'Unavailable · check deadline, size and access';
            return;
          } else if (!menu.items.length || error.message.includes('Stale')) {
            location = { target: 'home' };
            await start(stop);
          }
          notice = notice || failureNotice(error, !!status?.authenticated);
        } catch {
          if (!stop.aborted) clear();
        }
      })
      .finally(() => {
        if (stop.aborted) return;
        busy = false;
        paint();
      });
    paint();
  }
  function open(target: Location = { target: 'home' }) {
    active = true;
    location = target;
    run(start);
  }
  function press(key: string, text?: string, paste = false) {
    if (revoked) {
      // Never pass the tail of a password to the underlying host after another window locks.
      if (!paste && (key === 'return' || key === 'enter' || key === 'escape')) {
        revoked = false;
        if (queue) list();
        notice = '';
        paint();
      }
      return;
    }
    if (key === 'return' || (key === 'd' && !prompt)) key = 'enter';
    if (key === 'b' && !prompt) key = 'escape';
    if (prompt) {
      if (!paste && (key === 'escape' || key === 'enter')) {
        const pending = prompt;
        prompt = undefined;
        pending.finish(key === 'enter' ? pending.value + pending.suffix : null);
      } else if (!paste && key === 'backspace')
        prompt.value = Array.from(prompt.value).slice(0, -1).join('');
      else if (!paste && key === 'ctrl+u') prompt.value = prompt.suffix = '';
      else if (!prompt.masked && !paste && (key === 'home' || key === 'left')) {
        const part = key === 'home' ? prompt.value : (Array.from(prompt.value).at(-1) ?? '');
        prompt.value = prompt.value.slice(0, prompt.value.length - part.length);
        prompt.suffix = part + prompt.suffix;
      } else if (
        !prompt.masked &&
        !paste &&
        (key === 'end' || key === 'right' || key === 'delete')
      ) {
        const part = key === 'end' ? prompt.suffix : (Array.from(prompt.suffix)[0] ?? '');
        if (key !== 'delete') prompt.value += part;
        prompt.suffix = prompt.suffix.slice(part.length);
      } else if (
        text &&
        !/[\p{Cc}\p{Cf}]/u.test(text) &&
        prompt.value.length + prompt.suffix.length + text.length <= 65536
      )
        prompt.value += text;
      else if (paste) {
        cancel();
        notice = 'Paste rejected · use a single line';
      }
    } else if (paste) return;
    else if (viewer.press(key)) return;
    else if (review) {
      if (key === 'escape' || key === 'n' || (key === 'y' && review.page === review.last)) {
        const pending = review;
        review = undefined;
        pending.finish(key === 'y');
      } else if (
        ['j', 'down', 'pagedown', 'enter', 'space'].includes(key) &&
        review.page < review.last
      )
        review.page++;
      else if (['k', 'up', 'pageup'].includes(key) && review.page > 0) review.page--;
    } else if (busy) return;
    else if (key === 'a' && status?.authenticated && !queue) {
      suspended = { menu, at };
      list();
    } else if (queue && key === 'q') leaveQueue();
    else if (queue && key === 'r') return;
    else if (key === 'x' && status?.authenticated) {
      queue = undefined;
      suspended = undefined;
      run((stop) => choose(entry('Lock', 'lock'), stop));
    } else if (key === 'q') {
      clear();
    } else if (menu.information && !queue) {
      if (['enter', 'escape'].includes(key)) run((stop) => choose(menu.items[0], stop));
      else if (['down', 'j', 'tab'].includes(key)) infoLine++;
      else if (['up', 'k', 'shift+tab'].includes(key)) infoLine--;
      else if (key === 'home') infoLine = 0;
      else if (key === 'end') infoLine = Infinity;
      else if (key === 'pagedown') infoLine += 8;
      else if (key === 'pageup') infoLine -= 8;
    } else if (menu.step === 'home' && menu.items[at]?.section && !queue && status?.authenticated) {
      const moved = moveSetup(menu, at, key);
      if (moved !== undefined) {
        at = moved;
        lastSection = menu.items[at].section!;
        menu.hint = '';
        notice = '';
      } else if (key === 'r') {
        location = { target: 'home' };
        run(start);
      } else if (key === 'escape') clear();
      else if (key === 'p' || key === 'i' || key === 'enter') {
        const item =
          key === 'enter'
            ? menu.items[at]
            : menu.items.find((row) => row.section === (key === 'p' ? 'Redaction' : 'Files'));
        if (item) {
          at = menu.items.indexOf(item);
          lastSection = item.section!;
          run((stop) => choose(item, stop));
        }
      }
    } else if ((key === 'r' || key === 'p') && menu.step === 'home' && status?.authenticated) {
      location = { target: key === 'p' ? 'redaction' : 'home' };
      run(start);
    } else if (key === 'escape') {
      const item = menu.items.find((i) => i.back);
      if (item) run((stop) => choose(item, stop));
      else clear();
    } else if (key === 'enter' || key === 's') {
      const item =
        key === 's' ? menu.items.find((i) => i.label === 'Save offline') : menu.items[at];
      if (item) run((stop) => choose(item, stop));
    } else if (['j', 'down', 'tab'].includes(key)) at = Math.min(at + 1, menu.items.length - 1);
    else if (['k', 'up', 'shift+tab'].includes(key)) at = Math.max(at - 1, 0);
    else if (key === 'home') at = 0;
    else if (key === 'end') at = menu.items.length - 1;
    else if (key === 'pagedown') at = Math.min(menu.items.length - 1, at + 8);
    else if (key === 'pageup') at = Math.max(0, at - 8);
    paint();
  }
  function render(width: number, height: number) {
    const { inset } = terminalLayout(width);
    const protectedInput = viewer.render(width, height);
    if (protectedInput) return protectedInput;
    if (width < 16 || height < 5) {
      if (review) review.last = Infinity;
      return fit('Enlarge terminal', width);
    }
    if (prompt) return renderPrompt(prompt, width, height);
    if (review) return renderReview(review, width, height);
    if (busy) return inset + 'Working…';
    if (menu.information) {
      const panel = renderInformation(menu.title, menu.information, infoLine, width, height);
      infoLine = panel.start;
      return panel.text;
    }
    if (menu.step === 'home' && menu.items[at]?.section && status?.authenticated)
      return renderSetup(menu, at, width, height, notice, approvals.length, title(status.mode));
    return renderMenu(
      menu,
      at,
      width,
      height,
      notice,
      !!status?.authenticated,
      approvals.length,
      !!queue
    );
  }
  return {
    open,
    storage,
    press,
    render,
    active: () => active,
    disconnect() {
      const waitForAcknowledgement = !!prompt || revoked;
      clear();
      return waitForAcknowledgement;
    },
    canAlert: () =>
      !active ||
      (!!status?.authenticated &&
        !busy &&
        !revoked &&
        !opening &&
        !prompt &&
        !review &&
        !queue &&
        !viewer.id()),
    reviewAlert(id: string, deny: boolean) {
      if (!active) return open({ target: (deny ? 'approval-deny:' : 'approval:') + id });
      suspended = { menu, at };
      run((stop) => decide(id, deny, stop));
    },
    pending(next: PendingApproval[]) {
      const changed =
        approvals.length !== next.length ||
        approvals.some(({ id }, index) => id !== next[index]?.id);
      approvals = next;
      const selected = queue?.id;
      if (selected && !next.some((item) => item.id === selected)) {
        // Expiry, caller withdrawal or a decision in another window also ends a local prompt.
        revoked = !!prompt;
        cancel();
        list();
        notice = revoked ? 'Request ended · press Enter' : 'Request ended';
        return true;
      }
      if (changed && queue && !selected && !revoked) list();
      return changed;
    },
    resetReview: () => {
      viewer.resize();
      if (review) review.page = 0;
    },
    async check(_rows?: { id: string; revision: number }[]) {
      const previous = status;
      const checkedMenu = menu;
      const inspecting = viewer.id();
      if (!active || !previous?.authenticated) return;
      const next = await request(client, 'management.status', null, signal);
      if (next.authenticated && previous === status && next.staleMenu) {
        if (suspended?.menu.guarded) suspended = undefined;
        if (menu === checkedMenu && menu.guarded && !queue) {
          const entering = !!prompt;
          clear();
          open();
          revoked = entering;
          paint();
          return;
        }
      }
      if (inspecting && inspecting === viewer.id() && next.reviewId !== inspecting) {
        viewer.cancel();
        paint();
      }
      if (!next.authenticated && previous === status) {
        const wasEntering = !!prompt || revoked;
        clear();
        active = true;
        status = next;
        locked();
        revoked = wasEntering;
        if (wasEntering) notice = 'Session ended · press Enter';
        paint();
      }
    },
  };
}
