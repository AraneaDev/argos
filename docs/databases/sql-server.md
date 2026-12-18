# Connect SQL Server or Azure SQL

Connect with a SQL login or through the Azure CLI. Windows integrated authentication is not supported.

## Create a reader account

On SQL Server, run this as an administrator:

```sql
CREATE LOGIN argos_reader WITH PASSWORD = 'choose-a-long-password';
USE reports;
CREATE USER argos_reader FOR LOGIN argos_reader;
ALTER ROLE db_datareader ADD MEMBER argos_reader;
```

On Azure SQL Database, create the user in the database itself. For Microsoft Entra ID:

```sql
CREATE USER [reader@contoso.com] FROM EXTERNAL PROVIDER;
ALTER ROLE db_datareader ADD MEMBER [reader@contoso.com];
```

For a smaller reach, skip `db_datareader` and grant `SELECT` on one schema: `GRANT SELECT ON SCHEMA::sales TO argos_reader`.

## Add the connection

Create the credential first, then choose **New connection** → **mssql**.

| Field | Value |
| --- | --- |
| **Host** | Server name, such as `myserver.database.windows.net` |
| **Port** | 1433. For a named instance, enter the port it listens on |
| **Database** | One database |
| **Username** | `argos_reader`. Not needed with Azure login |
| **Azure login** | Password, or Azure CLI |
| **TLS** | On, with certificate verification |

Choose **Save offline**, **Test** and **Enable**.

## Azure login

With **Azure login** set to the Azure CLI, Argos asks `az` for a short-lived token. Nothing is stored.

1. Install the Azure CLI where the service runs and sign in with `az login`.
2. Create an `azure-cli` credential for `sqlserver`. Add the tenant ID if you use several.
3. Select it on the connection and run **Test**.

To keep this identity apart from your own, sign in with `AZURE_CONFIG_DIR=/absolute/path az login` and enter the same directory in the credential. Argos requires verified TLS for token sign-in. [Azure CLI](../connections.md#azure-cli) has the details.

## TLS on a server of your own

A default SQL Server installation signs its own certificate. Verification then fails at the **tls** stage, or Argos reports a failing connection. Install a certificate from an authority you trust on the server. For a private authority, start the service with `NODE_EXTRA_CA_CERTS=/absolute/path/ca.pem`.

## What you can query

```sql
SELECT TOP 10 c.name, SUM(o.total) AS revenue
FROM sales.customers c
JOIN sales.orders o ON o.customer_id = c.id
WHERE o.created_at >= ?
GROUP BY c.name
ORDER BY revenue DESC
```

- Write `TOP 10` without parentheses. `TOP (10)` is refused, because Argos reads it as a function call.
- Bind values with `?`. Argos turns them into named parameters.
- `[brackets]` work for simple names. A name with spaces or punctuation is refused. Create a view with plain column names.
- `EXEC`, stored procedures, `SET`, `GO` and temporary tables are refused.
- `LEN`, `ISNULL`, `CONVERT` and `CAST` are on the [list of functions](../tutorials/04-basic-queries.md#functions-you-can-use). `DATEADD`, `DATEDIFF`, `FORMAT` and `GETDATE` are not.

## Timeouts

SQL Server has no statement timeout that Argos can set per session. Argos cancels a running request when the **Query timeout** passes. The **Connection timeout** also limits each request on the driver side, so raise both for a query that needs longer.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| **authentication** fails | Mixed mode must be on for SQL logins. Check that the login has a user in this database |
| **socket** fails | TCP/IP in SQL Server Configuration Manager, the port, and the firewall rule on Azure |
| **credentials** fails with Azure | Run `az account get-access-token --resource https://database.windows.net` in the same environment |
| **privileges** warns | The account is `dbo`, `db_owner`, `db_datawriter` or has write grants |
| `Invalid object name` in your own tools, refusal in Argos | Qualify the table with its schema, such as `sales.orders` |

The [troubleshooting guide](../guides/troubleshooting-guide.md) covers refused and failed queries.
