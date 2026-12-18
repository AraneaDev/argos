import { jest } from '@jest/globals';
import * as net from 'net';
import { Client } from 'ssh2';
import { once } from 'node:events';
import { PortManager } from '../../src/utils/port-manager.js';
import { EnhancedSSHTunnelManager } from '../../src/classes/EnhancedSSHTunnelManager.js';
import type { SSHTunnelCreateOptions } from '../../src/types/index.js';

async function occupy(port: number) {
  const server = net.createServer().listen(port, '127.0.0.1');
  await once(server, 'listening');
  return () => new Promise((resolve) => server.close(resolve));
}

describe('PortManager', () => {
  const ports = PortManager.getInstance();
  const taken: number[] = [];
  const assign = async (requested: number | undefined, databasePort = 0) => {
    const port = await ports.assignPort(requested, databasePort);
    taken.push(port);
    return port;
  };

  afterEach(() => {
    for (const port of taken.splice(0)) ports.releasePort(port);
  });

  it('gives the requested port when it is free', async () => {
    expect(await assign(45010)).toBe(45010);
  });

  it('gives another port when the requested one is in use', async () => {
    const release = await occupy(45011);
    try {
      expect(await assign(45011)).not.toBe(45011);
    } finally {
      await release();
    }
  });

  it('stays close to a known database port', async () => {
    const near = [4306, 3406, 3316, 3307, 3308, 3309];
    expect(near).toContain(await assign(undefined, 3306));
  });

  it('picks from 30000 to 40000 for any other port', async () => {
    const port = await assign(undefined, 15432);
    expect(port).toBeGreaterThanOrEqual(30000);
    expect(port).toBeLessThanOrEqual(40000);
  });

  it('never hands out the same port twice, also in parallel', async () => {
    const given = await Promise.all(Array.from({ length: 5 }, () => assign(45012, 3306)));
    expect(new Set(given).size).toBe(5);
    expect(given).toContain(45012);
  });

  it('hands out a released port again', async () => {
    await assign(45013);
    ports.releasePort(45013);
    expect(await assign(45013)).toBe(45013);
  });
});

// Mock ssh2 Client for tunnel creation tests
class MockSSHClient {
  private handlers: Record<string, ((...args: unknown[]) => void)[]> = {};
  public connectCalled = false;
  public connectOptions: any = null;
  public endCalled = false;
  public _sock = true;
  public destroyed = false;

  on(event: string, handler: (...args: unknown[]) => void): this {
    if (!this.handlers[event]) this.handlers[event] = [];
    this.handlers[event].push(handler);
    return this;
  }

  listenerCount(event: string): number {
    return (this.handlers[event] || []).length;
  }

  emit(event: string, ...args: any[]): void {
    const handlers = this.handlers[event] || [];
    handlers.forEach((h) => h(...args));
  }

  connect(options: any): void {
    this.connectCalled = true;
    this.connectOptions = options;
    // Simulate async ready event by default
    setTimeout(() => this.emit('ready'), 10);
  }

  end(): void {
    this.endCalled = true;
  }

  forwardOut(
    srcHost: string,
    srcPort: number,
    dstHost: string,
    dstPort: number,
    cb: (error: Error | null, stream: unknown) => void
  ): void {
    // Mock stream
    const mockStream = {
      pipe: jest.fn().mockReturnThis(),
      on: jest.fn().mockReturnThis(),
      close: jest.fn(),
    };
    cb(null, mockStream);
  }
}

// Helper to create valid SSH tunnel options
function createValidTunnelOptions(
  overrides?: Partial<SSHTunnelCreateOptions>
): SSHTunnelCreateOptions {
  return {
    sshConfig: {
      host: 'bastion.example.com',
      port: 22,
      username: 'deploy',
      password: 'secret',
    },
    forwardConfig: {
      sourceHost: '127.0.0.1',
      sourcePort: 0,
      destinationHost: 'db.internal.com',
      destinationPort: 3306,
    },
    localPort: 0,
    ...overrides,
  };
}

