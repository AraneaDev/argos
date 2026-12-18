# Testing guide

How Argos is tested, how to run a part of it, and how to add a test that says something.

## Run the tests

```bash
npm test                  # everything under tests/
npm run test:unit         # only tests/unit
npm run test:integration  # only tests/integration
npm run test:mod          # the pane in Claude Code
npm run validate          # everything CI checks
```

The whole suite takes a few minutes. Split it over your processor cores if you run it often:

```bash
for s in 1 2 3; do npx jest --shard=$s/3 & done; wait
```

One file, or one test by name:

```bash
npx jest tests/unit/adapters/mysql-adapter.test.ts
npx jest tests/integration/argos7/approvals.test.ts -t "expired"
```

The tests hide console output. Set `VERBOSE_TESTS=1` to see it.

## What runs what

| Part | Runner | Where |
| --- | --- | --- |
| Service, policy, storage, terminal | Jest with `@swc/jest` | `tests/` |
| Pane and capture tools | Vitest | `plugin/hooks/**/*.spec.ts`, `tools/**/*.spec.mjs` |
| Types | `tsc`, four projects | `src`, `tests`, `examples`, `plugin/hooks` |

`@swc/jest` removes types without checking them. A test with a type error therefore passes in Jest, and `npm run type-check:tests` is what finds it.

## Layout

```text
tests/
  setup.ts                 console, timeout of 30 seconds, clean-up
  fixtures/                shared SQL and adapter mocks
  unit/
    adapters/              each database adapter, with a fake driver
    cli/                   commands and the pane installer
    database/              privilege check and Azure tokens
    terminal/, ui/         drawing and keys
    security-manager.test.ts
    security-bypass-regression.test.ts
    connection-manager.test.ts
    enhanced-ssh-tunnel.test.ts
  integration/
    argos7/                the service with real storage
    live-adapters.test.ts  a real MySQL server, off by default
    ssh-tunnel.test.ts     the tunnel inside the service
```

### Which kind do I write?

- **A rule or a calculation**, such as a limit, a pattern or a layout: a unit test.
- **Something a client or a person notices**, such as a refusal, an approval or a saved setting: an integration test. Those use the real service, so they also catch mistakes between two parts.

When in doubt, choose the integration test. Most mistakes in Argos have been between parts, not inside one.

## A unit test

```ts
import { SecurityManager } from '../../src/classes/SecurityManager.js';

const limits = {
  max_joins: 10,
  max_subqueries: 5,
  max_unions: 3,
  max_group_bys: 5,
  max_complexity_score: 100,
  max_query_length: 10000,
};

test('refuses a write in SELECT only', async () => {
  const manager = new SecurityManager({ security: limits });
  const result = await manager.validateSelectOnlyQuery('DELETE FROM orders');
  expect(result.allowed).toBe(false);
});
```

## An integration test

The tests in `tests/integration/argos7` open a real managed home in a temporary directory, with a real SQLite database:

```ts
jest.unmock('sqlite3');
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDiagnostics } from '../../../src/management/diagnostics.js';
import { openRuntime } from '../../../src/service/runtime.js';

let home: string;
let runtime: Awaited<ReturnType<typeof openRuntime>>;
let service: ReturnType<typeof createDiagnostics>;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'argos-'));
  runtime = await openRuntime(home);
  service = createDiagnostics(runtime);
});

afterEach(async () => {
  await service.close();
  runtime.close();
  rmSync(home, { force: true, recursive: true });
});
```

`tests/integration/argos7/enforcement.test.ts` is a good one to copy. It adds a connection and calls the tools the way an MCP client does.

Never use `~/.argos7` in a test. That is the home of whoever runs it.

## Tests for security

A change to how Argos reads or judges SQL needs three kinds of cases:

1. The statement that has to be refused.
2. A harmless statement that looks like it and has to pass.
3. The same trick in the other databases. A comment in MySQL is an operator in PostgreSQL.

Put a bypass you found in `security-bypass-regression.test.ts`, with a comment that says what it did.

For redaction and errors, put a recognisable value in the database and check that it appears nowhere: not in the result, not in the history, not in an error.

## Real servers

The suite does not need a database server. To try the MySQL adapter against a real one, use an empty test database, because the test drops and creates tables:

```bash
LIVE_DB_TESTS=1 \
MYSQL_HOST=127.0.0.1 MYSQL_PORT=3306 MYSQL_USER=argos MYSQL_PASSWORD=argos \
MYSQL_DB=argos_test \
npx jest tests/integration/live-adapters.test.ts
```

The streaming of SQLite does not work under Jest. Check it with plain Node after a build:

```bash
npm run build && node scripts/verify-sqlite-streaming.cjs
```

PostgreSQL and SQL Server have no live test yet. If you change one of those adapters, try it by hand and describe what you did in the pull request.

## The pane

The pane has its own tests beside the source in `plugin/hooks`. `npm run test:mod` first copies the shared files from `src/ui` and then runs them. If you change a screen, look at it as well: [regenerate the screenshots](development-setup.md#regenerate-terminal-screenshots) and compare.

## What makes a test useful

- It fails if you take the change out. Try that before you commit.
- It checks what comes out, not which function was called.
- Its name says what should happen, so a failure explains itself.
- It does not wait for a fixed time. Wait for the event.
- It cleans up after itself, also when it fails.

## Coverage

```bash
npm run test:coverage
```

The report opens from `coverage/index.html`. CI fails under the thresholds in `jest.config.json`. [Test coverage](test-coverage-report.md) has the current numbers and what they leave out.
