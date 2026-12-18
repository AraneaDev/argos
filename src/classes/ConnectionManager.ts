import { managedSshBind } from '../utils/managed-ssh.js';
import { closeBy, closeDeadline } from '../utils/close-deadline.js';
import type { DatabaseConfig, ConnectionInfo, DatabaseConnection } from '../types/index.js';
import { ConnectionError } from '../types/index.js';
import type { DatabaseAdapter } from '../database/adapters/index.js';
import { AdapterFactory } from '../database/adapters/index.js';
import type { EnhancedSSHTunnelManager } from './EnhancedSSHTunnelManager.js';
import { sanitizeError } from '../utils/error-handler.js';
import { isPrivilegeReport, type PrivilegeProbe } from '../database/privileges.js';

/** The one connection revision a manager serves. */
export interface ManagedConnection {
  id: string;
  signal: AbortSignal;
  resolve: () => Promise<DatabaseConfig>;
  diagnostic?: (stage: 'ssh' | 'tls-required' | 'connected' | 'failed', error?: unknown) => void;
}

const number = (value: number | string | undefined, fallback: number) =>
  typeof value === 'number' ? value : parseInt(String(value || fallback), 10);

/** Open, hand out and retire the physical connection of one managed revision. */
export class ConnectionManager {
  private opening?: Promise<ConnectionInfo>;
  private readonly closing = new Map<string, Promise<void>>();
  private readonly connections = new Map<string, ConnectionInfo>();
  private readonly adapters = new Map<string, DatabaseAdapter>();
  private readonly privileges = new Map<string, PrivilegeProbe>();
  private databases: Record<string, DatabaseConfig> = {};

  constructor(
    private readonly sshTunnelManager: EnhancedSSHTunnelManager,
    private readonly managed: ManagedConnection
  ) {}

  private assertCurrent(dbName: string) {
    if (this.managed.signal.aborted || this.managed.id !== dbName)
      throw Error('Connection revision changed');
  }

  /** Tests replace this to avoid a real driver. */
  private createAdapter(config: DatabaseConfig): DatabaseAdapter {
    return AdapterFactory.createAdapter(config);
  }

  /** Register the saved settings. Secrets are resolved only when a connection opens. */
  public initialize(databases: Record<string, DatabaseConfig>): void {
    this.databases = databases;
  }

  /** Open a connection. Concurrent callers share the same attempt. */
  async createConnection(dbName: string): Promise<ConnectionInfo> {
    this.assertCurrent(dbName);
    const closing = this.closing.get(dbName);
    if (closing) {
      await closing;
      this.assertCurrent(dbName);
    }
    // Track direct opens and lazy gets alike so retirement can drain either.
    this.opening ??= this.openConnection(dbName).finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }

  private async openConnection(dbName: string): Promise<ConnectionInfo> {
    let config = await this.managed.resolve();
    this.assertCurrent(dbName);
    if (config.ssh_host)
      config = { ...config, ssh_local_host: managedSshBind(config.ssh_local_host) };
    try {
      const validation = AdapterFactory.validateConfig(config);
      if (!validation.isValid) throw Error('Invalid configuration');
      let adapter = this.createAdapter(config);
      if (config.ssh_host && config.type !== 'sqlite')
        adapter = await this.openTunnel(dbName, config);
      const connection = await this.connect(dbName, config, adapter);
      await this.checkLive(dbName, config, adapter, connection);

      // The database role is the boundary, the filter a second net: check the role once per
      // connection, before the connection is published, so no caller can be handed it while
      // require_readonly_role is still deciding.
      if (config.select_only || this.managed.diagnostic) {
        const probe = await this.runPrivilegeProbe(dbName, adapter, connection);
        if (config.require_readonly_role && !(isPrivilegeReport(probe) && !probe.canWrite)) {
          await this.discardUnpublished(dbName, config, adapter, connection);
          throw Error('Read-only role required');
        }
      }
      await this.checkLive(dbName, config, adapter, connection);

      const connectionInfo: ConnectionInfo = { connection, type: config.type };
      this.connections.set(dbName, connectionInfo);
      this.adapters.set(dbName, adapter);
      return connectionInfo;
    } catch {
      // Driver and tunnel failures may quote the private material they received.
      this.assertCurrent(dbName);
      throw new ConnectionError('Connection failed. Run the connection test.', {
        database: dbName,
      });
    }
  }