describe('EnhancedSSHTunnelManager', () => {
  let manager: EnhancedSSHTunnelManager;

  const useClient = (client = new MockSSHClient()) => {
    jest.mocked(Client).mockImplementationOnce(() => client as unknown as jest.Mocked<Client>);
    return client;
  };

  beforeEach(() => {
    manager = new EnhancedSSHTunnelManager();
  });

  afterEach(async () => {
    await manager.closeAllTunnels();
  });

  it.each([
    ['host', { host: '' }, 'SSH host is required'],
    ['username', { username: ' ' }, 'SSH username is required'],
    ['port', { port: 70000 }, 'SSH port must be between 1 and 65535'],
    ['credential', { password: undefined }, 'Either password or private key'],
  ])('refuses settings without a valid %s', async (_name, change, message) => {
    const options = createValidTunnelOptions();
    Object.assign(options.sshConfig, change);
    await expect(manager.createTunnel('db', options)).rejects.toThrow(message);
    expect(manager.hasTunnel('db')).toBe(false);
  });

  it('opens a tunnel, reports it, and frees its port on close', async () => {
    const client = useClient();
    const tunnel = await manager.createTunnel('db', createValidTunnelOptions({ localPort: 45020 }));
    expect(tunnel).toMatchObject({ localPort: 45020, localHost: '127.0.0.1', isActive: true });
    expect(manager.getTunnel('db')).toBe(tunnel);
    expect(manager.isConnected('db')).toBe(true);
    await manager.closeTunnel('db');
    expect(client.endCalled).toBe(true);
    expect(manager.hasTunnel('db')).toBe(false);
    expect(manager.isConnected('db')).toBe(false);
    await (
      await occupy(45020)
    )();
  });

  it('replaces a tunnel with the same name', async () => {
    const first = useClient();
    await manager.createTunnel('db', createValidTunnelOptions());
    useClient();
    await manager.createTunnel('db', createValidTunnelOptions());
    expect(first.endCalled).toBe(true);
    expect(manager.isConnected('db')).toBe(true);
  });

  it.each(['error', 'end', 'close'])('is no longer connected after an SSH %s', async (event) => {
    const client = useClient();
    await manager.createTunnel('db', createValidTunnelOptions());
    client.emit(event, new Error('lost'));
    expect(manager.isConnected('db')).toBe(false);
    expect(manager.hasTunnel('db')).toBe(true);
  });

  it('reports an SSH failure, ends the client and frees the port', async () => {
    const client = useClient();
    jest.spyOn(client, 'connect').mockImplementation(() => {
      setTimeout(() => client.emit('error', new Error('auth failed')), 1);
    });
    const options = createValidTunnelOptions({ localPort: 45021 });
    await expect(manager.createTunnel('db', options)).rejects.toThrow(
      'SSH connection failed: auth failed'
    );
    expect(client.endCalled).toBe(true);
    useClient();
    expect((await manager.createTunnel('db', options)).localPort).toBe(45021);
  });

  it('closing an unknown tunnel does nothing', async () => {
    await expect(manager.closeTunnel('missing')).resolves.toBeUndefined();
    expect(manager.getTunnel('missing')).toBeUndefined();
  });

  it('destroys a stalled forward and permits reopening the same listener', async () => {
    const ssh = new MockSSHClient();
    jest.spyOn(ssh, 'forwardOut').mockImplementation(() => undefined);
    jest.mocked(Client).mockImplementationOnce(() => ssh as unknown as jest.Mocked<Client>);
    let socket: net.Socket | undefined;
    try {
      const first = await manager.createTunnel('db', createValidTunnelOptions());
      const accepted = once(first.server, 'connection');
      socket = net.connect(first.localPort, '127.0.0.1');
      const [peer] = await accepted;
      await manager.closeAllTunnels();
      expect(peer.destroyed).toBe(true);
      expect(manager.hasTunnel('db')).toBe(false);
      jest
        .mocked(Client)
        .mockImplementationOnce(() => new MockSSHClient() as unknown as jest.Mocked<Client>);
      const second = await manager.createTunnel(
        'db',
        createValidTunnelOptions({ localPort: first.localPort })
      );
      expect(second.localPort).toBe(first.localPort);
      first.connection.emit('end');
      expect(second.isActive).toBe(true);
    } finally {
      socket?.destroy();
      await manager.closeAllTunnels();
    }
  }, 15000);
});
