jest.unmock('pg');
import { Client } from 'pg';
import { ConnectionManager } from '../../../src/classes/ConnectionManager.js';
import { EnhancedSSHTunnelManager } from '../../../src/classes/EnhancedSSHTunnelManager.js';
import { PostgreSQLAdapter } from '../../../src/database/adapters/postgresql.js';

const config = {
  type: 'postgresql' as const,
  host: 'localhost',
  port: 5432,
  database: 'app',
  username: 'test',
  password: 'fake',
  select_only: false,
};

beforeEach(() => {
  // Retain pg-pool's real error listener handoff during checkout and release.
  jest
    .spyOn(Client.prototype, 'connect')
    .mockImplementation((done) => (done as (error: Error | null) => void)(null));
});
afterEach(() => jest.restoreAllMocks());

test('a disconnect while checked out is contained and only the next request reopens', async () => {
  const manager = new ConnectionManager(new EnhancedSSHTunnelManager(), undefined, undefined, {
    id: 'db',
    signal: new AbortController().signal,
    maxBatchSize: 1,
    resolve: async () => config,
  });
  manager.initialize({ db: config });
  try {
    const { connection } = await manager.getConnection('db');
    const client = connection as Client;
    expect(manager.isConnected('db')).toBe(true);
    expect(() => client.emit('error', Error('connection lost'))).not.toThrow();
    expect(manager.isConnected('db')).toBe(false);
    expect(Client.prototype.connect).toHaveBeenCalledTimes(1);
    const [a, b] = await Promise.all([manager.getConnection('db'), manager.getConnection('db')]);
    expect(a.connection).not.toBe(connection);
    expect(b.connection).toBe(a.connection);
    expect(Client.prototype.connect).toHaveBeenCalledTimes(2);
  } finally {
    await manager.closeAllConnections();
  }
});

test('a dropped idle client is evicted without an unhandled pool error', async () => {
  const adapter = new PostgreSQLAdapter(config);
  try {
    const client = await adapter.connect();
    await adapter.disconnect(client);
    expect(() => (client as Client).emit('error', Error('idle loss'))).not.toThrow();
    const next = await adapter.connect();
    await adapter.disconnect(next);
    expect(next).not.toBe(client);
  } finally {
    await adapter.destroyPool();
  }
});
