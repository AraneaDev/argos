import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SERVER_VERSION } from '../types/index.js';
import { latestVersion } from './release.js';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

interface UpdateState {
  /** False after `argos updates off`. */
  enabled: boolean;
  /** When to ask for the latest version again. */
  nextCheck: number;
  latest?: string;
  /** The version the person does not want to hear about. */
  skipped?: string;
  /** No offer in the terminal before this time. */
  laterUntil: number;
}

const path = (home: string) => join(home, 'update.json');
const isVersion = (value: unknown): value is string =>
  typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value);
const time = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;

/** An unreadable file counts as a first check. */
export function readState(home: string): UpdateState {
  let raw: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(readFileSync(path(home), 'utf8'));
    if (value && typeof value === 'object') raw = value as Record<string, unknown>;
  } catch {
    // No file yet.
  }
  return {
    enabled: raw.enabled !== false,
    nextCheck: time(raw.nextCheck),
    laterUntil: time(raw.laterUntil),
    ...(isVersion(raw.latest) ? { latest: raw.latest } : {}),
    ...(isVersion(raw.skipped) ? { skipped: raw.skipped } : {}),
  };
}

/** Setup needs an empty home, so nothing is written before there is a database in it. */
const initialized = (home: string) => existsSync(join(home, 'argos.db'));

/** Save part of the state. Fails in a home that is not set up. */
export function changeState(home: string, change: Partial<UpdateState>): void {
  if (!initialized(home)) throw Error('Set up Argos first');
  const temporary = `${path(home)}.${process.pid}`;
  try {
    writeFileSync(temporary, JSON.stringify({ ...readState(home), ...change }) + '\n', {
      mode: 0o600,
    });
    renameSync(temporary, path(home));
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Whether one x.y.z comes after the other. */
export function isNewer(version: string, than: string): boolean {
  const [a, b] = [version, than].map((text) => text.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/**
 * The newer version there is, or null. Asks for it once a day, and again after an hour when
 * that failed. Never throws: being offline must not stop Argos from starting.
 */
export async function availableUpdate(
  home: string,
  { now = Date.now(), timeoutMs = 2000, current = SERVER_VERSION } = {}
): Promise<string | null> {
  try {
    if (!initialized(home)) return null;
    let state = readState(home);
    if (!state.enabled) return null;
    // A clock that was set back must not postpone the check for longer than a day.
    if (now >= state.nextCheck || state.nextCheck > now + DAY) {
      const latest = await latestVersion(timeoutMs).catch(() => undefined);
      changeState(home, { nextCheck: now + (latest ? DAY : HOUR), ...(latest ? { latest } : {}) });
      state = readState(home);
    }
    const { latest, skipped } = state;
    return latest && latest !== skipped && isNewer(latest, current) ? latest : null;
  } catch {
    return null;
  }
}

/** The terminal's offer, which "Not now" puts off for a day. */
export async function offeredUpdate(home: string, now = Date.now()): Promise<string | null> {
  const version = await availableUpdate(home, { now });
  const { laterUntil } = readState(home);
  return now < laterUntil && laterUntil <= now + DAY ? null : version;
}

export const notNow = (home: string, now = Date.now()) =>
  changeState(home, { laterUntil: now + DAY });
export const skip = (home: string, version: string) => changeState(home, { skipped: version });
