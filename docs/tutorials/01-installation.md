# Install Argos step by step

From a release file to a first answer in Claude Code. The [installation reference](../install.md) covers encryption, interrupted setups and Windows in more detail.

## Before you start

- Node.js 24.15 or newer and npm 10 or newer. Check with `node --version` and `npm --version`.
- The Claude Code CLI for the pane. The terminal works without it.
- PostgreSQL, MySQL, SQL Server or SQLite, with an account that can only read. A [disposable SQLite file](../guides/quick-start.md) is enough to try it.

## Step 1: install the package

Download `argos-mcp-*.tgz` from the [latest release](https://github.com/AraneaDev/argos/releases/latest) into an empty directory. Run these commands there.

```sh
npm install --prefix "$HOME/.local/share/argos7" ./argos-mcp-*.tgz
export PATH="$HOME/.local/share/argos7/node_modules/.bin:$PATH"
argos version
argos help
```

<!-- x-release-please-start-version -->
```text
Argos v7.0.1
```
<!-- x-release-please-end-version -->

Look for `tui`, `--encrypt` and `--managed-home` in the help. If they are missing, your shell found an older package. Add the `export` line to your shell profile to keep the command available.

## Step 2: choose storage and security

```sh
argos setup --encrypt
```

Enter a storage passphrase twice and keep it somewhere safe. Argos cannot recover it. Then choose a security mode. **Standard** is highlighted and suits a personal machine. [Permissions](../permissions.md) compares it with Protected and Strict.

![First-run page with the Standard, Protected and Strict security modes](../images/terminal/security-mode.png)

## Step 3: add a connection

Setup opens on **Connections**. Choose **New connection** and the type of database.

![Argos setup showing the six sections and three example SQLite connections](../images/terminal/setup.png)

Save it, run **Test** and choose **Enable** when the result looks right. A new connection is disabled and read-only until you change that. For a server database, create its credential first. [Manage connections](../connections.md#server-databases) has the steps.

## Step 4: connect Claude Code

Press `q` to leave setup, then register the server and install the pane.

```sh
claude mcp add argos --scope user -- "$(command -v argos)" serve
argos install-plugin
argos install-plugin --execute
```

The first `install-plugin` previews the changes, the second applies them. Restart Claude Code.

## Step 5: verify

1. Run `argos doctor`. It checks the running service and the installation.
2. Run `argos connections`. Your connection is listed.
3. Open `/argos` in Claude Code and ask Claude a question about the database. The query appears under **Queries**.

## Commands you will use

| Command | Does |
| --- | --- |
| `argos` or `argos tui` | Open the tabs in a terminal. Press `m` to manage |
| `argos setup` | Open management directly |
| `argos connections` | List enabled connections |
| `argos schema <name>` | Show the structure of one connection |
| `argos doctor` | Check the service and the installation |
| `argos serve` | Start the MCP server. Your client does this for you |

The [command reference](../commands.md) lists every option.

## If something goes wrong

See the [troubleshooting guide](../guides/troubleshooting-guide.md). Coming from Argos 6, [import your INI file](../commands.md#import-an-existing-ini) instead of adding connections by hand.
