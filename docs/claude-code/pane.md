# Use Argos in Claude Code and the terminal

Start with [installation](../install.md). Registering the MCP server gives the client database tools. Installing the pane adds `/argos`. Either the pane or standalone `argos tui` can open the same management, inspection and review screens.

## Install, update or remove the pane

Choose storage protection and finish initial setup first. Preview before applying the installation. These commands use the default managed home and user scope.

```sh
argos install-plugin
argos install-plugin --execute
```

Use `--scope user`, `--scope project` or `--scope local`. For a project or local installation run both commands from that exact project directory. If you use `--managed-home /absolute/private/path`, specify the same directory on the installer, the server and standalone terminal.

The installer stages the private marketplace in `~/.argos7-plugin`. Keep it separate from the data directory `~/.argos7`. It records absolute paths for Node, the CLI and the managed home in `plugins/argos/hooks/argos.env.json`. Rerun the installer after upgrading, moving Node or the package, or replacing a legacy INI registration. It checks Claude's registrations, refreshes a matching installation with `--keep-data` and installs the new copy. Restart Claude Code or run `/reload-plugins`.

An incompatible home or unreadable registration in a different project or scope can block refresh. Inspect `claude plugin list --json`. Use the same managed home or remove the conflicting registration in its original scope first. Fix private directory permissions if necessary and retry the same install command with `--execute`.

To remove the user-scope pane, run `claude plugin uninstall argos@argos --scope user --keep-data`. Use the matching scope for other installs. Uninstall removes that registration. The managed data, marketplace files and inactive Claude cache may remain. Remove the MCP server registration separately if you want to stop client access.

## Navigate

Open `/argos` and focus the pane, or run `argos tui` in a terminal. Both show the same six tabs, drawn by the same code: **Queries**, **Schema**, **Connections**, **Activity**, **Audit** and **Approvals**, numbered `1` to `6`. Neither edits or runs a query. Claude writes every query and sends it through Argos; these tabs show what it ran and what came back. Press `m` for management and `a` for the pending approvals.

![Standalone terminal showing enabled connections with the current selection and its revision](../images/terminal/connections.png)

The title, the connections and the pending approvals count sit on top, the tabs below them, then a row of figures for the current tab. The list fills the middle, with details beside it from 72 columns and under it on a narrower screen. The bottom row names the keys, in the pane's letters or the terminal's arrows.

The standalone TUI uses the same Knossos colors as Nekyia. Terminals advertising `COLORTERM=truecolor` or `COLORTERM=24bit` show the full palette. Other terminals use ANSI colors. Your terminal controls the background. Run `NO_COLOR=1 argos tui` to turn off colors.

With the pane open, a new request brings up **Approval required** on any tab. Use Ctrl+X Tab to focus the pane if needed. Press `v` to review, `n` to start a denial, or `b` to return to your work and leave the request pending. Both decisions require confirmation in a private local terminal. [Review a request](../permissions.md#review-a-request)

On an empty installation you may see **Manage Argos** first. Choose **Manage all · including disabled** to continue in a local terminal. In a standalone terminal, `argos setup` opens management directly.

| Action | Claude pane | Terminal |
| --- | --- | --- |
| Change tab | `h` / `l` | Left / Right or Tab |
| Select an item | `k` / `j` | Up / Down |
| Show details | `d` | Enter |
| Go back | `b` | Esc |
| Next connection on Schema | `n` | `n` |
| Manage connections | `m` | `m` |
| Review an approval | `a` then select and press `v` | `a` then select and press `v` |

The pane uses letters because Claude reserves some navigation keys. It accepts public form suggestions such as a connection name. Choose **Continue in local terminal** to finish. Keep secrets, URIs and SQL out of pane fields and chat. Passwords, confirmation and exact approval review use a local terminal session. If the handoff cannot open, run `argos tui` with the same managed home and follow the terminal keys. [Approval procedure](../permissions.md#review-a-request)

## What the tabs show

In Standard mode both surfaces show what Claude can already read.

- **Queries** lists each query with its time, connection, statement and tables. The details show the full statement as recorded, with literals replaced by `?`, then the client, row count and duration. Claude's newest query also shows its result rows, held in memory only. For an older query, ask Claude to run it again.
- **Schema** lists the tables and views of one connection's snapshot, with figures for the snapshot. `n` moves to the next connection. A selected table shows its columns with keys, types and nullability, then its relations. Ask Claude for the schema of a connection to take or refresh a snapshot.
- **Connections** lists the enabled connections and their revision.
- **Activity** shows when each connection was last used, how many queries ran and how many failed.
- **Audit** shows recent security events with their decision.
- **Approvals** lists requests waiting for a decision.

Connections with recording Off or Ephemeral appear without queries, and Metadata only shows no statement. Strict mode keeps the Queries, Schema, Activity and Audit tabs empty, as its sign-in requires. Session identifiers never appear.
