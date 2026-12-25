---
layout: home
title: Argos documentation
titleTemplate: false
hero:
  name: Argos
  text: "See the SQL behind an answer"
  tagline: "Follow a Claude Code query from the connection it used to the rows it returned. Keep connections read-only, and approve the statements that change data yourself."
  actions:
    - theme: brand
      text: Install
      link: /install
    - theme: alt
      text: Try a query
      link: /guides/quick-start
---

<div class="kn-frame">
<img src="./images/claude-code/hero.gif" width="1440" height="684" alt="Claude Code with the Argos pane: Claude queries a shop database and the pane shows the statement, rows and schema. Then, with the pane closed, a delete brings up a popup above the prompt, which opens the pane for the review and the approval.">
</div>
<div class="kn-caption">
<span>/argos opens the pane beside the session. It follows Claude's newest query.</span>
<a href="./claude-code/pane">What each tab shows</a>
</div>

## Check a count that looks too high

1. [Connect a test database](./connections.md) with a read-only account. Open `/argos` and ask Claude to count the orders of one customer.
2. Press **1** for Queries. Read the statement and check whether it counts orders or individual order lines.
3. Press **2** for Schema and follow the relation between the tables. A single order with three items appears three times after a join.
4. Ask Claude to count distinct order IDs and compare the two results in Queries.

<div class="kn-tiles">
<div class="kn-tile">
<h3 class="kn-tile-title"><span aria-hidden="true" class="glyph">≡</span>Queries</h3>
<img loading="lazy" src="./images/claude-code/queries.png" alt="Queries tab with three recorded queries, the newest statement and its four result rows">
<p>Every statement Claude ran, with its connection, row count and duration. The newest one shows its rows.</p>
<a class="kn-more" href="./claude-code/pane#queries">Read a query →</a>
</div>
<div class="kn-tile">
<h3 class="kn-tile-title"><span aria-hidden="true" class="glyph">■</span>Schema</h3>
<img loading="lazy" src="./images/claude-code/schema.png" alt="Schema tab listing three tables and a view, with the columns and relations of customers">
<p>Tables, columns, keys and relations, so you can check a join against the structure it relies on.</p>
<a class="kn-more" href="./claude-code/pane#schema">Walk the tables →</a>
</div>
<div class="kn-tile">
<h3 class="kn-tile-title"><span aria-hidden="true" class="glyph">!</span>Approvals</h3>
<img loading="lazy" src="./images/claude-code/approvals.png" alt="Approvals tab with one pending request, who asked for it and its ID">
<p>A statement that needs your decision waits in a queue. Read the exact SQL and parameters, then approve it once or refuse it.</p>
<a class="kn-more" href="./permissions#review-a-request">Review a request →</a>
</div>
<div class="kn-tile">
<h3 class="kn-tile-title"><span aria-hidden="true" class="glyph">›_</span>In a terminal</h3>
<img loading="lazy" src="./images/terminal/permissions.png" alt="Management screen for a permission profile with a decision for each operation">
<p>The same tabs without Claude Code, plus the private screens for connections, credentials, permissions and redaction.</p>
<a class="kn-more" href="./connections">Manage connections →</a>
</div>
</div>

## Install

On Linux, macOS or WSL, run one line:

```sh
curl -fsSL https://github.com/AraneaDev/argos/releases/latest/download/install.sh | sh
```

It installs Argos, opens setup so you can create encrypted storage, and connects Claude Code. The same line updates Argos later. You can also [read the script first](./install.md#read-the-script-first) or [install by hand](./install.md#install-by-hand), which is the way to go on native Windows.

Argos needs Node.js 24.15 or newer and npm 10 or newer. It connects to PostgreSQL, MySQL, SQL Server and SQLite, directly or through SSH. Read [storage protection](./install.md#decide-on-storage-first) before running setup. Coming from Argos 6? [Import your INI file](./commands.md#import-an-existing-ini).

## What stays on your machine

Connections, history and snapshots live in `~/.argos7`, private to your user. By default Argos keeps each statement without its literal values and stores no result rows. Claude still receives the rows it asked for, so [redact sensitive columns](./permissions.md) before sharing a connection.

## Where to go next

- [Install Argos](./install.md): choose storage protection, set up access and connect a client.
- [Try a query](./guides/quick-start.md): follow one query on a disposable SQLite database.
- [The pane and the terminal](./claude-code/pane.md): keys, tabs and what each one shows.
- [Permissions](./permissions.md): profiles, approvals, redaction, recording and retention.
- [MCP tools reference](./api/mcp-tools-reference.md): what each tool takes and returns.
- [All pages](./README.md)
