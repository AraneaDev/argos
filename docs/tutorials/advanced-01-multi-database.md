# Work with several databases

Set up more than one connection without mixing up production and test. You should know how to [add a connection](./02-first-database.md).

## Plan the names

Claude chooses a connection by name, so the name is your first safeguard. Say what it is and where:

| Good | Confusing |
| --- | --- |
| `shop-production` | `db1` |
| `shop-acceptance` | `shop2` |
| `reports-archive` | `old` |

Names must be unique in one managed home. If two names differ only a little, Claude may pick the wrong one, and so will you.

## Group by environment

In `argos setup` press `2` for **Groups**. Choose **New group** for `Production` and `Test`, then set **Group** in each connection.

![Groups section of setup with New group selected](../images/terminal/manage-groups.png)

A group helps you find connections and test, enable or disable them together. Argos first shows which connections are affected. Groups do not grant anything. Permissions stay with the connection.

## Give each environment its own rules

| | Production | Acceptance | Local |
| --- | --- | --- | --- |
| Account | Reader | Reader | Owner |
| **SELECT only** | Yes | Yes | No |
| Permission profile | Read-only | Read-only | Developer |
| **Require read-only role** | Yes | Yes | Default |
| Redaction | Personal data | Personal data | Secrets |
| Recording | SQL only | SQL only | Full |

Do not reuse one credential for all of them. With separate ones, a mistake in the name ends in a failed login instead of a query on production.

**Require read-only role** makes Argos refuse the connection when the account can write. It catches the day somebody swaps the reader account for the owner.

## See which connections are in use

Press `3` in the pane for **Connections**.

![Connections tab with each connection, its state, limits and activity](../images/claude-code/connections.png)

You see what is enabled, the permission and redaction profile and the latest activity per connection. Press `4` for **Activity** and compare them over time.

![Activity tab with totals and a breakdown per connection](../images/claude-code/activity.png)

## Compare two databases

One statement runs on one connection. Argos does not join across databases. Claude can query each and put the answers next to each other:

> Compare the number of orders per status between shop-production and shop-acceptance.

Ask for totals from both sides. Comparing thousands of raw rows in a conversation is slow and error-prone.

For a structural comparison:

> Which columns does shop-acceptance have that shop-production does not?

Claude reads both schemas. Refresh them first if a migration just ran.

## Disable what you do not use

An enabled connection is available to **every** client that uses this managed home, in every project. Registering Argos in one project does not limit which databases it shows there. Disable a connection when the work is done. You keep its settings.

To separate databases strictly, for example per customer, use a second managed home:

```sh
argos setup --encrypt --managed-home /home/you/.argos-customer-a
claude mcp add argos --scope local -- "$(command -v argos)" serve --managed-home /home/you/.argos-customer-a
```

Each home has its own service, connections, vault and history. The pane follows one managed home at a time, so use `argos tui --managed-home ...` to watch another.

## Share a bastion or credential

Several connections can use one SSH profile or credential. Replacing it updates all of them, and Argos lists them before you confirm. That makes rotation easy. It also means one compromised key opens everything behind it, so keep production apart.

## Next

- [Connect through SSH](./advanced-02-ssh-tunnels.md)
- [Harden a production connection](./advanced-03-security.md)
