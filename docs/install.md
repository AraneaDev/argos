# Install, configure and register Argos

## Installation

**Requirements:** Node.js >= 24.15 and the [Claude Code CLI](https://docs.claude.com/en/docs/claude-code).
Connecting to Azure SQL or Azure Database for PostgreSQL with
`authentication=azure-cli` additionally needs the
[Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) on `PATH`
and a completed `az login`; nothing else does.

### 1. Install

Download the `argos-mcp-*.tgz` file from the [latest GitHub release](https://github.com/AraneaDev/argos/releases/latest) into an empty directory. The pane is included in both downloads starting with 6.2.1. Use npm 10+ to install the local tarball and its dependencies from that directory.

```bash
npm install --prefix "$HOME/.local/share/argos" ./argos-mcp-*.tgz
argos="$HOME/.local/share/argos/node_modules/.bin/argos"
"$argos" --version
```

Alternatively, build from source.

```bash
git clone https://github.com/AraneaDev/argos.git
cd argos
npm ci
npm run build
argos="$PWD/dist/cli.js"
```

Continue in the same shell so the commands below use the executable you chose.

### 2. Configure databases
```bash
mkdir -p "$HOME/.config/argos"
config="$HOME/.config/argos/config.ini"
"$argos" setup --config "$config"
```
Interactive wizard for adding database connections, security settings, and SSH tunnels. It writes a `config.ini`, by convention at `~/.config/argos/config.ini`, though any path works. You can also add databases at runtime with the `sql_add_database` tool.

### 3. Register with Claude Code
```bash
claude mcp add argos --scope user -- \
  "$argos" serve --config "$config"
```

Scopes:

| Scope | Flag | Where it lives | Use when |
|-------|------|----------------|----------|
| User | `--scope user` | `~/.claude.json` | You want Argos in every project (most common) |
| Project | `--scope project` | `.mcp.json` in the repo | You want to share it with your team via git |
| Local | *(default)* | Per-project, private | You're just trying it out |

### 4. Install the pane
```bash
"$argos" install-plugin --config "$config"            # preview
"$argos" install-plugin --config "$config" --execute  # install
```
Use the same `config.ini` you registered the server with: the pane reads the history the server
writes beside it. Start a new Claude Code session afterwards.

### 5. Verify
```bash
claude mcp list
```
You should see `argos` listed as connected. Its tools appear in Claude Code as `mcp__argos__sql_query`, `mcp__argos__sql_get_schema`, and so on, and `/argos` opens the pane.

### Removing it
```bash
claude plugin uninstall argos
claude plugin marketplace remove argos
claude mcp remove argos --scope user
```
