# Use Argos in Claude Code and the terminal

Start with [installation](../install.md). Registering the MCP server gives the client database tools. Installing the pane adds `/argos`. The pane and standalone `argos tui` show the same screens. Management lives in the terminal only.

## Install, update or remove the pane

The [one-line installer](../install.md) registers the server and installs the pane for your user, and refreshes the pane when you run it again to update. Use the commands below after a manual installation, after `--no-claude`, or for another scope or home.

Choose storage protection and finish initial setup first. Preview before applying the installation. These commands use the default managed home and user scope.

```sh
argos install-plugin
argos install-plugin --execute
```

Use `--scope user`, `--scope project` or `--scope local`. For a project or local installation run both commands from that exact project directory. If you use `--managed-home /absolute/private/path`, specify the same directory on `install-plugin`, the server and standalone terminal.

`install-plugin` stages the private marketplace in `~/.argos7-plugin`. Keep it separate from the data directory `~/.argos7`. It records absolute paths for Node, the CLI and the managed home in `plugins/argos/hooks/argos.env.json`. Rerun `install-plugin --execute` after upgrading by hand, moving Node or the package, or replacing a legacy INI registration. It checks Claude's registrations, refreshes a matching installation with `--keep-data` and installs the new copy. Restart Claude Code or run `/reload-plugins`.

An incompatible home or unreadable registration in a different project or scope can block refresh. Inspect `claude plugin list --json`. Use the same managed home or remove the conflicting registration in its original scope first. Fix private directory permissions if necessary and retry the same install command with `--execute`.

To remove the user-scope pane, run `claude plugin uninstall argos@argos --scope user --keep-data`. Use the matching scope for other installs. Uninstall removes that registration. The managed data, marketplace files and inactive Claude cache may remain. Remove the MCP server registration separately if you want to stop client access.

## Navigate

Open `/argos` and focus the pane, or run `argos tui` in a terminal. Both show the same six tabs, drawn by the same code: **Queries**, **Schema**, **Connections**, **Activity**, **Audit** and **Approvals**, numbered `1` to `6`. Neither edits or runs a query. Claude writes every query and sends it through Argos; these tabs show what it ran and what came back.

![Connections tab in the terminal, with the m and q keys the pane does not have](../images/terminal/connections.png)

The top line names the open tab and, at its right end, how many approvals wait: `●` for none, `▲` when one does. The tabs come below it, then a row of figures for the current tab. The list fills the middle, with details beside it from 72 columns and under it on a narrower screen. The marked entry has a green edge. The bottom row names the keys. The terminal adds `m` for management and `q` to quit.

With the `dark` or `light` theme, in a terminal with full colour, the pane has its own colours for that theme. With any other theme or terminal it uses Claude Code's theme colours. The pane keeps the background of your terminal.

`argos tui` is made for a dark terminal and keeps your terminal's background too. Terminals advertising `COLORTERM=truecolor` or `COLORTERM=24bit` show the exact colours, other terminals the nearest of 256. Run `NO_COLOR=1 argos tui` to turn off colours.

