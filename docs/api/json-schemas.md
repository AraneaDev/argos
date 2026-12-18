# JSON schemas

The exact input and output of the MCP tools, for people who write a client or a test. The [tools reference](mcp-tools-reference.md) explains when to use which tool.

## Input

Every schema has `additionalProperties: false`. A call with an unknown property is refused. A client gets the same schemas from `tools/list`.

### Shared types

`database` is the name of an enabled connection or its ID. `params` is a list of values to bind:

```json
{
  "type": "array",
  "items": { "type": ["string", "number", "boolean", "null"] }
}
```

Send dates as text and large numbers as text too. Objects and nested lists are refused.

### `sql_query`

```json
{
  "type": "object",
  "properties": {
    "database": { "type": "string" },
    "query": { "type": "string" },
    "params": { "type": "array", "items": { "type": ["string", "number", "boolean", "null"] } }
  },
  "required": ["database", "query"],
  "additionalProperties": false
}
```

### `sql_batch_query`

```json
{
  "type": "object",
  "properties": {
    "database": { "type": "string" },
    "queries": {
      "type": "array",
      "minItems": 1,
      "items": {
        "type": "object",
        "properties": {
          "query": { "type": "string" },
          "params": { "type": "array", "items": { "type": ["string", "number", "boolean", "null"] } },
          "label": { "type": "string" }
        },
        "required": ["query"],
        "additionalProperties": false
      }
    },
    "transaction": { "type": "boolean", "default": false }
  },
  "required": ["database", "queries"],
  "additionalProperties": false
}
```

The connection's **Max batch size** limits the number of queries.

### The other tools

| Tool | Required | Optional |
| --- | --- | --- |
| `sql_analyze_performance` | `database`, `query` | — |
| `sql_list_databases` | — | — |
| `sql_get_schema` | `database` | `table` |
| `sql_refresh_schema` | `database` | — |
| `sql_test_connection` | `database` | — |
| `sql_get_metrics` | — | `database` |

All of these are strings.

## Output

A reply has one text item. If `isError` is false, that text is JSON. The types below describe the parsed text.

### A query

```ts
interface QueryResult {
  rows: Record<string, unknown>[];
  transformed: { label: string; action: string }[]; // which columns were masked, and how
  rowCount: number;
  truncated: boolean;
  elapsedMs: number;
  cached?: boolean; // only when it came from memory
}
```

`rowCount` counts what the database returned, up to the row limit. `rows` can hold fewer, because a reply carries at most 420 KiB of rows. `truncated` is true in both cases.

After an `INSERT`, `UPDATE` or `DELETE`, `rows` is empty and `rowCount` is the number of rows the database says it changed. A 0 means nothing matched. MySQL counts matched rows for an `UPDATE`, also when the new value equals the old one, and counts 2 for a row that `ON DUPLICATE KEY UPDATE` changed. Rows changed by a trigger or a cascade are not included.

### A batch

```ts
interface BatchResult {
  results: QueryResult[]; // in the order of the request
}
```

The 420 KiB is shared by all results. If a statement fails, you get an error instead of the results so far.

### A performance analysis

```ts
interface Analysis {
  rowCount: number;
  truncated: boolean;
  elapsedMs: number;
  recommendations: string[];
}
```

### The list of databases

```ts
type Databases = { id: string; name: string; revision: number }[];
```

`revision` goes up with every change to the connection. It contains no host, user or type.

### A schema

`sql_get_schema` and `sql_refresh_schema` return the same object:

| Property | Contents |
| --- | --- |
| `tables` | The tables and views you may see |
| `columnInfo` | Type and nullability per column |
| `indexes` | Indexes, with their columns and whether they are unique |
| `keys` | Primary and unique keys |
| `relationships` | Foreign keys: the columns and what they refer to |
| `redactions` | Columns that will be masked |
| `changes` | Differences with the previous snapshot |
| `refreshedAt`, `expiresAt` | Time in milliseconds since 1970 |
| `stale` | True if the database could not be reached for a new snapshot |

Check `stale` before you rely on the structure.

### A connection test

```ts
interface TestResult {
  checks: {
    stage:
      | 'credentials'
      | 'dns'
      | 'ssh'
      | 'socket'
      | 'tls'
      | 'authentication'
      | 'database'
      | 'privileges';
    status: 'passed' | 'failed' | 'warning' | 'unavailable';
  }[];
}
```

Only the stages that apply are in the list. SQLite has no `dns`, for example.

### Counters

```ts
interface Metrics {
  executions: number;
  errors: number;
  cacheHits: number;
}
```

With `database` you get one such object. Without it you get the list of databases, each with its `metrics`.

## Limits

| What | Limit |
| --- | --- |
| Rows in a reply | 420 KiB |
| A complete reply | 1,000,000 bytes |
| A message between client and service | 1 MiB |
| Rows read per query | **Max rows** of the connection, 1000 by default |
| Objects read from a catalog | 20,000 rows |

## Command line output

`argos connections`, `argos schema <name>` and `argos doctor` print the same kind of JSON, so you can use them in a script:

```sh
argos connections | jq -r '.[].name'
```

`argos schema` prints the schema object above. `argos doctor` prints [five states](../operations/monitoring.md#health-check).
