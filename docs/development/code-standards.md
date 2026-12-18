# Code standards

What code in Argos looks like, and why. ESLint, Prettier and TypeScript check most of it. `npm run validate` runs them all.

## The short version

- Write the least code that does the job. Remove what nobody calls.
- Refuse what you do not understand. Never guess about SQL, settings or permissions.
- Keep secrets and database contents out of errors.
- Write a test that fails without your change.

## Tools

| Tool | Configuration | Command |
| --- | --- | --- |
| Prettier | `.prettierrc.json` | `npm run format` |
| ESLint | `eslint.config.js` | `npm run lint` |
| TypeScript | `tsconfig.json`, strict | `npm run type-check` |

The pre-commit hook runs Prettier and ESLint on the files you commit. The pre-push hook runs `npm run validate`.

Prettier decides about layout: two spaces, single quotes, semicolons and lines of at most 100 characters. There is nothing to discuss there.

## Modules

Argos uses ES modules on Node.js 24.15 or newer. Import with the `.js` extension, also from a `.ts` file, and import types with `import type`:

```ts
import { join } from 'node:path';
import { evaluate } from '../policy/evaluate.js';
import type { Store } from '../storage/stores.js';
```

Use the `node:` prefix for built-in modules. Add a dependency only if writing it yourself would be a mistake, such as a database driver or a protocol.

## Names

| What | Style | Example |
| --- | --- | --- |
| Class, interface, type | PascalCase | `DatabaseAdapter` |
| Function, variable | camelCase | `executeQuery` |
| Constant with a fixed meaning | UPPER_SNAKE_CASE | `DEFAULT_DATABASE_PORTS` |
| File with one class | Name of the class | `SecurityManager.ts` |
| Other file | kebab-case | `port-manager.ts` |
| Setting in a saved connection | snake_case | `select_only` |

The settings keep the names of the old INI, so an import does not need a translation table.

## Types

- No `any` in `src`. Use `unknown` and check it.
- Check everything that comes from outside: a message over the socket, a stored record, an argument from a client. A type says what you expect. It checks nothing while the program runs.
- Prefer a union of words over a boolean if there can be a third option later.

```ts
type Decision = 'allow' | 'approve' | 'deny';
```

## Functions or classes

Newer parts are functions that return an object, such as `createApprovals` and `createRecording`. What they keep to themselves is then really private. The adapters are classes, because they share a base. Follow what the directory already does.

Give a function what it needs as arguments. No global state, except where a comment explains why, such as the list of local ports.

## Errors

An error from a driver can contain a value, a host name or a password. So:

- Let only fixed texts leave the service.
- Leave the original out, or keep it inside the service.
- Never put SQL, parameters or rows in an error.

```ts
} catch {
  // Driver and tunnel failures may quote the private material they received.
  throw new ConnectionError('Connection failed. Run the connection test.', { database: name });
}
```

Do not catch an error just to carry on. If it may be ignored, say why in a comment.

```ts
} catch {
  // Optional history must never turn a committed operation into an apparent failure.
  service.retention.failed();
}
```

Do not add an automatic retry around a statement. It may already have been executed.

## Async code

- Always `await` a promise, or write `void` in front if it may run by itself.
- Pass on the `AbortSignal` you get. Someone who cancels expects the statement to stop.
- Check again after an `await`, if a setting can have changed in the meantime. The execution code does this before every statement.
- Release what you open in `finally`.

## SQL

- Bind values. Never put one in the text of a statement.
- Use a fixed statement for catalogs. If a name has to be part of it, quote it by the rules of that database.
- Change how SQL is read only together with a [test for each database](testing-guide.md#tests-for-security).

## Output

- Nothing goes to stdout in `argos serve`, except protocol messages.
- Argos writes no log. What a person needs to know goes to the history, the audit or the screen.
- Use words for a state on screen, not only a colour.

## Comments

Write why, not what. A good comment explains a choice the code cannot show: a driver that behaves oddly, an order that matters, an attack that this line stops.

```ts
// The legacy PostgreSQL EXPLAIN ANALYZE would execute the statement a second time.
```

Public functions and classes have a short description in JSDoc. Types are in the code, so leave them out there. Delete code instead of putting it in a comment.

## Before you ask for a review

- [ ] `npm run validate` passes
- [ ] A test fails without the change
- [ ] No unused code is left behind
- [ ] The docs are right, if behaviour, a screen or a message changed. `npm run validate-docs` passes
- [ ] The title of the pull request is a [Conventional Commit](https://github.com/AraneaDev/argos/blob/main/CONTRIBUTING.md#commits)
