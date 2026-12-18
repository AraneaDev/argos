#!/bin/sh
# Install or update Argos from a GitHub release.
#
#   curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh
#   install.sh [--version=V] [--no-claude] [--no-setup] [--help]
#
# Argos goes into ~/.local/share/argos7, with a link at ~/.local/bin/argos.
# Running this again updates it. Your storage in ~/.argos7 stays as it is.
#
# Claude Code starts `argos serve` by itself once it is registered, and the
# first `argos serve` in an empty home creates unencrypted storage. So this
# script never registers Claude Code before that storage exists.
#
# The body is one group: the shell runs nothing until it has read the last line.
{
set -eu

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

page=https://argos.aranea.dev/install.html

# --- Arguments ----------------------------------------------------------------

is_version() {
  # The first test also refuses a line break, which grep would read as two lines.
  case $1 in '' | *[!0-9A-Za-z.-]*) return 1 ;; esac
  printf '%s\n' "$1" | LC_ALL=C grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'
}

wanted=
claude=yes
setup=yes
for arg in "$@"; do
  case $arg in
    --version=*)
      wanted=${arg#--version=}
      wanted=${wanted#v}
      is_version "$wanted" || die "--version needs a version such as 7.1.0."
      ;;
    --no-claude) claude=no ;;
    --no-setup) setup=no ;;
    --help | -h)
      say 'Usage: install.sh [--version=V] [--no-claude] [--no-setup] [--help]'
      say ''
      say 'Installs Argos, or updates it when it is already there.'
      say ''
      say '  --version=V  install version V instead of the latest'
      say '  --no-claude  do not connect Claude Code'
      say '  --no-setup   do not open setup, even in a terminal'
      exit 0
      ;;
    *) die "unknown argument: $arg. Use --help to see what you can pass." ;;
  esac
done

# Through `curl | sh`, standard input is this script. No child may read from it.
# Only `argos setup` gets a terminal, further down.
exec </dev/null

case ${HOME-} in
  /*) [ -d "$HOME" ] || die "your home directory $HOME does not exist." ;;
  *) die 'HOME is not set to an absolute path.' ;;
esac
# /home/you/ and /home/you must give the same link.
while [ "$HOME" != / ] && [ "${HOME%/}" != "$HOME" ]; do HOME=${HOME%/}; done
# npm fails when the directory you started in is gone.
cd "$HOME"

# --- Requirements -------------------------------------------------------------

case $(uname -s) in
  Linux | Darwin) ;;
  *) die "this installer supports Linux, macOS and WSL. For other systems, see $page" ;;
esac

has() { command -v "$1" >/dev/null 2>&1; }

# at_least VERSION MAJOR MINOR
at_least() {
  major=${1%%.*}
  minor=${1#*.}
  minor=${minor%%.*}
  case $major in '' | *[!0-9]*) return 1 ;; esac
  case $minor in '' | *[!0-9]*) return 1 ;; esac
  [ "$major" -gt "$2" ] || { [ "$major" -eq "$2" ] && [ "$minor" -ge "$3" ]; }
}

missing=
need() { missing="$missing
  - $1"; }

if has node; then
  found=$(node --version 2>/dev/null) || found=
  at_least "${found#v}" 24 15 || need "Node.js 24.15 or newer (found ${found:-one that does not run})"
else
  need 'Node.js 24.15 or newer'
fi
if has npm; then
  found=$(npm --version 2>/dev/null) || found=
  at_least "$found" 10 0 || need "npm 10 or newer (found ${found:-one that does not run})"
else
  need 'npm 10 or newer'
fi
has curl || need curl
has sha256sum || has shasum || need 'sha256sum or shasum'
[ -z "$missing" ] || die "Argos needs the following. Nothing was changed.$missing"

# --- Paths this script may replace --------------------------------------------

share=$HOME/.local/share
dir=$share/argos7
link=$HOME/.local/bin/argos
bin=$dir/node_modules/.bin/argos
home=$HOME/.argos7

if [ -L "$link" ]; then
  target=$(readlink "$link")
  case $target in
    */../* | */..) ours=no ;;
    "$dir"/*) ours=yes ;;
    *) ours=no ;;
  esac
  [ "$ours" = yes ] || die "$link points to $target, which is not this installation. Move it away and try again."
elif [ -e "$link" ]; then
  die "$link exists and was not made by this installer. Move it away and try again."
fi

if [ -L "$dir" ] || { [ -e "$dir" ] && [ ! -d "$dir" ]; }; then
  die "$dir is not a directory. Move it away and try again."
elif [ -d "$dir" ]; then
  # An unreadable directory would look empty below.
  { [ -r "$dir" ] && [ -x "$dir" ]; } || die "cannot read $dir."
  for entry in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
    [ -e "$entry" ] || [ -L "$entry" ] || continue
    case ${entry##*/} in
      node_modules | package.json | package-lock.json | .DS_Store) ;;
      *) die "$entry does not belong to Argos, and updating would delete it. Move it away and try again." ;;
    esac
  done
