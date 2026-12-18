# Install and start Argos

On Linux, macOS or WSL, run one line:

```sh
curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh
```

It installs Argos, opens setup so you can create encrypted storage, and connects Claude Code. Run the same line later to update.

You need Node.js 24.15 or newer, npm 10 or newer, `curl`, and `sha256sum` or `shasum`. If something is missing, the installer names it and stops before it changes anything. The standalone terminal works without Claude Code. The pane also needs the Claude Code CLI with plugin support.

Use [the manual steps](#install-by-hand) on native Windows, with a custom managed home, or if you would rather not pipe a script to a shell. For storage without encryption, [skip setup in the installer](#storage-without-encryption).

## What the installer does

1. It downloads the package and `SHA256SUMS` from the release and compares the checksum.
2. It installs into a temporary directory and checks that Argos starts and that its SQLite module loads. Only then does it replace an existing installation. If a step before that fails, your old version stays in place.
3. It opens `argos setup --encrypt` when you have no storage yet. [Create the storage](#decide-on-storage-first), [set up access](#set-up-access), and press `q` when you are done.
4. It registers the `argos` server in Claude Code for your user and installs the [pane](./claude-code/pane.md). Restart Claude Code and open `/argos`.

Setup comes before Claude Code for a reason. Claude Code starts the server by itself once it is registered, and a server that starts in an empty home creates storage without encryption. So the installer leaves Claude Code alone until your storage exists. If you close setup early, or there is no terminal to open it in, it tells you what to do next. Finish setup and run the line again to connect Claude Code.

| Path | Contents |
| --- | --- |
| `~/.local/share/argos7` | The program. Every update replaces this directory |
| `~/.local/bin/argos` | A link to the program |
| `~/.argos7` | Your storage, created by setup |
| `~/.argos7-plugin` | The files of the Claude Code pane |

The installer never deletes or overwrites the files in `~/.argos7`. It needs no `sudo` and does not edit your shell profile. If `~/.local/bin` is not on your path, it prints the line to add. If it finds a file or link of yours in a place it wants to use, it stops and names it. An `argos` server that Claude Code already has for your user stays as it is, so check with `claude mcp get argos` that it points to this installation.

If you install Claude Code later, run the line again to register Argos.

### Storage without encryption

If you accept plaintext settings and activity on disk, skip setup in the installer, create the storage yourself, then run the line again to connect Claude Code:

```sh
curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh -s -- --no-setup
~/.local/bin/argos setup
curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh
```

### Options

| Option | Does |
| --- | --- |
| `--version=V` | Install version `V` instead of the latest |
| `--no-claude` | Leave Claude Code alone: no registration and no pane |
| `--no-setup` | Do not open setup, even in a terminal. If you have no storage yet, the installer prints the command to run yourself |
| `--help` | Show the options |

Pass options through the pipe with `sh -s --`:

```sh
curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh -s -- --no-claude
```

Argos 7.0.1 and older have no `SHA256SUMS` in their release, so `--version` cannot install them. Use the manual steps for those.

### Read the script first

Download the script and the checksums into an empty directory, and read the script before you run it.

```sh
curl -fsSLO https://github.com/AraneaDev/argos/releases/latest/download/install.sh
curl -fsSLO https://github.com/AraneaDev/argos/releases/latest/download/SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
less install.sh
sh install.sh
```

On macOS use `shasum -a 256` instead of `sha256sum`. The check should print `install.sh: OK`. It shows that the download matches the release.

### Update

When there is a newer version, `argos` says so before it opens:

| Key | What it does |
| --- | --- |
| `y` | Installs the new version, restarts the Argos service and opens the new version. |
| `n` | Opens the version you have. Argos asks again the next day. |
| `s` | Opens the version you have, and stays quiet until a later version comes out. |

The restart ends the connection between Claude Code and Argos, so restart Claude Code afterwards. Encrypted storage has to be unlocked again. While a query runs or waits for your approval, Argos does not update. When the installation fails, the version you have stays in place.

With the pane installed, Claude Code shows a short message at the start of a session. Updating itself always happens in a terminal.

You can also run the install line again at any time. Your settings stay in `~/.argos7`, and the pane is refreshed with the program. The old service then keeps running until a minute after its last client closes. [Platforms, clients and updates](./guides/installation-guide.md#update) has the details and the steps for an installation by hand.

#### The check for a newer version

Argos downloads the checksum list of the latest release from GitHub, usually once a day, and reads the version number from it. The request holds nothing about you, your databases or your queries. GitHub sees your IP address, as with any download. Without a connection, Argos starts as usual and tries again after an hour.

```bash
argos updates       # look now
argos updates off   # stop the daily check
argos updates on    # turn it on again
```

On Windows, with a [custom home](./guides/installation-guide.md#a-custom-home) or after an installation by hand, Argos only names the new version. You update it the way you installed it.

## Install by hand

These instructions cover the managed Argos 7 build. Check the package you actually installed. Older [release assets](https://github.com/AraneaDev/argos/releases) can still contain the INI-based interface. Keep your older package and registration details for [rollback](./commands.md#roll-back-to-argos-6).

### Install the package

Download `argos-mcp-*.tgz` from the [latest release](https://github.com/AraneaDev/argos/releases/latest) into an empty directory. Download `SHA256SUMS` next to it if the release has one, and run `sha256sum --check --ignore-missing SHA256SUMS` there. On macOS use `shasum -a 256` instead of `sha256sum`.

In a POSIX shell, start in a directory with a single managed `argos-mcp-*.tgz` tarball. For a source build, run `npm ci` and `npm pack` from the managed checkout first. Packing runs the package tests and build.

```sh
mkdir -p "$HOME/.local/share/argos7" "$HOME/.local/bin"
printf '%s\n' '{"allowScripts":{"sqlite3":true}}' > "$HOME/.local/share/argos7/package.json"
npm install --prefix "$HOME/.local/share/argos7" ./argos-mcp-*.tgz
argos="$HOME/.local/share/argos7/node_modules/.bin/argos"
"$argos" version
"$argos" help
```

Write `package.json` before you run `npm install`. npm 12 blocks the install scripts of dependencies unless that file allows them, and `sqlite3` needs its script to get its native module. Without the module [Argos does not start](./guides/troubleshooting-guide.md#could-not-locate-the-bindings-file). npm 10 and 11 install correctly with the same file. npm 12 still lists other blocked scripts, such as those of `ssh2` and `cpu-features`. Argos works without them.

npm gets the dependencies from its registry and the native module from GitHub, so the package file alone is not enough on a machine without a network.

Check that help lists `tui`, `doctor` and `--managed-home`. Keep using the same shell. Other guides use `argos` for this executable. To follow them literally, link it into a directory on your path, as the installer does.

```sh
ln -sf "$argos" "$HOME/.local/bin/argos"
export PATH="$HOME/.local/bin:$PATH"
```

Then [decide on storage](#decide-on-storage-first), [set up access](#set-up-access) and [connect a client](#connect-a-client).

### Windows

For native Windows use a private Windows directory, the installed `node_modules\.bin\argos.cmd` and absolute Windows paths. [Platforms, clients and updates](./guides/installation-guide.md#windows) has the PowerShell commands. Windows and WSL have separate runtimes, stores and services. Keep a WSL home on its private Linux filesystem. Arrange network access, DNS, authentication and any required routing in the environment where the service runs. Check these inside WSL even when Windows can reach the database.

## Decide on storage first

The installer opens this step for you. After a manual installation you start it yourself. For encrypted storage, **run this first in a private interactive terminal**, before opening the pane, starting stdio or using any command that opens the home.

```sh
argos setup --encrypt
```

Select **Create encrypted storage**, review the limitations and press `y`. Enter and repeat a separate storage passphrase. Keep it somewhere safe. The default home is `~/.argos7`. To choose another, add `--managed-home /absolute/private/path` consistently to setup, the server, the pane installer and inspection commands.

If you accept plaintext settings and activity on disk, use `argos setup` instead, as [described above](#storage-without-encryption). Even a normal server start can initialize an empty home this way. To move existing records to encrypted storage or recover a locked home, see [Backup and recovery](./operations/backup-recovery.md).

### If encryption setup stops early

**Keep the service and clients closed until you know which home to use.** Setup writes `.argos-encrypting` before creating `service.lock`. If setup stops before writing `storage.kdf`, that marker blocks plaintext initialization in a fresh home. An older build or a competing launch can leave only `service.lock`. A normal launch there can create plaintext storage.

- If setup failed to reserve encryption or you are unsure, leave that directory untouched. Start in a **fresh, empty private home** with `argos setup --encrypt --managed-home /absolute/new/private/home`. Use that same path for all subsequent commands and registrations.
- Use `argos setup` without `--encrypt` to resume only when you have confirmed the selected home is already encrypted or its original `storage.kdf` contains exactly `pending`. For a custom home include its `--managed-home` path. Expect **Unlock storage** or **Create encrypted storage** when starting the service. Never create or edit the marker yourself.

## Set up access

1. On **Choose management security**, select [Standard, Protected or Strict](./permissions.md). Standard is highlighted. Use the arrow keys and Enter. Read each review page with `j` and press `y` on the last page to confirm, or `n` to cancel.
2. In **Manage connections**, open **Security and vault** if you need to create or unlock a vault. Enter credentials only in the private prompts. The vault password, management password and storage passphrase serve different purposes.
3. [Add a test connection](./connections.md) or [import an INI](./commands.md#import-an-existing-ini). Review its permissions and recording level before enabling it for **all clients**.
4. Leave setup open while you try `argos connections` and `argos doctor` in another shell with the same executable. An empty list means no connections are currently visible to discovery. Doctor checks the running local service and installation. It can report failure before the service starts. Press `q` to close setup when finished. Run `argos tui` to open the main view.

## Connect a client

The installer connects Claude Code for you. Use these steps after a manual installation, for a custom home or for another client.

For any stdio MCP client, use the absolute path to the installed executable as its command and `["serve"]` as arguments. For a custom home, use `["serve", "--managed-home", "/absolute/private/path"]`. Reserve stdout for MCP messages.

For Claude Code, use a fresh name or first save and remove the old registration in its original scope. The example uses user scope across projects.

```sh
claude mcp add argos --scope user -- "$HOME/.local/bin/argos" serve
argos install-plugin
argos install-plugin --execute
```

The first `install-plugin` command previews the changes. The second installs the optional [pane](./claude-code/pane.md). Restart Claude Code and open `/argos`. Inspect the connection list, then try a permitted read. Claude scope controls where the client loads Argos. It does not isolate database access within a managed home.

The service runs on demand over private local IPC and stops when idle. After shutdown, reopen `argos tui` and unlock encrypted storage and any required vault before reconnecting clients. [Troubleshooting](./guides/troubleshooting-guide.md) covers startup and registration failures.
