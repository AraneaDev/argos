# Permissions and privacy

One OS user owns each local service. **Every MCP client using a managed home shares its enabled connections and policies.** Names of projects, clients and sessions help identify activity. They grant no separate permissions. Only interactive management can change settings, unlock or approve.

A process with unrestricted shell access as the same user may invoke helpers, modify files, inspect the terminal or use your other credentials. Use separate OS identities or isolated environments for untrusted agents. Keep private prompts out of screen recordings, terminal logs and shared sessions.

## Management security

Select the mode at setup. Later use **Manage connections** → **Security and vault** → **Change mode or idle time**. Changing an existing password-protected mode requires current authentication and ends management sessions.

![First setup page with Standard, Protected and Strict and the idle time](./images/terminal/security-mode.png)

| Mode | Sign-in and confirmation |
| --- | --- |
| Standard (preselected) | Local confirmation without a management password or idle lock. Another process under the same account could confirm. |
| Protected | Sign in with the management password. Confirm sensitive actions during the unlocked session. |
| Strict | Sign in and authenticate again for each sensitive action, including approvals. |

Protected and Strict start with a five-minute idle lock. Set **Idle minutes** from 1 to 1,440. Press `x` in management to lock all management sessions. Vault locking is separate. Management lock ends private access while ordinary MCP work can continue under policy if required keys remain available. Disable a connection to revoke access. [Recovery](./operations/backup-recovery.md) explains the separate passwords.

![Security and vault page with entries to change the mode, create the vault, lock all sessions and sign out](./images/terminal/vault.png)

## Database access

New connections are disabled and use **Read-only** with **select only** enabled. Under **Permission profiles**, duplicate a template, choose **Allow**, **Deny** or **Require approval** for each operation, save and assign it in **Edit**. Review all affected connections before changing a shared profile.

![Permission profiles page with the Read-only, Developer and Unrestricted templates](./images/terminal/profiles.png)

| Template | Allowed | Requires approval | Denied |
| --- | --- | --- | --- |
| Read-only | Reads and discovery | — | All writes |
| Developer | Reads, discovery, insert and update | Delete, create and alter | Drop and truncate |
| Unrestricted | All supported operations | — | Unknown or unsupported operations |

For example, duplicate **Developer** as **Team**. Select **read** and press Enter to change how the profile handles reads. Check the other operations before saving.

![Team permission profile with reads allowed, deletes requiring approval and drops denied](./images/terminal/permissions.png)

The most restrictive applicable control wins. Enabling writes also requires changing **select only** and using a database identity with suitable grants. Keep it on for read-only access. **require readonly role** adds a connection check for a read-only role. Review the privilege stage of **Test**. Role checks and SQL classification can miss indirect effects. Enforce least privilege in the database. Adapter, TLS and complexity controls still apply.

### Object restrictions

Use comma-separated schema, table and column patterns. For example, allow tables `public.orders` and exclude columns `public.orders.*token*`. `*` matches any sequence and `?` one character. Use exact database spelling. An empty allowlist permits all names at that level. Exclusion wins.

Any restriction limits access to filtered discovery and simple reads from verified base tables. Use explicit columns and qualify names where needed. A wildcard can include excluded fields. Writes, views, nested queries, routines, dynamic SQL, performance analysis and unresolved dependencies can be refused. Restricted reads need fresh catalog checks. Database grants, collations, synonyms, functions and concurrent schema changes can produce effects beyond what a SQL parser can establish.

## Review a request

