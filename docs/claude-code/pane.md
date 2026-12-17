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

Open `/argos` and focus the pane. **Approvals** is the last tab. Press `a` to open the pending queue.

In `argos tui`, press `4` to see enabled connections. Press `m` to manage disabled connections too.

![Standalone terminal showing enabled connections with the current selection and its revision](../images/terminal/connections.png)

The pane and the terminal draw the same layout. The title and the pending approvals count sit on top. The views sit in a sidebar from 110 columns wide and in a tab row below that. The list fills the middle, with details beside it from 72 columns. The bottom row names the keys for the current screen, in the pane's letters or the terminal's arrows. Management groups its sections the same way. In the query workspace, a 140-column terminal keeps the history beside the page you opened.

The standalone TUI uses the same Knossos colors as Nekyia. Terminals advertising `COLORTERM=truecolor` or `COLORTERM=24bit` show the full palette. Other terminals use ANSI colors. Your terminal controls the background. Run `NO_COLOR=1 argos tui` to turn off colors.

With the pane open, a new request brings up **Approval required** on any tab. Use Ctrl+X Tab to focus the pane if needed. Press `v` to review, `n` to start a denial, or `b` to return to your work and leave the request pending. Both decisions require confirmation in a private local terminal. [Review a request](../permissions.md#review-a-request)

On an empty installation you may see **Manage Argos** first. Choose **Manage all · including disabled** to continue in a local terminal. In a standalone terminal, `argos setup` opens management directly.

| Action | Claude pane | Standalone main view |
| --- | --- | --- |
| Change tab | `h` / `l` | Left / Right or Tab |
| Select an item | `k` / `j` | Up / Down |
| Open a private screen | `o` | Enter |
| Go back | `b` | Esc |
| Manage connections | `m` | `m` |
| Review an approval | `a` then select and press `v` | `a` then select and press `v` |

The pane uses letters because Claude reserves some navigation keys. It accepts public form suggestions such as a connection name. Choose **Continue in local terminal** to finish. Keep secrets, URIs and SQL out of pane fields and chat. Private inspection, passwords, confirmation and exact approval review use a local terminal session. If the handoff cannot open, run `argos tui` with the same managed home and follow the standalone keys. If a call is waiting, review it there before the deadline. [Approval procedure](../permissions.md#review-a-request)

In Standard mode the private tabs list metadata in the pane itself. **Queries** and **Pins** show the time, connection, statement keyword and table names, with the outcome, row count, duration and client in the details. **Activity** shows when each connection was last used and how many queries failed. **Schema** shows table and view counts and when the snapshot was refreshed, without object names. **Audit** shows recent security events with their decision. Claude can read everything the pane shows, so SQL text, values, results, column names and session identifiers stay in the local terminal. Connections with recording Off or Ephemeral appear without queries. Strict mode keeps all of it local, as its sign-in requires. Press `d` for a row's details and `o` to open the full private screen in a local terminal.

## Inspect a query

1. Ask for a count on an enabled test connection. Open **Queries** (`1`), then `o` in Claude or Enter in the terminal. Sign in if prompted and select the target with Enter.
2. Select a query and press Enter. Check the client, outcome, elapsed time and number of rows. A count query may return one row containing a much larger count. **Metadata only** keeps the row count but omits the value. Review [recording settings](../permissions.md#recording-and-retention) before running a query whose results you need to inspect.
3. Scroll wrapped details with the arrows or Page Up and Page Down. Use `[` and `]` to page through lists and rows. Press `b` to return, `?` for keys and `q` to close the private screen.

Inside the private workspace, `h` opens history, `l` live results, `e` the editor, `p` pins, `c` cache clearing and `t` target selection. In details, `p` confirms pinning or unpinning when permitted. **Pins** (`5`) follows the original recording limits. **Results** (`6`) opens the live list. If eligible, `v` requests [temporary reveal](../permissions.md#redaction-and-reveal).

## Read-only editor

Open **Editor** (`3`), enter the private screen and choose an enabled connection. Press `i` and type one single-line read, for example `SELECT COUNT(*) FROM orders`. Enter accepts the text. Press `r` to run once. Use `b` to cancel a pending read or `a` to review a waiting request. Successful delivery clears the input. The private response can be viewed for up to 60 seconds, even with recording Off.

The editor has no parameter entry. Use [MCP bindings](../api/mcp-tools-reference.md#parameters) for parameterized statements. With SQL only or Full, `s` saves a sanitized draft, an empty save deletes it and `o` opens it. In query details, `e` can load available sanitized SQL. Inspect and edit placeholders before running. Original literals and bind values cannot be recovered from history.

The editor enforces read-only rules even on writable connections. SQLite opens the file read-only. PostgreSQL and MySQL use read-only sessions. SQL Server relies on the SQL checks and database permissions. Functions, locks and temporary objects can have side effects. Use a database login limited to the required reads.

## Schema, activity and audit

- **Schema** (`2`) opens the explorer. Choose a target and **Browse** to load permitted objects. Search within the view, inspect columns, indexes, keys, relationships and redaction indicators, then check changes and the last refresh. Use **Refresh now** to request new metadata. **Refresh interval in seconds** defaults to 60 and accepts 1–86,400. Expired snapshots refresh on use. **Offline · cached only** needs an existing snapshot and always marks it stale. Failed refreshes can also show stale data. **Clear cache** discards schema and query caches. If discovery waits for approval, press `a`, review, return and choose **Open approved schema**.
- **Activity** filters retained queries by connection, client (`MCP` or `Editor`), session and errors. Select details for **Same session** or **Same connection**. Totals cover matching retained entries across pages. Use **Retention** for limits.
- **Audit** opens the security record of decisions and outcomes. Filter by action, session or connection ID. Refresh for the latest entries. A successful approval does not establish that execution completed.
