# Install and start Argos

Use Node.js 24.15 or newer and npm 10 or newer. The standalone terminal works without Claude Code. The pane also needs the Claude Code CLI with plugin support.

These instructions cover the managed Argos 7 build. Check the package you actually installed. Older [release assets](https://github.com/AraneaDev/argos/releases) can still contain the INI-based interface. Keep your older package and registration details for [rollback](./commands.md#roll-back-to-argos-6).

## Install the package

In a POSIX shell, start in a directory with a single managed `argos-mcp-*.tgz` tarball. For a source build, run `npm ci` and `npm pack` from the managed checkout first. Packing runs the package tests and build.

```sh
npm install --prefix "$HOME/.local/share/argos7" ./argos-mcp-*.tgz
argos="$HOME/.local/share/argos7/node_modules/.bin/argos"
"$argos" version
"$argos" help
```

Check that help lists `tui`, `doctor` and `--managed-home`. Keep using the same shell. Other guides use `argos` for this executable. To follow them literally, add the directory to this shell's path.

```sh
export PATH="$HOME/.local/share/argos7/node_modules/.bin:$PATH"
```

For native Windows use a private Windows directory, the installed `node_modules\.bin\argos.cmd` and absolute Windows paths. Windows and WSL have separate runtimes, stores and services. Keep a WSL home on its private Linux filesystem. Arrange network access, DNS, authentication and any required routing in the environment where the service runs. Check these inside WSL even when Windows can reach the database.

## Decide on storage first

For encrypted storage, **run this first in a private interactive terminal**, before opening the pane, starting stdio or using any command that opens the home.

```sh
argos setup --encrypt
```

Select **Create encrypted storage**, review the limitations and press `y`. Enter and repeat a separate storage passphrase. Keep it somewhere safe. The default home is `~/.argos7`. To choose another, add `--managed-home /absolute/private/path` consistently to setup, the server, the pane installer and inspection commands.

If you accept plaintext settings and activity on disk, use `argos setup` instead. Even a normal server start can initialize an empty home this way. To move existing records to encrypted storage or recover a locked home, see [Backup and recovery](./operations/backup-recovery.md).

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

For any stdio MCP client, use the absolute path to the installed executable as its command and `["serve"]` as arguments. For a custom home, use `["serve", "--managed-home", "/absolute/private/path"]`. Reserve stdout for MCP messages.

For Claude Code, use a fresh name or first save and remove the old registration in its original scope. The example uses user scope across projects.

```sh
claude mcp add argos --scope user -- "$argos" serve
"$argos" install-plugin
"$argos" install-plugin --execute
```

The first installer command previews the changes. The second installs the optional [pane](./claude-code/pane.md). Restart Claude Code and open `/argos`. Inspect the connection list, then try a permitted read. Claude scope controls where the client loads Argos. It does not isolate database access within a managed home.

The service runs on demand over private local IPC and stops when idle. After shutdown, reopen `argos tui` and unlock encrypted storage and any required vault before reconnecting clients. [Troubleshooting](./guides/troubleshooting-guide.md) covers startup and registration failures.
