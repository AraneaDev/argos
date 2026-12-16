import { execFile, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  lstatSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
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
          ['palette.ts', 'rows.ts', 'types.ts', 'text.ts'].includes(basename(path))) &&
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
    const prior = join(temp, 'prior');
    if (existsSync(current)) renameSync(current, prior);
    try {
      renameSync(dest, current);
    } catch (error) {
      if (existsSync(prior)) renameSync(prior, current);
      throw error;
    }
    renameSync(join(temp, 'marketplace.json'), join(metadata, 'marketplace.json'));
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

class SharedMarketplace extends Error {}

// Claude shares a marketplace's source across installations of the same ID.
function checkOtherRegistration(registration: Installed, home: string) {
  const folder = registration.readFromFolder ?? registration.installPath;
  if (!folder) return;
  const path = join(folder, 'hooks', 'argos.env.json');
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.size > 65536) throw Error('Invalid plugin metadata');
  const env = JSON.parse(readFileSync(path, 'utf8'));
  if (env.home !== home || env.config !== undefined)
    throw new SharedMarketplace(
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
    stage(opts, outDir);
    for (const command of commands) {
      if ((await (opts.run ?? defaultRun)(command)) !== 0) throw Error('Claude command failed');
    }
    return { commands, outDir };
  } catch (error) {
    if (error instanceof SharedMarketplace) throw error;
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

/** Preview without invoking Claude or touching the filesystem. */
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
