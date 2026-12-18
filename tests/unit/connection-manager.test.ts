import { ConnectionManager } from '../../src/classes/ConnectionManager.js';
import type { EnhancedSSHTunnelManager } from '../../src/classes/EnhancedSSHTunnelManager.js';
import type { DatabaseConfig } from '../../src/types/database.js';
import { MockDatabaseFactory } from '../fixtures/mock-databases.js';
import { TestConfigFixtures } from '../fixtures/test-configs.js';

const ID = 'db';
const TUNNEL = { localHost: '127.0.0.1', localPort: 12345 };

describe('ConnectionManager', () => {
  let tunnels: jest.Mocked<EnhancedSSHTunnelManager>;
  let manager: ConnectionManager;

  beforeEach(() => {
    tunnels = {
      createTunnel: jest.fn().mockResolvedValue(TUNNEL),
      closeTunnel: jest.fn().mockResolvedValue(undefined),
      getTunnel: jest.fn(),
      isConnected: jest.fn().mockReturnValue(false),
      hasTunnel: jest.fn().mockReturnValue(false),
    } as unknown as jest.Mocked<EnhancedSSHTunnelManager>;
  });

  afterEach(async () => {
    await manager.closeAllConnections();
  });

  function create(config: DatabaseConfig, signal = new AbortController().signal) {
    const resolve = jest.fn(async () => config);
    manager = new ConnectionManager(tunnels, { id: ID, signal, resolve });
    manager.initialize({ [ID]: config });
    return { resolve };
  }

  function useAdapter(adapter: object) {
    return jest.spyOn(manager as any, 'createAdapter').mockReturnValue(adapter);
  }

  describe('opening', () => {
    const config = TestConfigFixtures.validPostgresConfig;

    test('concurrent callers share one attempt and the open connection is reused', async () => {
      const { resolve } = create(config);
      useAdapter(MockDatabaseFactory.createPostgresAdapter(config));
      const [a, b] = await Promise.all([manager.getConnection(ID), manager.getConnection(ID)]);
      expect(a).toBe(b);
      expect(await manager.getConnection(ID)).toBe(a);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(manager.isConnected(ID)).toBe(true);
      expect(manager.getAdapter(ID)).toBeDefined();
    });

    test('refuses a connection it was not made for', async () => {
      create(config);
      await expect(manager.getConnection('other')).rejects.toThrow('revision changed');
    });

    test('refuses a connection whose settings were never registered', async () => {
      create(config);
      manager.initialize({});
      await expect(manager.getConnection(ID)).rejects.toThrow('not registered');
    });

    test('reports a failure without the driver text, and can open again', async () => {
      create(config);
      const adapter = useAdapter(MockDatabaseFactory.createFailingAdapter(config));
      await expect(manager.getConnection(ID)).rejects.toThrow(
        'Connection failed. Run the connection test.'
      );
      expect(manager.isConnected(ID)).toBe(false);
      adapter.mockReturnValue(MockDatabaseFactory.createPostgresAdapter(config));
      await expect(manager.getConnection(ID)).resolves.toBeDefined();
    });

    test('replaces a connection the driver lost', async () => {
      create(config);
      const lost = MockDatabaseFactory.createPostgresAdapter(config);
      const adapter = useAdapter(lost);
      const first = await manager.getConnection(ID);
      jest.spyOn(lost, 'isConnected').mockImplementation(() => {
        throw Error('driver gone');
      });
      expect(manager.isConnected(ID)).toBe(false);
      adapter.mockReturnValue(MockDatabaseFactory.createPostgresAdapter(config));
      expect(await manager.getConnection(ID)).not.toBe(first);
    });

    test('a revision retired while it opens is disposed, never published', async () => {
      const controller = new AbortController();
      create(config, controller.signal);
      const adapter = MockDatabaseFactory.createPostgresAdapter(config);
      const connect = adapter.connect.bind(adapter);
      jest.spyOn(adapter, 'connect').mockImplementation(async () => {
        const connection = await connect();
        controller.abort();
        return connection;
      });
      const disconnect = jest.spyOn(adapter, 'disconnect');
      useAdapter(adapter);
      await expect(manager.getConnection(ID)).rejects.toThrow('revision changed');
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(manager.isConnected(ID)).toBe(false);
      expect(manager.getAdapter(ID)).toBeUndefined();
    });
  });

  describe('SSH', () => {
    const config = TestConfigFixtures.configWithSSH;

    test('revocation while closing a stale tunnel prevents its replacement', async () => {
      const controller = new AbortController();
      create(config, controller.signal);
      useAdapter(MockDatabaseFactory.createPostgresAdapter(config));
      tunnels.hasTunnel.mockReturnValue(true);
      tunnels.closeTunnel.mockImplementation(async () => controller.abort());
      await expect(manager.createConnection(ID)).rejects.toThrow('revision changed');
      expect(tunnels.createTunnel).not.toHaveBeenCalled();
    });

    test('rejects an unsafe bind address before creating the tunnel', async () => {
      create({ ...config, ssh_local_host: '0.0.0.0' });
      await expect(manager.createConnection(ID)).rejects.toThrow(/loopback/);
      expect(tunnels.createTunnel).not.toHaveBeenCalled();
    });

    test('drains the pool once before waiting for SSH sockets during overlapping shutdown', async () => {
      create({ ...config, ssh_local_host: 'localhost' });
      const events: string[] = [];
      const adapter = MockDatabaseFactory.createPostgresAdapter(config);
      Object.assign(adapter, { destroyPool: async () => events.push('pool') });
      tunnels.closeTunnel.mockImplementation(async () => {
        events.push('ssh');
      });
      useAdapter(adapter);
      await manager.createConnection(ID);
      await Promise.all([manager.closeAllConnections(), manager.closeAllConnections()]);
      expect(events).toEqual(['pool', 'ssh']);
      expect(tunnels.createTunnel.mock.calls[0][1].localHost).toBe('127.0.0.1');
    });

    test('reuses a working tunnel', async () => {
      create(config);
      useAdapter(MockDatabaseFactory.createPostgresAdapter(config));
      tunnels.isConnected.mockReturnValue(true);
      tunnels.getTunnel.mockReturnValue(TUNNEL as never);
      await manager.getConnection(ID);
      expect(tunnels.createTunnel).not.toHaveBeenCalled();
    });

    test('replaces a broken tunnel', async () => {
      create(config);
      useAdapter(MockDatabaseFactory.createPostgresAdapter(config));
      tunnels.hasTunnel.mockReturnValue(true);
      await manager.getConnection(ID);
      expect(tunnels.closeTunnel).toHaveBeenCalledTimes(1);
      expect(tunnels.createTunnel).toHaveBeenCalledTimes(1);
    });

    test('closes the tunnel when the database refuses', async () => {
      create(config);
      useAdapter(MockDatabaseFactory.createFailingAdapter(config));
      await expect(manager.getConnection(ID)).rejects.toThrow('Connection failed');
      expect(tunnels.closeTunnel).toHaveBeenCalled();
    });

    test('a failed tunnel does not quote the SSH error', async () => {
      create(config);
      useAdapter(MockDatabaseFactory.createPostgresAdapter(config));
      tunnels.createTunnel.mockRejectedValue(new Error('SSH auth failed for jump'));
      const failure = await manager.getConnection(ID).catch((error: Error) => error);
      expect((failure as Error).message).toBe('Connection failed. Run the connection test.');
    });

    test('points the adapter at the tunnel, keeping the real host for TLS', async () => {
      const host = 'myserver.postgres.database.azure.com';
      create({ ...config, host });
      const built: DatabaseConfig[] = [];
      jest.spyOn(manager as any, 'createAdapter').mockImplementation((value) => {
        built.push(value as DatabaseConfig);
        return MockDatabaseFactory.createPostgresAdapter(value as DatabaseConfig);
      });
      await manager.getConnection(ID);
      expect(built.at(-1)).toMatchObject({
        host: '127.0.0.1',
        port: 12345,
        tls_servername: host,
      });
    });

    test('never tunnels SQLite', async () => {
      const sqlite = {
        ...TestConfigFixtures.validSqliteConfig,
        ssh_host: 'bastion',
        ssh_username: 'u',
        ssh_password: 'p',
      };
      create(sqlite);
      useAdapter(MockDatabaseFactory.createSqliteAdapter(sqlite));
      await manager.getConnection(ID);
      expect(tunnels.createTunnel).not.toHaveBeenCalled();
    });
  });

  describe('closing', () => {
    const config = TestConfigFixtures.validPostgresConfig;

    test('closes pool and tunnel even when the driver fails to disconnect', async () => {
      create(config);
      const adapter = MockDatabaseFactory.createPostgresAdapter(config);
      const destroyPool = jest.fn().mockResolvedValue(undefined);
      Object.assign(adapter, { destroyPool });
      jest.spyOn(adapter, 'disconnect').mockRejectedValue(Error('already closed'));
      useAdapter(adapter);
      await manager.getConnection(ID);
      await manager.closeConnection(ID);
      expect(destroyPool).toHaveBeenCalledTimes(1);
      expect(tunnels.closeTunnel).toHaveBeenCalledTimes(1);
      expect(manager.isConnected(ID)).toBe(false);
    });

    test('closeAllConnections waits for a connection that is still opening', async () => {
      create(config);
      const adapter = MockDatabaseFactory.createPostgresAdapter(config);
      const disconnect = jest.spyOn(adapter, 'disconnect');
      useAdapter(adapter);
      const opening = manager.getConnection(ID);
      await manager.closeAllConnections();
      await opening;
      expect(disconnect).toHaveBeenCalledTimes(1);
    });
  });

  describe('ping', () => {
    test('opens the connection and asks the database', async () => {
      const config = TestConfigFixtures.validPostgresConfig;
      create(config);
      const adapter = MockDatabaseFactory.createPostgresAdapter(config);
      const execute = jest.spyOn(adapter, 'executeQuery');
      useAdapter(adapter);
      await manager.ping(ID);
      expect(execute).toHaveBeenCalledWith(expect.anything(), 'SELECT 1');
    });

    test('gives up after the query timeout', async () => {
      const config = { ...TestConfigFixtures.validPostgresConfig, query_timeout: 100 };
      create(config);
      const adapter = MockDatabaseFactory.createPostgresAdapter(config);
      jest.spyOn(adapter, 'executeQuery').mockReturnValue(new Promise(() => undefined));
      useAdapter(adapter);
      await expect(manager.ping(ID)).rejects.toThrow('Timed out after 100ms');
    });
  });

  describe('privilege check', () => {
    const WRITER = {
      canWrite: true,
      principal: 'dbo',
      reasons: ['db_owner'],
      notes: [],
      checkedAt: '2026-10-30T00:00:00.000Z',
    };
    const READER = { ...WRITER, canWrite: false, principal: 'reader', reasons: [] };
    const start = (extra: Partial<DatabaseConfig>, probe: () => Promise<unknown>) => {
      const config = { ...TestConfigFixtures.validPostgresConfig, select_only: true, ...extra };
      create(config);
      const adapter = MockDatabaseFactory.createPostgresAdapter(config);
      const spy = jest.spyOn(adapter, 'probePrivileges').mockImplementation(probe as never);
      useAdapter(adapter);
      return { adapter, spy };
    };

    test('checks a SELECT only connection once and remembers the result', async () => {
      const { spy } = start({}, async () => WRITER);
      await manager.getConnection(ID);
      await manager.getConnection(ID);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(manager.getPrivileges(ID)).toEqual(WRITER);
    });

    test('does not check a connection that may write', async () => {
      const { spy } = start({ select_only: false }, async () => WRITER);
      await manager.getConnection(ID);
      expect(spy).not.toHaveBeenCalled();
      expect(manager.getPrivileges(ID)).toBeUndefined();
    });

    test('keeps the connection when the check fails, and stores the sanitized failure', async () => {
      start({}, async () => {
        throw Error('connect to postgres://admin:hunter2@db:5432/app failed, password=hunter2');
      });
      await expect(manager.getConnection(ID)).resolves.toBeDefined();
      const stored = JSON.stringify(manager.getPrivileges(ID));
      expect(stored).not.toContain('hunter2');
      expect(stored).toContain('<connection_string>');
    });

    test.each([
      ['can write', async () => WRITER],
      [
        'could not be checked',
        async () => {
          throw Error('no privilege probe');
        },
      ],
    ])('require_readonly_role refuses a role that %s', async (_name, probe) => {
      const { adapter } = start({ require_readonly_role: true }, probe);
      const disconnect = jest.spyOn(adapter, 'disconnect');
      await expect(manager.getConnection(ID)).rejects.toThrow('Connection failed');
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(manager.isConnected(ID)).toBe(false);
    });

    test('require_readonly_role publishes nothing while the check runs', async () => {
      let answer!: (probe: unknown) => void;
      const { spy } = start(
        { require_readonly_role: true },
        () => new Promise((resolve) => (answer = resolve))
      );
      const connecting = manager.getConnection(ID);
      for (let i = 0; i < 200 && !spy.mock.calls.length; i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      expect(spy).toHaveBeenCalledTimes(1);
      expect(manager.isConnected(ID)).toBe(false);
      answer(READER);
      await expect(connecting).resolves.toBeDefined();
      expect(manager.isConnected(ID)).toBe(true);
    });
  });
});
