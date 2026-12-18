# Deployment guide

Argos runs where the person using it works. It is a local service for one operating system account, started on demand, with no network port. This page covers the situations where that needs some planning: a shared workstation, a remote development machine, a container and a team.

## What runs where

```text
Claude Code ── argos serve ─┐
                            ├── socket ── service ── database
argos tui ──────────────────┘                │
                                         ~/.argos7
```

- Each MCP client starts its own `argos serve`. It holds no settings and only passes requests on.
- The first one starts the service. The service stops a minute after the last one leaves.
- Only the service opens the managed home, and only one service can own a home.

So there is nothing to install as a daemon, and no port to open in a firewall. The machine only needs outgoing access to the database or the bastion.

## Choose an arrangement

| Situation | Arrangement |
| --- | --- |
| One person, one machine | The default home |
| One person, separate customers | One managed home per customer |
| Several people on one machine | One operating system account per person, each with its own home |
| Remote development over SSH | Install Argos on the remote machine, next to the client |
| Dev container | Install in the image, keep the home on a volume |
| A team | Everyone their own installation, with an export as shared starting point |

Argos has no server mode for several users. Two people never share a home, because everyone with access to a home has all of its connections.

## A home per context

```sh
argos setup --encrypt --managed-home "$HOME/.argos-customer"
claude mcp add argos-customer --scope project -- "$(command -v argos)" serve --managed-home "$HOME/.argos-customer"
```

The connections of this home are only available to projects that register it. Open its terminal with the same option:

```sh
argos tui --managed-home "$HOME/.argos-customer"
```

The pane follows one home, the one it was installed for.

## A remote development machine

Install Argos on the remote machine and use `argos tui` in an SSH session for management and approvals. Two things to plan for:

- **Unlocking.** With encrypted storage or a vault, someone has to unlock after each service start. Keep a terminal open on `argos tui`, which also keeps the service running.
- **Credentials.** There is usually no keychain. Use the vault, or `environment` credentials set in the shell that starts the client.

An SSH agent credential uses the `SSH_AUTH_SOCK` of the process that started the service. With agent forwarding that socket disappears when you log out.

## A dev container

```dockerfile
FROM node:24-bookworm
COPY argos-mcp-*.tgz /tmp/
RUN npm install --global --allow-scripts=sqlite3 /tmp/argos-mcp-*.tgz && rm /tmp/argos-mcp-*.tgz
USER node
RUN mkdir -m 700 /home/node/.argos7
```

npm 12 blocks install scripts by default. `--allow-scripts=sqlite3` lets `sqlite3` get the native module that Argos needs.

Mount a volume on `/home/node/.argos7` to keep settings between builds. The directory must belong to the user that runs Argos and have mode `700`, or the service refuses to start.

Do not put a managed home with credentials in an image. Anyone who can pull the image has it.

Approvals need a person at a terminal. Open a shell in the container and run `argos tui`:

```sh
docker exec -it dev-container argos tui
```

## Automated runs

Argos has no unattended unlock and no unattended approval. A job without a person can use it only if storage is not encrypted, credentials come from the environment and the permission profile never asks for approval. In practice that means a read-only connection to data you would not mind losing. For anything else, let the job talk to the database directly, with an account made for that job.

## Give a team the same setup

1. Set up one home with the right connections, limits, permission profiles and redaction.
2. Choose **Files** → **Export**. The file contains no secrets.
3. Everyone installs Argos and creates the same credential, permission and redaction entries the export refers to.
4. Everyone chooses **Restore**, tests each connection and enables it.

An export refers to other entries by ID, not by name. If one is missing, restore refuses the whole file. [Backup and recovery](backup-recovery.md) explains how to resolve that.

Use a personal database account per person where you can. The database log then shows who did what.

## Keep versions together

The client side and the service must come from the same version. The [installer](../install.md#update) updates the program and the pane together. After an update, close all clients and let the old service stop before you start the new one. If you update by hand, install the pane again with `argos install-plugin --execute`, because it records the path of the executable. [Updating](../guides/installation-guide.md#update) has the steps.

## Before you rely on it

- [ ] `argos doctor` passes while `argos tui` is open
- [ ] Every connection passes **Test** from the machine the service runs on
- [ ] You can unlock with the passwords you wrote down
- [ ] An encrypted backup opens on its own with `--managed-home`
- [ ] The [hardening steps](security-hardening.md) are done for production connections
