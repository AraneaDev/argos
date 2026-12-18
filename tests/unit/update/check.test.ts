import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  availableUpdate,
  changeState,
  isNewer,
  notNow,
  offeredUpdate,
  skip,
} from '../../../src/update/check.js';
import { installerOf } from '../../../src/update/release.js';

const HOUR = 3600000;
const now = 1_800_000_000_000;
const unix = process.platform === 'win32' ? test.skip : test;
let home: string;
let release: string;
const publish = (version: string) =>
  writeFileSync(
    join(release, 'SHA256SUMS'),
    `${'0'.repeat(64)}  argos-v${version}.zip\n${'1'.repeat(64)}  argos-mcp-${version}.tgz\n`
  );

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'argos-update-home-'));
  release = mkdtempSync(join(tmpdir(), 'argos-update-release-'));
  writeFileSync(join(home, 'argos.db'), 'data');
  process.env.ARGOS_RELEASE_BASE = release;
  publish('9.0.0');
});
afterEach(() => {
  delete process.env.ARGOS_RELEASE_BASE;
  for (const path of [home, release]) rmSync(path, { recursive: true, force: true });
});

test('versions compare by number', () => {
  expect(isNewer('7.10.0', '7.9.9')).toBe(true);
  expect(isNewer('7.2.0', '7.2.0')).toBe(false);
  expect(isNewer('7.1.9', '7.2.0')).toBe(false);
});

unix('looks once a day and remembers the answer', async () => {
  expect(await availableUpdate(home, { now })).toBe('9.0.0');
  publish('9.1.0');
  expect(await availableUpdate(home, { now: now + 23 * HOUR })).toBe('9.0.0');
  expect(await availableUpdate(home, { now: now + 24 * HOUR })).toBe('9.1.0');
  expect(await availableUpdate(home, { now: now + 24 * HOUR, current: '9.1.0' })).toBeNull();
  expect(readdirSync(home).sort()).toEqual(['argos.db', 'update.json']);
});

unix('a failed check stays silent and is tried again after an hour', async () => {
  rmSync(join(release, 'SHA256SUMS'));
  expect(await availableUpdate(home, { now })).toBeNull();
  publish('9.0.0');
  expect(await availableUpdate(home, { now: now + HOUR / 2 })).toBeNull();
  expect(await availableUpdate(home, { now: now + HOUR })).toBe('9.0.0');
});

unix('off means no check at all', async () => {
  changeState(home, { enabled: false });
  const before = readFileSync(join(home, 'update.json'), 'utf8');
  expect(await availableUpdate(home, { now })).toBeNull();
  expect(readFileSync(join(home, 'update.json'), 'utf8')).toBe(before);
});

unix('not now holds for a day, skip until the next version', async () => {
  expect(await offeredUpdate(home, now)).toBe('9.0.0');
  notNow(home, now);
  expect(await offeredUpdate(home, now + HOUR)).toBeNull();
  expect(await offeredUpdate(home, now + 24 * HOUR)).toBe('9.0.0');
  skip(home, '9.0.0');
  expect(await offeredUpdate(home, now + 25 * HOUR)).toBeNull();
  publish('9.0.1');
  expect(await offeredUpdate(home, now + 48 * HOUR)).toBe('9.0.1');
});

unix('a home without storage stays empty, because setup needs it empty', async () => {
  rmSync(join(home, 'argos.db'));
  expect(await availableUpdate(home, { now })).toBeNull();
  expect(() => changeState(home, { enabled: false })).toThrow();
  expect(readdirSync(home)).toEqual([]);
});

unix('damaged state counts as a first check', async () => {
  for (const text of ['', 'null', '{"latest":"x;rm","nextCheck":"soon"}']) {
    writeFileSync(join(home, 'update.json'), text);
    expect(await availableUpdate(home, { now })).toBe('9.0.0');
  }
});

unix('an installer that does not match its checksum is refused', async () => {
  const script = '#!/bin/sh\n';
  writeFileSync(join(release, 'install.sh'), script);
  const sum = createHash('sha256').update(script).digest('hex');
  writeFileSync(join(release, 'SHA256SUMS'), `${sum}  install.sh\n`);
  expect(await installerOf('9.0.0')).toBe(script);
  writeFileSync(join(release, 'install.sh'), script + 'echo changed\n');
  await expect(installerOf('9.0.0')).rejects.toThrow('checksum');
});
