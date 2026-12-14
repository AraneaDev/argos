# CLI commands and migration

## CLI

| Command | Description |
|---------|-------------|
| `argos serve` | Start the Argos MCP server on stdio (this is what Claude Code invokes) |
| `argos setup` | Run the interactive configuration wizard |
| `argos install-plugin` | Install the [Claude Code pane](./claude-code/pane.md) (preview; `--execute` to install) |
| `argos connections` | List the configured connections as JSON |
| `argos schema <db> [--refresh]` | Print a database's schema as JSON |
| `argos query <db> --sql <sql>` | Run a read-only query and record it in the history |
| `argos history`, `argos result <id>` | Page through the history and a saved result |
| `argos pin`, `argos unpin <id>`, `argos pins` | Manage pinned queries |
| `argos help` | Show usage (also what plain `argos` does) |
| `argos version` | Show the version |

The pane runs the JSON commands for you; they are there for scripts too. `argos` is exposed as a
`bin` entry, so `npm link` (or a global install) puts it on your `PATH`.

## Migrating from Argos-MCP

The project was renamed from Argos-MCP to Argos. If you set it up before the rename:

- **Claude Code registration:** re-register under the new name so the tools appear as
  `mcp__argos__*`:

  ```bash
  claude mcp remove argos-mcp   # whatever name you registered it under
  claude mcp add argos --scope user -- \
    node /abs/path/to/argos/dist/cli.js serve --config /abs/path/config.ini
  ```

- **Commands:** `argos-mcp` is now `argos serve`, and `argos-setup` is now `argos setup`.
  The old names still work for one release and print a deprecation notice to stderr.
- **Audit logs** are now written to `~/.argos/audit/`. Earlier logs stay in
  `~/.argos-mcp/audit/`; move them over if you want one trail.
- **Server log** is now `argos.log` (was `argos-mcp.log`).
- **Repository:** `AraneaDev/Argos-MCP` is now `AraneaDev/argos`; GitHub redirects the old URL,
  but update your remote with `git remote set-url origin https://github.com/AraneaDev/argos.git`.
