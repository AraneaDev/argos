import { launchTarget, ordinaryDraft } from '../ui/menu.js';
import { isAbsolute } from 'node:path';
import { connectLocal } from '../service/lifecycle.js';
import { request } from '../service/router.js';

/** Polls are public. Management always requires a fresh interactive terminal and socket. */
export async function paneHelper(args: string[]) {
  const [operation, home, owner, revision] = args;
  if (operation === 'manage' && home && isAbsolute(home) && owner && args.length === 3) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Interactive terminal required');
    launchTarget(owner);
    const draft = ordinaryDraft(JSON.parse(process.env.ARGOS_PUBLIC_DRAFT ?? '{}'));
    delete process.env.ARGOS_PUBLIC_DRAFT;
    const { runManagedTerminal } = await import('../terminal/run.js');
    const client = await connectLocal(home);
    try {
      await runManagedTerminal(client, undefined, { target: owner, draft });
      return;
    } finally {
      client.close();
    }
  }
  if (
    operation !== 'changes' ||
    !home ||
    !isAbsolute(home) ||
    !(
      args.length === 2 ||
      (args.length === 4 &&
        owner &&
        /^\d+$/.test(revision) &&
        Number.isSafeInteger(Number(revision)))
    )
  )
    throw Error('Unsupported pane request');
  const client = await connectLocal(home);
  try {
    const reply = await request(
      client,
      'changes',
      owner ? { serviceId: owner, sequence: Number(revision) } : null
    );
    const { serviceId, sequence, kind } = reply;
    // Explicit projection, including nested records. No session identifiers or future fields.
    const approvals = reply.approvals?.map(({ id, deadline }) => ({ id, deadline })) ?? [];
    const cursor = {
      serviceId,
      sequence,
      kind,
      pendingCount: approvals.length,
      ...(approvals.length ? { approvals } : {}),
    };
    return kind === 'unchanged'
      ? cursor
      : {
          ...cursor,
          connections: reply.connections.map(({ id, name, revision }) => ({ id, name, revision })),
        };
  } finally {
    client.close();
  }
}
