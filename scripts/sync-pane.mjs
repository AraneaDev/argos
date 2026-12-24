import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../plugin/hooks/shared/', import.meta.url);
mkdirSync(new URL('kit/', dir), { recursive: true });
const kit = readdirSync(new URL('../src/ui/kit/', import.meta.url))
  .filter((file) => file.endsWith('.ts'))
  .map((file) => 'kit/' + file.slice(0, -3));
for (const name of ['model', 'reduce', 'frame', 'insight', 'ink', ...kit]) {
  const source = readFileSync(new URL('../src/ui/' + name + '.ts', import.meta.url), 'utf8');
  // Claude resolves portable sources directly, before any Node transpilation.
  writeFileSync(new URL(name + '.ts', dir), source.replace(/from '\.\/([\w/-]+)\.js'/g, "from './$1'"));
}
