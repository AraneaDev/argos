---
layout: home
title: Argos documentation
titleTemplate: false
hero:
  name: Argos
  text: "Manage database access for your agents"
  tagline: "Connect a database, review requests and inspect query activity in your terminal or from Claude Code."
  actions:
    - theme: brand
      text: Install
      link: /install
    - theme: alt
      text: Try a query
      link: /guides/quick-start
---

## Start with a read-only connection

1. [Install the managed build](./install.md) and choose storage protection before starting an MCP server. For an existing installation, [review your INI import](./commands.md#import-an-existing-ini).
2. [Connect a test database](./connections.md) and check who shares the managed home before enabling access.
3. Run a read in the [terminal or Claude Code](./claude-code/pane.md). Check the connection, elapsed time and number of rows in **Queries**.

## Check a count

A count of matching orders can be 20 even when the query returned just one row. The default **SQL only** history shows the statement and that one row count, without the values. To inspect projected values later, review [recording and redaction](./permissions.md#recording-and-retention) before running the query.

[Browse all Argos guides](./README.md)
