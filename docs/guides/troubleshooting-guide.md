# Troubleshoot managed Argos

Find the symptom, run the check, then change one thing at a time. Run checks in the same environment and with the same managed home as the client. Never post credentials, raw queries, terminal captures, settings exports or database files in a report.

## Start here

```sh
argos version
argos doctor
argos connections
```

1. `version` shows which package your shell finds. Run `command -v argos` if it is not the one you installed.
2. `doctor` checks the installation and the running service. It never starts the service, so it fails when nothing is running. Open `argos tui` in another terminal and repeat.
3. `connections` lists what clients can see. Add `--managed-home <path>` to each command if you use a custom home.

In management, **Test** on a connection names the stage that failed. **Security audit** shows whether a request was refused or ran.

## Installation and startup

### Help describes an INI wizard

Your shell runs an older package. Check the absolute path and [install the managed build](../install.md) separately.

### The installer stops

It prints the reason after `error:`. Until the new version has passed its checks, your old installation stays in place.

- **Argos needs the following.** Install or update what it lists. If the Node.js version is wrong, check that `node` in this terminal is the one you expect.
- **A file or link it did not make.** Move the path it names somewhere else and run the line again.
- **The checksum is wrong.** Nothing was installed. Try again later.
- **The sqlite3 module does not load.** See the next section.

