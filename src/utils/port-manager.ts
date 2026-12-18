import * as net from 'node:net';

const MIN_PORT = 30000;
const MAX_PORT = 40000;
const MAX_ATTEMPTS = 20;
/** Offsets from a well-known database port that give an easily recognised local port. */
const OFFSETS = [1000, 100, 10, 1, 2, 3];
const DATABASE_PORTS = [3306, 5432, 1433];

/** Assign local ports to SSH tunnels. Shared, so two tunnels never pick the same one. */
export class PortManager {
  private static instance: PortManager;
  private readonly reserved = new Set<number>();

  /** The instance every tunnel manager shares. */
  static getInstance(): PortManager {
    PortManager.instance ??= new PortManager();
    return PortManager.instance;
  }

  /**
   * Reserve a free local port: the requested one, else one next to the database's own port,
   * else a random one.
   */
  async assignPort(requested: number | undefined, databasePort: number): Promise<number> {
    const candidates = [
      ...(requested ? [requested] : []),
      ...(DATABASE_PORTS.includes(databasePort) ? OFFSETS.map((n) => databasePort + n) : []),
      ...Array.from(
        { length: MAX_ATTEMPTS },
        () => MIN_PORT + Math.floor(Math.random() * (MAX_PORT - MIN_PORT + 1))
      ),
    ];
    for (const port of candidates) {
      if (this.reserved.has(port)) continue;
      // Reserve before probing, so a parallel assignment cannot pass the same check.
      this.reserved.add(port);
      if (await this.isPortAvailable(port)) return port;
      this.reserved.delete(port);
    }
    throw new Error(`Failed to find an available port after ${candidates.length} attempts`);
  }

  /** Make a port available again. */
  releasePort(port: number): void {
    this.reserved.delete(port);
  }

  private isPortAvailable(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
  }
}
