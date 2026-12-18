/** SSH tunnels from a local port to the database host, one per connection revision. */

import { Client as SSHClient, type ConnectConfig } from 'ssh2';
import { createHash } from 'crypto';
import * as net from 'net';
import * as fs from 'fs';
import { stat } from 'node:fs/promises';
import { closeBy, closeDeadline } from '../utils/close-deadline.js';
import type { SSHTunnelInfo, SSHTunnelCreateOptions, SSHConnectionConfig } from '../types/index.js';
import { validateSSHConfig } from '../types/index.js';
import { ConfigurationError, ConnectionError } from '../utils/error-handler.js';
import { PortManager } from '../utils/port-manager.js';

const TUNNEL_TIMEOUT = 45000;

async function checkKeyFilePermissions(keyPath: string): Promise<void> {
  const s = await stat(keyPath);
  const mode = s.mode & 0o777;
  if (mode & 0o077) {
    throw new ConfigurationError(
      `SSH private key '${keyPath}' has group or other permissions (mode ${mode.toString(8)}). Fix with: chmod 600 <keyfile>`
    );
  }
}

/** Open, look up and close tunnels. */
export class EnhancedSSHTunnelManager {
  private readonly forwards = new WeakMap<net.Server, Set<net.Socket>>();
  private readonly tunnels = new Map<string, SSHTunnelInfo>();
  private readonly closing = new Map<string, Promise<void>>();
  private readonly portManager = PortManager.getInstance();

  /** Whether a tunnel with this name is registered, working or not. */
  hasTunnel(dbName: string): boolean {
    return this.tunnels.has(dbName);
  }

  /** The registered tunnel. */
  getTunnel(dbName: string): SSHTunnelInfo | undefined {
    return this.tunnels.get(dbName);
  }

  /** Whether the tunnel exists and neither its SSH connection nor its listener has failed. */
  isConnected(dbName: string): boolean {
    return this.tunnels.get(dbName)?.isActive ?? false;
  }

  /** Open a tunnel, replacing an existing one with the same name. */
  async createTunnel(dbName: string, options: SSHTunnelCreateOptions): Promise<SSHTunnelInfo> {
    try {
      const errors = validateSSHConfig(options.sshConfig);
      if (errors.length)
        throw new ConnectionError(
          `Invalid SSH configuration for '${dbName}': ${errors.join(', ')}`,
          {
            database: dbName,
            errors,
          }
        );
      if (this.tunnels.has(dbName)) await this.closeTunnel(dbName);
      // Build and permission-check the SSH options before a port is reserved.
      const connectOptions = await this.buildSSHConnectOptions(options.sshConfig);
      const port = await this.portManager.assignPort(
        options.localPort,
        options.forwardConfig.destinationPort
      );
      try {
        return await this.establishTunnel(dbName, options, connectOptions, port);
      } catch (error) {
        this.portManager.releasePort(port);
        throw error;
      }
    } catch (error) {
      if (error instanceof ConnectionError) throw error;
      const message = (error as Error).message;
      throw new ConnectionError(
        `Failed to create enhanced SSH tunnel for '${dbName}': ${message}`,
        {
          database: dbName,
          originalError: message,
        }
      );
    }
  }

  /** Close one tunnel and free its port. Concurrent callers share one shutdown. */
  async closeTunnel(dbName: string, deadline = closeDeadline()): Promise<void> {
    const existing = this.closing.get(dbName);
    if (existing) return existing;
    const pending = this.shutdownTunnel(dbName, deadline).finally(() => {
      this.closing.delete(dbName);
    });
    this.closing.set(dbName, pending);
    return pending;
  }

  private async shutdownTunnel(dbName: string, deadline: number): Promise<void> {
    const tunnel = this.tunnels.get(dbName);
    if (!tunnel) return;
    try {
      await closeBy(
        deadline,
        new Promise<void>((resolve, reject) => {
          tunnel.server.close((error) => (error ? reject(error) : resolve()));
        })
      );
    } catch {
      // Already closed or past the deadline. The sockets below are destroyed either way.
    } finally {
      // server.close stops accepting immediately, but a stalled forward can
      // keep its callback pending forever. Destroy only this listener's sockets.
      for (const socket of this.forwards.get(tunnel.server) ?? []) socket.destroy();
      this.forwards.delete(tunnel.server);
      this.portManager.releasePort(tunnel.localPort);
      this.tunnels.delete(dbName);
      tunnel.connection.end();
    }
  }

  /** Close every tunnel. */
  async closeAllTunnels(): Promise<void> {
    await Promise.all(Array.from(this.tunnels.keys(), (name) => this.closeTunnel(name)));
  }

