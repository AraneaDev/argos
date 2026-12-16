import { isAbsolute } from 'node:path';
import { connectLocal } from '../service/lifecycle.js';
import { request } from '../service/router.js';

/** Each poll owns a short-lived socket. The public cursor grants no authority. */
export async function paneHelper(args: string[]) {
  const [operation, home, owner, revision] = args;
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
    const cursor = { serviceId, sequence, kind, pendingCount: 0 };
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
