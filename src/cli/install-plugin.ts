import { execFile, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  lstatSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensurePrivateHome } from '../service/endpoint.js';
import { defaultHome } from './commands.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const marketplacePath = () => join(homedir(), '.argos7-plugin');
export type Scope = 'user' | 'project' | 'local';
interface Installed {
  id: string;
  scope: string;
  projectPath?: string;
  readFromFolder?: string;
  installPath?: string;
}
export interface InstallOptions {
  repoRoot: string;
  managedHome: string;
  marketplace?: string;
  scope: Scope;
  execute: boolean;
  run?: (argv: string[]) => Promise<number>;
  list?: () => Promise<Installed[]>;
}

function defaultRun(argv: string[]): Promise<number> {
  return new Promise((done, fail) => {
    const child = spawn(argv[0]!, argv.slice(1), { stdio: 'inherit' });
    child.on('error', fail);
    child.on('close', (code) => done(code ?? 1));
  });
}

async function installed(): Promise<Installed[]> {
  const { stdout } = await promisify(execFile)('claude', ['plugin', 'list', '--json']);
  return JSON.parse(stdout);
}

class InstallationConflict extends Error {}

// Resolve aliases even when the final directory does not exist yet.
function destination(path: string) {
  let existing = resolve(path);
  const missing: string[] = [];
  while (!lstatSync(existing, { throwIfNoEntry: false })) {
    if (dirname(existing) === existing) throw Error('Invalid path');
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  return join(realpathSync(existing), ...missing);
}

function contains(parent: string, path: string) {
  const suffix = relative(parent, path);
  return suffix !== '..' && !suffix.startsWith('..' + sep) && !isAbsolute(suffix);
}

function checkLayout(outDir: string, managedHome: string) {
  // A link in the old tree can be the only route to a home outside it.
  const overlaps = (root: string, home: string) => contains(root, home) || contains(home, root);
  if (overlaps(outDir, managedHome) || overlaps(destination(outDir), destination(managedHome)))
    throw new InstallationConflict(
      'The managed home and plugin marketplace overlap. Choose separate directories before installing.'
    );
}

// The selected home may have changed since a previous install. Protect even
// partial or locked stores, without following links out of the plugin tree.
function checkReplaceable(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) throw new InstallationConflict('Expected a plugin directory.');
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    // Official plugin files never need links. Even a link pointing outside
    // this tree may be an intermediate hop on the path to a managed home.
    if (entry.isSymbolicLink())
      throw new InstallationConflict(
        'A symbolic link was found inside the plugin. Verify that no managed home depends on it and move the link outside the marketplace before installing.'
      );
    if (
      /^(?:(?:argos|activity|cache)\.db(?:-|$)|service\.(?:lock|sock|pipe)|storage\.kdf|\.argos-)/i.test(
        entry.name
      )
    )
      throw new InstallationConflict(
        'A managed store was found in the plugin directory. Back it up and move it outside the marketplace before installing.'
      );
    if (entry.isDirectory()) checkReplaceable(join(path, entry.name));
  }
}

/** Stage from shipped sources only. A stale copy must not leave old hooks in the new installation. */
function stage(opts: InstallOptions, outDir: string) {
  const root = ensurePrivateHome(outDir);
  const plugins = ensurePrivateHome(join(root, 'plugins'));
  const metadata = ensurePrivateHome(join(root, '.claude-plugin'));
  const temp = mkdtempSync(join(root, '.stage-'));
  try {
    const source = join(opts.repoRoot, 'plugin');
    const dest = join(temp, 'argos');
    cpSync(source, dest, {
      recursive: true,
      filter: (path) =>
        (dirname(path) !== join(source, 'hooks', 'lib') ||
          ['palette.ts', 'roles.ts', 'rows.ts', 'types.ts', 'text.ts'].includes(basename(path))) &&
        !/^(?:engine\.d\.ts|argos\.env\.json|__tests__|.*\.(?:spec|test)\.tsx?)$/.test(
          basename(path)
        ),
    });
    writeFileSync(
      join(dest, 'hooks', 'argos.env.json'),
      JSON.stringify({
        node: process.execPath,
        cli: join(opts.repoRoot, 'dist', 'cli.js'),
        home: opts.managedHome,
      }),
      { mode: 0o600, flag: 'wx' }
    );
    writeFileSync(
      join(temp, 'marketplace.json'),
      JSON.stringify({
        name: 'argos',
        owner: { name: 'AraneaDev', url: 'https://github.com/AraneaDev' },
        plugins: [{ name: 'argos', source: './plugins/argos' }],
      })
    );
    const current = join(plugins, 'argos');
    // Keep the old tree outside unconditional staging cleanup. A failed
    // restore must never recursively delete it.
    const prior = temp + '.previous';
    const replacing = existsSync(current);
    if (replacing) renameSync(current, prior);
    try {
      if (replacing) checkReplaceable(prior);
      renameSync(dest, current);
    } catch (error) {
      if (replacing) renameSync(prior, current);
      throw error;
    }
    renameSync(join(temp, 'marketplace.json'), join(metadata, 'marketplace.json'));
    if (replacing) rmSync(prior, { force: true, recursive: true });
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

// Claude shares a marketplace's source across installations of the same ID.
function checkOtherRegistration(registration: Installed, home: string) {
  const folder = registration.readFromFolder ?? registration.installPath;
  let env;
  try {
    if (!folder || !isAbsolute(folder)) throw Error('Missing registration path');
    const path = join(folder, 'hooks', 'argos.env.json');
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 65536) throw Error('Invalid plugin metadata');
    env = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof env?.home !== 'string' || !isAbsolute(env.home)) throw Error('Missing managed home');
  } catch (error) {
    throw new InstallationConflict(
      'Cannot verify another Argos registration. Repair or remove the conflicting registration in that scope first.',
      { cause: error }
    );
  }
  if (env.home !== home || env.config !== undefined)
    throw new InstallationConflict(
      'Another project or scope uses this marketplace. Select the same managed home or remove the conflicting Argos registration in that scope first.'
    );
}

