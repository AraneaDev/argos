# System architecture

How Argos 7 is put together, for anyone who wants to change it or judge it. The other pages in this section go deeper into [the database layer](database-layer.md), [the protocol](mcp-protocol.md), [security](security-architecture.md) and [the reasons behind it](design-decisions.md).

## Overview

```text
MCP client ── argos serve ──┐
pane ──────── helper ───────┤
argos tui ──────────────────┤
                            │ private local socket
                            ▼
                      Argos service ──── managed home
                            │
              policy ─ approval ─ audit
                            │
                        execution
                            │
                     database adapter
                            │  directly, or through an SSH tunnel
                            ▼
                        database
```

One process does the work: the **service**. Everything else is a client of it. That way there is one place that knows the connections, decides about permissions and writes history, however many clients are open.

## The processes

| Process | Started by | Task |
| --- | --- | --- |
| Service | The first client that needs it | Owns the home, the connections and every decision |
| `argos serve` | The MCP client | Translates MCP to requests for the service |
| `argos tui`, `argos setup` | You | Shows activity, manages settings, decides on approvals |
| Pane helper | The pane, for each refresh | Fetches one answer from the service and stops |

The service stops when the last client has been gone for a minute. It starts again by itself. With encrypted storage it then waits for the passphrase.

### One service per home

On start, a service claims `service.lock` in the home. A second one that starts at the same time does not get the lock and stops. Clients connect to whoever listens. They speak a small private protocol, with one JSON message per line and a version number at the start, so a client and a service of different versions refuse each other instead of guessing.

On Linux and macOS the connection is a Unix socket in the home, readable by your account only. On Windows it is a named pipe with a random name, restricted to your account and protected with a key that is new at every start.

## The path of a query

```text
client      sql_query
service     freeze the request: connection, profile, SQL, values
policy      allow, approve or deny
you         approve once, if the profile asks for it
service     check again, write the audit event
database    run the statement with bound values
service     read rows up to the limit, mask columns, fit the size
service     record, write the outcome to the audit
client      result
```

A few properties follow from this order:

- The request is frozen at the start. What you approve is what runs.
- The checks run again after an approval and right before the statement. If the connection, the profile or a credential changed in the meantime, the request is refused.
- The audit event comes before the statement. No audit, no execution.
- Rows are masked before they go into a reply, the history or the cache.

Statements on one connection run one after the other, so one client cannot end up inside another client's transaction.

## Storage

The managed home has three SQLite files:

| File | Contents | If you lose it |
| --- | --- | --- |
| `argos.db` | Connections, profiles, vault, audit | You lose your settings |
| `activity.db` | Query history and stored results | You lose history |
| `cache.db` | Schema snapshots | Argos reads them again |

They belong together. Each has the same generation ID, and the service refuses a set that does not match. With encryption on, records are sealed with AES-256-GCM and their names are hashed. [Security architecture](security-architecture.md#storage) has the details.

## Changes and revisions

Every connection and profile has a revision number. A change raises it, and the service then drops everything that belongs to the old revision: the open connection and tunnel, cached results, pending approvals and running statements. So a setting takes effect at once, and nothing old can finish under new rules.

Clients follow along with a sequence number for the home. They ask whether it changed and get the list of connections again if it did.

## Pane and terminal

The pane in Claude Code and `argos tui` show the same tabs. Both use the same model and layout from `src/ui`: one function turns the state into lines, and each side draws those lines in its own way. The pane gets a copy of these files in the build.

Management is only in the terminal. There it can ask for a password without Claude Code or the conversation seeing it.

## What is not there

- No network port and no telemetry. The only address Argos contacts by itself is GitHub, for the [daily check for a newer version](../install.md#update). You can turn that off.
- No settings file. The old INI can be imported once.
- No background connection checks. Argos talks to a database when a client or you ask for it.
- No plugin system for databases. A new one is [an adapter in the source](database-layer.md#add-a-database).
