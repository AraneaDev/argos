# Security hardening

Steps to take before you connect Claude to a database that matters. The [security guide](../guides/security-guide.md) explains the reasons. Work through the steps in order. Each one ends with a check.

## 1. Use an account of its own

Create a database account for Argos with only `SELECT` on what is needed. The [database guides](../databases/postgresql.md) have the statements. For extra certainty in PostgreSQL:

```sql
ALTER ROLE argos_reader SET default_transaction_read_only = on;
ALTER ROLE argos_reader SET statement_timeout = '30s';
ALTER ROLE argos_reader CONNECTION LIMIT 5;
```

**Check:** sign in as that account with a normal client and try to insert a row. The database must refuse it.

## 2. Encrypt the managed home

```sh
argos setup --encrypt
```

This only works on a home that has not been used yet. For an existing one, make an [encrypted backup](backup-recovery.md) and continue with the copy.

**Check:** stop all clients, wait a minute and run `argos tui`. It must ask for the storage passphrase.

## 3. Turn on management security

![First setup page with Standard, Protected and Strict](../images/terminal/security-mode.png)

Choose **Protected** or **Strict** in **Security and vault** → **Change mode or idle time**, and a short idle lock.

**Check:** press `x` in management. Opening a setting must ask for the password.

## 4. Move secrets out of files

Create credentials in the vault or the operating system's store, and assign them to the connections. Then remove the old INI file and any copies in backups.

**Check:** choose **Export** and look through the file. It must contain no passwords.

## 5. Verify the network

- **Use TLS** and **Verify certificate** on.
- SSH profiles with a fingerprint from the administrator and host key checking on.
- A bastion key that may only forward to this database. [Choose a key](../databases/ssh-tunneling.md#choose-a-key) has the line for `authorized_keys`.

**Check:** change one character in the fingerprint, choose **Test** and see it fail on SSH. Then change it back.

## 6. Limit the connection

Set these in **Edit**:

| Setting | Value |
| --- | --- |
| SELECT only | Yes |
| Require read-only role | Yes |
| Permission profile | Read-only, or a copy with a table allowlist |
| Redaction profile | Personal data, or your own |
| Max rows | As low as the work allows |
| Query timeout (ms) | 10000 to 30000 |

**Check:** choose **Test** and look at the privilege stage. Then ask Claude to delete something. The answer must be `Request refused by policy or approval.`

## 7. Make writes ask

Skip this if the connection only reads. Otherwise make a second connection for writes, so the read connection stays as it is. Duplicate **Developer**, set insert, update and delete to **Require approval**, and keep create, alter, drop and truncate on **Deny**.

![Permission profile with the decision per operation](../images/terminal/permissions.png)

**Check:** ask Claude to change one row. The popup must appear, and nothing may change until you approve.

## 8. Test the redaction

Use **Preview sample** with made-up values, then ask Claude for one row of each table with personal data.

**Check:** go through the columns. A masked value under another name, such as `contact` instead of `email`, needs its own rule. [Mask sensitive columns](../features/field-redaction.md) shows how.

## 9. Decide what you keep

Set **Recording** to the lowest level you can work with. **SQL only** keeps no rows. **Metadata only** also leaves out the SQL. Shorten the retention if your own policy asks for it.

**Check:** run a query and open **Activity** in management. It must show what you chose and nothing more.

## 10. Protect the machine

- Give every person their own operating system account.
- Run agents you do not trust in a container or under another account. Argos trusts your account.
- Encrypt the disk and lock the screen.
- Keep terminals with approvals out of screen shares and recordings.

**Check:** `argos doctor` must show `passed` for `permissions`.

## Keep it that way

| When | Do |
| --- | --- |
| Every week | Look at the refusals and uncertain outcomes in **Audit** |
| Every quarter | Rotate database passwords with **Replace**, disable connections nobody uses |
| After a migration | Check the table allowlist and the redaction rules against the new columns |
| After an update | Run the checks of steps 6, 7 and 8 again |
| When someone leaves | Remove their database account |

## If a credential leaks

1. Disable the connection.
2. Block or rotate the account in the database.
3. Create a new credential and use **Replace** on the old one.
4. Search the database log for the account, from the moment it may have leaked.
5. Look at **Audit** for the same period.
