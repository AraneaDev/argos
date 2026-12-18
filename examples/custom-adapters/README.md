# Database adapter template

`adapter-template.ts` is a starting point for adding a database to Argos. It implements every member a `DatabaseAdapter` needs, with a comment on each.

```bash
cp examples/custom-adapters/adapter-template.ts src/database/adapters/my-database.ts
```

An adapter is part of the source, so you build Argos with it. [Database layer](../../docs/architecture/database-layer.md#add-a-database) lists the other files to change: the types, the factory, how the SQL is read and the catalog queries.

`npm run type-check:examples` checks the template.
