# Connect SQLite

A SQLite connection needs one thing: the absolute path of the file. There is no server, account or password.

## Add the connection

In `argos setup` choose **New connection** → **sqlite**.

![SQLite form with the File field selected, access disabled and the Read-only profile selected](../images/terminal/connection.png)

| Field | Value |
| --- | --- |
| **Name** | What Claude uses to refer to it |
| **File** | An absolute path, or `:memory:` for an empty database in memory |
| **SELECT only** | Yes, unless Claude should change data |

Choose **Save offline**, **Test** and **Enable**. No database to try? The [quick start](../guides/quick-start.md) creates one.

## Read-only means the file too

With **SELECT only** on, Argos opens the file read-only. SQLite itself then refuses a write, and a wrong path fails instead of creating an empty file. With **SELECT only** off, the file is opened for writing.

The user that runs the service needs read access to the file. A database in WAL mode also needs its `-wal` and `-shm` files. Keep those beside the database and give the account access to the directory.

## Work on a copy

SQLite has no accounts, so every connection can read every table in the file. For data you want to protect or an application that is running, use a copy:

```sh
sqlite3 /srv/app/production.sqlite ".backup '/srv/argos/reports.sqlite'"
```

`.backup` makes a consistent copy while the application writes. Copying the file with `cp` does not.

To hide tables or columns from Claude, use [object restrictions](../permissions.md#object-restrictions) or a [redaction profile](../features/field-redaction.md).

## Paths on Windows and WSL

The path is the one the service sees. In WSL, `C:\data\shop.sqlite` is `/mnt/c/data/shop.sqlite`. Keep the database on a local disk. SQLite locking is unreliable on many network shares.

## What you can query

```sql
SELECT strftime('%Y-%m', created_at) AS month, COUNT(*) AS orders, ROUND(SUM(total), 2) AS revenue
FROM orders
WHERE created_at >= ?
GROUP BY month
ORDER BY month
```

`strftime`, `date` and `datetime` are on the [list of functions](../tutorials/04-basic-queries.md#functions-you-can-use). `PRAGMA`, `ATTACH`, `VACUUM` and `EXPLAIN` are refused, as are JSON functions. Use single quotes for text. SQLite can read a double-quoted word as text, and Argos then leaves the result out of stored history.

## Schema coverage

Argos shows tables and views with their columns, keys, relations and indexes. SQLite accepts any word as a column type. Unusual type names are left out.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `Enter an absolute SQLite path` | Start the path with `/`, or with the drive letter on Windows |
| **database** fails on Test | Does the file exist, can the service user read it, and is it a SQLite database? |
| Queries fail now and then | Another process holds a lock. Use a copy, or WAL mode |
| Claude sees an empty database | The path points to a different file. With **SELECT only** off, SQLite created a new one |

The [troubleshooting guide](../guides/troubleshooting-guide.md) covers refused queries.
