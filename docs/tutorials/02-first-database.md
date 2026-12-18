# Connect your first server database

Start a small PostgreSQL shop in Docker, give Argos a read-only account and ask Claude a question about it. The next two tutorials use the same database. You need Argos [installed](./01-installation.md) and Docker.

No Docker? The [quick start](../guides/quick-start.md) does the same with a SQLite file.

## Step 1: start PostgreSQL

```sh
docker run --name argos-shop -e POSTGRES_PASSWORD=local-admin -p 127.0.0.1:5433:5432 -d postgres:17
```

The database listens on port 5433 of your own machine only.

## Step 2: fill the shop

Save this as `shop.sql`:

```sql
CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, country TEXT);
CREATE TABLE products (id INTEGER PRIMARY KEY, title TEXT NOT NULL, price NUMERIC(8,2) NOT NULL);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at DATE NOT NULL
);

INSERT INTO customers VALUES
  (1, 'Ada', 'ada@example.com', 'NL'), (2, 'Grace', 'grace@example.com', 'US'),
  (3, 'Linus', 'linus@example.com', 'FI'), (4, 'Margaret', 'margaret@example.com', 'US');
INSERT INTO products VALUES (1, 'Notebook', 12.50), (2, 'Pen', 3.00), (3, 'Desk lamp', 45.00);
INSERT INTO orders VALUES
  (1, 1, 1, 2, 'paid', '2026-10-03'), (2, 1, 3, 1, 'paid', '2026-10-21'),
  (3, 2, 2, 10, 'paid', '2026-11-02'), (4, 3, 1, 1, 'open', '2026-11-15'),
  (5, 2, 3, 2, 'paid', '2026-11-28'), (6, 1, 2, 5, 'cancelled', '2026-12-01');

CREATE ROLE argos_reader LOGIN PASSWORD 'reader-demo';
GRANT USAGE ON SCHEMA public TO argos_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO argos_reader;
```

Load it:

```sh
docker exec -i argos-shop psql -U postgres < shop.sql
```

The last three lines create the account Argos will use. It can read these tables and nothing else. Whatever goes wrong in a client or in Argos, the database itself refuses a write.

## Step 3: store the password

Run `argos setup`.

1. Open **Security** → **Security and vault** and choose **Create vault**, unless you already have one. The vault keeps database passwords encrypted behind a password of its own.
2. Open **Credentials and SSH** → **New database credential**. Choose `vault`, name it `Shop reader` and enter `reader-demo` at the prompt.

![Security section of setup with Security and vault, Credentials and SSH and Permission profiles](../images/terminal/manage-security.png)

## Step 4: create the connection

Go to **Connections** → **New connection** → **postgresql** and fill in:

| Field | Value |
| --- | --- |
| **Name** | `shop` |
| **Host** | `127.0.0.1` |
| **Port** | `5433` |
| **Database** | `postgres` |
| **Username** | `argos_reader` |
| **Database credential** | `Shop reader` |
| **TLS** | Off |

TLS is off because this container has no certificate and the traffic stays on your machine. Leave it on for a real server.

Leave the rest alone: **Read-only** permissions, **SELECT only** and **Secrets** redaction.

## Step 5: test and enable

Choose **Save offline**, read the review with `j` and confirm with `y`. Open `shop` again and choose **Test**.

| Stage | Checks |
| --- | --- |
| **credentials** | Argos can read the password |
| **dns**, **socket** | The server can be reached |
| **tls** | Encryption, when it is on |
| **authentication** | The login works |
| **database** | The database answers a query |
| **privileges** | Whether the account could write. A warning here means it has more rights than it needs |

Choose **Enable** when the stages pass. Until then Claude cannot see the connection.

## Step 6: ask a question

Press `q` and check the result from the command line:

```sh
argos connections
argos schema shop
```

Then start Claude Code, with [Argos registered](./01-installation.md#step-4-connect-claude-code), and ask:

> Which customer in the shop database spent the most on paid orders?

Claude reads the schema, joins three tables and answers Grace, with 120.00. Open `/argos` to see the statement it used.

![Queries tab with three recorded queries, the newest statement and its four result rows](../images/claude-code/queries.png)

## If a stage fails

- **socket**: run `docker ps`. If port 5433 is taken, choose another in the first command and in the connection.
- **authentication**: the password of the credential differs from `shop.sql`.
- **tls**: switch TLS off for this container.

The [troubleshooting guide](../guides/troubleshooting-guide.md) has more.

## Next

[Work with Claude on your data](./03-claude-integration.md), or connect a database of your own: [PostgreSQL](../databases/postgresql.md), [MySQL](../databases/mysql.md), [SQL Server](../databases/sql-server.md) or [SQLite](../databases/sqlite.md).

When you have finished the tutorials, disable `shop` in setup and run `docker rm -f argos-shop`.
