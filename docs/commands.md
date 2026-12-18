# CLI commands and migration

The examples use the [installed executable](./install.md) on your path. To update Argos, [run the installer again](./install.md#update). Each managed home has its own local service and database files. The default is `~/.argos7`. To select another, append `--managed-home /absolute/private/path` to the relevant command. Keep the directory separate from the installed package and `~/.argos7-plugin`.

| Command | What it does |
| --- | --- |
| `argos` or `argos tui` | Open the terminal. An unconfigured home opens security setup. Press `m` for management in a configured home. |
| `argos setup` | Open setup or go straight to management. |
| `argos setup --encrypt` | Reserve an empty private home for encrypted storage before any normal launch. |
| `argos setup --config /absolute/path/config.ini` | Open the interactive legacy import review. |
| `argos serve` | Start a stdio MCP client of the local service. |
| `argos connections` | Print permitted enabled connections as JSON. |
| `argos schema <db> [--refresh]` | Print permitted schema as JSON. Use a connection name or ID. Inspect `stale` even after refresh. |
| `argos doctor` | Check installation metadata and a running service without starting one or connecting to a database. |
| `argos install-plugin [--scope user\|project\|local] [--execute]` | Preview the Claude Code installation. Add `--execute` to apply it. |
| `argos updates` | Look for a newer version now. |
| `argos updates on` or `argos updates off` | Turn the daily check for a newer version on or off. |
| `argos help` or `argos version` | Show usage or package version. |

In `argos setup`, use Left and Right or Tab to change sections. Use Up and Down to select an action and Enter to open it. Short terminals show the active section above the action list. Select a section directly with `1` Connections, `2` Groups, `3` Security, `4` Redaction, `5` Files or `6` Activity. Press `i` to import an INI file or `p` to open redaction profiles from the setup home screen.

The JSON inspection commands follow [MCP policy](./api/mcp-tools-reference.md), including discovery approvals. The old `query`, `history`, `result`, `pin`, `unpin` and `pins` commands are retired. To see what Claude ran, use the [pane](./claude-code/pane.md) or `argos`. There is no unattended approval, password or settings command.

## Import an existing INI

1. Save a private backup of the old INI, companion files, original package, plugin and client registrations. Record the **working directory** used by the old server. Close the old clients while migrating. Install the managed package separately and [choose storage protection](./install.md#decide-on-storage-first).
2. In **Security and vault**, create or unlock a vault if importing passwords there. Alternatively select an available native credential store during import. Leave the old files intact and restrict their permissions. They may still contain plaintext secrets.
3. Run `argos setup --config /absolute/path/config.ini` in a terminal, or select **Import INI** under management and enter the absolute path. Bare `argos` and `argos tui` also accept `--config`. The deprecated `argos-setup` opens the same interactive workflow.
4. Check **Working directory**. It starts at the file's parent. Change it to the old launch directory so relative SQLite and SSH paths resolve correctly. Choose **Secret provider** to switch between vault and OS keychain. Editing either path or switching the provider returns focus to **Preview import**. Press Enter to continue. If the vault is locked or missing, you can unlock or create it here without restarting the import. Check destination providers, connection names, TLS, SSH, read-only requirements, limits and redaction. Resolve name conflicts, ambiguous keys and unsupported options before retrying. The old `mcp_configurable` and `extension.debug` settings have no effect. For a non-loopback SSH bind, use a private migration copy with [a supported address](./connections.md#ssh). Only the path actually imported will be mapped.
5. Check every currently enabled connection in the shared list. **All clients using this home, including clients registered with other INI paths, share every enabled connection under its policy.** Confirm only if that is acceptable. Choose **Import after review**, read all pages and confirm with `y`. Cancelling leaves a new path unmapped. Repeat the review for each additional file.
6. Imports start **disabled**. Open each connection, verify credentials and policy, test it and confirm **Enable** separately. For a formerly writable entry choose an explicit permission profile in **Edit** first. To make it read-only, set **select only** to true and choose **Read-only**. Save offline before enabling.
7. Replace the client registration with [the managed command](./install.md#connect-a-client) and reinstall the matching pane. Check `argos connections` and a read against the expected database from each client.

Argos never searches for an INI, writes one or syncs later edits. Import stages credentials and commits the configuration and canonical path mapping together. If interrupted, restore access to the chosen provider and retry the review. Cleanup of pending entries may have to wait for an unlock. A mapped file will not import twice.

Existing explicit `--config PATH` or `--config=PATH` registrations on `argos serve` and deprecated `argos-mcp` only work for an existing path confirmed in that home. An unknown or missing path, or a locked store that prevents checking it, stops startup with instructions on stderr and no protocol output. No path selects a subset of connections.

## Roll back to Argos 6

1. Stop the new MCP clients, close the pane and terminals, and let the managed service stop. Check any interrupted database work before retrying it. Rollback of the application cannot undo committed SQL.
2. Restore the original installation and private INI backup, any key files and the original **working directory**. Restore the old MCP command, arguments, scope and environment. Use the matching old plugin and its original installation procedure. The compatibility binaries in the managed package still open managed storage.
3. Restart the old client and verify a known read. Keep the managed home separate. Changes made there do not propagate back to the INI.

Legacy `.argos/` beside the INI still holds its own `journal.jsonl`, `spool/` and `pins.json`. The old client applies its spool limits (30 days and 200 MiB by default) and pin rules. Legacy audit files such as `~/.argos/audit/` also remain separate. Managed retention does not clean up these files. Protect or retire them under your own retention policy after the rollback window.
