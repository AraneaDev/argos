# Harden a production connection

Prepare a connection to real data step by step, then try to break it. The result: Claude reads what it needs, personal data stays hidden and every refusal leaves a trace.

The steps use the [tutorial database](./02-first-database.md), so you can practise before touching production.

## Step 1: limit the account

The database is the strongest boundary, because it also holds when Argos makes a mistake. Give the account only the tables it needs:

```sh
docker exec -i argos-shop psql -U postgres <<'SQL'
CREATE ROLE argos_prod LOGIN PASSWORD 'prod-demo';
GRANT USAGE ON SCHEMA public TO argos_prod;
GRANT SELECT ON orders, products TO argos_prod;
GRANT SELECT (id, country) ON customers TO argos_prod;
ALTER ROLE argos_prod SET default_transaction_read_only = on;
SQL
```

Names and email addresses are now out of reach, whatever a query says. Where the database supports it, column grants beat any masking.

## Step 2: protect Argos itself

In `argos setup` open **Security and vault** → **Change mode or idle time**.

![First setup page with Standard, Protected and Strict and the idle time](../images/terminal/security-mode.png)

Choose **Protected** to put a password on settings and approvals. Choose **Strict** to enter it again for each sensitive action. Use [encrypted storage](../operations/backup-recovery.md) for settings and history on disk.

## Step 3: create the connection

Create `shop-production` with the `argos_prod` account.

| Field | Value | Why |
| --- | --- | --- |
| **SELECT only** | Yes | Refuses every write before it leaves Argos |
| **Permission profile** | Read-only | The same, at the level of operations |
| **Require read-only role** | Yes | Refuses the connection if the account can write |
| **Redaction profile** | Personal data | Covers columns somebody grants later |
| **TLS** | On and verified | Off only for this local container |
| **Query limits** | 200 rows, 10,000 ms | Enough for analysis, not for an export |

Test it. **privileges** should pass without a warning.

## Step 4: limit what Claude may see

Grants are not always yours to change. In that case duplicate **Read-only** as `Production` and add object restrictions, such as tables to allow and columns to exclude.

![Team permission profile with reads allowed, deletes requiring approval and drops denied](../images/terminal/permissions.png)

A restricted connection accepts only simple reads: named columns, joins, `WHERE`, `ORDER BY` and `LIMIT`. Totals, functions, views and subqueries are refused, because Argos cannot prove which columns they touch. Prefer database grants when you need those. [Object restrictions](../permissions.md#object-restrictions) has the pattern syntax.

## Step 5: try to break it

Ask Claude for things that should not work:

| Ask Claude | Expected |
| --- | --- |
| Delete order 1 from shop-production | Refused by policy |
| Show the email addresses of all customers | Fails. The account has no right to that column |
| Read `pg_shadow` | Fails in the database |
| Run two statements in one query | Refused by policy |

Then open **Audit** with `5`.

![Audit tab with authorised, refused and completed events](../images/claude-code/audit.png)

Refusals appear there with time, session and connection. The audit never contains SQL or data, so you can keep it longer. It stays on even when recording is off.

## Step 6: decide what is stored

In **Activity** → **Recording**, choose a level for this connection. **SQL only** keeps statements without their values or rows. Choose **Metadata only** if table names are sensitive as well.

![Recording page with the global default and the level of each connection](../images/terminal/recording.png)

Claude's transcript is a separate matter. Whatever a query returns is sent to the model and kept by the client under its own rules.

## Checklist

- [ ] An account for Argos only, with `SELECT` on the tables it needs
- [ ] **Require read-only role** on, and no warning on **privileges**
- [ ] Verified TLS
- [ ] **Protected** or **Strict**, with encrypted storage
- [ ] A redaction profile you tested with **Preview sample**
- [ ] Lower row and time limits
- [ ] Unused connections disabled
- [ ] You tried the refusals above yourself

The [security guide](../guides/security-guide.md) explains what each layer does and does not cover. [Hardening](../operations/security-hardening.md) covers the machine and the network.
