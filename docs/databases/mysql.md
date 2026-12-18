# Connect MySQL or MariaDB

Connect with a reader account over verified TLS. This works for MySQL, MariaDB and managed versions such as Amazon RDS and Azure Database for MySQL.

## Create a reader account

Run this as an administrator and limit the host to where Argos runs.

```sql
CREATE USER 'argos_reader'@'10.0.0.%' IDENTIFIED BY 'choose-a-long-password' REQUIRE SSL;
GRANT SELECT, SHOW VIEW ON reports.* TO 'argos_reader'@'10.0.0.%';
```

Use direct grants. Argos reads the schema from what is visible to the account itself, so tables reachable only through a role can be missing from the [Schema tab](../claude-code/pane.md#schema).

## Add the connection

Create the credential under **Credentials and SSH** → **New database credential**. Then choose **New connection** → **mysql**.

| Field | Value |
| --- | --- |
| **Host** | A DNS name. Verified TLS does not work with an IP address |
| **Port** | 3306 |
| **Database** | The default database for unqualified table names |
| **Username** | `argos_reader` |
| **Database credential** | The credential you just created |
| **TLS** | On, with certificate verification |

Choose **Save offline**, **Test** and **Enable**.

## TLS and IP addresses

The MySQL driver cannot reliably verify an IP address in a certificate, so Argos refuses that combination and shows `Use a DNS name for verified MySQL TLS.` Use the name on the certificate. If DNS does not know that name, add it to the hosts file of the machine that runs the service.

Through SSH, enter the database name as the bastion resolves it. Argos connects to the local end of the tunnel and still checks the certificate against that name.

Azure Database for MySQL always uses TLS. For older Azure servers that expect `user@server`, Argos adds the server name when the username has no `@`. Entra ID sign-in is not available for MySQL.

## What you can query

```sql
SELECT c.country, COUNT(*) AS customers
FROM customers c
JOIN orders o ON o.customer_id = c.id
WHERE o.created_at >= ?
GROUP BY c.country
ORDER BY customers DESC
LIMIT 10
```

A few MySQL habits need attention:

- **Use single quotes for text.** Argos refuses double quotes, because their meaning depends on `sql_mode`.
- **Bind with `?` and nothing else.** A literal question mark in text or a comment next to bound values makes the request ambiguous, and it is refused.
- **Put a space after `--`** in comments. Executable comments such as `/*! ... */` are refused.
- **`SHOW` and `EXPLAIN` do not run.** Ask for the schema, or run those in `mysql`.

`DATE`, `NOW`, `IFNULL` and `CONCAT` are on the [list of functions](../tutorials/04-basic-queries.md#functions-you-can-use). `DATE_FORMAT`, `DATE_SUB` and `GROUP_CONCAT` are not. Filter on a date range or put the expression in a view.

## Timeouts

Argos asks the server to stop long reads: `max_execution_time` on MySQL and `max_statement_time` on MariaDB. If neither is supported, Argos ends the request from its side after the **Query timeout**, 30 seconds by default.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| **authentication** fails | `SELECT user, host FROM mysql.user` shows whether the account is allowed from your address |
| **socket** fails | `bind-address`, port 3306 and the firewall |
| **tls** fails | Use the DNS name on the certificate. Give Node.js your private authority with `NODE_EXTRA_CA_CERTS` |
| **privileges** warns | `SHOW GRANTS` reveals a write grant. Remove it |
| A table is missing | Grant `SELECT` directly to the account and refresh the schema |

See the [troubleshooting guide](../guides/troubleshooting-guide.md) for refused and failed queries, and [SSH tunnels](./ssh-tunneling.md) for a server without a public address.