When a statement needs your approval, **Approval required** appears over the current tab of `argos`. In Claude Code it appears over the pane. With the pane closed, a popup comes up above the prompt instead, about a second after Claude’s call starts to wait. [Approve from Claude Code](./claude-code/pane.md#approve-with-the-pane-closed) shows its keys. For that popup, the name of the MCP server in Claude Code has to contain `argos`, as it does after a normal install. The popup says what kind of statement waits, on which connection, who asked, and how long you have. SQL and parameters stay in the private review. If you’re typing in a field, finish or cancel the edit first.

![Approval popup for a DELETE on shop with who asked, the time left and the keys Later, Review, Deny and Queue](./images/terminal/approval.png)

- Press `v` to review the request.
- Press `n` to deny it. Confirm the denial in the private terminal.
- Press Esc for **Later**. The request stays pending without repeating the popup in this session. The deadline still applies.

To return to a deferred request, press `a` in the main view, select the pending request and press `v`. Inside management use `a` and choose the request. Claude Code opens the review in a private local terminal. Keep a standalone `argos tui` available if the host cannot hand off while a tool is waiting.

![Review of a delete: the SQL first, then the parameter, then the client, policy, connection and request](./images/terminal/approval-review.png)

1. Read the SQL behind the `|` bar. A `:` marks the rest of a line that was too long for the window. Unusual characters appear as JSON escapes, so nothing can hide in the text.
2. Read every parameter, then the client, session, policy and connection. Press `j` for the next page of a long request. You can only approve on the last page.
3. Press `y` for **Approve once**. That is the decision itself, without a second question. `y` only counts after a second without any key, so a sentence you were typing or a key you hold down cannot approve.
4. Press `n` to leave the review without a decision. The request stays pending. To refuse it, choose **Deny request** and confirm.
5. Check execution separately in **Security audit**.

Your [security mode](#management-security) decides when Argos asks for a password. Standard never does. Protected asks at sign-in, so only before the review if you are not signed in yet. Strict asks before the review and again after `y`.

A request whose input touches a masked column never reaches the queue: Argos refuses it, because its input cannot be shown for review. Restart the review after you resize the window. Approval covers exactly one submitted request. A denial anywhere rejects the batch before dispatch. If any statement needs approval, review the entire batch. No transaction waits for the decision.

The first valid decision wins. The default deadline is 120 seconds (service environment `ARGOS_APPROVAL_TIMEOUT_MS` in milliseconds). Expiry, caller disconnect, cancellation, service restart or relevant policy, target or credential changes invalidate pending work. Cached reads still require permission. If execution was already underway, check the database before retrying. No automatic replay occurs.

![Pending request with Review request, Deny request and Back](./images/terminal/approval-request.png)

## Redaction

In `argos setup`, press `p` to open **Redaction profiles**. The built-in profiles are **None**, **Secrets** (default), **Personal data** and **Strict**.

![Redaction section of setup](./images/terminal/manage-redaction.png)

![Redaction profiles page listing the four built-in profiles](./images/terminal/redaction-profiles.png)

1. Choose **Create profile from template** → **Secrets** and name the copy `Support`.
2. Choose **Add rule** and enter `*phone*`. Select **Last characters** and enter `4` to keep the last four characters visible. To change the rule later, select it in the profile.
3. Choose **Preview sample** and try `customer_phone` with synthetic data. Check the result before choosing **Save profile**.
4. Open each connection that needs the rule and choose **Edit** → **Redaction profile** → **Support**. Save the connection.

![Redaction actions for the *phone* column pattern with Last characters selected](./images/terminal/redaction.png)

Rules match column labels case-insensitively. The first match wins. **Strict** checks its exact column allowlist first. It starts empty, so add allowed names before using it. Pseudonyms change when the service restarts. Imported legacy rules can still apply.

Both agents and humans receive the same projected results by default. Label rules cannot reliably identify transformed values, aliases, derived data or information inferred from counts and filters. A preview only checks the profile. Restrict access to sensitive data in the database itself. Avoid secrets in SQL, parameters and identifiers. SQL may be omitted when sanitization is ambiguous.

Nothing in Argos reveals the original values of a redacted result: not the pane, the terminal, history, copy or export. Argos never reruns a query to recover them.

## Recording and retention

Open **Manage connections** → **Recording**. Choose **Global default** or one connection. **Use default** removes an override. Check the effective level before running a query.

![Activity section of setup with Recording, Activity and Security audit](./images/terminal/manage-activity.png)

![Recording page with the global default and the level of each connection](./images/terminal/recording.png)

| Level | Available to inspection |
| --- | --- |
| Off | No query history. |
| Metadata only | Target, client, session, timing, outcome and counts. |
| SQL only (default) | Metadata plus sanitized SQL. No stored result rows. The Claude Code pane shows the rows of Claude's newest query from memory. |
| Full | Metadata, sanitized SQL and bounded redacted results. Eligible reads can use the in-memory result cache. |
| Ephemeral | Nothing is kept: no history, results or query cache. |

Recording limits apply to Argos-managed copies. They do not prevent delivery to the requesting client, private approval review, separate schema snapshots or minimal security events. External clients, transcripts and database servers control their own logging. Bound values are omitted from history. Even Full can omit stored results when they might echo input. For example, double-quoted SQLite or SQL Server expressions can cause the entire stored result to be omitted. Changing effective levels discards affected history, results and caches and can interrupt pending work. Edits to connections, credentials and profiles may also purge these records.

Use **Activity** → **Retention** → **Global defaults** or a connection, then **Save limits**. History defaults to 30 days, results to 7 days and audit events to 90 days. Each saved result is limited to 1,000 rows or 5 MiB, whichever comes first. The [response budget](./api/mcp-tools-reference.md#responses-and-limits) can truncate sooner.

![Activity page in management with its filters, totals and three recorded queries](./images/terminal/activity.png)

The default 500 MiB activity budget counts encoded records. Connection budgets fit within it. SQLite overhead, free space, audit events, schema cache and live memory are separate. Cleanup runs on use, startup and periodically while running. Expired data and oldest results go first. If metadata alone exceeds the budget, further recording can stop. Check Activity for warnings. Missing history does not prove a query failed.

**Security audit** retains decisions and outcomes even with recording Off, without SQL, parameters or results. If a required event cannot be written, sensitive actions can be refused. An audit failure after dispatch leaves the outcome uncertain.

![Security audit page with its filters and recent events](./images/terminal/audit.png)
