<div align="center">

# Argos

<img src="docs/media/mark.svg" width="56" alt="">

**Manage database access for your agents.**

[Install](#install) · [Documentation](https://argos.aranea.dev/) · [Tool page](https://aranea.dev/tools/argos)

[![Release](https://img.shields.io/github/v/release/AraneaDev/argos?label=release)](https://github.com/AraneaDev/argos/releases)
[![Tool page](https://img.shields.io/badge/tool%20page-aranea.dev-0b7285)](https://aranea.dev/tools/argos)
[![CI](https://img.shields.io/github/actions/workflow/status/AraneaDev/argos/ci.yml?label=CI)](https://github.com/AraneaDev/argos/actions/workflows/ci.yml)
[![Coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FAraneaDev%2Fargos%2Fgh-pages%2Fcoverage.json)](https://github.com/AraneaDev/argos/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/AraneaDev/argos?label=license&color=yellow)](./LICENSE)
[![Language](https://img.shields.io/github/languages/top/AraneaDev/argos)](https://github.com/AraneaDev/argos)
[![Last commit](https://img.shields.io/github/last-commit/AraneaDev/argos?label=last%20commit)](https://github.com/AraneaDev/argos/commits/main)
[![Conventional Commits](https://img.shields.io/badge/commits-conventional-fe5196?logo=conventionalcommits&logoColor=white)](https://www.conventionalcommits.org/)
[![MCP Observatory](https://mcpobservatory.com/servers/github:AraneaDev/argos/badge.svg)](https://mcpobservatory.com/servers/github:AraneaDev/argos/security)

</div>

Argos gives MCP clients access to PostgreSQL, MySQL, SQL Server and SQLite. Claude writes the queries. You see what it ran and what came back, in Claude Code or a terminal, and manage connections in the terminal. Every client using the same managed home shares its enabled connections. Start with a read-only account on a test database.

![Claude Code with the Argos pane: Claude queries a shop database and the pane shows the statement, rows and schema. Then, with the pane closed, a delete brings up a popup above the prompt, which opens the pane for the review and the approval.](docs/images/claude-code/hero.gif)

## Install

On Linux, macOS or WSL, with Node.js 24.15+ and npm 10+:

```sh
curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh
```

This installs Argos in `~/.local/share/argos7`, with a link at `~/.local/bin/argos`. It opens `argos setup --encrypt` so you can create encrypted storage, then connects Claude Code. Run the same line to update. Your storage in `~/.argos7` stays as it is.

You can [read the script first](docs/install.md#read-the-script-first), pass [options](docs/install.md#options) or [install by hand](docs/install.md#install-by-hand). Native Windows, a custom home and unencrypted storage need the manual steps.

Choose storage encryption **before** starting a server or opening a new home normally. The installer keeps to that order. Keep the passphrase separately. If encrypted setup stops early, [check how to resume safely](docs/install.md#if-encryption-setup-stops-early) before continuing. In setup, choose management security, add a [connection](docs/connections.md), test it and explicitly enable it. [Migrating an INI?](docs/commands.md) Review the import before changing registrations.

## Use Claude Code

The installer registers the server and installs the pane once your storage exists. The terminal works independently. After a manual installation, or with `--no-claude`, register the server yourself, then preview and install the optional pane.

```sh
claude mcp add argos --scope user -- "$HOME/.local/bin/argos" serve
argos install-plugin
argos install-plugin --execute
```

Restart Claude Code and open `/argos`. Ask for a count on the test database. Open [Queries](docs/claude-code/pane.md) to see the statement, the timing and the result. The default **SQL only** recording stores the statement without its literal values and no result rows. The newest result is held in memory only. To store less or more, review the [recording settings](docs/permissions.md#recording-and-retention).

`argos tui` shows the same tabs in a terminal, and there you also manage connections. It is made for a dark terminal.

[Installation and recovery](docs/install.md) · [Permissions](docs/permissions.md) · [MCP tools](docs/api/mcp-tools-reference.md) · [All guides](docs/README.md)

[License](LICENSE) · [Changelog](CHANGELOG.md)
