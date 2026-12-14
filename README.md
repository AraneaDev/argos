<div align="center">

# Argos

<img src="docs/media/mark.svg" width="56" alt="">

**See every query your agent runs.**

[Install](#install) · [Documentation](https://araneadev.github.io/argos/) · [Tool page](https://aranea.dev/tools/argos)

[![Release](https://img.shields.io/github/v/release/AraneaDev/argos?label=release)](https://github.com/AraneaDev/argos/releases)
[![Tool page](https://img.shields.io/badge/tool%20page-aranea.dev-0b7285)](https://aranea.dev/tools/argos)
[![CI](https://img.shields.io/github/actions/workflow/status/AraneaDev/argos/ci.yml?label=CI)](https://github.com/AraneaDev/argos/actions/workflows/ci.yml)
[![Tests](https://img.shields.io/badge/tests-2172%20passing-2b8a3e)](tests/)
[![Coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FAraneaDev%2Fargos%2Fgh-pages%2Fcoverage.json)](https://github.com/AraneaDev/argos/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/AraneaDev/argos?label=license&color=yellow)](./LICENSE)
[![Language](https://img.shields.io/github/languages/top/AraneaDev/argos)](https://github.com/AraneaDev/argos)
[![Last commit](https://img.shields.io/github/last-commit/AraneaDev/argos?label=last%20commit)](https://github.com/AraneaDev/argos/commits/main)
[![Conventional Commits](https://img.shields.io/badge/commits-conventional-fe5196?logo=conventionalcommits&logoColor=white)](https://www.conventionalcommits.org/)
[![MCP Observatory](https://mcpobservatory.com/servers/github:AraneaDev/argos/badge.svg)](https://mcpobservatory.com/servers/github:AraneaDev/argos/security)
[![Status](https://img.shields.io/badge/status-in%20development-orange)](#install)

</div>

Argos connects Claude Code to databases you configure. Compare an answer with the SQL and the rows it returned. Give each connection only the access it needs.

![Inspecting SQL and results in the Queries tab](docs/images/claude-code/queries.png)

## Install

This pre-release installs from source. Use Node.js 24.15+ and the Claude Code CLI. Start with a test database and a read-only account.

```sh
git clone https://github.com/AraneaDev/argos.git
cd argos
npm install
npm run build
npm run setup
claude mcp add argos --scope user -- \
  node "$(pwd)/dist/cli.js" serve --config "$HOME/.config/argos/config.ini"
```

## Inspect a query

[Install the pane](docs/install.md#4-install-the-pane) and start a fresh session. Ask Claude to count the rows in a table you know. Open `/argos`, choose **Queries** and select the count. Check the connection, filters and result against the answer.

[Connection examples](docs/connections.md) · [Permissions and redaction](docs/permissions.md)

[License](LICENSE) · [Changelog](CHANGELOG.md)
