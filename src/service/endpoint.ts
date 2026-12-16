import { execFile, execFileSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import {
  readFileSync,
  writeFileSync,
  renameSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  unlinkSync,
} from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { join, resolve } from 'node:path';
import { connect, createServer, type TlsOptions } from 'node:tls';
import { DatabaseSync } from 'node:sqlite';

const windows = process.platform === 'win32';

// Node's pipe flags cannot express an owner-only DACL. Use Windows PowerShell
// and fail closed if the owner or effective allow list cannot be verified.
function checkWindowsAccess(path: string, action: 'home' | 'bind') {
  const shell = join(
    process.env.SystemRoot!,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `
 $ErrorActionPreference = 'Stop'
 $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
 if ($env:ARGOS_CHECK -eq 'home') {
   $acl = Get-Acl -LiteralPath $env:ARGOS_PATH
 } else {
   $rights = [IO.Pipes.PipeAccessRights]::ReadPermissions
   $rights = $rights -bor [IO.Pipes.PipeAccessRights]::ChangePermissions
   $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', $env:ARGOS_PATH, $rights, [IO.Pipes.PipeOptions]::None, [Security.Principal.TokenImpersonationLevel]::Identification, [IO.HandleInheritability]::None)
   $pipe.Connect(1500)
   $acl = $pipe.GetAccessControl()
 }
 if (!$acl.GetOwner([Security.Principal.SecurityIdentifier]).Equals($sid)) { throw 'Wrong owner' }
 if ($env:ARGOS_CHECK -eq 'bind') {
   $acl = [IO.Pipes.PipeSecurity]::new()
   $acl.SetAccessRuleProtection($true,$false)
   $acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($sid,[IO.Pipes.PipeAccessRights]::FullControl,'Allow'))
   $pipe.SetAccessControl($acl)
   $acl = $pipe.GetAccessControl()
 }
 foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
   if ($rule.AccessControlType -eq 'Allow' -and !$rule.IdentityReference.Equals($sid) -and $rule.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544')) {throw 'Expected private access'}
 }
 `,
  ];
  const options = {
    env: { ...process.env, ARGOS_PATH: path, ARGOS_CHECK: action },

    timeout: 5000,
    windowsHide: true,
  };
  if (action === 'bind') return promisify(execFile)(shell, args, options);
  execFileSync(shell, args, options);
  return;
}

/** Create or validate a private storage directory, rejecting links and shared homes. */
export function ensurePrivateHome(home: string): string {
  const path = resolve(home);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return checkPrivateHome(path);
}

/** Verify an existing private directory without creating one. */
export function checkPrivateHome(path: string) {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) throw new Error('Expected private directory');
  if (windows) checkWindowsAccess(path, 'home');
  else if (stat.uid !== process.getuid!() || stat.mode & 0o077)
    throw new Error('Expected private directory with current owner');
  return realpathSync(path);
}

interface Endpoint {
  path: string;
  key?: Buffer;
}

/** Resolve one endpoint for each private home. */
export function endpoint(home: string): Endpoint {
  if (windows) {
    const file = join(home, 'service.pipe');
    if (!lstatSync(file, { throwIfNoEntry: false })) return { path: '' };
    const { name, key } = JSON.parse(readFileSync(file, 'utf8'));
    if (
      typeof name !== 'string' ||
      typeof key !== 'string' ||
      !/^[a-f0-9]{64}$/.test(key) ||
      !/^argos-[a-f0-9-]{36}$/.test(name)
    )
      throw new Error('Unsafe pipe name');
    return { path: pipePrefix + name, key: Buffer.from(key, 'hex') };
  }
  const path = join(home, 'service.sock');
  if (Buffer.byteLength(path) > 103) throw new Error('Argos service socket path too long');
  return { path };
}

function checkSocket(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && (!stat.isSocket() || stat.uid !== process.getuid!() || stat.mode & 0o077))
    throw new Error('Unsafe service socket or wrong owner');
  return stat;
}

const pipePrefix = '\\\\.\\pipe\\';

/** Avoid publishing the Windows listener until the DACL has been applied. */
export function bindPath(home: string): Endpoint {
  return windows
    ? { path: pipePrefix + 'argos-' + randomUUID(), key: randomBytes(32) }
    : endpoint(home);
}

/** Refuse connections while administrative access to the pipe is being restricted. */
export async function publish(home: string, { path, key }: Endpoint) {
  if (!key) return;
  const name = path.slice(pipePrefix.length);
  await checkWindowsAccess(name, 'bind');
  const file = join(home, 'service.pipe');
  writeFileSync(file + '.new', JSON.stringify({ name, key: key.toString('hex') }));
  renameSync(file + '.new', file);
}

// Only the PSK suite is enabled. Both peers must prove knowledge of the
// per-launch key on this very stream, including integrity for every record.
const pipeTLS = {
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  ciphers: 'PSK-AES256-GCM-SHA384',
} satisfies TlsOptions;

/** Only authenticated connections reach the application protocol. */
export function pipeServer(key: Buffer, accept: (socket: Socket) => void) {
  return createServer(
    {
      ...pipeTLS,
      handshakeTimeout: 3000,
      pskCallback: (_socket, identity) => (identity === 'argos' ? key : null),
    },
    accept
  );
}

/** Certificate verification is replaced by mandatory PSK authentication. */
export function authenticatePipe(socket: Socket, key: Buffer): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const secure = connect({
      ...pipeTLS,
      socket,
      rejectUnauthorized: false,
      pskCallback: () => ({ identity: 'argos', psk: key }),
    });
    const fail = () => {
      secure.destroy();
      reject(new Error('Pipe authentication failed'));
    };
    secure.setTimeout(3000, fail);
    secure.once('error', fail);
    secure.once('close', fail);
    secure.once('secureConnect', () => {
      secure.setTimeout(0);
      secure.off('close', fail);
      resolve(secure);
    });
  });
}

/** Only an absent or explicitly refused endpoint is eligible for recovery. */
export async function dial({ path, key }: Endpoint): Promise<Socket | undefined> {
  if (!path || (!windows && !checkSocket(path))) return;
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.setTimeout(3000, () => socket.destroy(new Error('Service connection timed out')));
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') resolve(undefined);
      else reject(error);
    });
    socket.once('connect', () => {
      socket.setTimeout(0);
      resolve(key ? authenticatePipe(socket, key) : socket);
    });
  });
}

/** Hold the OS-backed SQLite lock until the listener and every request have drained. */
export async function claim(home: string, address: Endpoint) {
  const lock = new DatabaseSync(join(home, 'service.lock'));
  try {
    // Reserve the sole writer slot while other launchers read the lock database.
    lock.exec('BEGIN IMMEDIATE');
    const { path } = address;
    const existing = await dial(address);
    if (existing) {
      existing.destroy();
      throw new Error('Already running');
    }
    if (!windows && checkSocket(path)) unlinkSync(path);
    return lock;
  } catch (error) {
    lock.close();
    throw error;
  }
}