  private establishTunnel(
    dbName: string,
    options: SSHTunnelCreateOptions,
    connectOptions: ConnectConfig,
    port: number
  ): Promise<SSHTunnelInfo> {
    return new Promise<SSHTunnelInfo>((resolve, reject) => {
      const sshClient = new SSHClient();
      const timer = setTimeout(() => {
        sshClient.end();
        reject(
          new Error(`SSH tunnel creation timed out after ${TUNNEL_TIMEOUT / 1000}s for '${dbName}'`)
        );
      }, TUNNEL_TIMEOUT);
      const fail = (message: string) => {
        clearTimeout(timer);
        sshClient.end();
        reject(new Error(message));
      };

      sshClient.on('ready', () => {
        const { server, forwards } = this.createForwardServer(sshClient, options);
        this.forwards.set(server, forwards);
        const localHost = options.localHost ?? '127.0.0.1';
        server.on('error', (error) => fail(`SSH tunnel server failed: ${error.message}`));
        server.listen(port, localHost, () => {
          clearTimeout(timer);
          const tunnel: SSHTunnelInfo = {
            server,
            connection: sshClient,
            localPort: port,
            localHost,
            isActive: true,
          };
          this.tunnels.set(dbName, tunnel);
          const inactive = () => {
            tunnel.isActive = false;
          };
          sshClient.on('error', inactive).on('end', inactive).on('close', inactive);
          server.on('error', inactive).on('close', inactive);
          resolve(tunnel);
        });
      });

      sshClient.on('error', (error) => fail(`SSH connection failed: ${error.message}`));
      sshClient.connect(connectOptions);
    });
  }

  /** A local listener that forwards every accepted socket through the SSH connection. */
  private createForwardServer(sshClient: SSHClient, { forwardConfig }: SSHTunnelCreateOptions) {
    const forwards = new Set<net.Socket>();
    const server = net.createServer((clientSocket) => {
      forwards.add(clientSocket);
      clientSocket.once('close', () => forwards.delete(clientSocket));
      clientSocket.on('error', () => clientSocket.destroy());

      sshClient.forwardOut(
        forwardConfig.sourceHost,
        forwardConfig.sourcePort,
        forwardConfig.destinationHost,
        forwardConfig.destinationPort,
        (err, sshStream) => {
          if (err) {
            clientSocket.end();
            return;
          }
          if (clientSocket.destroyed) {
            sshStream.close();
            return;
          }
          clientSocket.pipe(sshStream);
          sshStream.pipe(clientSocket);
          sshStream.on('close', () => clientSocket.end());
          sshStream.on('error', () => clientSocket.end());
          clientSocket.on('close', () => sshStream.close());
        }
      );
    });
    return { server, forwards };
  }

  private async buildSSHConnectOptions(config: SSHConnectionConfig): Promise<ConnectConfig> {
    const connectOptions: ConnectConfig = {
      host: config.host,
      port: config.port,
      username: config.username,
      readyTimeout: 30000,
      keepaliveInterval: 10000, // Send keepalive every 10 seconds
      keepaliveCountMax: 3, // Max 3 failed keepalives before disconnect
      algorithms: {
        kex: [
          'curve25519-sha256',
          'curve25519-sha256@libssh.org',
          'ecdh-sha2-nistp256',
          'ecdh-sha2-nistp384',
          'ecdh-sha2-nistp521',
          'diffie-hellman-group14-sha256',
          'diffie-hellman-group16-sha512',
        ],
        cipher: [
          'aes128-gcm',
          'aes128-gcm@openssh.com',
          'aes256-gcm',
          'aes256-gcm@openssh.com',
          'aes128-ctr',
          'aes192-ctr',
          'aes256-ctr',
        ],
        // SHA-1 HMACs dropped — they are downgrade-attack fodder and no longer needed.
        hmac: ['hmac-sha2-256', 'hmac-sha2-512'],
      },
    };

    // Verify the remote host key. Without a hostVerifier, ssh2 accepts ANY host key,
    // leaving the tunnel open to a man-in-the-middle. Fail secure by default.
    connectOptions.hostVerifier = (key: Buffer): boolean => {
      const sha256Hex = createHash('sha256').update(key).digest('hex');
      const sha256B64 = createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
      const openssh = `SHA256:${sha256B64}`;

      const pinned = config.hostFingerprint?.trim();
      if (pinned) {
        const norm = (s: string) =>
          s
            .trim()
            .replace(/^SHA256:/i, '')
            .replace(/[:=]/g, '')
            .toLowerCase();
        const candidates = [openssh, sha256B64, sha256Hex].map(norm);
        if (candidates.includes(norm(pinned))) {
          return true;
        }
        return false;
      }

      // No fingerprint pinned. Strict checking (the default) refuses to proceed.
      if (config.strictHostKeyChecking === false) {
        return true;
      }
      return false;
    };

    if (config.agent) {
      connectOptions.agent = config.agent;
    } else if (config.password) {
      connectOptions.password = config.password;
    } else if (config.privateKey) {
      try {
        if (typeof config.privateKey === 'string') {
          // Check if it's a file path or the key content
          if (config.privateKey.includes('-----BEGIN') || !fs.existsSync(config.privateKey)) {
            // It's the key content
            connectOptions.privateKey = config.privateKey;
          } else {
            // It's a file path
            await checkKeyFilePermissions(config.privateKey as string);
            connectOptions.privateKey = fs.readFileSync(config.privateKey);
          }
        } else {
          connectOptions.privateKey = config.privateKey;
        }

        if (config.passphrase) {
          connectOptions.passphrase = config.passphrase;
        }
      } catch (error) {
        throw new Error(`Failed to read SSH private key: ${(error as Error).message}`, {
          cause: error,
        });
      }
    }

    return connectOptions;
  }
}
