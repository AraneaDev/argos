# Use Argos in Claude Code and the terminal

Start with [installation](../install.md). Registering the MCP server gives the client database tools. Installing the pane adds `/argos`. The pane and standalone `argos tui` show the same screens. Management lives in the terminal only.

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

Open `/argos` and focus the pane, or run `argos tui` in a terminal. Both show the same six tabs, drawn by the same code: **Queries**, **Schema**, **Connections**, **Activity**, **Audit** and **Approvals**, numbered `1` to `6`. Neither edits or runs a query. Claude writes every query and sends it through Argos; these tabs show what it ran and what came back.

![Connections tab in the terminal, with the m and q keys the pane does not have](../images/terminal/connections.png)

The title, the connections and the pending approvals count sit on top, the tabs below them, then a row of figures for the current tab. The list fills the middle, with details beside it from 72 columns and under it on a narrower screen. The bottom row names the keys. The terminal adds `m` for management and `q` to quit.

The terminal uses the colours the pane takes from Claude Code's default dark theme, so both look alike. Terminals advertising `COLORTERM=truecolor` or `COLORTERM=24bit` show the exact colours, other terminals the nearest of 256. Your terminal controls the background. Run `NO_COLOR=1 argos tui` to turn off colours.

With the pane open, a new request brings up **Approval required** on any tab. Use Ctrl+X Tab to focus the pane if needed. Press `v` to review, `n` to start a denial, or Esc to return to your work and leave the request pending. Both decisions require confirmation in a private local terminal. [Review a request](../permissions.md#review-a-request)

![Approval popup in the pane with the Review, Deny, Later and Queue keys](../images/claude-code/approval.png)

The pane and the terminal take the same keys once the pane has the focus:

| Action | Keys |
| --- | --- |
| Change tab | Left / Right, or the tab's number |
| Select an item | Up / Down |
| Show details | Enter |
| Go back | Esc |
| Next connection on Schema | `n` |
| Review an approval | `a`, then select it and press `v` |

Esc on a tab's list hands the focus back to the prompt. In a pane seated full screen, where Claude Code keeps the arrows for itself, `h` / `l`, `k` / `j`, `d` and `b` do the same.

Management lives in the terminal only: run `argos` and press `m`, or `argos setup` for setup. Passwords, confirmation and exact approval review also use a local terminal session. If the pane cannot open one for an approval, run `argos tui` with the same managed home and press `a`, then `v`. [Approval procedure](../permissions.md#review-a-request)

## What the tabs show

In Standard mode both surfaces show what Claude can already read.

- **Queries** lists each query with its time, connection, statement and tables. The details show the full statement as recorded, with literals replaced by `?`, then the client, row count and duration. Claude's newest query also shows its result rows, held in memory only. For an older query, ask Claude to run it again. With the newest query selected, the selection moves along when Claude runs the next one. It stays on an older query, and while you read details opened with Enter.

  ![Queries tab in the pane with three recorded queries, the newest statement and its four result rows](../images/claude-code/queries.png)

- **Schema** lists the tables and views of one connection's snapshot, with figures for the snapshot. `n` moves to the next connection. A selected table shows its columns with keys, types and nullability, then its relations. Ask Claude for the schema of a connection to take or refresh a snapshot.

  ![Schema tab listing three tables and a view, with the columns and relations of customers](../images/claude-code/schema.png)

- **Connections** lists the enabled connections and their revision.

  ![Connections tab in the pane with four enabled connections](../images/claude-code/connections.png)

- **Activity** shows when each connection was last used, how many queries ran and how many failed.

  ![Activity tab with the shop connection selected and its latest queries](../images/claude-code/activity.png)

- **Audit** shows recent security events with their decision.

  ![Audit tab listing authorized and completed executions on shop](../images/claude-code/audit.png)

- **Approvals** lists requests waiting for a decision.

  ![Approvals tab with one pending request, its deadline and its ID](../images/claude-code/approvals.png)

Connections with recording Off or Ephemeral appear without queries, and Metadata only shows no statement. Strict mode keeps the Queries, Schema, Activity and Audit tabs empty, as its sign-in requires. Session identifiers never appear.
