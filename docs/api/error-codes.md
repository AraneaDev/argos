# Error messages

Every message you can get from Argos, what it means and what to do. Argos writes its own text and leaves out what the database driver said, because a driver message can contain data, names or parts of a password.

Argos 6 used numeric codes such as `-32001`. Argos 7 does not. A client checks `isError`, and the text tells you the rest.

## From a tool call

A failed call looks like this:

```json
{
  "content": [{ "type": "text", "text": "Request refused by policy or approval." }],
  "isError": true
}
```

### Nothing was executed

| Message | Cause | What to do |
| --- | --- | --- |
| `Request refused by policy or approval.` | The permission profile denies it, **SELECT only** is on, a limit was passed, you denied it or the request expired | Look in **Audit** and check the profile and the limits |
| `Request unavailable or refused. Do not retry writes automatically.` | No enabled connection with that name, an unknown tool or an argument that does not belong there | Check `sql_list_databases` and the arguments |
| `Database operation failed. Check the connection and unlock the vault if needed.` | Argos could not connect, or could not get the credential | Choose **Test** on the connection |
| `Security audit unavailable. Check storage and permissions.` | The decision could not be written to the audit | Check free disk space and the permissions of the home |
| `Storage locked. Open argos tui for local unlock or restore a complete backup.` | The home is encrypted and the service has just started | Run `argos tui` and unlock |

If connecting took too long, the last message starts with `Database operation interrupted or timed out` instead. The advice after it is the same.

### The outcome is unknown

| Message | Cause |
| --- | --- |
| `Execution interrupted or failed. Outcome unknown. Do not retry writes automatically.` | The statement was sent and did not finish cleanly: an error in the SQL, a timeout, a lost connection or a changed setting |
| `Service unavailable or request interrupted. Outcome unknown. Do not retry writes automatically.` | The connection between the client and the service was lost, or the client cancelled |
| `Security audit unavailable. Outcome unknown. Do not retry writes automatically.` | The statement ran, but its outcome could not be written to the audit |
| `Result too large. Outcome unknown. Do not retry writes automatically.` | The reply was larger than 1,000,000 bytes |

For a read you can correct the query and try again. For a write, look in the database first. A misspelled column name gives the first message too, and then nothing was changed.

### About the schema

| Message | What to do |
| --- | --- |
| `Schema too large. Request one table with sql_get_schema or open the schema explorer.` | Pass `table` |

## From the command line

These commands print one general message on stderr and end with exit code 1. They leave out the cause on purpose, because it could contain a path or a value you do not want in a log.

| Message starts with | Command | Check |
| --- | --- | --- |
| `Argos could not start.` | `argos serve` | Is storage unlocked? Is the home yours, with mode `700`? Is an older service still running? Was the file behind `--config` [imported](../commands.md#import-an-existing-ini)? |
| `Inspection unavailable.` | `argos connections`, `argos schema` | The same, and whether the connection name exists and is enabled |
| `Unknown or retired command.` | Any | The spelling. `query`, `history`, `result`, `pin` and `unpin` are gone |
| `argos:` and a short reason | `argos install-plugin` | The reason itself |

`argos doctor` always prints its report. The exit code is 1 if one of the checks is `failed`. A service with locked storage is running, so `service` is `passed` and `storage` is `locked`. Run `argos tui` to unlock it.

Two causes come up often:

- **An older service is still running** after an update. Close every client and terminal, wait a minute and try again.
- **The path of the home is too long.** The socket in it can have at most 103 characters, including `service.sock`. Choose a shorter path.

In `argos tui`, `Local service disconnected. Press Enter to exit.` means the service stopped. Start `argos tui` again.

## In management

| Message | What to do |
| --- | --- |
| `Stale revision. Refresh the snapshot.` | Another session changed something. Open the form again |
| `Review expired. Start it again.` | A review is valid for two minutes |
| `Password not accepted.` | Try again. There is no way around a lost password, see [recovery](../operations/backup-recovery.md#lost-keys-and-damaged-storage) |
| `Authentication busy. Try again.` | Another sign-in is being checked |
| `Service operation failed` | Anything else. Check the fields on the form |

## From the pane

| Message | What to do |
| --- | --- |
| `Argos is not installed for this pane` | Run `argos install-plugin --execute` and `/reload-plugins` |
| `the Argos service did not answer` | Run `argos tui` on the same home |
| `the Argos service sent data the pane does not understand` | Install the pane again, so both have the same version |

## From a connection test

**Test** reports a stage instead of a message. The stages run in this order:

| Stage | If it fails |
| --- | --- |
| `credentials` | The vault is locked, the variable is missing or the keychain refuses |
| `dns` | The host name does not resolve on the machine of the service |
| `ssh` | The bastion refuses the key, or its fingerprint does not match |
| `socket` | Nothing listens on that port, or a firewall blocks it |
| `tls` | The certificate is not trusted, or is for another name |
| `authentication` | The database refuses the username or password |
| `database` | The database does not exist, or the account may not use it |
| `privileges` | The role can write while you asked for a read-only one. Without that setting you get a `warning` |

The [troubleshooting guide](../guides/troubleshooting-guide.md) has the steps for each of these.

## For client developers

- Check `isError` before you parse the text as JSON.
- Do not repeat a write because of an error. Show the message to the person.
- Do not match on the full text. It can change between versions. `isError` does not.
