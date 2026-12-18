# Manage connections

Open `argos setup` or press `m` in the terminal. The [Claude Code pane](./claude-code/pane.md) shows connections but does not manage them. Sign in if prompted. Changes apply to the selected managed home.

Use `1` through `6` to switch sections in setup. In **Connections**, use the arrow keys to select **New connection** or a saved database, then press Enter.

![Argos setup showing the six sections and three example SQLite connections](./images/terminal/setup.png)

## Connect a test database

1. Choose **New connection** → **sqlite**. Enter a unique **Name**, such as `scratch`, and an absolute **File** path to an existing test database. Use Enter to edit and accept a field, Ctrl+U to clear it and Esc to cancel.
2. Keep **Enabled** set to **No**, **SELECT only** set to **Yes**, **Permission profile** set to **Read-only** and **Redaction profile** set to **Secrets**. Check **Recording** before running queries. [SQL only](./permissions.md#recording-and-retention) is the default.
3. Choose **Save offline** or press `s`. Page through the review with `j` and confirm with `y`. This validates the settings without reaching the database.
4. Open **scratch** and choose **Test**. Confirm the request. Management can test a disabled connection. Inspect the observed time and applicable checks for DNS, SSH, network, TLS, authentication, database access and privileges. A saved status describes the last test. Argos never polls the database for connectivity.
5. Choose **Enable** and review the policy and shared access. Every client using this managed home can now request permitted operations. Check `argos connections` and `argos schema scratch`. To stop access choose **Disable**. Disabled entries disappear from MCP discovery and cannot be called by ID.

The form below shows the draft before saving. Replace the example path with the absolute path to your own [test database](./guides/quick-start.md).

![SQLite form with the File field selected, access disabled and the Read-only profile selected](./images/terminal/connection.png)

An unreachable enabled connection stays listed when discovery is allowed. Use **Edit** to correct it, or **Duplicate** to start a separate disabled draft. Review the endpoint and select credentials again. **Paste URI** accepts a connection string in the private terminal and discards any password. Never put a URI with secrets in a command, public pane field or chat.

![Actions for a saved connection: Edit, Duplicate, Test, Disable, Clear cache, Recording, Redaction rules and Permissions](./images/terminal/database.png)

## Server databases

In the **Security** section, open **Credentials and SSH** → **New database credential**. Choose a provider and a descriptive name. Enter a stored secret only after reviewing the prompt. For `vault`, first use **Security and vault** → **Create vault** or **Unlock vault**. The `native` provider requires an available operating-system credential store. With `environment`, enter the variable name and make the value available to the process starting the service.

![Security section of setup with Security and vault, Credentials and SSH and Permission profiles](./images/terminal/manage-security.png)

![Credentials and SSH page with entries for a database credential, an SSH credential and an SSH profile](./images/terminal/credentials.png)

Choose **Check providers** in either credential picker to check local prerequisites in the running service. It checks read access to a dedicated native test entry, the vault lock, the presence of the Azure CLI on the service path and whether the SSH agent socket variable is set. Environment references are resolved on use. The check does not sign in, contact an agent or test the database. You can still edit offline and create references before the external identity is available.

Choose **New connection**, select the adapter and set **Database credential**. For a database called `reports`, use the actual hostname, port, database and a dedicated reader username. These are example endpoints.

| Adapter | Host | Typical port | Login |
| --- | --- | --- | --- |
| `postgresql` | `pg.example.test` | 5432 | Password or Azure CLI |
| `mysql` | `mysql.example.test` | 3306 | Password |
| `mssql` | `sql.example.test` | 1433 | Password or Azure CLI |

New network connections start with TLS and certificate verification enabled. Verify the hostname and trusted certificate chain before connecting. Review timeouts, row, batch and complexity limits in the form. Keep a database role with only the required grants. See [Permissions](./permissions.md#database-access) for the read-only role check.

For verified MySQL TLS use a DNS name on the server certificate. Through SSH, enter the database DNS name reachable from the bastion. Argos checks that name while connecting to the local tunnel. The MySQL driver cannot reliably verify an IP address on its TLS socket, so Argos refuses verified MySQL connections to IP literals.

### Azure CLI

For Azure Database for PostgreSQL and Azure SQL, install the Azure CLI in the service environment and sign in with `az login` as a dedicated reader mapped in the database. For a separate local profile, set `AZURE_CONFIG_DIR` before signing in. Select `azure-cli` as the credential provider, choose `postgresql` or `sqlserver` and supply the tenant GUID and absolute Azure directory where needed. Select that credential on the matching connection and check **authentication**, tenant and directory agree. Use the mapped PostgreSQL username for PostgreSQL. Azure authentication requires verified TLS. Check the effective database identity before allowing agent access.

### SSH

Create a **New SSH credential** for a password, private key path or local SSH agent. Keep key files private and available at the path the service sees. Choose **New SSH profile** to reuse the bastion across connections. Supply the bastion host, port, username, credential and a SHA256 host fingerprint obtained through a trusted channel. Keep host key checking enabled. Select the profile in the connection and use the database address reachable from the bastion.

Managed SSH listeners bind only to `127.0.0.1` or `::1`. Blank or `localhost` uses `127.0.0.1`. A legacy wildcard or external `ssh_local_host` blocks import. Correct the setting on a private copy and review the exact path you import. Arrange any network access in the service environment, including WSL.

## Legacy name checks

Argos preserves `name_check` when importing and editing a legacy connection. Automatic table and column name corrections have been retired. Check the schema and correct the SQL explicitly.

## Changes and shared references

- **New group** and the **group** field organize connections. Moving one preserves permissions. Under **Groups**, check the complete affected list before a bulk test, enable or disable. Inspect each outcome.
- For rotation, create the replacement credential first. Select the old credential → **Replace**, review every dependent connection and SSH profile, then confirm. The old credential stays until separately removed. Reassign all uses before **Remove**.
- A change can interrupt pending work and purge affected history, results and caches. If another session changes settings, reopen the form and review again. Check the database outcome of interrupted writes before proceeding.
- To move settings, see [export and encrypted backup](./operations/backup-recovery.md).

![Groups section of setup with New group selected](./images/terminal/manage-groups.png)
