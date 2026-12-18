# Configuration guide

Every setting in Argos 7, where you find it and what it does. There is no configuration file to edit: settings live in the managed home and you change them in `argos setup`. To bring over an old INI file, see [importing](../commands.md#import-an-existing-ini).

## Open the settings

```sh
argos setup
```

Or press `m` in `argos tui`. Setup has six sections. Press the number to jump to one.

![Argos setup with its six sections and three example connections](../images/terminal/setup.png)

| Key | Section | Contains |
| --- | --- | --- |
| `1` | Connections | New connection, Paste URI and every saved connection |
| `2` | Groups | New group and bulk actions on a group |
| `3` | Security | Security and vault, Credentials and SSH, Permission profiles |
| `4` | Redaction | Redaction profiles and Create profile from template |
| `5` | Files | Import INI, Export, Restore, Encrypted backup |
| `6` | Activity | Recording, Activity, Security audit, Schema explorer |

Argos shows a review before it saves. Page through it with `j` and confirm with `y`. A change can end pending approvals and clear cached results of the connections it touches.

## Connection settings

Choose **New connection**, or open a saved one and choose **Edit**.

![Connection form with the fields of a SQLite database](../images/terminal/connection.png)

### Identity and access

| Field | Default | Meaning |
| --- | --- | --- |
| Name | — | The name Claude uses. Must be unique in this home. |
| Host, Port, Database, Username | — | Where the database is and who signs in. SQLite has a **File** field with an absolute path instead. |
| Database credential | — | A reference to a stored secret or an Azure CLI login. See [credentials](#credentials). |
| Enabled | No | Whether clients see the connection and can use it. |
| Group | — | Ordering only. A group gives no permissions. |
| Permission profile | Read-only | What each kind of statement may do. See [permission profiles](#permission-profiles). |
| SELECT only | Yes | Refuses everything that is not a read, whatever the profile says. |
| Require read-only role | No | Refuses the connection if its database role can write, or if Argos cannot find out. |
| Redaction profile | Secrets | Which columns are masked in results. |
| SSH profile | — | The bastion to connect through. |

Argos uses the strictest setting that applies. To allow a write, you need a profile that allows it, **SELECT only** off, and a database role with the grants.

### TLS and Azure

| Field | Default | Meaning |
| --- | --- | --- |
| Use TLS | Yes for network databases | Encrypt the connection. |
| Verify certificate | Yes | Check the certificate chain and the host name. |
| Azure login | No | PostgreSQL and SQL Server only. Take a token from the Azure CLI. Requires verified TLS. |

The [database guides](../databases/postgresql.md) explain the details per engine.

### Query limits

| Field | Default | What happens above it |
| --- | --- | --- |
| Connection timeout (ms) | 30000 | The connection attempt fails. |
| Query timeout (ms) | 30000 | Argos cancels the statement and reports the outcome as unknown. |
| Max rows | 1000 | Argos stops reading and sets `truncated` to true. |
| Max batch size | 10 | The batch is refused. |
| Max joins | 10 | The statement is refused. |
| Max subqueries | 5 | The statement is refused. |
| Max unions | 3 | The statement is refused. |
| Max GROUP BY clauses | 5 | The statement is refused. |
| Max complexity score | 100 | The statement is refused. |
| Max query length | 10000 | The statement is refused. |

[Performance tuning](../operations/performance-tuning.md#query-limits) explains how the score is calculated and when to change a limit.

## Credentials

Open **Security** → **Credentials and SSH** → **New database credential** and pick a provider.

![Credentials and SSH page with a database credential, an SSH credential and an SSH profile](../images/terminal/credentials.png)

| Provider | Where the secret is | Choose it when |
| --- | --- | --- |
| `vault` | Encrypted in the managed home, behind its own password | You want one solution on every platform. Unlock it after each service start. |
| `native` | macOS Keychain, Windows Credential Manager or Linux Secret Service | You have a desktop session that unlocks it for you. |
| `environment` | A variable in the environment of the service | Another tool already supplies the secret. |
| `azure-cli` | Nowhere. Argos asks `az` for a token | The database uses Microsoft Entra sign-in. |

A connection stores only the reference. Use **Replace** on a credential to move every connection that uses it to a new one.

An `environment` credential is read by the **service**, which starts with the environment of the first client that needs it. If you change the variable, let the service stop and start again.

## SSH profiles

A profile holds a bastion's host, port, username, credential and host key fingerprint. Several connections can share it. [Connect through SSH](../databases/ssh-tunneling.md) walks through creating one, and [SSH tunnels in detail](../features/enhanced-ssh-tunneling.md) covers timeouts and local ports.

## Permission profiles

![Permission profiles page with the three templates](../images/terminal/profiles.png)

A profile sets **Allow**, **Require approval** or **Deny** for nine operations: read, discovery, insert, update, delete, create, alter, drop and truncate. **Read-only**, **Developer** and **Unrestricted** are fixed templates. Duplicate one to make your own.

A profile can also limit schemas, tables and columns with patterns. `*` stands for any text and `?` for one character. You can use up to 100 patterns of 256 characters each. [Permissions](../permissions.md#object-restrictions) describes what such a limit allows.

## Redaction profiles

![Redaction profiles page with the four built-in profiles](../images/terminal/redaction-profiles.png)

**None**, **Secrets**, **Personal data** and **Strict** are built in. [Mask sensitive columns](../features/field-redaction.md) shows how to write your own rules and preview them.

## Recording and retention

![Recording page with the global default and the level of each connection](../images/terminal/recording.png)

**Recording** has a global default and an optional override per connection. The levels are Off, Metadata only, SQL only (the default), Full and Ephemeral. [Permissions](../permissions.md#recording-and-retention) compares them.

| Retention setting | Default |
| --- | --- |
| Query history | 30 days |
| Stored results | 7 days |
| Security audit | 90 days |
| Total activity storage | 500 MB |
| Rows per stored result | 1000 |
| Size per stored result | 5 MB |

Change them under **Activity** → **Retention**.

## Schema snapshots

Argos keeps the structure of each connection and refreshes it when it is older than the interval: 60 seconds by default, and 1 to 86400 seconds if you change it in the **Schema explorer**. `argos schema <name> --refresh` asks for a new snapshot right away.

## Management security

**Security and vault** → **Change mode or idle time** switches between Standard, Protected and Strict. The idle lock of Protected and Strict can be 1 to 1440 minutes. [Permissions](../permissions.md#management-security) compares the modes.

## Environment variables

Set these where the service starts. A running service keeps the values it started with.

| Variable | Default | Meaning |
| --- | --- | --- |
| `ARGOS_SERVICE_IDLE_MS` | `60000` | How long the service stays up after the last client leaves. |
| `ARGOS_APPROVAL_TIMEOUT_MS` | `120000` | How long a request waits for your decision. |
| `SSH_AUTH_SOCK` | — | The socket of your SSH agent, for credentials of that type. |
| `AZURE_CONFIG_DIR` | — | The Azure CLI profile to use, if a credential does not name one. |
| `NO_COLOR` | — | Turns off colours in the terminal. |
| `COLORTERM` | — | `truecolor` gives the full palette in the terminal. |

## Where things are stored

| Path | Contents |
| --- | --- |
| `~/.argos7` | The managed home: settings, vault, history, audit and schema snapshots |
| `~/.argos7-plugin` | The files of the Claude Code pane |

Use `--managed-home /absolute/private/path` for another home. Give the same path to the server, the pane installer and every command. Each home has its own service, connections and passwords, so a second home is also how you keep two sets of connections apart.

## Move settings to another machine

**Files** → **Export** writes the connections of a home without secrets. **Restore** reads such a file and leaves the restored connections disabled. **Encrypted backup** copies a whole home. [Backup and recovery](../operations/backup-recovery.md) describes all three.
