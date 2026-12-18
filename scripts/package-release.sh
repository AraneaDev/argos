#!/bin/sh
# CI builds and tests dist first. Package it once for both download formats.
set -eu
version=$(node -p "require('./package.json').version")
archive="argos-mcp-$version.tgz"
bundle="argos-v$version.zip"
stage=$(mktemp -d "$PWD/.argos-pack.XXXXXX")
trap 'rm -rf "$stage"' EXIT

npm pack --ignore-scripts --silent --pack-destination "$stage"
tar -xzf "$stage/$archive" -C "$stage"
(cd "$stage/package" && zip -qr "../$bundle" .)
unzip -q "$stage/$bundle" -d "$stage/unzipped"
diff -qr "$stage/package" "$stage/unzipped"

# Load the actual packaged installer. Inject a recorder in place of Claude so
# this also tests the execute path without changing anyone's configuration.
(
  cd "$stage/unzipped"
  test "$(node dist/cli.js --version)" = "Argos v$version"
  node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { installPlugin } from './dist/cli/install-plugin.js';

const root = process.cwd();
const managedHome = join(root, 'managed');
const marketplace = join(root, 'marketplace');
for (const path of ['dist/cli/pane-commands.js', 'dist/setup/wizard.js', 'dist/classes/SQLMCPServer.js', 'dist/tools/handlers', 'dist/pane/store.js', 'plugin/hooks/mod/editor.ts']) {
  assert.ok(!existsSync(path), 'unexpected legacy path ' + path);
}
assert.ok(existsSync('dist/service/main.js'));
const calls = [];
const result = await installPlugin({
  repoRoot: root, scope: 'user', execute: true, managedHome, marketplace, list: async () => [],
  run: async argv => { calls.push(argv); return 0; },
});
assert.equal(calls.length, 2);
const plugin = join(result.outDir, 'plugins/argos');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
assert.equal(json(join(plugin, '.claude-plugin/plugin.json')).version, json('package.json').version);
assert.deepEqual(json(join(plugin, 'hooks/argos.env.json')), { node: process.execPath, cli: join(root, 'dist/cli.js'), home: managedHome });
assert.ok(!existsSync(managedHome));
for (const shared of ['model', 'reduce', 'frame', 'insight']) assert.ok(existsSync(join(plugin,'hooks/shared', shared + '.ts')));
for (const name of json(join(plugin, 'hooks/hooks.json')).modules) {
  assert.ok(readFileSync(join(plugin, 'hooks', name)).length);
}
JS
)
mv "$stage/$archive" "$stage/$bundle" .
