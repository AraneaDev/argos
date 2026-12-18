# Redact sensitive columns

Redaction replaces values before they reach Claude, the pane and stored history. Choose a profile for each connection, test it with sample data and add rules for the names your database uses.

## Pick a profile

New connections use **Secrets**.

| Profile | Masks |
| --- | --- |
| **None** | Nothing |
| **Secrets** | Names containing password, passwd, pwd, secret, token, api key, private key, credential, passphrase or authorization |
| **Personal data** | The same, plus email, phone, mobile, ssn, address, birth, name, iban and card |
| **Strict** | Every column, except those you allow by name |

**Personal data** matches on parts of names. `product_name` and `filename` contain `name`, so those are masked too. Copy the profile and adjust it if that gets in the way.

## Make your own

Press `p` in `argos setup`, choose **Create profile from template** and give the copy a name.

![Redaction actions for the *phone* column pattern with Last characters selected](../images/terminal/redaction.png)

Rules match the column name, without regard to capitals. `*` stands for any text and `?` for one character. The first matching rule wins, so put exceptions above general rules.

| Action | `0612345678` becomes |
| --- | --- |
| **Mask** | `[REDACTED]` |
| **Last characters**, 4 | `***5678` |
| **Partial** | A shortened version with the middle hidden |
| **Pseudonym** | The same code for the same value, so you can still count and compare |
| **Replace** | A text of your choice |
| **Remove** | The column disappears from the result |

A pseudonym is valid until the service stops. The same value gets another code afterwards, and a different one on another connection. Short values stay recognisable with **Partial**. Choose **Mask** for anything secret.

Use **Preview sample** to try a column name with invented data, save the profile and select it under **Redaction profile** in the connection.

## Aliases and expressions

Renaming a column does not remove its protection. With `*email*` masked, all of these stay hidden:

```sql
SELECT email AS contact FROM customers
```

```sql
SELECT LOWER(email) AS contact FROM customers
```

When Argos cannot trace where a value comes from, it chooses the safe side. A query with a subquery or `WITH` that mentions a protected column gets **every** column masked:

```sql
WITH recent AS (SELECT id, email FROM customers WHERE id > 100)
SELECT id, email FROM recent
```

If Claude reports a result full of `[REDACTED]`, ask it to leave the protected column out or to write the query without a subquery. The reply names each affected column under `transformed`.

JSON columns are masked as a whole when a key inside them matches a rule.

## What redaction does not do

- **Filters still work.** `WHERE email = 'ada@example.com'` shows whether a row exists. Counts and sorting reveal things too.
- **Names are all it sees.** A phone number in a column called `notes` passes through.
- **The database sends the real value.** It passes through the memory of the service.

For data Claude must never touch, revoke the grant in the database or use [object restrictions](../permissions.md#object-restrictions).

## Approvals and redaction

An approval shows the exact SQL and parameters. A request that mentions a protected column cannot be shown safely, so Argos refuses it before it reaches the queue. If you want to approve changes to such a table, give that work a separate connection with another profile.

## Coming from Argos 6

Rules from an INI file are imported with the connection and keep working as **Legacy redaction**. When an old rule and a profile both match, the value is fully masked. Move the rules to a profile when it suits you, then switch the legacy rules off.

[Permissions](../permissions.md#redaction) describes the screens, and the [security guide](../guides/security-guide.md) shows where redaction fits.
