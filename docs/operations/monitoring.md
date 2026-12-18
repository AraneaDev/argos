# Monitoring

See what Claude ran, what Argos decided and whether a connection works. Everything on this page is local: Argos sends no telemetry and opens no metrics endpoint.

## Where to look

| Question | Place |
| --- | --- |
| What did Claude run, and what came back? | **Queries** in `/argos` or `argos tui` |
| How many queries, how fast, how many failed? | **Activity** |
| Who decided what, and what was refused? | **Audit** |
| Is something waiting for me? | **Approvals** |
| Does this connection still work? | **Connections**, then **Test** in setup |
| Is the installation healthy? | `argos doctor` |

## Queries

![Queries tab with the newest query, its SQL and its rows](../images/claude-code/queries.png)

Each entry has the connection, the sanitized SQL, the outcome, the row count and the time it took. The selection follows the newest query until you move it. What you see depends on the [recording level](../permissions.md#recording-and-retention): with **SQL only** the rows of the newest query are shown from memory and not kept.

## Activity

![Activity tab with totals and recent queries](../images/claude-code/activity.png)

**Activity** adds up what was recorded. Look here for a connection that suddenly fails more often, or for queries that take longer than they used to. In management you can filter by connection and outcome, and change what is kept under **Retention**.

![Activity page in management with filters and totals](../images/terminal/activity.png)

## Audit

![Audit tab with recent security events](../images/claude-code/audit.png)

The audit is separate from query history. It is written even when recording is off, and it contains no SQL, parameters or rows. Each event has:

| Field | Contents |
| --- | --- |
| `at` | Time in UTC |
| `session`, `request` | IDs that tie the events of one request together |
| `action` | `execution`, `approval` or a management action such as unlocking storage |
| `decision` | See below |
| `connection`, `revision` | Which connection, and which version of its settings |
| `policyRevision` | Which version of the permission profile |

A statement normally gives two events: `authorized` before it runs and `completed` after it.

| Decision | Meaning |
| --- | --- |
| `authorized` | Argos let it through, or you confirmed a management action |
| `completed` | It finished |
| `uncertain` | It was sent and did not finish cleanly. Check the database. |
| `refused` | Not executed |
| `approved`, `denied` | Your answer to an approval |
| `expired`, `cancelled`, `invalidated` | The approval ended without an answer |
| `revoked` | A management session ended |

An `authorized` without a second event means the service stopped in between. Treat it as uncertain.

Events are kept for 90 days by default. They are records in the managed home, so someone with full access to your account can delete them. For an audit trail that survives that, use the log of the database server.

## Approvals

![Approvals tab with one pending request](../images/claude-code/approvals.png)

The tab shows a count while something is waiting. A request expires after two minutes. If that happens often, keep `argos tui` open on a second screen, or raise `ARGOS_APPROVAL_TIMEOUT_MS` where the service starts.

## Counters over MCP

Claude can ask for counters with `sql_get_metrics`:

```json
{ "executions": 5, "errors": 1, "cacheHits": 0 }
```

They start at zero with every service start and after a change to the connection. With recording off they do not count at all.

## Connection tests

![Connections tab with the status of each database](../images/claude-code/connections.png)

Argos does not poll your databases. The status is that of the last test. Choose **Test** on a connection to check each stage: credentials, DNS, SSH, network, TLS, authentication, database and privileges. The first stage that fails tells you where to look, and the [troubleshooting guide](../guides/troubleshooting-guide.md#connections) has the likely causes.

Test several connections at once under **Groups** → **Test**.

## Health check

```sh
argos doctor
```

```json
{
  "plugin": "passed",
  "service": "passed",
  "permissions": "passed",
  "storage": "passed",
  "vault": "unavailable"
}
```

The command prints this on one line. Its exit code is 1 if a check failed, so you can use it in a script.

| Field | When it is not `passed` |
| --- | --- |
| `plugin` | `unavailable` means the pane is not installed. `failed` means it belongs to another home, Node or package |
| `service` | `failed` means nothing is running, or the service did not answer. Doctor does not start it |
| `permissions` | `failed` means the home does not exist, or the home or a file in it is readable by others or owned by someone else |
| `storage` | `locked` means the service runs and waits for you to unlock it with `argos tui`. If the terminal then shows **Storage locked · recovery required**, the storage could not be opened. See [Lost keys and damaged storage](backup-recovery.md#lost-keys-and-damaged-storage). `failed` means the service found damage in open storage. `unavailable` means doctor could not ask the service, usually because it is not running |
| `vault` | `unavailable` means it is locked or not created, or doctor could not ask the service. Normal if you do not use it |

## Keep an eye on disk space

Activity can use up to 500 MB by default. When it is full, Argos removes expired records and the oldest results first. A warning on **Activity** means cleanup or recording failed, usually because the disk is full. Lower the limits under **Retention**, or record less.

## Watch the database too

Argos only sees what goes through Argos. Give it its own database account, so its statements stand out in the server's own views:

```sql
SELECT usename, state, query_start, left(query, 80)
FROM pg_stat_activity
WHERE usename = 'argos_reader';
```

Run that with an administrator account outside Argos. MySQL has `SHOW PROCESSLIST` and SQL Server has `sys.dm_exec_requests`.

## A weekly look

1. Open **Audit** and check the refusals. Many refusals on one connection often mean its profile does not match the work.
2. Open **Queries** and sort out what failed or took long.
3. Check whether every enabled connection is still needed.
