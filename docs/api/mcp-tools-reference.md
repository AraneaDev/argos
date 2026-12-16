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

Aggregate listings skip connections where discovery needs approval. Use a targeted tool with a known name or ID to request review. Metrics are current service counters for the connection revision. Recording Off suppresses query counting. For retained activity use the private [Activity screen](../claude-code/pane.md#schema-activity-and-audit).

## Parameters

Pass one statement per `query` and an optional `params` array of strings, finite numbers, booleans or null. Use bind slots only for values. Match the parameter count and order. The editor and performance analysis have no `params` field.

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

## Changes from Argos 6

Removed tools include `sql_add_database`, `sql_update_database`, `sql_remove_database`, `sql_set_mcp_configurable` and `sql_get_config`. Replace configuration reads with safe `sql_list_databases` summaries. Move settings changes to [interactive management](../connections.md). MCP cannot approve, reveal, unlock, edit configuration or grant itself write access. Update clients that relied on raw plans, query echoes, name corrections, legacy log paths or result files. See [migration and rollback](../commands.md).
