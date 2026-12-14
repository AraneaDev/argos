# Connection examples

## Configuration examples

### Production PostgreSQL with SSH
```ini
[database.production]
type=postgresql
host=internal-db.company.local
port=5432
database=production_app
username=readonly_user
password=secure_random_password
ssl=true
select_only=true
timeout=15000

# SSH Tunnel Configuration
ssh_host=bastion.company.com
ssh_port=22
ssh_username=tunnel_user
ssh_private_key=/secure/path/ssh_key
# Required: without a pinned fingerprint the tunnel refuses to connect, rather
# than trusting whatever host key it is offered. Get it from the bastion with
#   ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
ssh_host_fingerprint=SHA256:47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU

[security]
max_joins=5
max_subqueries=3
max_complexity_score=50
```

### Azure SQL without a password

The Azure CLI's own sign-in is the credential, so no secret is written to
`config.ini` at all.

```ini
[database.azure_sql]
type=mssql
host=your-server.database.windows.net
port=1433
database=your_database_name
authentication=azure-cli
select_only=true

# Only when the server's tenant is not the CLI's active context, which is the
# usual case for an account with access to several tenants. Must be the GUID.
# azure_tenant_id=00000000-0000-0000-0000-000000000000
```

Needs `az login` beforehand, and the signed-in identity mapped as a database
user. Map a dedicated reader identity, or a group, with `db_datareader` only:

```sql
CREATE USER [argos-readers] FROM EXTERNAL PROVIDER;
ALTER ROLE db_datareader ADD MEMBER [argos-readers];
```

Do not let Argos sign in as the server's Entra admin: the admin is a member of
`db_owner` in every user database and enters each one as `dbo`, so the only thing
between the agent and a `DELETE` is Argos's filter. Argos checks this on connect
and warns (see the [database role check](./guides/security-guide.md#database-role-check)).
Encryption and certificate verification are forced on for this mode, because an
access token is a bearer credential and an unverified connection hands it to
whoever answers.

#### A separate Azure identity for the agent

The Azure CLI keeps its sign-in in a profile directory, `~/.azure` unless
`AZURE_CONFIG_DIR` says otherwise. Sign the reader identity in to a profile of
its own, and start Argos with that variable, so the agent never uses your own,
possibly admin, login:

```bash
export AZURE_CONFIG_DIR="$HOME/.azure-claude-ro"
az login            # as the reader identity
claude mcp add argos --scope user -e AZURE_CONFIG_DIR="$HOME/.azure-claude-ro" -- \
  node "$(pwd)/dist/cli.js" serve --config "$HOME/.config/argos/config.ini"
```

Your own shell keeps `~/.azure` and your own login. To give one database its own
profile instead of the whole server, set `azure_config_dir` on it:

```ini
[database.azure_sql]
type=mssql
host=your-server.database.windows.net
database=your_database_name
authentication=azure-cli
azure_config_dir=~/.azure-claude-ro
```

Then check who Argos is from inside a session, with `sql_query`:

```sql
SELECT USER_NAME() AS db_user, IS_ROLEMEMBER('db_owner') AS is_owner,
       IS_ROLEMEMBER('db_datawriter') AS is_writer;
```

`db_user` should be the reader, and both flags `0`. `sql_test_connection` runs
the same check and says so.

See the [SQL Server guide](./databases/sql-server.md#azure-cli-authentication)
for the details, including unattended use.

### Azure Database for PostgreSQL without a password

The same Azure CLI sign-in works for Azure Database for PostgreSQL. The Entra
access token is the password, fetched fresh for every new connection because it
is valid for 5 to 60 minutes.

```ini
[database.azure_pg]
type=postgresql
host=your-server.postgres.database.azure.com
port=5432
database=your_database_name
username=argos-readers
authentication=azure-cli
select_only=true
# azure_tenant_id=00000000-0000-0000-0000-000000000000
```

`username` is the Entra user or group as mapped in the database with
`pgaadauth_create_principal`. TLS with certificate verification is forced, for
the same reason as for Azure SQL. See the
[PostgreSQL guide](./databases/postgresql.md#azure-database-for-postgresql-with-azure-cli-authentication).

### Multi-Database Analytics Setup
```ini
[database.transactions]
type=postgresql
host=transactions-db.company.com
database=transactions
select_only=true

[database.users]
type=mysql
host=users-db.company.com
database=users
select_only=true

[database.analytics]
type=sqlite
file=./data/analytics.sqlite
select_only=false

[database.local_cache]
type=sqlite
file=./data/cache.sqlite
select_only=false
mcp_configurable=true

[extension]
max_rows=1000
query_timeout=30000
```
