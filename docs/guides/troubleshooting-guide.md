# Troubleshoot managed Argos

Run checks in the same environment and managed home as the client. Never post credentials, raw queries, terminal captures, settings exports or database files in a report.

| Symptom | Check |
| --- | --- |
| Help describes an INI wizard | Check the absolute executable path and `argos help`. [Install the managed build](../install.md) separately. |
| Setup requires an empty private home | If encryption setup failed or you are unsure it was reserved, leave the directory untouched. Use `argos setup --encrypt --managed-home /absolute/new/private/home` with a fresh empty directory. Keep any `.argos-encrypting` marker in place. A lock file alone can still allow plaintext initialization. [Check when it is safe to resume](../install.md#if-encryption-setup-stops-early). |
| Server stops before listing tools | Read stderr. Unlock encrypted storage in `argos tui`. For an explicit INI path follow [reviewed import](../commands.md#import-an-existing-ini) in that home. Restart the client. |
| Doctor reports a failed service | `argos doctor` only checks an existing service. Keep `argos tui` open and repeat. Check ownership, private permissions and a short local home path. On Windows check the user account and named pipe permissions. |
| Connection list is empty | Compare `--managed-home` across commands. In management, check **Enable** and discovery policy. An approval requirement excludes a target from the aggregate list. |
| Connection fails | In management run **Test** on that entry. Check the last observation time and failed stage. Verify DNS, routing, SSH identity, fingerprint and database grants inside the actual runtime. Windows and WSL can have different access. |
| A credential is unavailable | Unlock the vault, unlock the native store or restore the external identity in the service environment. If you changed environment variables, close clients and let the existing owner stop before starting a new one. |
| A call is waiting | Press `a` then `v` on the request from the main view of `argos tui`. Review the exact input or deny it. If the deadline passed, inspect the audit before deciding whether another request is appropriate. |
| The schema looks out of date | Check the stale flag and time. Choose **Refresh now** in **Schema explorer**. Inspect the selected database and grants. Offline inspection cannot verify current server access. |
| No SQL or rows in history | Check the [recording level and limits](../permissions.md#recording-and-retention), retention warnings and the selected connection. Revocation and edits can purge records. No missing data is reconstructed automatically. |
| The pane has old controls or cannot open a terminal | [Refresh the matching registration](../claude-code/pane.md#install-update-or-remove-the-pane) and restart Claude. Use `argos tui` on the same home to finish private actions. |

For a version conflict, close all associated clients and terminals, let the old service stop, then restart with matching binaries and plugin. The default service idle timeout is 60 seconds. Never delete active service locks. For failures involving storage keys or a damaged home, preserve all files and use [recovery](../operations/backup-recovery.md).
