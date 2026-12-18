# Platforms, clients and updates

[Install and start Argos](../install.md) is the reference for a first installation, and [the tutorial](../tutorials/01-installation.md) takes you through it step by step. This page covers what differs per platform, clients other than Claude Code, updating and removing.

## Requirements

| | Needs |
| --- | --- |
| Runtime | Node.js 24.15 or newer and npm 10 or newer |
| Pane | The Claude Code CLI with plugin support |
| Azure sign-in | The Azure CLI, on the path of the service |
| Keychain credentials | macOS Keychain, Windows Credential Manager or a Linux Secret Service such as GNOME Keyring |
| Databases | PostgreSQL, MySQL or MariaDB, SQL Server or Azure SQL, or a SQLite file |

The installer also uses `curl`, and `sha256sum` or `shasum`.

## Linux

```sh
curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh
```

The program goes into `~/.local/share/argos7`, with a link at `~/.local/bin/argos`. To do the same without the script, [install by hand](../install.md#install-by-hand).

Most distributions put `~/.local/bin` on your path at login. Open a new shell if `argos` is not found.

A server without a desktop usually has no Secret Service. Use the vault there.

## macOS

The line is the same as on Linux. `~/.local/bin` is not on the path by default, so add it to `~/.zprofile`:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

An application you start from the Dock does not read your shell profile. Give such a client the absolute path to `argos`, and to `node` if you installed it with a version manager.

## Windows

The installer does not support native Windows. Download `argos-mcp-*.tgz` from the [latest release](https://github.com/AraneaDev/argos/releases/latest) into an empty directory, and install into a directory only you can read. In PowerShell:

```powershell
New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\argos7"
'{"allowScripts":{"sqlite3":true}}' | Set-Content -Encoding ascii "$env:LOCALAPPDATA\argos7\package.json"
npm install --prefix "$env:LOCALAPPDATA\argos7" (Get-Item .\argos-mcp-*.tgz).FullName
& "$env:LOCALAPPDATA\argos7\node_modules\.bin\argos.cmd" version
```

The `package.json` lets npm 12 run the install script that `sqlite3` needs. Use `argos.cmd` with its absolute path when you register a client. The service listens on a named pipe that only your account can open.

## WSL

Windows and WSL are two machines to Argos. Each has its own Node, home, service and credentials.

- Install Argos on the side where your client runs. Inside WSL, use the same line as on Linux.
- Keep the managed home on the Linux file system, such as `~/.argos7`. A directory under `/mnt/c` usually cannot have the private permissions Argos asks for.
- Check the route to the database from inside WSL. A VPN on Windows does not always reach it.
- Windows Credential Manager is out of reach from WSL. Use the vault.

## Other clients

Argos is a stdio MCP server, so any client that can start a command can use it. The pane is for Claude Code only. With another client, keep `argos tui` open in a terminal to follow what it runs and to decide on approvals.

Print the absolute path first:

```sh
command -v argos
```

### Claude Desktop

Open **Settings** → **Developer** → **Edit Config** and add the server:

```json
{
  "mcpServers": {
    "argos": {
      "command": "/home/you/.local/bin/argos",
      "args": ["serve"]
    }
  }
}
```

Quit Claude Desktop completely and start it again.

### Cursor

Cursor reads the same `mcpServers` object from `~/.cursor/mcp.json`, or from `.cursor/mcp.json` in a project.

### VS Code

VS Code calls the object `servers`. In a workspace it lives in `.vscode/mcp.json`:

```json
{
  "servers": {
    "argos": {
      "type": "stdio",
      "command": "/home/you/.local/bin/argos",
      "args": ["serve"]
    }
  }
}
```

### A custom home

Add the option to the arguments of any client: `["serve", "--managed-home", "/absolute/private/path"]`.

All clients on one home share its enabled connections and permissions. Give a client its own home if it should see other databases.

## Build from source

```sh
git clone https://github.com/AraneaDev/argos.git
cd argos
npm ci
npm pack
```

`npm pack` runs the build and leaves an `argos-mcp-*.tgz` you [install by hand](../install.md#install-by-hand). [Development setup](../development/development-setup.md) covers working on Argos itself.

## Update

```sh
curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh
```

Run `argos` and press `y` when it [offers a newer version](../install.md#update), or run the line above. The line replaces the program and refreshes the Claude Code pane. The old service can keep running until a minute after its last client closes. Close your clients, wait a minute, then run `argos tui` and unlock storage and the vault if you use them.

With `--no-claude` the pane is not refreshed. Run `argos install-plugin --execute` yourself if you use it.

### Update by hand

Use these steps on native Windows, with a custom home, or if you installed by hand and want to keep it that way. On Windows, replace the first three commands with those under [Windows](#windows).

1. Download the new package from the [latest release](https://github.com/AraneaDev/argos/releases/latest).
2. Close your clients and wait a minute, so the running service stops.
3. Install the package over the old one and refresh the pane.

```sh
printf '%s\n' '{"allowScripts":{"sqlite3":true}}' > "$HOME/.local/share/argos7/package.json"
npm install --prefix "$HOME/.local/share/argos7" ./argos-mcp-*.tgz
argos version
argos install-plugin --execute
```

With a custom home, add `--managed-home /absolute/private/path` to the last command.

4. Run `argos tui` and unlock storage and the vault if you use them. Then start your clients again.

### What stays

Your settings stay in `~/.argos7`. Make an [encrypted backup](../operations/backup-recovery.md) first if you want a way back. If a client reports an incompatible service, the old service is still running: close everything that uses Argos and try again.

## Uninstall

```sh
claude plugin uninstall argos@argos --scope user --keep-data
claude mcp remove argos --scope user
npm uninstall --prefix "$HOME/.local/share/argos7" argos-mcp
rm "$HOME/.local/bin/argos"
```

This leaves `~/.argos7` with your settings, vault and history, and `~/.argos7-plugin` with the pane files. Delete them yourself if you are sure you do not need them. Remove entries from the operating system's credential store in setup first, with **Credentials and SSH** → **Remove**, because deleting the home leaves them behind.

## Check the installation

```sh
argos doctor
```

Doctor checks the plugin, the service, file permissions, storage and the vault, and answers `passed`, `failed` or `unavailable` for each. Storage can also be `locked`, which means the service waits for you to unlock it. [Monitoring](../operations/monitoring.md#health-check) explains each answer. It never starts the service, so run it while `argos tui` is open. The [troubleshooting guide](troubleshooting-guide.md) explains the failures.
