# Try Argos with a disposable SQLite database

Follow [Install Argos](../install.md) through management security setup. Use the same shell and executable. This example creates a new file under a temporary directory, prints its absolute path and inserts three rows. It needs no external database server.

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

1. In `argos setup` choose **New connection** → **sqlite**, name it `scratch` and enter the printed path in **file**. [Save, test and enable](../connections.md#connect-a-test-database) it only if all clients sharing the managed home may access the example.
2. Press `q` to close setup. Run `argos schema scratch`. Confirm that `orders` contains `id` and `customer_id`. Start `argos tui` and open the [Editor](../claude-code/pane.md#read-only-editor), select `scratch`, press `i` and enter `SELECT COUNT(*) AS total FROM orders WHERE customer_id = 42`. Press Enter then `r`. Expect one result row with `total` equal to 2.
3. Open **Queries**. At the default **SQL only** level, expect the statement with its literal replaced by `?`, the timing and the row count. The value 2 appeared in the response and is absent from history.
4. Choose **Disable** for `scratch` before retiring the temporary file. Confirm that `argos connections` no longer includes the example.