/** Refresh only this scope and project. A same-version install can reuse Claude's previous cache. */
export async function installPlugin(opts: InstallOptions) {
  const { repoRoot, scope, managedHome } = opts;
  if (!isAbsolute(managedHome)) throw Error('Expected absolute managed home');
  const outDir = opts.marketplace ?? marketplacePath();
  const commands = [
    ['claude', 'plugin', 'marketplace', 'add', outDir, '--scope', scope],
    ['claude', 'plugin', 'uninstall', 'argos@argos', '--scope', scope, '--keep-data'],
    ['claude', 'plugin', 'install', 'argos@argos', '--scope', scope, '--yes'],
  ];
  checkLayout(outDir, managedHome);
  if (!opts.execute) return { commands, outDir };
  if (!existsSync(join(repoRoot, 'plugin', '.claude-plugin', 'plugin.json')))
    throw Error('Missing plugin files. Reinstall Argos.');
  try {
    const registrations = await (opts.list ?? installed)();
    let refresh = false;
    for (const registration of registrations) {
      if (registration.id !== 'argos@argos') continue;
      if (
        registration.scope === scope &&
        (scope === 'user' || registration.projectPath === process.cwd())
      )
        refresh = true;
      else checkOtherRegistration(registration, managedHome);
    }
    if (!refresh) commands.splice(1, 1);
    checkReplaceable(join(outDir, 'plugins', 'argos'));
    stage(opts, outDir);
    for (const command of commands) {
      if ((await (opts.run ?? defaultRun)(command)) !== 0) throw Error('Claude command failed');
    }
    return { commands, outDir };
  } catch (error) {
    if (error instanceof InstallationConflict) throw error;
    throw Error(
      'Plugin installation failed. Check Claude Code and private directory permissions. Re-run argos install-plugin with the same scope, home and --execute to recover.',
      { cause: error }
    );
  }
}

/** An explicit INI is never a plugin installation target. */
export function parseInstallArgs(args: string[]) {
  let scope: string | undefined,
    managedHome: string | undefined,
    execute = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--execute' && !execute) execute = true;
    else if (flag === '--managed-home' && managedHome === undefined) {
      const path = args[++i];
      if (!path || !isAbsolute(path)) throw Error('Expected absolute --managed-home');
      managedHome = resolve(path);
    } else if (scope === undefined && (flag === '--scope' || flag.startsWith('--scope=')))
      scope = flag === '--scope' ? (args[++i] ?? '') : flag.slice(8);
    else
      throw Error(
        'Unsupported option. For legacy paths run argos setup --config <path> before installing.'
      );
  }
  scope ??= 'user';
  if (scope !== 'user' && scope !== 'project' && scope !== 'local')
    throw Error('Use --scope user, project or local');
  return { scope: scope as Scope, execute, managedHome: managedHome ?? defaultHome() };
}

/** Preview without invoking Claude or creating state. */
export async function runInstallPlugin(args: string[]) {
  try {
    const opts = parseInstallArgs(args);
    const { commands, outDir } = await installPlugin({ repoRoot: REPO_ROOT, ...opts });
    if (opts.execute)
      process.stdout.write(
        `Argos pane installed from ${outDir} (scope: ${opts.scope}). Restart Claude Code or run /reload-plugins.\n`
      );
    else
      process.stdout.write(
        `Dry run. Stage the pane at ${outDir} for managed home ${opts.managedHome}.\n` +
          'Check claude plugin list --json. Uninstall with --keep-data only when already installed in this scope and project.\n' +
          commands.map((argv) => '  ' + argv.join(' ')).join('\n') +
          '\nRe-run with --execute to install.\n'
      );
    return 0;
  } catch (error) {
    process.stderr.write(
      'argos: ' + (error instanceof Error ? error.message : 'Installation failed') + '\n'
    );
    return 1;
  }
}
