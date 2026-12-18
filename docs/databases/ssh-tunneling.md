# Connect through SSH

Reach a database on a private network through a bastion. Argos opens the tunnel, verifies the server and closes it again. You do not need to run `ssh -L` yourself.

```text
Argos service  --SSH-->  bastion.example.test  --TCP-->  db.internal:5432
127.0.0.1                 checks your key                  sees the bastion
```

## Before you start

You need:

- an account on the bastion that may forward TCP to the database,
- a private key file, a password or a running SSH agent,
- the SHA256 fingerprint of the bastion's host key, from its administrator.

Check the route outside Argos first:

```sh
ssh -i ~/.ssh/argos_bastion -L 15432:db.internal:5432 tunnel@bastion.example.test
```

If a database client can connect to `127.0.0.1` port 15432 while this runs, Argos can use the same route.

## Get the fingerprint

On the bastion, an administrator runs:

```sh
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

The answer contains `SHA256:` followed by the fingerprint. `ssh-keyscan` from your own machine shows what the network presents, which is no proof on its own. Compare the two.

## Create the profile

In `argos setup` open **Credentials and SSH**.

![Credentials and SSH page with entries for a database credential, an SSH credential and an SSH profile](../images/terminal/credentials.png)

1. Choose **New SSH credential** and pick a password, a private key file or the SSH agent. Argos stores the path of a key file, not its contents. Keep the file at `chmod 600`.
2. Choose **New SSH profile**. Enter the bastion host, port, username, credential and fingerprint. Leave host key checking on.
3. Open the database connection and set **SSH profile**.
4. Set **Host** to the database address as the **bastion** sees it, such as `db.internal`. Save and run **Test**.

One profile serves several connections. Changing it affects all of them, and the review lists which.

## Choose a key

Create a separate key for Argos, so you can revoke it without touching your own:

```sh
ssh-keygen -t ed25519 -f ~/.ssh/argos_bastion -C argos
```

On the bastion, limit what that key can do. This line in `authorized_keys` allows one forward and no shell:

```text
restrict,port-forwarding,permitopen="db.internal:5432" ssh-ed25519 AAAA... argos
```

An SSH agent keeps the key out of files altogether. The service reads `SSH_AUTH_SOCK` when it starts, so start it from a session where the agent is available.

## TLS inside the tunnel

SSH protects the traffic up to the bastion. The last part, from bastion to database, is plain TCP. Keep TLS on for the database as well. Argos checks the certificate against the database name you entered, even though it connects to a local port.

## In the cloud

| Platform | Bastion | Database host |
| --- | --- | --- |
| AWS | An EC2 instance in the same VPC, with port 22 open for your address | The RDS endpoint name |
| Azure | A virtual machine in the same network | The private name of the server |
| Google Cloud | A Compute Engine instance | The private address. MySQL with verified TLS needs a DNS name |

Session-based products such as AWS Session Manager and Azure Bastion do not offer a plain SSH server. Start their own tunnel, then connect Argos to its local port without an SSH profile.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| **ssh** fails at once | Wrong fingerprint, username or key. Argos refuses a host key that does not match |
| **ssh** fails after 30 seconds | The bastion does not answer. Check port, VPN and firewall |
| **ssh** passes, **database** fails | The bastion cannot reach the database, or forwarding is off. Look at `AllowTcpForwarding` and `permitopen` |
| **tls** fails | The database certificate has another name than the **Host** you entered |
| `SSH requires a loopback address` | Clear the local bind address, or use `127.0.0.1` |
| It worked until the server was rebuilt | The host key changed. Get the new fingerprint from the administrator |

[How tunnels behave](../features/enhanced-ssh-tunneling.md) explains ports, reconnects and algorithms.
