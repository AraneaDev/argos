# Database layer

Everything between an approved request and the database: connections, tunnels, adapters, limits and the schema. The [system architecture](system-architecture.md) shows where this fits.

## Parts

```text
execution
   └─ connection manager
        ├─ credentials        vault, keychain, environment, Azure
        ├─ tunnel manager     SSH, if there is a profile
        └─ adapter factory
             ├─ PostgreSQL
             ├─ MySQL and MariaDB
             ├─ SQL Server
             └─ SQLite
```

| Part | File | Task |
| --- | --- | --- |
| Execution | `src/service/execute.ts` | Order, limits, transactions, masking, recording |
| Connection manager | `src/classes/ConnectionManager.ts` | Opens and closes the connection |
| Tunnel manager | `src/classes/EnhancedSSHTunnelManager.ts` | Forwards a local port through a bastion |
| Adapters | `src/database/adapters` | The differences between databases |
| Catalog | `src/service/catalog.ts` | Reads tables, columns, indexes and keys |

An adapter gets SQL that has already been approved and returns plain rows. It decides nothing about permissions and masks nothing.

## Opening a connection

A connection opens when the first statement needs it.

1. Get the credential: from the vault, the keychain, the environment or the Azure CLI.
2. Open the SSH tunnel, if there is a profile, and check the host key.
3. Open the database connection, with TLS if it is on. Through a tunnel, the certificate is still checked against the real host name.
4. Ask the database what the role may do.
5. If **Require read-only role** is on and the role can write, or the answer is missing, close it again.

If a step fails, the request fails. Argos does not try again by itself: the next request starts over. The secret stays in the memory of the service while the connection is open, and is never part of an error.

## One connection, one queue

The service keeps one connection per database and runs statements one by one. That is slower than a pool for many clients at once, and it rules out a class of mistakes: no client can land in another's transaction, and session settings stay predictable. For a person working with Claude, the wait is rarely noticeable. Make a second connection to the same database if it is.

## Limits

| Limit | Where it is applied |
| --- | --- |
| Length, joins, subqueries, unions, complexity | Before anything is sent |
| Batch size | Before anything is sent |
| Rows | While reading. The adapter stops at the limit |
| Time | In the service, and in the database where it can |
| Reply size | After masking. Whole rows are left out at the end |

When the time is up, the service cancels the statement and closes a connection it no longer trusts. The client hears that the outcome is unknown.

## Differences between databases

| | PostgreSQL | MySQL and MariaDB | SQL Server | SQLite |
| --- | --- | --- | --- | --- |
| Driver | `pg` | `mysql2` | `mssql` | `sqlite3` |
| Values | `$1`, `$2` | `?` | `?` | `?` |
| Server-side timeout | `statement_timeout` | `max_execution_time`, `max_statement_time` | No | Not applicable |
| Cancel | Yes | Yes | Yes | Interrupt |
| Azure CLI login | Yes | No | Yes | No |
| Read-only by Argos | Role check | Role check | Role check | File opened read-only |

With **SELECT only**, a SQLite file is opened read-only, so the file itself cannot change. For the others the role check and the statement check do that work, next to the grants you give the account.

## Transactions

`sql_batch_query` with `transaction: true` puts the whole batch on one connection between begin and commit. If a statement fails, or the request is cancelled, Argos rolls back. If it cannot confirm the rollback in time, it closes the connection, and the database then rolls back itself.

No transaction is open while a request waits for your approval. The batch starts after the decision.

A connection with **SELECT only** refuses transactions, because a read does not need one here.

## The schema

There are two kinds of catalog query, with a different purpose:

- **For showing.** `sql_get_schema` gets tables, columns, types, indexes and keys. The result is kept as a snapshot and refreshed when it is older than the interval. If the database cannot be reached, you get the last snapshot with `stale` set to true.
- **For deciding.** If a permission profile limits tables or columns, Argos needs to know what a name in the SQL refers to. It then reads the catalog fresh, before and after the statement, on the same connection. A snapshot is never used for a decision.

Argos never fetches view definitions, default values or comments, because they can contain data or secrets. It also leaves out what it cannot interpret, such as an index on an expression.

## Add a database

1. Copy `examples/custom-adapters/adapter-template.ts` to `src/database/adapters`.
2. Implement the methods of [`DatabaseAdapter`](../api/typescript-api.md#databaseadapter). Respect `limit` and `signal`.
3. Add the type to `src/types/database.ts` and `AdapterFactory`.
4. Teach `src/policy/objects.ts` how this database writes strings, comments and quoted names. This is the important part for security: a mistake here means Argos reads a statement differently than the database does.
5. Add the catalog queries to `src/service/catalog.ts`.
6. Add a privilege check, or **Require read-only role** refuses every connection of this type.
7. Test against a real server. [The testing guide](../development/testing-guide.md) explains the live tests.
