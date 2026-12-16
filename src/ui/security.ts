import { request } from '../service/router.js';
import type { LocalClient } from '../service/protocol.js';

export type Mode = 'standard' | 'protected' | 'strict';
export type SensitiveAction =
  | 'setup'
  | 'login'
  | 'security'
  | 'vault-create'
  | 'vault-lock'
  | 'vault-unlock'
  | 'connection'
  | 'credential'
  | 'policy'
  | 'approve'
  | 'deny'
  | 'reveal'
  | 'import'
  | 'export'
  | 'restore'
  | 'test'
  | 'cache'
  | 'activity';
export interface Settings {
  mode: Mode;
  idleMs: number;
}
export type Answers = {
  password?: string;
  newPassword?: string;
  vaultPassword?: string;
  secret?: string;
  passphrase?: string;
};
export interface Challenge {
  id: string;
  action: SensitiveAction;
  review: unknown;
  fields: (keyof Answers)[];
}
type Command = { operation: string; input: unknown };
export interface Controls {
  'management.status': {
    input: null;
    result: Settings & {
      configured: boolean;
      authenticated: boolean;
      vaultConfigured: boolean;
      vaultUnlocked: boolean;
    };
  };
  'management.prepare': { input: Command; result: Challenge };
  'management.confirm': { input: Answers & { id: string; confirmed: true }; result: unknown };
  'management.read': { input: Command; result: unknown };
  'management.cancel': { input: { id: string }; result: null };
  'management.lock': { input: null; result: null };
  'management.logout': { input: null; result: null };
}

/** Trusted local UI only. Return null on incomplete review, cancellation or unavailable secure input. */
export async function interactive(
  client: LocalClient,
  operation: string,
  input: unknown,
  prompt: (challenge: Readonly<Challenge>) => Promise<Answers | null>,
  signal?: AbortSignal
): Promise<unknown> {
  const challenge = await request(client, 'management.prepare', { operation, input }, signal);
  const id = challenge.id;
  try {
    const answers = await prompt(challenge);
    if (!answers) throw Error('Cancelled');
    return await request(client, 'management.confirm', { ...answers, id, confirmed: true }, signal);
  } finally {
    await request(client, 'management.cancel', { id }).catch(() => undefined);
  }
}
