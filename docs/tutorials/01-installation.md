# Install Argos step by step

From one line in a terminal to a first answer in Claude Code. The [installation reference](../install.md) covers encryption, interrupted setups and Windows in more detail.

## Before you start

- Linux, macOS or WSL. On native Windows, [install by hand](../install.md#install-by-hand).
- Node.js 24.15 or newer and npm 10 or newer. Check with `node --version` and `npm --version`.
- The Claude Code CLI for the pane. The terminal works without it.
- PostgreSQL, MySQL, SQL Server or SQLite, with an account that can only read. A [disposable SQLite file](../guides/quick-start.md) is enough to try it.

## Step 1: run the installer

```sh
curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh
```

The installer checks your Node.js and npm, downloads the latest release and installs it for your user. Then it opens setup in the same terminal. Steps 2 and 3 happen there. [What the installer does](../install.md#what-the-installer-does) lists every change it makes, and you can [read the script first](../install.md#read-the-script-first).

To check the installation, open a second terminal:

```sh
argos version
argos help
```

<!-- x-release-please-start-version -->
```text
Argos v7.3.0
```
<!-- x-release-please-end-version -->

Look for `tui`, `--encrypt` and `--managed-home` in the help. If they are missing, your shell found an older package. If `argos` is not found, `~/.local/bin` is not on your path. Add this line to your shell profile and open a new terminal:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

## Step 2: choose storage and security

The installer starts this command for you. After a manual installation, run it yourself:

```sh
argos setup --encrypt
```

Choose **Create encrypted storage**. Enter a storage passphrase twice and keep it somewhere safe. Argos cannot recover it. Then choose a security mode. **Standard** is highlighted and suits a personal machine. [Permissions](../permissions.md) compares it with Protected and Strict.

![First-run page with the Standard, Protected and Strict security modes](../images/terminal/security-mode.png)

## Step 3: add a connection

Setup opens on **Connections**. Choose **New connection** and the type of database.

![Argos setup showing the six sections and three example SQLite connections](../images/terminal/setup.png)

Save it, run **Test** and choose **Enable** when the result looks right. A new connection is disabled and read-only until you change that. For a server database, create its credential first. [Manage connections](../connections.md#server-databases) has the steps.

## Step 4: connect Claude Code

Press `q` to leave setup. The installer continues, registers the server in Claude Code and installs the pane. Restart Claude Code.

If you closed setup before the storage existed, finish setup and run the installer again. After a manual installation, register the server and install the pane yourself:

```sh
claude mcp add argos --scope user -- "$(command -v argos)" serve
argos install-plugin
argos install-plugin --execute
```

The first `install-plugin` previews the changes, the second applies them.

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

To update Argos, run the line from step 1 again.

The [command reference](../commands.md) lists every option.

## If something goes wrong

See the [troubleshooting guide](../guides/troubleshooting-guide.md). Coming from Argos 6, [import your INI file](../commands.md#import-an-existing-ini) instead of adding connections by hand.
