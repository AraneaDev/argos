import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { installedByScript, offerUpdate } from '../../../src/update/offer.js';

const unix = process.platform === 'win32' ? describe.skip : describe;
let home: string;
let release: string;

function publish(script: string) {
  const sum = createHash('sha256').update(script).digest('hex');
  writeFileSync(join(release, 'install.sh'), script);
  writeFileSync(
    join(release, 'SHA256SUMS'),
    `${sum}  install.sh\n${'1'.repeat(64)}  argos-mcp-99.0.0.tgz\n`
  );
}

/** Answer each question in turn and collect the text. */
async function offer(keys: string[], installable = true) {
  const input = Object.assign(new PassThrough(), { isRaw: false, setRawMode: jest.fn() });
  let text = '';
  const feed = setInterval(() => {
    if (input.listenerCount('data') && keys.length) input.write(keys.shift()!);
  }, 10);
  try {
    const exit = await offerUpdate(
      home,
      [],
      { input: input as never, output: { write: (part: string) => (text += part) } },
      { installable }
    );
    if (text) expect(input.setRawMode).toHaveBeenLastCalledWith(false);
    return { exit, text: stripVTControlCharacters(text), left: keys.length };
  } finally {
    clearInterval(feed);
  }
}
const state = () => JSON.parse(readFileSync(join(home, 'update.json'), 'utf8'));

unix('the offer at startup', () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'argos-offer-home-'));
    release = mkdtempSync(join(tmpdir(), 'argos-offer-release-'));
    writeFileSync(join(home, 'argos.db'), 'data');
    process.env.ARGOS_RELEASE_BASE = release;
    publish('#!/bin/sh\nexit 1\n');
  });
  afterEach(() => {
    delete process.env.ARGOS_RELEASE_BASE;
    for (const path of [home, release]) rmSync(path, { recursive: true, force: true });
  });

  test('opens this version after Not now, and asks nothing the next time', async () => {
    const first = await offer(['x', 'yes', 'n']);
    expect(first).toMatchObject({ exit: undefined, left: 0 });
    expect(first.text).toContain('Argos 99.0.0 is available.');
    expect(first.text).toContain('Claude Code loses its connection');
    expect((await offer([])).text).toBe('');
  });

  test('skips one version, and Ctrl+C leaves without saving a choice', async () => {
    expect((await offer(['\x03'])).exit).toBe(130);
    expect(state()).toMatchObject({ laterUntil: 0 });
    await offer(['s']);
    expect(state().skipped).toBe('99.0.0');
  });

  test('goes on with this version when the installer fails', async () => {
    const { exit, text } = await offer(['y', '\r']);
    expect(exit).toBeUndefined();
    expect(text).toContain('Argos 99.0.0 was not installed.');
  });

  test('does not run an installer that was changed', async () => {
    writeFileSync(join(release, 'install.sh'), `#!/bin/sh\ntouch '${home}/ran'\n`);
    expect((await offer(['y', '\r'])).text).toContain('was not installed');
    expect(() => readFileSync(join(home, 'ran'))).toThrow();
  });

  test('only names the guide when the installer did not make this copy', async () => {
    const { text, left } = await offer(['y', 'n'], false);
    expect(left).toBe(0);
    expect(text).toContain('install.html#update');
    expect(text).not.toContain('Update now');
    expect(installedByScript(home)).toBe(false);
  });
});
