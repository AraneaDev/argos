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
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installPlugin } from './dist/cli/install-plugin.js';

const root = process.cwd();
const configPath = join(root, 'test.ini');
writeFileSync(configPath, '[database.test]\n');
const calls = [];
const result = await installPlugin({
  repoRoot: root, scope: 'user', execute: true, configPath,
  run: async argv => { calls.push(argv); return 0; },
});
assert.equal(calls.length, 2);
const plugin = join(result.outDir, 'plugins/argos');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
assert.equal(json(join(plugin, '.claude-plugin/plugin.json')).version, json('package.json').version);
assert.equal(json(join(plugin, 'hooks/argos.env.json')).config, configPath);
for (const name of json(join(plugin, 'hooks/hooks.json')).modules) {
  assert.ok(readFileSync(join(plugin, 'hooks', name)).length);
}
JS
)
mv "$stage/$archive" "$stage/$bundle" .
