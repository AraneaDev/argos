import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const env = {
  ...process.env,
  NODE_OPTIONS: '--import=' + pathToFileURL(resolve('tests/fixtures/ts-loader.mjs')).href,
  ARGOS_SERVICE_IDLE_MS: '30000',
};
let home: string;
beforeEach(() => (home = mkdtempSync(join(tmpdir(), 'argos-stop-'))));
afterEach(() => rmSync(home, { recursive: true, force: true }));

// Stop the service while another client stays connected, then start the next one.
const script = `
 import {connectLocal} from './src/service/lifecycle.ts';
 import {reserveEncryption} from './src/storage/bootstrap.ts';
 import {setTimeout as delay} from 'node:timers/promises';
 const [home, kind] = process.argv.slice(1);
 const gone = async pid => {
   for (let i = 0; i < 100; i++) { try { process.kill(pid, 0); } catch { return true; } await delay(50); }
   return false;
 };
 const stop = async () => {
   const c = await connectLocal(home), other = await connectLocal(home);
   const mode = await c.request('storage.status', null);
   const {pid} = await c.request('status', null);
   const result = { mode, busy: await c.request('service.busy', null), stopped: await c.request('service.stop', null), gone: await gone(pid) };
   c.close(); other.close();
   return result;
 };
 if (kind === 'encrypted') {
   await reserveEncryption(home);
   const c = await connectLocal(home);
   const {id} = await c.request('storage.prepare', 'storage-setup');
   await c.request('storage.confirm', {id, confirmed: true, storagePassword: 'a long test passphrase'});
   c.close();
 }
 console.log(JSON.stringify([await stop(), await stop()]));
`;

test.each([
  ['plain', ['plain', 'plain']],
  ['encrypted', ['open', 'locked']],
])(
  'a %s service stops when asked, and the next one starts',
  async (kind, modes) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', script, home, kind],
      { env, timeout: 25000 }
    );
    expect(JSON.parse(stdout)).toEqual(
      modes.map((mode) => ({ mode, busy: false, stopped: true, gone: true }))
    );
  },
  30000
);
