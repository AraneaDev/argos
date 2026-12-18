import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, relative } from 'node:path';
import { installPlugin } from '../../../src/cli/install-plugin.js';

const repo = process.cwd();
const imports = (source: string) =>
  [...source.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)].map((m) => m[1]!);
const candidates = (path: string) => [path, path + '.ts', path + '.tsx', path + '/index.ts'];

/** Relative imports in `files` that point at no file in `files`. */
function unresolved(files: Set<string>, read: (file: string) => string) {
  const missing: string[] = [];
  for (const file of files) {
    if (!/\.tsx?$/.test(file)) continue;
    for (const spec of imports(read(file))) {
      const target = posix.normalize(posix.join(posix.dirname(file), spec));
      if (!candidates(target).some((c) => files.has(c))) missing.push(file + ' → ' + spec);
    }
  }
  return missing;
}

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? walk(path, base)
      : [relative(base, path).split('\\').join('/')];
  });
}

test('every relative import in the installed pane resolves to an installed file', async () => {
  expect(existsSync(join(repo, 'plugin', 'hooks', 'shared', 'frame.ts'))).toBe(true);
  const root = mkdtempSync(join(tmpdir(), 'argos-closure-'));
  try {
    cpSync(join(repo, 'plugin'), join(root, 'plugin'), { recursive: true });
    const { outDir } = await installPlugin({
      scope: 'user',
      repoRoot: root,
      marketplace: join(root, 'private'),
      managedHome: join(root, 'managed'),
      execute: true,
      run: async () => 0,
      list: async () => [],
    });
    const staged = join(outDir, 'plugins', 'argos');
    const files = new Set(walk(staged));
    expect(files.has('hooks/register.tsx')).toBe(true);
    expect(unresolved(files, (f) => readFileSync(join(staged, f), 'utf8'))).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('every relative import in the packaged pane resolves to a packaged file', () => {
  const [pack] = JSON.parse(
    execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  ) as [{ files: { path: string }[] }];
  const files = new Set(pack.files.map((f) => f.path).filter((p) => p.startsWith('plugin/')));
  expect(files.has('plugin/hooks/register.tsx')).toBe(true);
  expect(unresolved(files, (f) => readFileSync(join(repo, f), 'utf8'))).toEqual([]);
});
