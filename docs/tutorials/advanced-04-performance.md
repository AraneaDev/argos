# Make queries faster

Find the slow query, see why it is slow and check that the fix helped. The examples use the [tutorial database](./02-first-database.md), filled with enough rows to notice a difference.

## Step 1: make it slow

```sh
docker exec -i argos-shop psql -U postgres <<'SQL'
CREATE TABLE visits AS
SELECT n AS id, n % 5000 AS customer_id, DATE '2026-01-01' + (n % 350) AS day, md5(n::text) AS page
FROM generate_series(1, 2000000) n;
ANALYZE visits;
GRANT SELECT ON visits TO argos_reader;
SQL
```

Two million rows without an index.

## Step 2: look at the time

> In shop, count the visits of customer 42.

```sql
SELECT COUNT(*) AS visits FROM visits WHERE customer_id = $1
```

Press `1` in the pane. Each query shows its duration. Press `4` for **Activity** to find the slowest over a longer period.

![Activity tab with totals and a breakdown per connection](../images/claude-code/activity.png)

## Step 3: ask for advice

> Analyse the performance of that query.

Claude calls `sql_analyze_performance`. Argos runs the read once and returns the time, the number of rows and advice:

| Sign | Advice |
| --- | --- |
| `SELECT *` | Select only the columns you need |
| More than 1,000 rows, or cut off | Add a filter or page through the result |
| A `JOIN` | Check the indexes on the join columns |
| Slower than a second | Look at the plan in the database |

Argos shows no execution plan. For that, use the database's own client:

```sh
docker exec argos-shop psql -U postgres -c "EXPLAIN ANALYZE SELECT COUNT(*) FROM visits WHERE customer_id = 42"
```

Look for `Seq Scan`: the database reads the whole table. Paste the plan into the conversation and let Claude explain it.

## Step 4: fix it

An index is a change to the database, so do it yourself or in a migration. Argos does not run `CREATE INDEX`.

```sh
docker exec argos-shop psql -U postgres -c "CREATE INDEX visits_customer ON visits (customer_id)"
```

Run the `EXPLAIN ANALYZE` again. The plan now uses `visits_customer` and the time drops to a fraction. Ask Claude the same question and compare the durations in **Queries**.

## Step 5: write queries an index can use

| Slow | Fast |
| --- | --- |
| `WHERE CAST(day AS TEXT) LIKE '2026-11%'` | `WHERE day >= '2026-11-01' AND day < '2026-12-01'` |
| `WHERE LOWER(page) = 'abc'` | `WHERE page = 'abc'`, or an index on the expression |
| `SELECT *` | The columns you need |
| `OFFSET 100000` | `WHERE id > last_id ORDER BY id LIMIT 100` |

The last one is called keyset pagination:

```sql
SELECT id, day, page
FROM visits
WHERE customer_id = $1 AND id > $2
ORDER BY id
LIMIT 100
```

## Step 6: let the database do the work

Fetching rows to count them in the conversation is the most expensive way to add up. Ask for the total:

```sql
SELECT day, COUNT(*) AS visits
FROM visits
WHERE day >= $1
GROUP BY day
ORDER BY day
```

For a total you need every day, let an administrator create a materialized view and refresh it on a schedule. Argos reads a regular view with the normal grants.

## Clean up

```sh
docker exec argos-shop psql -U postgres -c "DROP TABLE visits"
```

## Next

[Performance tuning](../operations/performance-tuning.md) covers limits, caching and concurrency in Argos itself.
