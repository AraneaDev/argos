# TypeScript API reference

The classes and types inside Argos, for people who work on Argos or write a database adapter.

Argos is a program, not a library. This page describes the source as of v7.2.0 <!-- x-release-please-version -->, and any of it can change in a minor release. To use Argos from your own code, start `argos serve` and talk MCP to it. The [tools reference](./mcp-tools-reference.md) is the interface that is kept stable.

## Use it from your own program

With the official MCP SDK:

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'report', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: 'argos', args: ['serve'] }));

const reply = await client.callTool({
  name: 'sql_query',
  arguments: { database: 'shop', query: 'SELECT id, total FROM orders WHERE id = ?', params: [42] },
});

const [item] = reply.content as { type: string; text: string }[];
if (reply.isError) throw new Error(item.text);
console.log(JSON.parse(item.text).rows);

await client.close();
```

Your program gets the permissions of the managed home, like every other client. A request that needs approval waits for you in `argos tui`.

## Map of the source

| Directory | Contains |
| --- | --- |
| `src/cli` | The commands of `argos` |
| `src/service` | The local service: socket, protocol, routing, execution |
| `src/tools` | The definitions of the MCP tools and their dispatch |
| `src/policy` | Statement classification, permission profiles, approvals, redaction |
| `src/management` | Connections, references, forms and tests |
| `src/credentials` | Vault, keychain and other providers |
| `src/storage` | The encrypted SQLite stores |
| `src/activity` | Recording and retention |
| `src/schema` | Schema snapshots |
| `src/database` | The adapters and the privilege check |
| `src/classes` | Connection manager, tunnel manager, statement validation |
| `src/terminal` | Drawing and keys of `argos tui` |
| `src/ui` | The model and layout that pane and terminal share |
| `src/types` | Shared types |

The plugin for Claude Code is in `plugin`. It gets its copy of the shared files in `src/ui` during the build.

## `DatabaseAdapter`

`src/database/adapters/base.ts`. The base class for every database. An adapter opens a connection and runs statements. It knows nothing of permissions, redaction or history.

| Member | Does |
| --- | --- |
| `connect(options?)` | Opens a connection |
| `executeQuery(connection, query, params?, managed?)` | Runs one statement. `managed` has the row `limit` and an `AbortSignal` |
| `disconnect(connection)` | Closes it |
| `destroyPool?()` | Closes the pool, for drivers that have one |
| `isConnected(connection)` | Whether it can still be used |
| `beginTransaction`, `commitTransaction`, `rollbackTransaction` | Transactions on a connection |
| `transaction(connection)` | Gives a connection with its own `commit` and `rollback` for a batch |
| `probePrivileges(connection)` | Asks what the role may do. Throws if the engine has no such check |
| `requiresTls()` | Whether opening it needs TLS |

`executeQuery` returns a `QueryResult`:

```ts
interface QueryResult {
  rows: Record<string, unknown>[];
  rowCount: number;
  fields: string[];
  truncated: boolean;
  execution_time_ms: number;
}
```

### What an adapter must do

- Stop reading at `limit` and set `truncated`. Do not fetch everything first.
- Stop the statement on the server when `signal` aborts, if the driver can.
- Bind `params`. Never put a value in the SQL text.
- Leave rows as they are. Redaction happens later.

`examples/custom-adapters/adapter-template.ts` is a starting point. Add the new type to `AdapterFactory`, to the types in `src/types/database.ts`, to the tokenizer in `src/policy/objects.ts` and to the catalog queries in `src/service/catalog.ts`. Without the last two, permissions on tables do not work.

## `ConnectionManager`

`src/classes/ConnectionManager.ts`. Keeps the open connection of one connection revision.

| Member | Does |
| --- | --- |
| `initialize(databases)` | Takes the configuration |
| `getConnection(name)` | Gives the open connection, or opens it |
| `createConnection(name)` | Opens it: credential, tunnel, adapter, privilege check |
| `getAdapter(name)` | The adapter in use |
| `isConnected(name)` | Whether it is open |
| `getPrivileges(name)` | The result of the privilege check |
| `ping(name)` | Runs a minimal query, for a connection test |
| `closeConnection(name)`, `closeAllConnections()` | Close them |

There is one manager per revision. Change a connection, and the service drops the manager with everything it had open.

## `EnhancedSSHTunnelManager`

`src/classes/EnhancedSSHTunnelManager.ts`. Opens a local port that leads to the database through a bastion.

| Member | Does |
| --- | --- |
| `createTunnel(name, options)` | Connects, checks the host key and starts listening |
| `getTunnel(name)`, `hasTunnel(name)`, `isConnected(name)` | State of a tunnel |
| `closeTunnel(name)`, `closeAllTunnels()` | Close it and free the port |

[SSH tunnels in detail](../features/enhanced-ssh-tunneling.md) has the timeouts and the choice of port.

## `SecurityManager`

`src/classes/SecurityManager.ts`. Checks one statement: is it a single statement, is it allowed in **SELECT only**, and does it stay within the limits? It works on text and needs no database. The permission profile comes after it.

## Policy functions

`src/policy/evaluate.ts`:

| Function | Does |
| --- | --- |
| `queryRequest(connection, profile, input, metadata?)` | Makes the frozen request that all checks use |
| `evaluate(request)` | Answers `allow`, `approve` or `deny` |
| `loadProfile(store, id)` | Reads a permission profile. A missing one gives an error, never access |

`builtins` in the same file holds Read-only, Developer and Unrestricted.

## Errors

`src/utils/error-handler.ts` has `SQLMCPError` and its subclasses `ConnectionError` and `ConfigurationError`. They stay inside the service. `publicDriverError` turns a driver error into one of the fixed texts in [error messages](error-codes.md).

## Build and test

```sh
npm ci
npm run build
npm test
npm run validate
```

[Development setup](../development/development-setup.md) explains the rest.
