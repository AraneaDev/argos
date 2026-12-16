import { randomUUID } from 'node:crypto';
import type { SecretRef } from '../credentials/providers.js';
import type { References, SshProfile } from '../management/references.js';

/**
 * One controller per management session. Only trusted protected entry calls
 * createCredential directly. No secret value is retained in the review.
 */
export function referenceForm(manager: References) {
  let pending:
    | { id: string; revision: number; token: string; replacement?: SecretRef | SshProfile }
    | undefined;
  function review(id: string, replacement?: SecretRef | SshProfile) {
    pending = undefined;
    const impact = manager.review(id);
    const checked =
      replacement === undefined ? undefined : manager.validateReplacement(id, replacement);
    const token = randomUUID();
    pending = { token, id, revision: impact.revision, replacement: structuredClone(checked) };
    return { ...impact, token, replacement: checked, action: checked ? 'replace' : 'remove' };
  }
  async function confirm(token: string) {
    const current = pending;
    pending = undefined;
    if (!current || token !== current.token) throw Error('Review again');
    const { id, revision, replacement } = current;
    if (replacement) return manager.replaceReference(id, revision, replacement);
    await manager.remove(id, revision);
    return [];
  }
  return {
    view: () => ({ ...manager.catalog(), revision: manager.revision() }),
    createCredential: manager.createCredential,
    createProfile: manager.createProfile,
    review,
    confirm,
    cancel() {
      pending = undefined;
    },
  };
}
