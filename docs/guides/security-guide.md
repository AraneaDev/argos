# Security guide

What Argos protects, what it does not, and how to set it up for the risk you have. [Permissions and privacy](../permissions.md) is the reference for each setting.

## What stands between Claude and your data

Every statement passes these checks, in this order:

1. **Connection.** It must be enabled. A disabled connection does not exist for a client.
2. **Statement check.** Argos parses the SQL, decides which operation it is and refuses what it does not recognise. One statement per query, no stacked statements.
3. **Limits.** Length, joins, subqueries, unions and the complexity score.
4. **Permission profile.** Allow, require approval or deny, per operation and optionally per table and column.
5. **Your approval**, if the profile asks for it. You see the exact SQL and parameters.
6. **Audit.** Argos writes the decision first. If it cannot, the statement does not run.
7. **The database role.** The grants of the account you configured.
8. **Redaction.** Masked values leave the service already masked.

Claude cannot change any of these. The [MCP tools](../api/mcp-tools-reference.md) have no way to approve, unlock, edit a connection or read a credential.

## What it does not protect against

- **Another program under your account.** It can read your files and your terminal, and start Argos itself. In Standard mode it could also confirm an action. Run an agent you do not trust under another account or in a container.
- **What a client does with a result.** Once rows are in a conversation, the client's own storage and logging apply.
- **Meaning.** An allowed `SELECT` can still answer a question you would rather not have answered. Redaction works on column names, so a value under another name gets through.
- **Side effects inside the database.** A function or trigger can write during a read. Only grants stop that.

That is why the database account matters more than any setting in Argos.

## Start with the database account

Create an account for Argos that can read what Claude needs and nothing else. For PostgreSQL:

```sql
CREATE ROLE argos_reader LOGIN PASSWORD 'choose-a-long-one';
GRANT CONNECT ON DATABASE shop TO argos_reader;
GRANT USAGE ON SCHEMA public TO argos_reader;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO argos_reader;
```

The guides for [PostgreSQL](../databases/postgresql.md), [MySQL](../databases/mysql.md) and [SQL Server](../databases/sql-server.md) have the full version. Then turn on **Require read-only role** for the connection. Argos asks the database what the role may do and refuses the connection if it can write.

## Choose a management mode

![First setup page with Standard, Protected and Strict](../images/terminal/security-mode.png)

| Mode | Fits |
| --- | --- |
| Standard | Your own machine and test databases |
| Protected | A connection to data that matters. You sign in once per session. |
| Strict | Production writes. You authenticate again for every sensitive action. |

## Choose permissions

| Situation | Permission profile | SELECT only | Redaction |
| --- | --- | --- | --- |
| Explore production | Read-only | Yes | Personal data |
| Analyse a few tables | A copy of Read-only with a table allowlist | Yes | Personal data |
| Develop on a test database | Developer | No | Secrets |
| Guarded production writes | A copy of Developer where insert and update also need approval | No | Personal data |
| A disposable local file | Unrestricted | No | Secrets |

Developer allows inserts and updates **without** asking. For production, duplicate it and set both to **Require approval**.

## Review an approval properly

![Review of a delete: the SQL first, then the parameter, then the client, policy, connection and request](../images/terminal/approval-review.png)

Check four things before you press `y`:

1. **Target.** Is it the connection you think it is?
2. **WHERE.** Does it select the rows you mean? Ask Claude to run the matching `SELECT` first.
3. **Parameters.** They are listed apart from the SQL, in order.
4. **The batch.** One approval covers every statement in it.

An approval is good for that one request. If you wait longer than two minutes, the request expires and Claude has to ask again.

## Keep secrets out of reach

- Store passwords in the vault or the operating system's credential store.
- Encrypt the home with `argos setup --encrypt` **before** the first normal start. [Backup and recovery](../operations/backup-recovery.md) covers converting an existing home.
- Use different passwords for storage, management and the vault. They protect different things.
- Keep secrets out of SQL and parameters. The client that sends them may log them.
- Delete an imported INI file when you no longer need it. It still contains its passwords in plain text.

## Encrypt the network

Leave **Use TLS** and **Verify certificate** on. If verification fails, install the certificate authority on the machine where the service runs instead of turning the check off. Through SSH, keep host key checking on and get the fingerprint from the administrator, not from the network.

## Watch what happens

![Security audit page with recent events](../images/terminal/audit.png)

**Queries** shows what Claude ran. **Security audit** shows every decision, including refusals, also when recording is off. [Monitoring](../operations/monitoring.md) explains how to read both.

## If something looks wrong

1. Disable the connection. That takes effect at once and cancels what is running.
2. Check **Security audit** and **Queries** for what was executed.
3. Change the password of the database account, then use **Replace** on the credential.
4. Check the database's own log. It also has what other clients did.

## Checklist for production

- [ ] The database account has only the grants it needs
- [ ] **Require read-only role** is on, or every write needs approval
- [ ] TLS and certificate verification are on
- [ ] A redaction profile covers personal data, tested with **Preview sample**
- [ ] Management runs in Protected or Strict mode
- [ ] The managed home is encrypted and has a verified backup
- [ ] You know who looks at the audit, and when

[Security hardening](../operations/security-hardening.md) turns this list into steps. [Security architecture](../architecture/security-architecture.md) describes how the checks work. Report a vulnerability through the [security policy](https://github.com/AraneaDev/argos/security/policy).
