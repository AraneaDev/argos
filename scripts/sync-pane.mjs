import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../plugin/hooks/shared/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const name of ['model', 'reduce', 'menu', 'frame', 'insight']) {
  const source = readFileSync(new URL('../src/ui/' + name + '.ts', import.meta.url), 'utf8');
  // Claude resolves portable sources directly, before any Node transpilation.
  writeFileSync(new URL(name + '.ts', dir), source.replace(/from '\.\/([\w-]+)\.js'/g, "from './$1'"));
}
