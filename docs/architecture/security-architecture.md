# Security architecture

How the protections in Argos work and what they rest on. The [security guide](../guides/security-guide.md) is about using them.

## Boundaries

```text
untrusted      agent and its SQL
                      │
                      ▼
your account     argos serve
                      │
                      ▼
                   service  ◀────  you, in a terminal
                      │  ▲
                      ▼  │  rows, untrusted as well
elsewhere          database
```

Argos treats the agent as untrusted, and everything the agent writes: SQL, values, labels. It treats the database's answers as data that may be sensitive. It trusts your operating system account, and therefore every program that runs under it.

| Threat | Answer |
| --- | --- |
| The agent runs something destructive | Permission profile, approval, grants of the role |
| The agent hides a second statement | One statement per query, read the way the database reads it |
| The agent changes its own permissions | Settings are not reachable over MCP |
| Text in a table tells the agent to do something | The agent still has only its own permissions |
| Sensitive columns end up in a conversation | Masking before the result leaves the service |
| A secret leaks through an error message | Fixed texts, no driver messages |
| Someone copies the disk | Encrypted storage and vault |
| Another account on the machine | Private home, socket and pipe |
| A program under your own account | **Not covered.** Protected and Strict make it harder |

## Deciding about a statement

### Reading the SQL

Argos splits a statement into tokens by the rules of that database: how strings, comments and quoted names work. The difference matters. `#` starts a comment in MySQL and is an operator in PostgreSQL. If Argos and the database disagree about where a comment ends, a statement can hide in it.

What Argos cannot classify with certainty is refused. That sometimes hits a harmless query. The alternative is guessing.

### The order of the checks

1. The connection is enabled, and its revision is current.
2. One statement, no forbidden constructs, within the limits.
3. **SELECT only**, if it is on.
4. The operation, looked up in the permission profile.
5. Tables and columns, if the profile limits them.

Each step can only make the answer stricter: allow, approve, deny. In a batch, the strictest answer counts for the whole batch.

### Limits on tables and columns

For a profile with such limits, every name in the statement must lead to a real table and column. Argos reads the catalog for that, and accepts only forms it can follow completely: named columns, joins on columns and simple conditions. It refuses a view, a function or a subquery, because that can reach data the statement does not name.

The catalog is read again after the statement. If a table was replaced in the meantime, you do not get the result.

## Approvals

A request that needs approval goes into a queue in memory, with at most 64 entries. It holds the frozen request, and a decision counts only for that one.

- The review shows the exact input, with unusual characters escaped, so a look-alike letter or a hidden line stands out. You have to go through all pages before you can approve.
- A request that touches a masked column is refused instead of queued. Showing it could reveal the value, and hiding it would mean you approve something you cannot see.
- A decision needs a terminal and, depending on the mode, a password.
- After two minutes the request expires. It also ends if the client leaves, the service restarts or the settings change.

## Passwords

There are up to three, for three purposes:

| Password | Protects | Checked how |
| --- | --- | --- |
| Storage passphrase | The files in the home | Gives the key. Argos stores only its salt |
| Management password | Changing settings and approving | Compared with a stored scrypt result |
| Vault password | Stored credentials | Gives the key |

All three go through scrypt, with N = 131072, r = 8 and p = 1, and a random salt. The purpose is part of the calculation, so the same password gives a different key for each. A management password check takes the same time whether it is nearly right or completely wrong.

None of them can be recovered.

## Storage

With encryption on:

- Each record is sealed with AES-256-GCM and a fresh random number. The identity of the record is part of it, so a record cannot be moved to another place.
- The names of records are replaced by an HMAC.
- Each file and each kind of data has its own key, derived from the main one.

What stays visible: the size of the files, the number of records, their length and when a file changed. Encryption does not notice that someone put back an old copy of all files.

Without encryption the files are protected only by the permissions of the home.

## Credentials

A connection stores a reference to a credential. The service looks it up when it opens the connection and keeps it in memory until that connection closes. It is not in the settings a client can see, not in an export and not in the history.

Vault entries are encrypted with the vault key, also if storage itself is not encrypted. Entries in the operating system's store fall under the rules of that store.

## Local access

- The home must be a directory of your own with no access for others. The service refuses to start otherwise.
- The socket has mode `0600`. Before connecting, a client checks that the socket belongs to the same account.
- On Windows, the pipe is closed to everyone until its access list is set. Both sides then prove that they know a key that is new at each start, over TLS 1.2 with a pre-shared key.

## What leaves the service

Results pass through the redaction profile before anything else sees them. The history, the cache, the pane and the reply all get the same masked rows. No function returns the original.

The security audit has a fixed set of fields: time, IDs, action, decision and revision numbers. There is no room in it for SQL or values, so it can be kept longer than history without keeping data.

## Limits of this design

- Classifying SQL says what a statement is, not what a function or trigger does.
- Redaction looks at column names, not at values.
- Argos does not see what other programs do with the same database account.
- Whoever controls your account controls Argos.

So give the database account as little as possible. That is the only check on this page that holds if all others fail.

## Report a problem

Found a way around one of these checks? Please report it privately, through **Report a vulnerability** under [Security](https://github.com/AraneaDev/argos/security) in the repository.
