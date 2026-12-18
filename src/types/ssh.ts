/**
 * SSH tunnel-related types and interfaces
 */

import type { Client as SSHClient } from 'ssh2';
import type * as net from 'net';

// ============================================================================
// SSH Connection Types
// ============================================================================

export interface SSHConnectionConfig {
  host: string;
  port: number;
  username: string;
  agent?: string;
  password?: string;
  privateKey?: Buffer | string;
  passphrase?: string;
  /** Expected host key fingerprint (SHA256:base64, bare base64, or hex). When set, the host key is pinned. */
  hostFingerprint?: string;
  /** Reject unknown/unpinned host keys (default true = fail secure). */
  strictHostKeyChecking?: boolean;
}

export interface SSHForwardConfig {
  sourceHost: string;
  sourcePort: number;
  destinationHost: string;
  destinationPort: number;
}

export interface SSHTunnelInfo {
  server: net.Server;
  connection: SSHClient;
  localPort: number;
  localHost: string;
  isActive: boolean;
}

export interface SSHTunnelCreateOptions {
  sshConfig: SSHConnectionConfig;
  forwardConfig: SSHForwardConfig;
  localPort?: number; // 0 for auto-assignment
  localHost?: string; // Bind address for the local tunnel server (default: '127.0.0.1')
}

/** The reasons these settings cannot open a tunnel. Empty when they can. */
export function validateSSHConfig(config: SSHConnectionConfig): string[] {
  const errors: string[] = [];
  if (!config.host?.trim()) errors.push('SSH host is required');
  if (!config.port || config.port < 1 || config.port > 65535)
    errors.push('SSH port must be between 1 and 65535');
  if (!config.username?.trim()) errors.push('SSH username is required');
  if (!config.password && !config.privateKey && !config.agent)
    errors.push('Either password or private key must be provided');
  return errors;
}