  /** Reuse or open the tunnel and return an adapter that connects to its local end. */
  private async openTunnel(dbName: string, config: DatabaseConfig): Promise<DatabaseAdapter> {
    const tunnels = this.sshTunnelManager;
    let tunnel = tunnels.isConnected(dbName) ? tunnels.getTunnel(dbName) : undefined;
    if (!tunnel) {
      if (tunnels.hasTunnel(dbName)) {
        await tunnels.closeTunnel(dbName);
        this.assertCurrent(dbName);
      }
      tunnel = await tunnels.createTunnel(dbName, {
        sshConfig: {
          host: config.ssh_host!,
          port: number(config.ssh_port, 22),
          username: config.ssh_username!,
          agent: config.ssh_agent,
          password: config.ssh_password,
          privateKey: config.ssh_private_key,
          passphrase: config.ssh_passphrase,
          hostFingerprint: config.ssh_host_fingerprint,
          strictHostKeyChecking: config.ssh_strict_host_key_checking,
        },
        forwardConfig: {
          sourceHost: '127.0.0.1',
          sourcePort: 0, // Auto-assign
          destinationHost: config.host!,
          destinationPort: number(config.port, 0),
        },
        localPort: number(config.local_port, 0),
        localHost: config.ssh_local_host,
      });
    }
    this.managed.diagnostic?.('ssh');
    return this.createAdapter({
      ...config,
      host: tunnel.localHost,
      port: tunnel.localPort,
      // The certificate names the database host, not the tunnel's local end.
      ...(config.host ? { tls_servername: config.host } : {}),
    });
  }

  private async connect(
    dbName: string,
    config: DatabaseConfig,
    adapter: DatabaseAdapter
  ): Promise<DatabaseConnection> {
    const { diagnostic } = this.managed;
    try {
      this.assertCurrent(dbName);
      if (diagnostic && adapter.requiresTls()) diagnostic('tls-required');
      const connection = diagnostic
        ? await adapter.connect({ existingOnly: true })
        : ['postgresql', 'postgres'].includes(config.type)
          ? await adapter.connect({ existingOnly: false, managed: true })
          : await adapter.connect();
      diagnostic?.('connected');
      return connection;
    } catch (error) {
      diagnostic?.('failed', error);
      await adapter.destroyPool?.().catch(() => undefined);
      if (config.ssh_host) await this.sshTunnelManager.closeTunnel(dbName);
      throw error;
    }
  }

  /** Dispose a connection whose revision was retired while it opened. */
  private async checkLive(
    dbName: string,
    config: DatabaseConfig,
    adapter: DatabaseAdapter,
    connection: DatabaseConnection
  ) {
    if (!this.managed.signal.aborted) return;
    await this.discardUnpublished(dbName, config, adapter, connection);
    throw Error('Connection revision changed');
  }

  /** Remember the result. A failed probe is stored as such, never thrown. */
  private async runPrivilegeProbe(
    dbName: string,
    adapter: DatabaseAdapter,
    connection: DatabaseConnection
  ): Promise<PrivilegeProbe> {
    let probe: PrivilegeProbe;
    try {
      probe = await this.withQueryTimeout(dbName, () => adapter.probePrivileges(connection));
    } catch (error) {
      // Driver errors can carry hosts, users or connection strings: the stored text reaches clients.
      probe = { error: sanitizeError(error), checkedAt: new Date().toISOString() };
    }
    this.privileges.set(dbName, probe);
    return probe;
  }

  /** Close a connection that was never published: its client, its pool and its tunnel. */
  private async discardUnpublished(
    dbName: string,
    config: DatabaseConfig,
    adapter: DatabaseAdapter,
    connection: DatabaseConnection
  ): Promise<void> {
    await adapter.disconnect(connection).catch(() => undefined);
    await adapter.destroyPool?.().catch(() => undefined);
    if (config.ssh_host) await this.sshTunnelManager.closeTunnel(dbName).catch(() => undefined);
  }

