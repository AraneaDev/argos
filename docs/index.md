---
layout: home
title: Argos documentation
titleTemplate: false
hero:
  name: Argos
  text: "See the SQL behind an answer"
  tagline: "Follow a Claude Code query from the connection it used to the rows it returned. Check the filters and joins before relying on the result."
  actions:
    - theme: brand
      text: Install
      link: /install
    - theme: alt
      text: Check a query
      link: /claude-code/pane
---

<div class="kn-frame">
<img src="./images/claude-code/queries.png#gh-dark-mode-only" width="5122" height="1984" alt="The Queries tab shows the history on the left and the selected SQL and its ten rows on the right.">
<img src="./images/claude-code/queries-light.png#gh-light-mode-only" width="5122" height="1984" alt="Light theme with the selected SQL and its ten rows next to query history.">
</div>
<div class="kn-caption">Queries keeps the statement and its result together. Open the image to read the SQL.</div>

## Check a count that looks too high

1. [Connect a test database](./connections.md) with a read-only account. Open `/argos` and ask Claude to count orders for one customer.
2. Press **1** for Queries. Select the statement and check whether it counts orders or individual order lines.
3. Look at the join and the customer filter. A single order with three items can appear three times after a join.

## Test your explanation

![A read-only SELECT and the returned rows in the Argos editor](./images/claude-code/editor.png)

In the [Editor](./claude-code/pane.md), select just the order IDs and compare them with the count. Repeated IDs explain where the extra rows came from.

The journal retains the statement without its bound parameter values. You cannot rerun a parameterized Claude query directly from the history. Check [permissions and redaction](./permissions.md) before sharing a result.

[Browse all Argos guides](./README.md)
