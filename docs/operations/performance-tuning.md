# Performance tuning

Get answers faster and keep heavy queries away from a busy database. Most of the gain is in the database and the question. [The tutorial](../tutorials/advanced-04-performance.md) works through an example.

## Find out where the time goes

1. Open **Queries** and look at the time of the statement. That is the time Argos waited for the database, including sending the rows.
2. Ask Claude to use `sql_analyze_performance` on it. Argos runs the query once and returns the time, the number of rows and advice.

```json
{
  "rowCount": 1000,
  "truncated": true,
  "elapsedMs": 1840,
  "recommendations": [
    "Select only the columns you need.",
    "Use pagination to limit the number of rows returned.",
    "Review the database execution plan for expensive scans and sorts."
  ]
}
```

Argos does not return an execution plan, and it refuses `EXPLAIN` as a statement. Get the plan with the database's own client, under an account for that purpose.

3. If the query is fast and the first answer is slow, the time is in connecting. See [connections](#connections).

## Query limits

Every connection has its own limits, in **Edit** → **Query limits**.

| Limit | Default | Raise it when | Lower it when |
| --- | --- | --- | --- |
| Max rows | 1000 | You export small tables | Claude only needs samples |
| Query timeout (ms) | 30000 | A report is known to be slow | The database also serves customers |
| Connection timeout (ms) | 30000 | A VPN or bastion is slow | You want to notice an outage quickly |
| Max batch size | 10 | You load test data in batches | — |
| Max joins | 10 | Your schema is heavily normalized | Claude writes joins that are too wide |
| Max subqueries | 5 | Reports nest more | — |
| Max unions | 3 | You combine many partitions | — |
| Max GROUP BY clauses | 5 | — | — |
| Max complexity score | 100 | A good query is refused on its score | — |
| Max query length | 10000 | Generated SQL is long | — |

### How the score works

Argos adds up points for what is in the statement:

| Part | Points each |
| --- | --- |
| Join | 5 |
| Subquery | 10 |
| Union | 8 |
| GROUP BY | 3 |
| ORDER BY | 2 |
| Window function | 7 |

A long statement gets some extra points. Up to 20 is low, up to 50 is medium, and everything up to the maximum is high. Above the maximum the statement is refused. The score says nothing about the size of a table: `SELECT * FROM events` scores low on a billion rows. The timeout and row limit are what protect you there.

### What a timeout does

| Database | On a timeout |
| --- | --- |
| PostgreSQL | The server also has `statement_timeout`, so it stops by itself |
| MySQL | `max_execution_time` on reads, and Argos cancels |
| MariaDB | `max_statement_time`, and Argos cancels |
| SQL Server | Argos cancels the request |
| SQLite | Argos interrupts the statement |

The answer is `Outcome unknown`, because Argos cannot see whether the server finished just before. For a read that does not matter. For a write, check before you repeat it.

## Response size

A reply holds at most 420 KiB of rows. If there is more, Argos leaves out whole rows at the end and sets `truncated`. Wide text and JSON columns reach that first. Ask for the columns you need, or for the length of a text instead of the text.

## Result cache

With recording on **Full**, Argos can answer a repeated read from memory. Such an answer has `cached` set to true. The conditions:

- one `SELECT` with the same text and parameters,
- no object restrictions in the permission profile,
- no current time in the query, such as `now()` or `CURRENT_DATE`,
- no other statement on this connection since. A statement that cannot be cached empties the cache.

The cache holds sixteen results per connection and disappears with the service. **Clear cache** on a connection empties it. Argos does not notice changes made by other programs, so use another recording level for data that moves.

## Connections

The service keeps one connection per database and runs the statements for it one after the other. Two clients on the same connection therefore wait for each other. Waiting for an approval does not hold that place.

The first query after a service start is slower, because it opens the connection and the tunnel. The service stops a minute after the last client leaves. Keep `argos tui` open to keep it running, or raise `ARGOS_SERVICE_IDLE_MS`.

If long reports block short questions, make a second connection to the same database for the reports, with its own timeout. Each connection has its own queue.

## Schema snapshots

Reading the structure of a database with thousands of tables takes time. Argos keeps it for 60 seconds. Raise the interval in the **Schema explorer** if your structure rarely changes, up to a day, and use `argos schema <name> --refresh` after a migration.

With object restrictions, Argos also reads the catalog before and after every statement, to be sure the tables are what it checked. That costs a few extra queries per request.

## In the database

- **Indexes.** An index on the columns in `WHERE` and `JOIN` helps more than any setting here.
- **A replica.** Point a reporting connection at a read replica.
- **Views.** Put a complicated report in a view. The query Claude writes gets shorter and cheaper to check.
- **Server limits.** Set a timeout on the role itself as a second line of defence, for example `ALTER ROLE argos_reader SET statement_timeout = '30s'` in PostgreSQL.

## Ask better questions

Tell Claude what you know: the period, the table, the number of rows you need. "Orders over 500 euro last week, only ID and total" leads to a small query. "Show me the orders" does not.
