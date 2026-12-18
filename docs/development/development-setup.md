# Development Setup

## Prerequisites

- Node.js 24.15 or newer, with npm 10+
- Git
- A database to test against. SQLite needs nothing installed and is enough for
  most work; the other adapters need a reachable server.

There is no Docker Compose file, no `.env` handling and no database migration tooling in
this repository. Argos connects to databases you already have; it does not
create or manage any.

## Getting it running

```bash
git clone https://github.com/AraneaDev/argos.git
cd argos
npm install
npm run build
```

`npm install` runs husky, which installs the pre-commit hook. `npm run build`
type-checks first, then compiles to `dist/` and marks the three entry points executable.

Use a separate private home. Follow [the SQLite walkthrough](../guides/quick-start.md) to create a disposable database.

```bash
dev_home="$(mktemp -d)"
node dist/cli.js setup --encrypt --managed-home "$dev_home"
```

If setup was interrupted, [check the encryption reservation](../install.md#if-encryption-setup-stops-early) before doing anything else. Once encrypted setup succeeds, inspect with `node dist/cli.js connections --managed-home "$dev_home"`. Reopen with `node dist/cli.js tui --managed-home "$dev_home"` to unlock after the service exits. To use the local build with Claude Code, choose a distinct registration name and the same home.

```bash
claude mcp add argos-dev -- node "$(pwd)/dist/cli.js" serve --managed-home "$dev_home"
```

## Regenerate terminal screenshots

Run `npm run docs:screenshots` from the repository root with Chrome or Chromium and DejaVu Sans Mono installed. If the browser is outside the standard Linux paths, specify the executable.

```bash
CAPTURE_CHROME=/path/to/chromium npm run docs:screenshots
```

The command builds Argos and runs `tools/capture/terminal.mjs`. It renders the screens with xterm.js in headless Chromium and replaces the PNGs in `docs/images/terminal/` and `docs/images/claude-code/`. The terminal pages come from a running `argos tui` with real key presses, the pane tabs from the same layout code the pane uses. The examples use a temporary managed home and a small SQLite shop database. You can run it without Claude Code or access to a database server.

The README animation is separate, because it records a real Claude Code session and costs two short model turns on the account you are signed in to. It needs tmux, ffmpeg and a current login. The session gets its own configuration directory and a copy of the access token without the refresh token.

```bash
npm run build && node tools/capture/hero.mjs
```

After changing a screen, regenerate the images and review the PNGs alongside the relevant instructions. Run `npm run validate-docs` to check the documentation.

## The scripts you will use

| Command | What it does |
|---------|--------------|
| `npm run dev` | `tsc --watch`; rebuilds `dist/` as you edit |
| `npm test` | The whole suite |
| `npm run test:watch` | The suite in watch mode |
| `npm run test:unit` / `test:integration` | One tree at a time |
| `npm run test:coverage` | Suite plus a coverage report in `coverage/` |
| `npm run type-check` | `tsc --noEmit`, no output written |
| `npm run lint` | ESLint with `--fix` |
| `npm run lint:check` | ESLint without fixing, as CI runs it |
| `npm run format` / `format:check` | Prettier, writing or checking |
| `npm run validate` | lint:check, format:check, type-check, test. Run this before pushing |
| `npm run validate-docs` | Checks the docs against the code for the things it can verify |
| `npm run build` | Clean, type-check, compile |
| `npm run build:fast` | TypeScript compilation without type checking |

`npm run validate` is what CI runs, so a clean run locally means a clean run
there.

## Before you commit

The pre-commit hook runs automatically and will:

- refuse files that look like credentials, including a private key pasted into a
  test fixture
- run Prettier and ESLint over the staged files

If it blocks something you believe is fine, look at what it matched before
reaching for `--no-verify`: that flag skips the formatting and linting too. The
hook is in `.husky/pre-commit` and is short enough to read.

Commit messages follow Conventional Commits, and the PR title is checked
separately because a squash merge takes the title as the commit subject.

## Debugging

Reserve server stdout for JSON-RPC. Use `node dist/cli.js doctor --managed-home "$dev_home"` to inspect a running service and [the private terminal](../claude-code/pane.md) for activity and audit. Keep secrets out of reports.

For a single test, jest's own filtering is usually enough:

```bash
npx jest tests/unit/adapters/mysql-adapter.test.ts -t "full table scan"
```

To step through code, run jest under the inspector:

```bash
node --inspect-brk node_modules/.bin/jest --runInBand tests/unit/some.test.ts
```

## Layout

```
src/
  cli.ts                   terminal, setup, inspection, plugin and stdio commands
  index.ts, setup.ts       compatibility entry points
  service/                 local owner, IPC, stdio and execution
  management/, ui/         interactive controls and shared screens
  terminal/                terminal input and protected review
  policy/, activity/       policy, disclosure and retention
  migration/, storage/     INI import and managed stores
  credentials/             credential providers
  database/adapters/       one adapter per engine, over a shared base class
  tools/                   MCP tool definitions and dispatcher
  types/                   shared types
  classes/                 connection, tunnel and statement checks
  schema/                  schema snapshots
  utils/                   limits, errors, ports, auditing
tests/
  unit/                    mirrors src/
  integration/             server and tunnel behaviour end to end
  fixtures/                shared test data
examples/                  legacy examples and a custom adapter
scripts/                   validate-documentation.js, verify-sqlite-streaming.cjs
```

## Adding a database adapter

Start from `examples/custom-adapters/adapter-template.ts`, which implements
every abstract member of `DatabaseAdapter` with each one commented. Register the
finished class in `src/database/adapters/AdapterFactory.ts`, and add a test file
mirroring the existing adapter tests.

See [Database Layer](../architecture/database-layer.md) for what the base class
provides and what the subclass owes it.

## Related

- [Contributing](./contributing.md)
- [Testing Guide](./testing-guide.md)
- [Code Standards](./code-standards.md)
