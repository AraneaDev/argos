# Argos documentation

## Get started

- [Install and start Argos](install.md): the one-line installer, its options, and the steps by hand
- [Install Argos step by step](tutorials/01-installation.md): from an empty machine to a working connection in Claude Code
- [Try a disposable SQLite database](guides/quick-start.md): a three-row database to connect, query and throw away
- [CLI, INI migration and rollback](commands.md): every `argos` command, importing an INI file, and going back to Argos 6

## Manage access and activity

- [Manage connections and credentials](connections.md): add, test, enable and change connections and the secrets they use
- [Permissions, approvals and recording](permissions.md): management security, permission profiles, reviewing a request, redaction and what is recorded
- [Use Claude Code and the terminal](claude-code/pane.md): the tabs of the pane, its keys, and what to do when something fails
- [Backup and recovery](operations/backup-recovery.md): export settings, make an encrypted backup, and recover from a lost key
- [Troubleshoot managed Argos](guides/troubleshooting-guide.md): find the cause when an installation, a connection or a query fails
- [MCP tools reference](api/mcp-tools-reference.md): the tools Claude can call, with their parameters, limits and errors

## Tutorials

- [Connect your first database](tutorials/02-first-database.md): start PostgreSQL with sample data and connect it with a stored password
- [Work with Claude Code](tutorials/03-claude-integration.md): ask good questions, give standing instructions, and let Claude propose a change
- [Basic queries](tutorials/04-basic-queries.md): select, join, count and compare, and which statements are refused
- [Several databases](tutorials/advanced-01-multi-database.md): names, groups and rules for more than one environment
- [A database behind SSH](tutorials/advanced-02-ssh-tunnels.md): build a bastion to practise with, and connect through it
- [Harden a production database](tutorials/advanced-03-security.md): limit the account, hide columns, and try to break your own setup
- [Make slow queries faster](tutorials/advanced-04-performance.md): find a slow query, ask for advice, and fix it with an index

## Databases

- [PostgreSQL](databases/postgresql.md): a reader account, TLS, Azure, and what you can query
- [MySQL and MariaDB](databases/mysql.md): a reader account, TLS, time limits, and what you can query
- [SQL Server and Azure SQL](databases/sql-server.md): a reader account, signing in with Azure, TLS, and what you can query
- [SQLite](databases/sqlite.md): read-only files, working on a copy, and paths on Windows and WSL
- [Connect through SSH](databases/ssh-tunneling.md): check the fingerprint, choose a key, and create an SSH profile

## Guides

- [Configuration guide](guides/configuration-guide.md): every setting, and where to change it
- [Platforms, clients and updates](guides/installation-guide.md): what differs on macOS, Windows and WSL, other clients, updating and uninstalling
- [Security guide](guides/security-guide.md): what Argos protects, what it does not, and how to set it up for your risk
- [Mask sensitive columns](features/field-redaction.md): choose a redaction profile or make your own, and test it on sample data
- [SSH tunnels in detail](features/enhanced-ssh-tunneling.md): when a tunnel opens and closes, which port it uses, and what it refuses

## Operations

- [Deployment guide](operations/deployment-guide.md): a home per context, a remote machine, a dev container or a team
- [Monitoring](operations/monitoring.md): see what Claude ran, what Argos decided, and whether a connection works
- [Performance tuning](operations/performance-tuning.md): get answers faster and keep heavy queries away from a busy database
- [Security hardening](operations/security-hardening.md): the steps to take, in order, before you connect a database that matters

## Reference

- [Error messages](api/error-codes.md): every message you can get, what it means and what to do
- [JSON schemas](api/json-schemas.md): the exact input and output of the MCP tools
- [TypeScript API reference](api/typescript-api.md): the classes and types inside Argos, for people who change it

## Architecture

- [System architecture](architecture/system-architecture.md): the processes, the storage, and the path of a query
- [Database layer](architecture/database-layer.md): connections, tunnels, adapters, limits and the schema
- [MCP protocol](architecture/mcp-protocol.md): how `argos serve` talks to a client and to the service
- [Security architecture](architecture/security-architecture.md): how the protections work, and what they rest on
- [Design decisions](architecture/design-decisions.md): why Argos works the way it does, and what each choice costs

## Development

- [Contributing to Argos](development/contributing.md): from an idea to a merged change
- [Development setup](development/development-setup.md): run Argos from source, and the scripts you will use
- [Code standards](development/code-standards.md): what code in Argos looks like, and why
- [Testing guide](development/testing-guide.md): run the tests, and add one that says something
- [Test coverage](development/test-coverage-report.md): what the tests cover, and what the numbers leave out
- [Release process](development/release-process.md): how a merged change becomes a version you can install
