# Work with Claude on your data

Learn how Claude uses Argos, what you see while it works and how you stay in charge of changes. This tutorial uses the `shop` database from [tutorial 2](./02-first-database.md).

## What Claude gets

After `claude mcp add`, Claude has eight tools. You never call them yourself. You ask a question and Claude picks.

| You ask | Claude uses |
| --- | --- |
| Which databases can you reach? | `sql_list_databases` |
| What is in the shop database? | `sql_get_schema` |
| How many orders are open? | `sql_query` |
| Compare this month with last month | `sql_batch_query` |
| Why is this query slow? | `sql_analyze_performance` |
| I just ran a migration | `sql_refresh_schema` |
| Is the connection working? | `sql_test_connection` |

Claude never receives a hostname, username or password. The [tools reference](../api/mcp-tools-reference.md) lists the arguments and replies.

## Open the pane

Type `/argos` in Claude Code. The pane follows along while Claude works and shows only what it ran.

![Claude Code answering who the best customers in shop are, with the query and its rows in the Argos pane, followed by a delete that waits for approval](../images/claude-code/hero.gif)

Ask something and press `1` for **Queries**:

> In the shop database, show revenue per country for paid orders.

The newest statement is selected, with its duration, row count and rows. Outside Claude Code, run `argos` in another terminal for the same view.

## Ask good questions

Claude does better when it does not have to guess.

- **Name the connection.** "In shop" saves a round of looking around.
- **Say what counts.** "Revenue" could include cancelled orders. "Revenue from paid orders" cannot.
- **Give the period.** "In November 2026" is better than "recently".
- **Ask for the query.** "Show the SQL as well" lets you check the reasoning.
- **Ask for a total, not for rows.** Let the database count. Rows end up in Claude's context, and totals are smaller.

Check the statement in the pane when a number matters. A wrong join gives a convincing answer.

## Give Claude standing instructions

Put what Claude should always know in the `CLAUDE.md` of your project:

```markdown
## Databases

- Use Argos. Local data is the connection `shop`.
- Read the schema before writing a query on a table you have not used yet.
- Orders with status `cancelled` do not count as revenue.
- Use bind values for anything a user typed.
- Never retry a write after an unclear error. Ask me.
```

These are requests to Claude. The [permission profile](../permissions.md) is what actually stops a statement.

## Let Claude propose a change

So far `shop` only reads. Ask Claude to change something:

> Mark order 4 in shop as paid.

```text
Request refused by policy or approval.
```

To allow changes after your approval, make a separate connection for it. Reading stays as safe as it was.

1. Create an account that may update orders:

   ```sh
   docker exec -i argos-shop psql -U postgres <<'SQL'
   CREATE ROLE argos_editor LOGIN PASSWORD 'editor-demo';
   GRANT USAGE ON SCHEMA public TO argos_editor;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO argos_editor;
   GRANT UPDATE ON orders TO argos_editor;
   SQL
   ```

2. In setup, open **Permission profiles** → **Developer** → **Duplicate**. Name it `Ask first`, set **insert** and **update** to **Require approval** and save.
3. Add a connection `shop-edit` with the new account, **SELECT only** set to No and the profile `Ask first`. Test and enable it.

Ask again:

> Use shop-edit to mark order 4 as paid.

Argos holds the statement and shows a popup.

![Approval popup for a DELETE on shop with who asked, the time left and the keys Later, Review, Deny and Queue](../images/terminal/approval.png)

Press `v` to review. You see the exact SQL, every value and the target. Press `y` to approve once.

![Review of a delete: the SQL first, then the parameter, then the client, policy, connection and request](../images/terminal/approval-review.png)

Approval covers this one request. You have two minutes, after which it expires and Claude hears that it was refused. [Review a request](../permissions.md#review-a-request) explains each step.

## Use another client

Argos is an ordinary MCP server, so other clients can use it as well. Only the pane is specific to Claude Code. A typical registration:

```json
{
  "mcpServers": {
    "argos": {
      "command": "/home/you/.local/share/argos7/node_modules/.bin/argos",
      "args": ["serve"]
    }
  }
}
```

Use an absolute path, because desktop applications often start without your shell's `PATH`. The [installation guide](../guides/installation-guide.md#other-clients) covers this per client. Every client shares the same connections and permissions. Keep `argos` open in a terminal to approve requests from a client without a pane.

## When something is off

| What you see | What to do |
| --- | --- |
| Claude says it has no database tools | Run `/mcp` and check that `argos` is connected |
| Claude cannot find `shop` | The connection is disabled. Run `argos connections` |
| `Storage locked` | Run `argos tui`, enter the storage passphrase and try again |
| A column shows `[REDACTED]` | A [redaction profile](../features/field-redaction.md) hides it |
| Claude keeps retrying a refused query | Tell it the query is not allowed. Often a function outside the [list](./04-basic-queries.md#functions-you-can-use) is the cause |

## Next

[Basic queries](./04-basic-queries.md) shows what a statement may contain.
