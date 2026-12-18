# Basic queries

Claude writes the SQL, and Argos decides what may run. This tutorial shows the statements that pass, so you can read what Claude did and help it when a query is refused. The examples use the PostgreSQL `shop` from [tutorial 2](./02-first-database.md).

## Look before you query

> What tables are in shop?

Claude calls `sql_get_schema` and learns the tables, columns, types, keys and relations. Press `2` in the pane to see the same structure.

![Schema tab with tables, columns, keys and relations](../images/claude-code/schema.png)

## Select and filter

> Show the paid orders since November.

```sql
SELECT id, customer_id, quantity, created_at
FROM orders
WHERE status = $1 AND created_at >= $2
ORDER BY created_at
```

Values: `["paid", "2026-11-01"]`. Orders 3 and 5 come back.

Values travel separately from the statement as **bind values**. That avoids quoting mistakes and keeps the values out of stored history. PostgreSQL uses `$1`, `$2` and so on. MySQL, SQLite and SQL Server use `?`.

Asking for named columns instead of `*` keeps the answer small and avoids sensitive columns you did not need.

## Join tables

> Which products did each customer buy?

```sql
SELECT c.name, p.title, o.quantity
FROM orders o
JOIN customers c ON c.id = o.customer_id
JOIN products p ON p.id = o.product_id
WHERE o.status <> 'cancelled'
ORDER BY c.name, p.title
```

| name | title | quantity |
| --- | --- | --- |
| Ada | Desk lamp | 1 |
| Ada | Notebook | 2 |
| Grace | Desk lamp | 2 |
| Grace | Pen | 10 |
| Linus | Notebook | 1 |

`name` contains no password or token, so the default **Secrets** profile leaves it alone. Switch the connection to **Personal data** and that column becomes `[REDACTED]`.

## Count and add up

> Revenue per country from paid orders.

```sql
SELECT c.country, COUNT(*) AS orders, SUM(o.quantity * p.price) AS revenue
FROM orders o
JOIN customers c ON c.id = o.customer_id
JOIN products p ON p.id = o.product_id
WHERE o.status = 'paid'
GROUP BY c.country
ORDER BY revenue DESC
```

| country | orders | revenue |
| --- | --- | --- |
| US | 2 | 120.00 |
| NL | 2 | 70.00 |

## Find what is missing

> Which customers never ordered?

```sql
SELECT c.name
FROM customers c
LEFT JOIN orders o ON o.customer_id = c.id
WHERE o.id IS NULL
```

Only Margaret.

## Rank and compare

> The largest order of each customer.

```sql
WITH ranked AS (
  SELECT c.name, o.id, o.quantity * p.price AS total,
    ROW_NUMBER() OVER (PARTITION BY c.id ORDER BY o.quantity * p.price DESC) AS place
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
  JOIN products p ON p.id = o.product_id
)
SELECT name, id, total FROM ranked WHERE place = 1 ORDER BY total DESC
```

Grace leads with 90.00, then Ada with 45.00 and Linus with 12.50. `WITH`, subqueries, `CASE`, `UNION` and window functions all work, within the [limits](../operations/performance-tuning.md#query-limits) of the connection.

## Several questions at once

> How many customers, products and orders are there?

Claude can send one batch of separate statements. Argos checks them all first. If one is not allowed, none of them run. By default a batch holds up to ten statements.

## Functions you can use

Argos accepts a fixed list of functions, since a function call can hide a side effect.

| Kind | Functions |
| --- | --- |
| Totals | `COUNT` `SUM` `AVG` `MIN` `MAX` |
| Numbers | `ABS` `ROUND` `FLOOR` `CEIL` `CEILING` |
| Text | `LOWER` `UPPER` `TRIM` `LTRIM` `RTRIM` `CONCAT` `SUBSTRING` `SUBSTR` `LENGTH` `CHAR_LENGTH` `LEN` |
| Empty values and types | `COALESCE` `NULLIF` `ISNULL` `IFNULL` `CAST` `CONVERT` |
| Dates | `DATE` `DATETIME` `STRFTIME` `NOW` `CURRENT_DATE` `CURRENT_TIMESTAMP` |
| Windows | `ROW_NUMBER` `RANK` `DENSE_RANK` `LAG` `LEAD` `FIRST_VALUE` `LAST_VALUE` |

The database must know the function too. `STRFTIME` is for SQLite, and `LEN` for SQL Server.

Need another one, such as `date_trunc`? Let the database administrator create a view that uses it. Argos reads a view like a table:

```text
CREATE VIEW orders_per_month AS
SELECT date_trunc('month', created_at) AS month, COUNT(*) AS orders
FROM orders GROUP BY 1;
GRANT SELECT ON orders_per_month TO argos_reader;
```

## What gets refused

| Statement | Use instead |
| --- | --- |
| Two statements separated by `;` | A batch |
| `SHOW`, `DESCRIBE`, `PRAGMA` | Ask Claude for the schema |
| `EXPLAIN` | Ask Claude to analyse the query, or use the database's own client |
| `SELECT ... FOR UPDATE` | Leave out the lock |
| A function outside the list | A view |
| `INSERT`, `UPDATE`, `DELETE` on a read-only connection | A [connection with approvals](./03-claude-integration.md#let-claude-propose-a-change) |

Each one answers `Request refused by policy or approval.` and never reaches the database.

## Writes

With a profile that allows them, Argos accepts simple changes:

```sql
UPDATE orders SET status = $1 WHERE id = $2
```

Conditions compare one column with one value, joined by `AND` or `OR`. `INSERT ... SELECT`, `RETURNING`, `IN (...)`, subqueries in a write and `DROP COLUMN` are outside the grammar. Run larger changes as a reviewed migration in your own tools.

## Reading the answer

- `rowCount` is the number of rows or changed rows.
- `truncated` is true when the answer was cut off, by default after 1,000 rows. Add a filter, or page with `LIMIT` and `OFFSET`.
- `transformed` lists masked columns.

## Next

- [Work with several databases](./advanced-01-multi-database.md)
- [Harden a production connection](./advanced-03-security.md)
- [Make queries faster](./advanced-04-performance.md)
