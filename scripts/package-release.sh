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

# The installer, checked against the real package. Everything happens under a
# temporary HOME in the stage, so no real home, service or Claude Code is touched.
cp install.sh "$stage/install.sh"
if command -v sha256sum >/dev/null 2>&1; then
  sums() { sha256sum "$@"; }
else
  sums() { shasum -a 256 "$@"; }
fi
(cd "$stage" && sums "$archive" "$bundle" install.sh >SHA256SUMS)

fakehome="$stage/home"
mkdir "$fakehome"
# The installer reads stdin from /dev/null already. A new session also drops the
# controlling terminal, so it cannot open setup. Without -w, setsid would not wait.
detach=
if command -v setsid >/dev/null 2>&1 && setsid -w true >/dev/null 2>&1; then
  detach='setsid -w'
fi
# shellcheck disable=SC2086 # $detach is either empty or a command and an option.
env HOME="$fakehome" ARGOS_RELEASE_BASE="$stage" $detach sh "$stage/install.sh" --no-claude </dev/null >"$stage/install.log" 2>&1 || {
  cat "$stage/install.log" >&2
  echo "the installer failed against $archive" >&2
  exit 1
}
test "$("$fakehome/.local/bin/argos" version)" = "Argos v$version" || {
  cat "$stage/install.log" >&2
  echo "the installed Argos does not report v$version" >&2
  exit 1
}
if [ -e "$fakehome/.argos7" ]; then
  echo "the installer created storage, which it must leave to setup" >&2
  exit 1
fi

mv "$stage/$archive" "$stage/$bundle" "$stage/SHA256SUMS" .
