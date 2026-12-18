# Connect PostgreSQL

Give Argos its own reader account, connect over verified TLS and check what the account can reach. The steps also apply to managed PostgreSQL such as Amazon RDS, Cloud SQL and Azure Database for PostgreSQL.

## Create a reader account

Run this as an administrator. Choose your own database, schema and password.

```sql
CREATE ROLE argos_reader LOGIN PASSWORD 'choose-a-long-password';
GRANT CONNECT ON DATABASE reports TO argos_reader;
GRANT USAGE ON SCHEMA public TO argos_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO argos_reader;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO argos_reader;
ALTER ROLE argos_reader SET default_transaction_read_only = on;
```

`ALTER DEFAULT PRIVILEGES` covers tables created later by the role that runs it. If another role creates your tables, add `FOR ROLE <owner>`. The last line makes new sessions read-only by default. The grants are what stop a write.

## Add the connection

Open `argos setup` and create the credential first: **Credentials and SSH** → **New database credential**. Then choose **New connection** → **postgresql**.

| Field | Value |
| --- | --- |
| **Host** | DNS name of the server, without `https://` |
| **Port** | 5432 unless your provider uses another |
| **Database** | One database. Add a connection for each database you need |
| **Username** | `argos_reader` |
| **Database credential** | The credential you just created |
| **TLS** | On, with certificate verification. Keep both |

Choose **Save offline**, then **Test**, then **Enable**. [Manage connections](../connections.md) walks through these screens.

You can also use **Paste URI** with a string like `postgresql://argos_reader@pg.example.test:5432/reports`. Argos discards a password in the URI.

## TLS

New connections encrypt and verify the certificate against the hostname. Argos relies on the certificate authorities that Node.js trusts. For a private authority, start the service with `NODE_EXTRA_CA_CERTS` pointing to its certificate:

```sh
NODE_EXTRA_CA_CERTS=/absolute/path/ca.pem argos tui
```

The variable must be present when the service starts. If a client starts the service, set it in that client's environment too. Turning off **Verify certificate** leaves the connection encrypted, but to whoever answers.

## Azure Database for PostgreSQL

Choose **Azure login** to sign in with Microsoft Entra ID through the Azure CLI, without a stored password. Install `az` in the environment of the service and run `az login`. Username is the mapped PostgreSQL role, such as `reader@contoso.com`. Verified TLS is required. [Azure CLI](../connections.md#azure-cli) covers tenants and separate profiles.

## What you can query

Reads start with `SELECT` or `WITH`. Bind values use numbered slots.

```sql
SELECT status, COUNT(*) AS orders, SUM(total) AS revenue
FROM orders
WHERE created_at >= $1
GROUP BY status
ORDER BY revenue DESC
```

Argos accepts a [fixed list of functions](../tutorials/04-basic-queries.md#functions-you-can-use). `date_trunc`, `to_char`, `jsonb_*` functions and your own routines are outside it. Two ways around that:

- Filter on a range instead of a computed value, such as `created_at >= '2026-12-01' AND created_at < '2027-01-01'`.
- Put the expression in a view and grant `SELECT` on the view.

```sql
SELECT id, payload->>'source' AS source
FROM events
WHERE payload->>'source' = 'import'
LIMIT 20
```

The JSON operators `->` and `->>` are allowed. `@>`, `||` and `EXTRACT(... FROM ...)` are not. `EXPLAIN` and `SHOW` do not run either, so use `psql` for those.

## Schema coverage

Argos shows tables, views and columns for which the account has `SELECT`, outside the system schemas. Primary keys, foreign keys and ordinary indexes are included. Expression indexes and partial indexes can be missing.

## Timeouts and load

Argos sets the statement timeout on the server, so PostgreSQL cancels a query that runs too long. The default is 30 seconds, under **Query limits**. Queries on one connection run one after another. Point Argos at a read replica when analysis competes with your application.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| **authentication** fails | Test the same account with `psql`. Look for a matching `host` or `hostssl` line in `pg_hba.conf` |
| **socket** fails | Port, firewall, security group and `listen_addresses` |
| **tls** fails | The hostname must appear in the certificate. For RDS or a private authority, add its certificate as described above |
| **privileges** warns | The account can write. Revoke `INSERT`, `UPDATE`, `DELETE` and `CREATE` |
| A table is missing | `GRANT SELECT` on the table and `USAGE` on its schema, then refresh the schema |

For a database behind a bastion, add an [SSH profile](./ssh-tunneling.md). The [troubleshooting guide](../guides/troubleshooting-guide.md) covers refused and failed queries.
