# Try Argos with a disposable SQLite database

Create a three-row database, connect it, let Claude query it and check what happened. You need a working [installation](../install.md), including its security setup. No database server is involved.

## 1. Create the database

This writes a new file in a temporary directory and prints its absolute path. Copy that path.

```sh
node --input-type=module <<'JS'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const file = join(mkdtempSync(join(tmpdir(), 'argos-demo-')), 'shop.sqlite')
const db = new DatabaseSync(file)
db.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER)')
db.exec('INSERT INTO orders VALUES (1, 42), (2, 42), (3, 83)')
db.close()
console.log(file)
JS
```

## 2. Connect it

Run `argos setup` and choose **New connection** → **sqlite**. Name it `scratch` and enter the printed path in **File**.

![SQLite form with the File field selected, access disabled and the Read-only profile selected](../images/terminal/connection.png)

Leave the other fields as they are. The connection starts disabled, with **SELECT only** on and the **Read-only** profile. Then:

1. Choose **Save offline**, page through the review with `j` and confirm with `y`.
2. Open `scratch` and choose **Test**.
3. Choose **Enable**. Every client that uses this managed home can now read the example.

Press `q` to close setup. [Manage connections](../connections.md) explains each field.

## 3. Check the connection

```sh
argos connections
argos schema scratch
```

The first command lists `scratch`. The second shows `orders` with `id` and `customer_id`.

## 4. Ask Claude

Start a Claude Code session and open `/argos`. Then ask:

> Use Argos to count the orders of customer 42 in the scratch database.

Claude sends a statement such as `SELECT COUNT(*) AS total FROM orders WHERE customer_id = 42`. The answer should be 2.

## 5. See what it ran

Press `1` for **Queries**. Your query is at the top, with its statement, timing and result. The screenshot shows a larger example.

![Queries tab with three recorded queries, the newest statement and its four result rows](../images/claude-code/queries.png)

At the default **SQL only** level the literal `42` is replaced by `?`. The row with the value 2 lives in memory and is gone after the next query. Stored history keeps the statement and the row count. [Recording levels](../permissions.md#recording-and-retention) change that.

## 6. Try something that is not allowed

Ask Claude to delete one order from `scratch`. The read-only connection refuses it:

```text
Request refused by policy or approval.
```

Press `5` for **Audit** to see the refusal. To let Claude propose changes that you approve one by one, read [Permissions](../permissions.md).

## 7. Clean up

Open `argos setup`, select `scratch` and choose **Disable**. Check that `argos connections` no longer lists it, then delete the temporary file.

## Next steps

- [Connect a server database](../connections.md#server-databases), with credentials and SSH.
- [Learn the keys and tabs](../claude-code/pane.md) of the pane and the terminal.
- [Look up a tool](../api/mcp-tools-reference.md) and its arguments.
- [Solve a problem](./troubleshooting-guide.md) with a connection or client.
