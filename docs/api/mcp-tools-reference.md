# MCP tools reference

Start [`argos serve`](../install.md#connect-a-client) as a stdio MCP server. Each client shares the enabled connections and [policy](../permissions.md) of its managed home. Use `tools/list` for machine-readable input schemas. Tool arguments are JSON objects. Unknown fields are rejected. A `database` is an unambiguous enabled name or connection ID. Brackets below mean optional fields.

| Tool | Arguments | Successful result |
| --- | --- | --- |
| `sql_list_databases` | `{}` | Array of `{id, name, revision}` summaries for enabled connections with allowed discovery. |
| `sql_get_schema` | `database`, [`table`] | Permitted schema snapshot. Optionally select an exact table name or `schema.table`. |
| `sql_refresh_schema` | `database` | Request a fresh snapshot. Check `stale` on the response. |
| `sql_test_connection` | `database` | `{checks}` with applicable diagnostic stages and statuses. Check each outcome. |
| `sql_get_metrics` | [`database`] | `{executions, errors, cacheHits}` for one connection or an array of summaries with `metrics`. |
| `sql_query` | `database`, `query`, [`params`] | One permitted statement's projected result. |
| `sql_batch_query` | `database`, `queries`, [`transaction`] | `{results}` in input order. |
| `sql_analyze_performance` | `database`, `query` | Runs one permitted read once. Returns `elapsedMs`, `rowCount`, `truncated` and `recommendations`. |

Aggregate listings skip connections where discovery needs approval. Use a targeted tool with a known name or ID to request review. Metrics are current service counters for the connection revision. Recording Off suppresses query counting. For retained activity see the [Activity tab](../claude-code/pane.md#what-the-tabs-show).

## The tools

The examples are replies from a small SQLite shop database, formatted for reading.

### `sql_list_databases`

Start here. Takes no arguments and returns the enabled connections this client may discover.

```json
[{ "id": "c595629c-a859-455c-ab9d-da845dcd7b73", "name": "shop", "revision": 4 }]
```

Use either the `name` or the `id` as `database` in the other tools. Hosts, usernames and paths are never listed.

### `sql_get_schema`

| Argument | Type | Required | Meaning |
| --- | --- | --- | --- |
| `database` | string | yes | Connection name or ID |
| `table` | string | no | Exact table name or `schema.table` |

Ask for one table when a full schema would be large. This is the reply for `{"database": "shop", "table": "orders"}`, with the column list shortened.

```json
{
  "tables": [{ "schema": "main", "name": "orders", "kind": "table", "columns": ["id", "customer_id", "product_id", "status", "total"] }],
  "columnInfo": [{ "schema": "main", "table": "orders", "column": "total", "type": "REAL", "nullable": false }],
  "indexes": [],
  "keys": [{ "schema": "main", "table": "orders", "columns": ["id"], "kind": "primary" }],
  "relationships": [
    {
      "schema": "main",
      "table": "orders",
      "columns": ["customer_id"],
      "references": { "schema": "main", "table": "customers", "columns": ["id"] }
    }
  ],
  "redactions": [],
  "changes": [],
  "refreshedAt": 1797591193939,
  "expiresAt": 1797591253939,
  "stale": false
}
```

### `sql_refresh_schema`

Takes `database` and reads the structure again, for example after a migration. The reply has the same shape. Check `changes` for what differs from the previous snapshot, and `stale` in case the refresh failed and an older snapshot came back.

### `sql_query`

| Argument | Type | Required | Meaning |
| --- | --- | --- | --- |
| `database` | string | yes | Connection name or ID |
| `query` | string | yes | One SQL statement |
| `params` | array | no | Values for the bind slots, in order |

```json
{ "database": "shop", "query": "SELECT name, city FROM customers WHERE id = ?", "params": [1] }
```

```json
{
  "rows": [{ "name": "Ada", "city": "Utrecht" }],
  "transformed": [],
  "rowCount": 1,
  "truncated": false,
  "elapsedMs": 2
}
```

`transformed` names the columns a [redaction profile](../permissions.md) masked. A statement the permission profile denies returns an error without reaching the database. One that needs approval waits until you decide or the deadline passes.

### `sql_batch_query`

| Argument | Type | Required | Meaning |
| --- | --- | --- | --- |
| `database` | string | yes | Connection name or ID |
| `queries` | array | yes | Objects with `query`, optional `params` and an optional `label` |
| `transaction` | boolean | no | Run everything in one transaction. Defaults to `false` |

The reply holds one result per statement, in input order. Labels appear in the approval review, not in the reply.

```json
{
  "results": [
    { "rows": [{ "id": 2, "total": 12.5 }], "transformed": [], "rowCount": 1, "truncated": false, "elapsedMs": 6 },
    { "rows": [{ "title": "Notebook" }], "transformed": [], "rowCount": 1, "truncated": false, "elapsedMs": 2 }
  ]
}
```

### `sql_analyze_performance`

Takes `database` and `query`. It runs the read once, measures it and returns advice instead of rows.

```json
{
  "rowCount": 5,
  "truncated": false,
  "elapsedMs": 1,
  "recommendations": ["Select only the columns you need.", "Check indexes on join columns."]
}
```

The advice covers `SELECT *`, joins, large results and reads slower than a second. For an execution plan, use the database's own tools.

### `sql_test_connection`

Takes `database` and checks each stage that applies to it. A `warning` on `privileges` deserves a look at the [database account](../permissions.md#database-access).

```json
{
  "checks": [
    { "stage": "credentials", "status": "passed" },
    { "stage": "database", "status": "passed" },
    { "stage": "privileges", "status": "warning" }
  ]
}
```

### `sql_get_metrics`

Takes an optional `database`. Without it you get every connection, each with its own `metrics`.

```json
{ "executions": 5, "errors": 1, "cacheHits": 0 }
```

## Parameters

Pass one statement per `query` and an optional `params` array of strings, finite numbers, booleans or null. Use bind slots only for values. Match the parameter count and order. Performance analysis has no `params` field.

| Adapter | Example SQL for `params: [42]` |
| --- | --- |
| PostgreSQL | `SELECT id FROM orders WHERE id = $1` |
| MySQL, SQLite and SQL Server | `SELECT id FROM orders WHERE id = ?` |

PostgreSQL requires numbered slots starting at `$1` without gaps. MySQL rejects ambiguous bound question marks, including `??` or extra question marks in literals or comments. SQL Server accepts positional `?` only. Never put secrets in SQL or tool descriptions. External clients can log input, including bind values.

Example `sql_batch_query` arguments for SQLite, assuming these tables are accessible.

```json
{
  "database": "shop",
  "queries": [
    { "query": "SELECT id FROM orders WHERE id = ?", "params": [42] },
    { "query": "SELECT id FROM items WHERE order_id = ?", "params": [42], "label": "Items" }
  ],
  "transaction": true
}
```

`queries` must be a nonempty array. Each entry takes `query`, optional `params` and an optional text `label`. The service evaluates the whole ordered request before dispatch. One denial blocks all statements. One approval requirement sends the whole batch for a single decision. Execution stops at the first failure. `transaction` defaults to false, so earlier changes can remain. True requests a transaction on one connection. Check database-specific transaction semantics and verify uncertain outcomes before repeating any write.

## Responses and limits

Check `isError` first. On success parse `content[0].text` as JSON. Errors carry controlled text. The service suppresses raw driver diagnostics. Missing or interrupted replies, including a failed rollback, can leave the outcome unknown. Never retry writes automatically.

- Query results contain `rows`, `transformed` (redaction labels and actions), `rowCount`, `elapsedMs`, `truncated` and optionally `cached`. Inspect `truncated` and the actual rows received. The shared 420 KiB row budget can drop whole rows, including in a batch. A final 1,000,000-byte serialized response ceiling applies. Request fewer columns or smaller pages. There are no legacy journal or spool references.
- Cached single reads still pass policy and approval checks. Only Full permits query result caching. Analysis returns timing and static advice on projection, joins, pagination or slow execution. It provides no raw execution plan or second `EXPLAIN ANALYZE` run. Object restrictions can block analysis.
- Schema results include `tables`, `columnInfo`, `indexes`, `keys`, `relationships`, `redactions`, `changes`, `refreshedAt` and `expiresAt` (epoch milliseconds), and `stale`. Changes compare successful permitted structures. The first snapshot has no prior comparison. A failed refresh can return a permitted stale snapshot. Offline data cannot verify later database grants or authorize restricted reads.
- Schema coverage depends on the adapter and grants. Unresolved dependencies, hidden columns, expression or partial indexes and unknown types can be omitted. MySQL discovery can omit tables without visible direct SELECT grants. Catalog reads reject truncation at a 20,000-row cap. For oversized replies, request a single table or use the schema explorer.

## Errors

An error reply has `isError` set to `true` and one line of text. Argos leaves out driver messages, because they can contain data.

| Text | Meaning |
| --- | --- |
| `Request refused by policy or approval.` | The profile denies it, you refused it, or the deadline passed. Nothing ran. |
| `Request unavailable or refused. Do not retry writes automatically.` | Unknown tool or argument, or a database name that matches no enabled connection. |
| `Execution interrupted or failed. Outcome unknown. Do not retry writes automatically.` | The statement reached the database and did not finish cleanly. A misspelled column ends up here too. |
| `Database operation failed. Check the connection and unlock the vault if needed.` | The connection or its credential failed before execution. |
| `Schema too large. Request one table with sql_get_schema or open the schema explorer.` | Ask for a single table. |
| `Result too large. Outcome unknown. Do not retry writes automatically.` | The reply passed the size limit. Select fewer columns or rows. |
| `Security audit unavailable. Check storage and permissions.` | Argos could not write the audit event, so it did not run the statement. |

## Changes from Argos 6

Removed tools include `sql_add_database`, `sql_update_database`, `sql_remove_database`, `sql_set_mcp_configurable` and `sql_get_config`. Replace configuration reads with safe `sql_list_databases` summaries. Move settings changes to [interactive management](../connections.md). MCP cannot approve, unlock, edit configuration or grant itself write access. Update clients that relied on raw plans, query echoes, name corrections, legacy log paths or result files. See [migration and rollback](../commands.md).
