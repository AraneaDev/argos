# Design decisions

Why Argos 7 works the way it does, and what each choice costs. Useful before you propose to change one.

## One local service

**Choice:** one process owns the settings and connections of a home. MCP clients, the pane and the terminal are its clients.

**Why:** in Argos 6, every client started its own server with its own copy of the settings. A change in one did not reach the others, limits counted per process, and there was no single place to decide or to keep history.

**Costs:** a process that has to be started, stopped and unlocked. After an update the old one can still be running, which is why both sides compare versions.

**Considered:** a system service that always runs. That needs installation rights and a solution for unlocking at boot, and leaves a process with database access running when nobody uses it.

## Settings in a store, not in a file

**Choice:** settings live in a SQLite store and change through a form with a review.

**Why:** an INI file held passwords in plain text, and a typing error could silently turn off a protection. With a store, Argos can check a change, show what it affects and apply it in one step.

**Costs:** you cannot edit or version the settings as text. **Export** covers part of that.

## Management only in the terminal

**Choice:** the pane shows and does not change anything. Passwords, settings and approvals go through a terminal.

**Why:** the pane lives inside Claude Code, next to the agent. A separate terminal is a place the agent does not type in. Having management in one place also keeps it from being built twice.

**Costs:** a second window.

## No SQL editor

**Choice:** pane and terminal show what the agent ran. You cannot type, rerun or edit a query there.

**Why:** good database clients exist. Argos answers another question: what is the agent doing with my data? An editor would add a second path to the database that needs the same protections.

**Costs:** to check something yourself, you open your own client.

## Refuse what is unclear

**Choice:** a statement Argos cannot classify is refused.

**Why:** the opposite, allowing what is not known to be dangerous, turns every gap in the parser into a hole.

**Costs:** some harmless statements are refused. `EXPLAIN`, `SHOW` and a few functions are examples. The way around is to write the query differently, or to use another client.

## No automatic retry

**Choice:** a statement is sent once. If the answer gets lost, Argos says the outcome is unknown.

**Why:** Argos cannot tell whether a write that got no answer was executed. Repeating it could do it twice.

**Costs:** after a short network failure, you or Claude have to ask again, and for a write look first.

## Approvals are for one request

**Choice:** you approve exactly one request. There is no "always allow this".

**Why:** a general permission belongs in a permission profile, where you can see and withdraw it. A button that adds exceptions ends up with a list nobody knows.

**Costs:** repeated work asks repeatedly. If that gets annoying, the profile is wrong for that connection.

## Audit before execution

**Choice:** Argos writes the decision first. If writing fails, nothing runs.

**Why:** an audit that can miss things is not much use at the moment you need it.

**Costs:** a full disk stops Argos.

## Redaction without a way back

**Choice:** a masked value stays masked, for you as well.

**Why:** a button to reveal it would have to keep the original or run the query again. Both make a second place where the value can leak.

**Costs:** if you need the value, you look it up in another client.

## Fixed error texts

**Choice:** messages from database drivers do not reach the client.

**Why:** they can contain values, host names and parts of a connection string.

**Costs:** finding an error in a query is harder. Claude hears that it failed, not that a column does not exist. The schema helps, and the stages of a connection test tell you where a connection stops.

## One connection per database

**Choice:** statements on a connection run one after the other.

**Why:** it makes transactions safe without extra administration, and puts a natural limit on the load.

**Costs:** a long query holds up the next one on that connection.

## stdio instead of HTTP

**Choice:** MCP over stdin and stdout, and a private socket between the parts.

**Why:** no open port, no token to manage, and the operating system decides who may connect.

**Costs:** no shared server for a team. Everyone runs their own.

## SQLite from Node itself

**Choice:** the store uses the SQLite that comes with Node.js. Connections to SQLite databases use the separate `sqlite3` package.

**Why:** the store needs little and benefits from having no extra dependency. Databases of users need cancelling and reading row by row.

**Costs:** Argos needs a recent Node.js, 24.15 or newer.

## A clean break with Argos 6

**Choice:** the old tools for changing settings over MCP are gone, and the INI is imported once instead of supported next to the store.

**Why:** two sources of settings means never knowing which one counts. A tool with which an agent changes its own access does not fit a tool that limits that access.

**Costs:** you have to migrate. [The steps](../commands.md#import-an-existing-ini) include a way back.
