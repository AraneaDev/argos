import { execFile } from 'node:child_process';
import {
  readFileSync,
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { claim, endpoint as serviceEndpoint } from '../../../src/service/endpoint.js';

const unix = process.platform === 'win32' ? test.skip : test;
const env = {
  ...process.env,
  NODE_OPTIONS: '--import=' + pathToFileURL(resolve('tests/fixtures/ts-loader.mjs')).href,
};
let home: string;
let endpoint: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'argos-owner-'));
  endpoint = join(home, 'service.sock');
});
afterEach(async () => {
  if (!home) return;
  if (process.platform === 'win32') await delay(1000);
  for (let i = 0; i < 100 && existsSync(endpoint); i++) await delay(20);
  rmSync(home, { recursive: true, force: true });
});

async function client(hold = 0) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
 import {connectLocal} from './src/service/lifecycle.ts';
 import {setTimeout as delay} from 'node:timers/promises';
 const c=await connectLocal(process.argv[1]);
 try {
 await delay(${hold});
 const status=c.request('status', null);
 c.close();
 console.log(JSON.stringify({serviceId:c.serviceId,status:await status}));
 } finally { c.close(); }
 `,
      home,
    ],
    { env: { ...env, ARGOS_SERVICE_IDLE_MS: '600' }, timeout: 8000 }
  );
  return JSON.parse(stdout) as { serviceId: string; status: { pid: number; serviceId: string } };
}

test('startup tolerates a lock reader while excluding a second owner', async () => {
  const reader = new DatabaseSync(join(home, 'service.lock'));
  try {
    reader.exec('BEGIN; SELECT * FROM sqlite_schema');
    const address = serviceEndpoint(home);
    const owner = await claim(home, address);
    try {
      await expect(claim(home, address)).rejects.toMatchObject({ errcode: 5 });
    } finally {
      owner.close();
    }
  } finally {
    reader.close();
  }
});

test('simultaneous independent launches share one process and drain requests on close', async () => {
  const [a, b] = await Promise.all([client(100), client(100)]);
  expect(new Set([a.serviceId, b.serviceId]).size).toBe(1);
  expect(a.status.serviceId).toBe(a.serviceId);
  expect(a.status.pid).toBeGreaterThan(1);
  expect(a.status.pid).toBe(b.status.pid);
});

unix('timeout cannot evict a suspended owner', async () => {
  const a = await client();
  const session = createConnection(endpoint);
  await once(session, 'data');
  try {
    process.kill(a.status.pid, 'SIGSTOP');
    try {
      await expect(client()).rejects.toThrow(/timed out/i);
    } finally {
      process.kill(a.status.pid, 'SIGCONT');
    }
    expect((await client()).serviceId).toBe(a.serviceId);
  } finally {
    session.destroy();
  }
});

unix('recovers a stale socket only after its owner dies', async () => {
  const a = await client();
  process.kill(a.status.pid, 'SIGKILL');
  await delay(100);
  expect(statSync(endpoint).isSocket()).toBe(true);
  expect((await client()).serviceId).not.toBe(a.serviceId);
});

unix('rejects shared homes and leaves non-sockets in place', async () => {
  chmodSync(home, 0o755);
  await expect(client()).rejects.toThrow(/private/i);
  chmodSync(home, 0o700);
  writeFileSync(endpoint, 'keep');
  await expect(client()).rejects.toThrow(/unsafe/i);
  expect(statSync(endpoint).size).toBe(4);
  rmSync(endpoint);
});

unix('rejects wrong owner', async () => {
  await expect(
    promisify(execFile)(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
 import {ensurePrivateHome} from './src/service/endpoint.ts';
 process.getuid=()=>Number(process.argv[2])+1;
 ensurePrivateHome(process.argv[1]);
 `,
        home,
        String(process.getuid!()),
      ],
      { env }
    )
  ).rejects.toThrow(/current owner/i);
});

unix('refuses incompatible service with upgrade instructions', async () => {
  const server = createServer((socket) => socket.end('{"version":999}\n'));
  await new Promise<void>((resolve) => server.listen(endpoint, resolve));
  chmodSync(endpoint, 0o600);
  try {
    await expect(client()).rejects.toThrow(/upgrade/i);
  } finally {
    server.close();
  }
});

unix('active clients survive idle expiry, then the service exits', async () => {
  const a = await client(900);
  expect(statSync(endpoint).mode & 0o077).toBe(0);
  for (let i = 0; i < 100 && existsSync(endpoint); i++) await delay(20);
  expect(existsSync(endpoint)).toBe(false);
  expect((await client()).serviceId).not.toBe(a.serviceId);
});

const windows = process.platform === 'win32' ? test : test.skip;

windows('a replacement pipe cannot impersonate the previously published service', async () => {
  await client();
  const { name } = JSON.parse(readFileSync(join(home, 'service.pipe'), 'utf8'));
  await delay(1200);
  const replacement = createServer((socket) => {
    socket.on('error', () => socket.destroy());
    socket.write('{"version":1,"serviceId":"replacement"}\n');
    socket.on('data', () => socket.end('{"id":1,"result":"forged"}\n'));
  });
  await new Promise<void>((resolve, reject) =>
    replacement.once('error', reject).listen('\\\\.\\pipe\\' + name, resolve)
  );
  try {
    await expect(client()).rejects.toThrow(/pipe authentication/i);
  } finally {
    replacement.close();
  }
});

unix(
  'pipe transport binds the key to the same stream and rejects a different server key',
  async () => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
 import {randomBytes} from 'node:crypto';
 import {once} from 'node:events';
 import {createConnection} from 'node:net';
 import assert from 'node:assert/strict';
 import {pipeServer,authenticatePipe} from './src/service/endpoint.ts';
 const key=randomBytes(32);
 const server=pipeServer(key,socket=>socket.end('authenticated'));
 server.listen(process.argv[1]);
 await once(server,'listening');
 const connect=async(secret)=>{
   const socket=createConnection(process.argv[1]);
   await once(socket,'connect');
   return authenticatePipe(socket,secret);
 };
 try{
   await assert.rejects(connect(randomBytes(32)),/pipe authentication/i);
   const socket=await connect(key);
   const [data]=await once(socket,'data');
   console.log(data.toString());
 } finally {server.close();}
 `,
        endpoint,
      ],
      { env, timeout: 8000 }
    );
    expect(stdout.trim()).toBe('authenticated');
  }
);