  /** The last privilege check, if one ran. */
  public getPrivileges(dbName: string): PrivilegeProbe | undefined {
    return this.privileges.get(dbName);
  }

  /** Return the open connection, or open one. */
  async getConnection(dbName: string): Promise<ConnectionInfo> {
    this.assertCurrent(dbName);
    const closing = this.closing.get(dbName);
    if (closing) {
      await closing;
      this.assertCurrent(dbName);
    }
    const existing = this.connections.get(dbName);
    if (existing) {
      if (this.isConnected(dbName)) return existing;
      // Only a new acquisition may replace a lost handle. Never replay a query.
      await this.closeConnection(dbName);
      this.assertCurrent(dbName);
    }
    if (!this.databases[dbName]) throw Error(`Database ${dbName} is not registered`);
    return this.createConnection(dbName);
  }

  /** The adapter of the open connection. None once the revision is retired. */
  getAdapter(dbName: string): DatabaseAdapter | undefined {
    if (this.managed.signal.aborted) return undefined;
    return this.adapters.get(dbName);
  }

  /** Whether the handle exists and its driver still considers it open. */
  isConnected(dbName: string): boolean {
    const info = this.connections.get(dbName);
    const adapter = this.adapters.get(dbName);
    if (!info || !adapter) return false;
    try {
      return adapter.isConnected(info.connection);
    } catch {
      return false;
    }
  }

  /** Close the connection, its pool and its tunnel. Concurrent callers share one shutdown. */
  async closeConnection(dbName: string): Promise<void> {
    const existing = this.closing.get(dbName);
    if (existing) return existing;
    const pending = this.shutdownConnection(dbName).finally(() => {
      this.closing.delete(dbName);
    });
    this.closing.set(dbName, pending);
    return pending;
  }

  private async shutdownConnection(dbName: string): Promise<void> {
    const deadline = closeDeadline();
    const info = this.connections.get(dbName);
    const adapter = this.adapters.get(dbName);
    // Every step runs even when an earlier one fails. There is nobody to report a close error to.
    const step = async (work: () => Promise<unknown> | undefined) => {
      try {
        await work();
      } catch {
        /* Continue closing the rest. */
      }
    };
    if (info && adapter) {
      await step(() => closeBy(deadline, adapter.disconnect(info.connection)));
      // Releasing a pooled client leaves its forwarded socket open. Drain the
      // pool before waiting for the local SSH server to finish closing.
      const drained = adapter.destroyPool?.bind(adapter);
      if (drained) await step(() => closeBy(deadline, drained()));
    }
    await step(() => this.sshTunnelManager.closeTunnel(dbName, deadline));
    this.connections.delete(dbName);
    this.adapters.delete(dbName);
  }

  /** Close everything, including a connection that is still opening. */
  async closeAllConnections(): Promise<void> {
    // Retirement aborts first. A late opening disposes its own unpublished
    // connection and tunnel before rejecting. Its caller receives the error.
    if (this.opening) await this.opening.catch(() => undefined);
    await Promise.all(Array.from(this.connections.keys(), (name) => this.closeConnection(name)));
  }

  /** Confirm that the database answers a query. Used by the connection test. */
  async ping(dbName: string): Promise<void> {
    const { connection } = await this.getConnection(dbName);
    const adapter = this.adapters.get(dbName)!;
    await this.withQueryTimeout(dbName, () => adapter.executeQuery(connection, 'SELECT 1'));
  }

  /** Stop waiting after the query timeout. The server enforces its own where it can. */
  private async withQueryTimeout<T>(dbName: string, op: () => Promise<T>): Promise<T> {
    this.assertCurrent(dbName);
    const limit = this.databases[dbName]?.query_timeout ?? 30000;
    let timer!: ReturnType<typeof setTimeout>;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(`Timed out after ${limit}ms`)), limit);
      timer.unref();
    });
    return Promise.race([op(), expired]).finally(() => clearTimeout(timer));
  }
}
