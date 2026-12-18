# Contributing to Argos

Bug reports, documentation, tests and code are all welcome. This page takes you from an idea to a merged change. [CONTRIBUTING.md](../../CONTRIBUTING.md) in the repository has the details of commits, hooks and releases.

## Ways to help

- **Report a bug.** A good report is often half the fix.
- **Improve a page.** If you had to look something up twice, the docs can be better.
- **Add a test** for something that could break unnoticed.
- **Fix or build something.** For anything larger than a small fix, open an issue first. Then you know it fits before you spend an evening on it.

Read [the design decisions](../architecture/design-decisions.md) before you propose a new feature. Some things are left out on purpose, such as an SQL editor and automatic retries.

## Set up

```bash
git clone https://github.com/AraneaDev/argos.git
cd argos
npm install
npm run build
```

[Development setup](development-setup.md) covers a separate managed home for testing and the scripts you will use.

## Make a change

1. Create a branch. The pre-commit hook refuses commits on `main`.

```bash
git checkout -b fix/short-description
```

2. Make the change and add a test that fails without it. [Testing guide](testing-guide.md) helps you choose the kind of test.
3. Update the docs if behaviour, a message or a screen changed.
4. Run everything:

```bash
npm run validate
npm run validate-docs
```

5. Commit with a [Conventional Commit](../../CONTRIBUTING.md#commits) message and open a pull request.

```bash
git add src/policy/evaluate.ts tests/unit/security-manager.test.ts
git commit -m "fix: refuse a comment that hides a second statement"
```

Add files by name. `git add .` also takes a stray configuration file along.

| Type | For | Release |
| --- | --- | --- |
| `feat` | Something new | Minor |
| `fix` | A bug | Patch |
| `refactor` | Better code, same behaviour | Patch |
| `docs`, `test`, `chore` | No change in the program | None |

The title of the pull request becomes the commit on `main`, and the next version number follows from it.

## What a review looks at

- Does it do what the title says, and nothing else?
- Can it let a statement through that was refused before?
- Can a value, a path or a password end up in an error, the history or a reply?
- Is there a test that fails without the change?
- Is there code left that nobody calls?

[Code standards](code-standards.md) explains the choices behind this.

## Report a bug

Search the [open issues](https://github.com/AraneaDev/argos/issues) and the [troubleshooting guide](../guides/troubleshooting-guide.md) first. Then open an issue with:

```markdown
**What happened**

**What I expected**

**Steps**
1.
2.

**Environment**
- Argos: (argos version)
- Node.js: (node --version)
- Operating system:
- Database and version:
- Client: Claude Code, other

**Report**
(output of argos doctor)
```

Leave out passwords, connection strings, real host names and query results. Nobody needs them to find a bug, and an issue is public.

Found a security problem? Do not open an issue. Use **Report a vulnerability** under [Security](https://github.com/AraneaDev/argos/security).

## Propose a feature

Describe the situation you are in, not only the solution. "I have to approve twenty updates that belong together" is more useful than "add an approve-all button", because there may be a better answer. Say what it costs too: an extra setting is something everyone has to understand.

## Add a database

1. Copy `examples/custom-adapters/adapter-template.ts` and implement the methods.
2. Add the type, the reading rules for its SQL and the catalog queries. [Database layer](../architecture/database-layer.md#add-a-database) lists the files.
3. Test that a limit and a cancel really stop the statement on the server.
4. Test that Argos reads strings, comments and quoted names the way the database does.
5. Write a page in `docs/databases` and add it to `docs/README.md`.

## Write documentation

The pages in `docs` are the website. `docs/README.md` is also its menu, so a page that is not listed there makes the build fail.

- Start with what the reader wants to do.
- Run every command and every query you write down.
- Use neutral names: `shop`, `reports`, `db.example.test`.
- Show a screen if it saves a paragraph, and say in the alt text what it shows.
- Keep sentences short and leave out what does not help.

View the result locally:

```bash
npm --prefix website ci
npm --prefix website run dev
```

## Releases

You do not change a version number yourself. release-please collects the merged changes in a release pull request. Merging that creates the tag, the release and the package. [Release process](release-process.md) describes it.
