import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openStores } from '../../src/storage/stores.js';
import { writeSecurityEvent } from '../../src/utils/audit-logger.js';

test('the managed audit stores fixed identifiers and decisions without query material', async () => {
  const home = mkdtempSync(join(tmpdir(), 'argos-audit-'));
  const stores = await openStores(home);
  try {
    const event = {
      action: 'execution',
      decision: 'completed',
      session: 'session-1',
      request: 'SELECT secret',
      query: 'sensitive',
      params: ['sensitive'],
    } as const;
    writeSecurityEvent(stores.config, event);
    const entries = stores.config.entries('audit:');
    expect(entries).toHaveLength(1);
    expect(entries[0][1]).toMatchObject({
      action: 'execution',
      decision: 'completed',
      session: 'session-1',
      request: 'unknown',
    });
    expect(JSON.stringify(entries)).not.toMatch(/sensitive|secret/i);
  } finally {
    stores.close();
    rmSync(home, { recursive: true, force: true });
  }
});
