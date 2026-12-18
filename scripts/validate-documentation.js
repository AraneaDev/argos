#!/usr/bin/env node
/** Check the release markers and the public documentation against the package build. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => readFileSync(join(root, file), 'utf8');
let passed = 0;
const failures = [];
function check(ok, description) {
  if (ok) passed++;
  else failures.push(description);
}

const { version, bin } = JSON.parse(read('package.json'));
for (const [file, pattern] of [
  ['src/types/index.ts', /SERVER_VERSION = '([^']+)'/],
  ['docs/api/typescript-api.md', /as of v(\d+\.\d+\.\d+)/],
  ['docs/tutorials/01-installation.md', /Argos v(\d+\.\d+\.\d+)/],
]) {
  check(pattern.exec(read(file))?.[1] === version, file + ' should report ' + version);
}
check(
  JSON.parse(read('plugin/.claude-plugin/plugin.json')).version === version,
  'Plugin version drift'
);

for (const name of ['argos', 'argos-setup', 'argos-mcp']) {
  check(
    bin[name] && existsSync(join(root, bin[name])),
    'Missing binary ' + name + ' (run npm run build)'
  );
}
for (const component of [
  'setup',
  'setup/cli',
  'ui/menu',
  'ui/connections',
  'management/controller',
  'management/file-pages',
  'terminal/run',
  'terminal/management',
  'tools/tool-definitions',
]) {
  for (const file of ['src/' + component + '.ts', 'dist/' + component + '.js']) {
    check(existsSync(join(root, file)), 'Missing ' + file + ' (run npm run build)');
  }
}

const reference = read('docs/api/mcp-tools-reference.md');
if (existsSync(join(root, 'dist/tools/tool-definitions.js'))) {
  const { managedTools } = await import('../dist/tools/tool-definitions.js');
  const expected = managedTools()
    .map((tool) => tool.name)
    .sort();
  const actual = [...reference.matchAll(/^\| `(sql_\w+)` \|/gm)].map((match) => match[1]).sort();
  check(
    JSON.stringify(expected) === JSON.stringify(actual),
    'The MCP reference table must document exactly ' + expected.join(', ')
  );
}
for (const name of [
  'sql_add_database',
  'sql_update_database',
  'sql_remove_database',
  'sql_get_config',
  'sql_set_mcp_configurable',
]) {
  check(reference.includes('`' + name + '`'), 'Missing MCP retirement notice for ' + name);
}
for (const claim of [
  'Advanced index suggestions',
  'detailed complexity scoring',
  'comprehensive optimization analysis',
]) {
  check(!reference.includes(claim), 'Unimplemented performance claim in MCP reference: ' + claim);
}

for (const file of ['README.md', 'docs/install.md']) {
  const content = read(file);
  const init = content.indexOf('setup --encrypt');
  check(
    init >= 0 && content.indexOf('claude mcp add') > init,
    file + ' must explain encryption before registering the service'
  );
}
const commands = read('docs/commands.md');
for (const option of [
  'setup --config',
  '--managed-home',
  'install-plugin',
  'serve',
  'doctor',
  'connections',
  'schema',
]) {
  check(commands.includes(option), 'Missing CLI documentation for ' + option);
}

const pages = readdirSync(join(root, 'docs'), { recursive: true })
  .filter((file) => file.endsWith('.md') && !/^(superpowers|audits)[/\\]/.test(file))
  .map((file) => join('docs', file));
for (const file of ['README.md', 'CONTRIBUTING.md', ...pages]) {
  const content = read(file);
  for (const link of content.matchAll(/\]\(([^)#?\s]+)(?:[#?][^)]*)?\)/g)) {
    if (/^(?:[a-z]+:|\/)/i.test(link[1])) continue;
    const target = resolve(root, dirname(file), decodeURIComponent(link[1]));
    check(existsSync(target), file + ' links to missing ' + relative(root, target));
  }
  if (content.split(/\r?\n/).slice(0, 4).includes('> **Legacy Argos 6 guide.**')) continue;
  for (const block of content.matchAll(/^```(?:bash|sh|shell|ini|json)?\s*\n([\s\S]*?)^```/gm)) {
    const sample = block[1].replace(/\\\r?\n/g, ' ');
    const retired =
      /--config-template|sql-mcp-encrypt|updateSecurityConfig|--profile=|\[database\.|(?:argos|\$argos"|cli\.js)\s+(?:query|history|result|pins?|unpin)\b|(?:serve|install-plugin)\b.*--config\b/;
    check(!retired.test(sample), file + ' contains a retired setup or CLI example');
  }
}

for (const failure of failures) console.error('[FAIL] ' + failure);
console.log(
  'Documentation checks for ' + version + ': ' + passed + ' passed, ' + failures.length + ' failed'
);
if (failures.length) process.exitCode = 1;