fi

# --- Download -----------------------------------------------------------------

work=
# shellcheck disable=SC2317,SC2329 # The trap below calls it.
cleanup() {
  # A second signal must not interrupt the restore.
  trap '' HUP INT TERM
  [ -n "$work" ] || return 0
  # Stopped in the middle of the swap: put the previous version back first.
  if [ -d "$work/old" ] && [ ! -e "$dir" ]; then
    mv "$work/old" "$dir" || { warn "the previous version is in $work/old"; return 0; }
  fi
  rm -rf "$work" || :
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$share" "$HOME/.local/bin"
# Next to the install directory, so that the swap is a rename.
work=$(mktemp -d "$share/argos7.XXXXXX")
mkdir "$work/stage"

base=${ARGOS_RELEASE_BASE:-https://github.com/AraneaDev/argos/releases}
# fetch RELEASE FILE: a local base is one directory that holds both files.
fetch() {
  case $base in
    /*) cp "$base/$2" "$work/$2" || die "could not copy $base/$2." ;;
    https://*)
      curl -fsSL --proto '=https' --retry 3 --connect-timeout 30 -o "$work/$2" "$base/$1/$2" ||
        die "could not download $base/$1/$2."
      ;;
    *) die 'ARGOS_RELEASE_BASE must be an https address or an absolute directory.' ;;
  esac
}

if [ -n "$wanted" ]; then
  fetch "download/v$wanted" SHA256SUMS
else
  fetch latest/download SHA256SUMS
fi

tarball=
expected=
while read -r sum file || [ -n "$sum" ]; do
  file=${file#\*}
  case $file in
    argos-mcp-*.tgz)
      [ -z "$tarball" ] || die 'SHA256SUMS names more than one Argos package.'
      tarball=$file
      expected=$sum
      ;;
  esac
done <"$work/SHA256SUMS"
version=${tarball#argos-mcp-}
version=${version%.tgz}
is_version "$version" || die 'SHA256SUMS names no valid Argos package.'
[ -z "$wanted" ] || [ "$wanted" = "$version" ] ||
  die "you asked for Argos $wanted, but this release holds $version."

say "Downloading Argos $version..."
fetch "download/v$version" "$tarball"
if has sha256sum; then
  actual=$(sha256sum <"$work/$tarball")
else
  actual=$(shasum -a 256 <"$work/$tarball")
fi
[ "${actual%% *}" = "$expected" ] ||
  die "the checksum of $tarball is wrong. Nothing was installed. Try again later."

# --- Install ------------------------------------------------------------------

say "Installing Argos $version..."
# npm 12 blocks install scripts unless package.json allows them. sqlite3 needs its
# script, which fetches the native module. ssh2 also works without its own.
say '{"allowScripts":{"sqlite3":true}}' >"$work/stage/package.json"
npm install --prefix "$work/stage" "$work/$tarball" --no-audit --no-fund >"$work/npm.log" 2>&1 || {
  cat "$work/npm.log" >&2
  die 'npm could not install Argos. Nothing was replaced.'
}
reported=$("$work/stage/node_modules/.bin/argos" version) || reported=
[ "$reported" = "Argos v$version" ] ||
  die "Argos $version does not start on this system. Nothing was replaced."
# `argos version` does not load the native module, and storage needs it.
# Only a module inside this install counts: not one from NODE_PATH or a node_modules
# above it. Both sides are real paths, so a symlinked HOME does not matter.
NODE_PATH='' node -e '
  const fs = require("fs");
  const own = fs.realpathSync(process.argv[1] + "/node_modules") + require("path").sep;
  const found = require("module").createRequire(process.argv[1] + "/node_modules/argos-mcp/package.json");
  const driver = fs.realpathSync(found.resolve("sqlite3"));
  if (!driver.startsWith(own)) throw Error("sqlite3 resolves outside the install: " + driver);
  found("sqlite3");
' "$work/stage" >>"$work/npm.log" 2>&1 || {
  cat "$work/npm.log" >&2
  die "the sqlite3 module of Argos $version does not load. Nothing was replaced.
npm probably blocked its install scripts. Check that \`npm config get ignore-scripts\` says false and try again."
}

previous=
if [ -d "$dir" ]; then
  previous=$("$bin" version 2>/dev/null) || previous=
  previous=${previous#Argos v}
  previous=${previous:-unknown}
  mv "$dir" "$work/old"
fi
# The cleanup puts the old version back when this fails. If another installer was
# faster, mv would put the new version inside its directory.
{ [ ! -e "$dir" ] && mv "$work/stage" "$dir"; } || die "could not move Argos into $dir."

if [ ! -L "$link" ] || [ "$(readlink "$link")" != "$bin" ]; then
  [ ! -L "$link" ] || rm -f "$link"
  ln -s "$bin" "$link" || die "Argos $version is installed, but $link could not be made."
fi

# --- Storage ------------------------------------------------------------------

# Looks only at which files exist, and whether storage.kdf is exactly `pending`.
home_state() {
  if [ ! -e "$home" ] && [ ! -L "$home" ]; then
    say new
  elif ! files=$(ls -A "$home" 2>/dev/null); then
    say incomplete
  elif [ -d "$home" ] && [ -z "$files" ]; then
    say new
  elif [ ! -s "$home/argos.db" ] || [ -e "$home/.argos-encrypting" ]; then
    say incomplete
  elif [ -e "$home/storage.kdf" ] &&
    [ "$(cat "$home/storage.kdf" 2>/dev/null; say x)" = pendingx ]; then
    say incomplete
  else
    say ready
  fi
}

state=$(home_state)

# Asked before setup, which starts a service of the new version. Argos 7.0 reports
# a service with locked storage as failed, so a socket counts too.
old_service=no
if [ -n "$previous" ] && [ "$previous" != "$version" ] && [ "$state" != new ]; then
  case $("$bin" doctor 2>/dev/null || :) in
    *'"service":"passed"'*) old_service=yes ;;
    *) [ ! -S "$home/service.sock" ] || old_service=yes ;;
  esac
fi

if [ "$state" = new ] && [ "$setup" = yes ] && (: </dev/tty >/dev/tty) 2>/dev/null; then
  say 'Argos needs storage first. Setup opens now. Close it when you are done to continue.'
  "$bin" setup --encrypt </dev/tty >/dev/tty || :
  state=$(home_state)
fi

# --- Claude Code --------------------------------------------------------------

registered=no
pane=no
if [ "$state" = ready ] && [ "$claude" = yes ] && has claude; then
  # `claude mcp get` would start the server, so the answer to `add` has to do.
  if output=$(claude mcp add argos --scope user -- "$bin" serve 2>&1); then
    registered=yes
  else
    case $output in
      *'already exists'*)
        registered=yes
        say 'Claude Code already has an argos server. That registration is kept.'
        ;;
      *)
        warn "Claude Code did not accept the Argos server: $output"
        warn "To try again, run: claude mcp add argos --scope user -- \"$bin\" serve"
        ;;
    esac
  fi
  if output=$("$bin" install-plugin --execute 2>&1); then
    pane=yes
  else
    warn "the Argos pane for Claude Code was not installed: $output"
    warn 'To try again, run: argos install-plugin --execute'
  fi
fi

# --- Report -------------------------------------------------------------------

say ''
say "Argos $version is installed."

case ":${PATH-}:" in
  *":$HOME/.local/bin:"*) ;;
  *)
    say ''
    # shellcheck disable=SC2088 # The text names the file for a person. Nothing expands it.
    case $(uname -s) in Darwin) profile='~/.zprofile' ;; *) profile='~/.bashrc' ;; esac
    say "$HOME/.local/bin is not on your PATH. Add this line to $profile, or your shell's profile, and open a new terminal:"
    # shellcheck disable=SC2016 # The line goes into a profile as it is.
    say '  export PATH="$HOME/.local/bin:$PATH"'
    ;;
esac

# An older Argos elsewhere would answer to the same name.
other=$(command -v argos 2>/dev/null) || other=
case $other in
  /*)
    place=$(cd -P "${other%/*}/" && pwd -P)
    if [ "$place" != "$(cd -P "${link%/*}" && pwd -P)" ] &&
      [ "$place" != "$(cd -P "${bin%/*}" && pwd -P)" ]; then
      warn "another argos comes first on your PATH: $other. Remove it, or put $HOME/.local/bin before it."
    fi
    ;;
esac

# `argos` sets ARGOS_UPDATING when it runs this script. It then replaces the service and
# opens the new version by itself.
[ -z "${ARGOS_UPDATING-}" ] || exit 0

if [ "$old_service" = yes ]; then
  say ''
  say 'The running service may still be the old version. It stops by itself a minute after the'
  say 'last client closes. If your storage is encrypted, run argos afterwards to unlock it again.'
fi

say ''
if [ "$state" = ready ]; then
  say "Run $link to open it."
  if [ "$pane" = yes ]; then
    say 'Restart Claude Code and open /argos.'
  elif [ "$registered" = yes ]; then
    say 'Restart Claude Code to use the Argos tools.'
  fi
else
  if [ "$state" = new ]; then
    say 'Next, create your encrypted storage:'
    say "  $link setup --encrypt"
  elif [ -e "$home/storage.kdf" ] && [ ! -e "$home/.argos-encrypting" ] &&
    [ "$(cat "$home/storage.kdf" 2>/dev/null; say x)" = pendingx ]; then
    say "The setup of your storage in $home is not finished. To continue, run:"
    say "  $link setup"
  else
    say "The setup of your storage in $home is not finished. See how to continue:"
    say "  $page#if-encryption-setup-stops-early"
  fi
  [ "$claude" = no ] || say 'Then run this installer again to connect Claude Code.'
fi

exit 0
}