A request that needs your approval brings up **Approval required** over any tab. Use Ctrl+X Tab to focus the pane if needed. Press `v` to review, `n` to start a denial, or Esc to return to your work and leave the request pending. The review opens in a private local terminal, where `y` on the last page approves. [Review a request](../permissions.md#review-a-request)

![Approval popup for a DELETE on shop with who asked, the time left and the keys Later, Review, Deny and Queue](../images/claude-code/approval.png)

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

## Approve with the pane closed

You do not have to keep the pane open. When a request waits for your approval, a popup appears above the prompt, about a second after Claude’s call starts to wait. It never takes over your keys, so you can finish typing first.

![Popup above the Claude Code prompt: DELETE on shop needs approval, with the time left and the keys Open pane, Review, Deny and Later](../images/claude-code/popup.png)

Press Ctrl+X Tab to go to the popup, then:

| Key | What it does |
| --- | --- |
| `p` | Opens the pane on this request, with the keys on it. From there `v` reviews and `n` denies. |
| `v` | Opens the review right away. |
| `n` | Starts a denial. |
| `l` | Hides the popup. The request stays pending until its deadline. |
| Esc | Returns to the prompt. The popup stays. |

You can also approve in a terminal: run `argos` and press `a`. The popup goes away after the decision. If you collapsed the area above the prompt, you get a short message instead: type `/argos` to see the request.

## What the tabs show

In Standard mode both surfaces show what Claude can already read. All examples use a small shop database.

### Queries

Lists each query with its time, connection, statement and tables. The details show the full statement as recorded, with literals replaced by `?`, then the client, row count and duration. Claude's newest query also shows its result rows, held in memory only.

![Queries tab in the pane with three recorded queries, the newest statement and its four result rows](../images/claude-code/queries.png)

With the newest query selected, the selection moves along when Claude runs the next one. It stays on an older query, and while you read details opened with Enter. An older query shows its statement and row count. Ask Claude to run it again to see the rows.

The pane shows up to 50 rows and 64 columns, with each value cut at 200 characters. The line above the result says which rows are on screen and how many there are. Claude may have received more than fits here.

### Schema

Lists the tables and views of one connection's snapshot, with figures for the snapshot. `n` moves to the next connection. A selected table shows its columns with keys, types and nullability, then its relations.

![Schema tab listing three tables and a view, with the columns and relations of customers](../images/claude-code/schema.png)

Argos reads a schema when Claude asks for one, so a connection nobody asked about shows `No schema snapshot yet`. Ask Claude for the schema of that connection to take or refresh a snapshot.

### Connections

Lists the enabled connections and their revision. The revision goes up whenever you save a change to a connection. Disabled connections stay out of this list and out of Claude's reach.

![Connections tab in the pane with four enabled connections](../images/claude-code/connections.png)

### Activity

Shows when each connection was last used, how many queries ran and how many failed. Select a connection to see its latest queries.

![Activity tab with the shop connection selected and its latest queries](../images/claude-code/activity.png)

### Audit

Shows recent security events with their decision. An event never contains SQL, parameters or rows, and it is kept even when recording is off.

![Audit tab listing authorized and completed executions on shop](../images/claude-code/audit.png)

### Approvals

Lists requests waiting for a decision, each with its short ID and deadline. Press `v` to open the exact review in a private terminal.

![Approvals tab with one pending request, who asked for it and its ID](../images/claude-code/approvals.png)

### When a tab stays empty

Connections with recording Off or Ephemeral appear without queries, and Metadata only shows no statement. Strict mode keeps the Queries, Schema, Activity and Audit tabs empty, as its sign-in requires. Session identifiers never appear.

## What Claude is told

Nothing about the pane. Opening it, changing tabs and reading a result stay out of the conversation. Claude receives only the replies to its own tool calls. After an approval request, that reply is the result or the refusal.

## Where things are kept

Everything lives in the managed home, `~/.argos7` by default, private to your user.

| File | Holds |
| --- | --- |
| `argos.db` | Connections, profiles and settings |
| `activity.db` | Query history and security events, within the [retention limits](../permissions.md#recording-and-retention) |
| `cache.db` | Schema snapshots |
| `storage.kdf` | Key derivation settings for encrypted storage, never the passphrase |
| `service.lock`, `service.sock` | The running service. Never delete these while it runs |

[Back up the home](../operations/backup-recovery.md) as a whole. Separate files do not restore on their own.

## When something fails

| Line | What to do |
| --- | --- |
| `Argos is not installed for this pane` | Run `argos install-plugin --execute`, then `/reload-plugins`. |
| `the Argos service did not answer` | Run `argos tui` on the same home and unlock storage if it asks. After an upgrade, let the old service stop first. |
| `the Argos service sent data the pane does not understand` | The pane and the service come from different versions. [Refresh the pane](#install-update-or-remove-the-pane) and restart the service. |
| `No schema snapshot yet` | Ask Claude for the schema of this connection. |
| `Rows are shown for the newest query only` | Ask Claude to run the query again. |

The [troubleshooting guide](../guides/troubleshooting-guide.md) covers failing connections and refused requests.