If it says that the setup of your storage is not finished, [check how to continue](../install.md#if-encryption-setup-stops-early).

### `Could not locate the bindings file`

Argos cannot load `sqlite3`, because npm did not run its install script. npm 12 blocks those scripts by default. Argos itself hides the cause: `argos version` still works, but `argos serve` says `Argos could not start.` and the terminal says `Argos terminal unavailable.` Both have other causes too, so check the module:

```sh
cd "$HOME/.local/share/argos7"
node -e 'require("sqlite3")'
```

No output means the module loads. If you see the error, allow the script and run it again. Installing the package a second time is not enough.

```sh
npm pkg set --json allowScripts.sqlite3=true
npm rebuild --ignore-scripts=false sqlite3
node -e 'require("sqlite3")'
```

You can also run the [installer](../install.md) again, which replaces the whole program directory. It needs `npm config get ignore-scripts` to say `false`.

### Setup requires an empty private home

If encryption setup failed, or you are unsure whether it was reserved, leave the directory untouched. Start with a fresh, empty directory:

```sh
argos setup --encrypt --managed-home /absolute/new/private/home
```

Keep any `.argos-encrypting` marker in place. A lock file alone can still allow plaintext initialization. [Check when it is safe to resume](../install.md#if-encryption-setup-stops-early).

### The server stops before listing tools

Read what it wrote to stderr. The usual causes:

- Encrypted storage is locked. Open `argos tui`, enter the passphrase and restart the client.
- The registration passes an INI file that was never imported. Follow the [reviewed import](../commands.md#import-an-existing-ini) in that home.
- The client starts a different package. Compare the path in `claude mcp get argos` with `command -v argos`.

### Doctor reports a failed service

Keep `argos tui` open and repeat. Check that you own the home, that it is private to your user and that its path is short and local. On Windows check the user account and named pipe permissions.

## Claude Code

### Claude does not see the tools

Run `claude mcp list`. If `argos` is missing, [register it](../install.md#connect-a-client). If it failed to connect, work through the server checks above. After the service has restarted, reconnect with `/mcp` or start a new session.

### The connection list is empty

1. Compare `--managed-home` in the registration, the pane installation and your terminal.
2. In management, check that the connection is **enabled**. New connections start disabled.
3. Check the profile. When discovery needs approval, the connection stays out of the list.

### The pane has old controls or does not load

The pane and the package come from different versions. [Refresh the registration](../claude-code/pane.md#install-update-or-remove-the-pane) and run `/reload-plugins`. Running the [installer](../install.md#update) again refreshes both. The [pane guide](../claude-code/pane.md#when-something-fails) explains each message.

### The pane cannot open a terminal

Use `argos tui` on the same home to finish a private review.

## Connections

Open the connection in management and choose **Test**. It stops at the first stage that fails.

| Failed stage | Check |
| --- | --- |
| **credentials** | Unlock the vault or the native store. For an environment reference, the variable must exist where the service started. |
| **dns** | The hostname, resolved from the machine or WSL environment that runs the service. |
| **ssh** | The bastion address, username, key and SHA256 host fingerprint in the SSH profile. |
| **socket** | Port, firewall, VPN and whether the server listens on that address. |
| **tls** | The certificate must match the hostname you entered. For MySQL use a DNS name instead of an IP address. |
| **authentication** | Username, password, or the Azure tenant and directory. |
| **database** | The database name, or the file path and its permissions for SQLite. |
| **privileges** | The grants of the account. A warning does not block reads. |

### PostgreSQL

```sh
psql "host=pg.example.test port=5432 dbname=reports user=reader sslmode=verify-full"
```

If this fails too, the problem is outside Argos. Check `pg_hba.conf` for the client address and give the account read access:

```sql
GRANT CONNECT ON DATABASE reports TO reader;
GRANT USAGE ON SCHEMA public TO reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO reader;
```

### MySQL

```sh
mysql -h mysql.example.test -u reader -p reports
```

`SHOW GRANTS` shows what the account can reach. Argos lists only tables with a visible direct `SELECT` grant, so a missing table usually means a missing grant. Check that the account is allowed from your host and that `bind-address` accepts remote connections.

### SQL Server

```sh
sqlcmd -S sql.example.test -d reports -U reader
```

For a username and password, the server must allow SQL Server authentication. TCP/IP has to be enabled in SQL Server Configuration Manager.

### SQLite

Use an absolute path. The user running the service needs read access to the file and access to its directory. A path under `/mnt/c` in WSL differs from the Windows path to the same file.

### SSH

```sh
ssh -i /path/to/key user@bastion.example.test
ssh-keyscan bastion.example.test | ssh-keygen -lf -
```

Compare the fingerprint with one from a trusted source before you enter it. Keep the private key readable for your user only, with `chmod 600`. The database host in the connection is the address as the bastion sees it.

### It works in Windows but not in WSL

They have separate networks, credentials and Argos homes. Run the checks inside the environment where the service runs.

### A credential is unavailable

Unlock the vault, unlock the native store or restore the external identity. After changing an environment variable, close all clients and let the service stop before you start a new one.

## Queries

### `Request refused by policy or approval.`

Nothing ran. Check in this order:

1. **SELECT only** blocks every write, whatever the profile allows.
2. The [permission profile](../permissions.md#database-access) may deny the operation.
3. The approval was refused or its deadline of 120 seconds passed.
4. Object restrictions or redaction may exclude a column. `SELECT *` can include one. Ask Claude to name the columns.

### `Execution interrupted or failed. Outcome unknown.`

The statement reached the database and failed there. Argos withholds the driver message, because it can contain data. Compare table and column names in **Schema**. Also check the timeout of the connection. For a write, look in the database before you repeat it.

### A call is waiting

Press `a`, select the request and press `v`. Read the exact input and approve or deny it. If the deadline passed, check **Audit** before asking again.

### The result is cut off

`truncated` is true when the row limit of the connection or the response budget was reached. Ask for fewer columns, add a filter or page through the rows. Raise the limit in the connection only when the client can handle it.

### A query is slow

Ask Claude to use `sql_analyze_performance`. It measures the read once and gives advice. For an execution plan, use the tools of the database.

### The schema looks out of date

Ask Claude to refresh the schema, or choose **Refresh now** in the **Schema explorer**. Check the stale flag and the time. Offline inspection cannot verify current access.

### No SQL or rows in the history

Check the [recording level and limits](../permissions.md#recording-and-retention). The default keeps statements and no rows. Edits to a connection, credential or profile can purge its records.

## Versions and recovery

For a version conflict, close all associated clients and terminals, let the old service stop, then restart with matching binaries and plugin. The default service idle timeout is 60 seconds. Never delete active service locks. For failures involving storage keys or a damaged home, preserve all files and use [recovery](../operations/backup-recovery.md).
