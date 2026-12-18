# Connect through a bastion

Put the tutorial database behind an SSH server and reach it through Argos. You learn the four parts of a tunnel on your own machine, where nothing can break. For a real server, continue with the [SSH guide](../databases/ssh-tunneling.md).

## What you build

```text
Argos  --SSH, port 2222-->  bastion  --private network-->  argos-shop:5432
```

The bastion is a container that can see the database by name. Argos only sees the bastion.

You need the `argos-shop` container from [tutorial 2](./02-first-database.md).

## Step 1: make a key

```sh
mkdir -p ~/argos-ssh && chmod 700 ~/argos-ssh
ssh-keygen -t ed25519 -f ~/argos-ssh/id_ed25519 -N '' -C argos-tutorial
```

This key has no passphrase and serves a throwaway container only.

## Step 2: start the bastion

```sh
docker network create argos-net
docker network connect argos-net argos-shop
docker run -d --name argos-bastion --network argos-net -p 127.0.0.1:2222:22 alpine:3 sh -c '
  apk add --no-cache openssh-server &&
  adduser -D tunnel && passwd -u tunnel &&
  mkdir -p /home/tunnel/.ssh && ssh-keygen -A &&
  sed -i "s/^AllowTcpForwarding no/AllowTcpForwarding yes/" /etc/ssh/sshd_config &&
  exec /usr/sbin/sshd -D -e'
```

Wait a few seconds for the installation, then allow your key, for this one database and nothing else:

```sh
echo "restrict,port-forwarding,permitopen=\"argos-shop:5432\" $(cat ~/argos-ssh/id_ed25519.pub)" |
  docker exec -i argos-bastion sh -c 'cat > /home/tunnel/.ssh/authorized_keys && chown -R tunnel /home/tunnel/.ssh && chmod 700 /home/tunnel/.ssh && chmod 600 /home/tunnel/.ssh/authorized_keys'
```

## Step 3: read the fingerprint

```sh
docker exec argos-bastion ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

Copy the part from `SHA256:` up to the next space. You read it on the bastion itself, so nobody on the network can have changed it. Do the same with a real server.

## Step 4: create the SSH profile

In `argos setup` open **Credentials and SSH**.

![Credentials and SSH page with entries for a database credential, an SSH credential and an SSH profile](../images/terminal/credentials.png)

1. **New SSH credential**: a private key file, with the absolute path of `argos-ssh/id_ed25519` in your home directory.
2. **New SSH profile**:

| Field | Value |
| --- | --- |
| Name | `Tutorial bastion` |
| Host | `127.0.0.1` |
| Port | `2222` |
| Username | `tunnel` |
| Credential | The key you just added |
| Fingerprint | The `SHA256:` value |
| Host key checking | On |

## Step 5: create the connection

Add a connection `shop-ssh` with the same database, username and credential as `shop`, and two differences:

| Field | `shop` | `shop-ssh` |
| --- | --- | --- |
| **Host** | `127.0.0.1` | `argos-shop` |
| **Port** | `5433` | `5432` |
| **SSH profile** | None | `Tutorial bastion` |

Your machine does not know the name `argos-shop`. The bastion does, and that is whose view counts here.

Choose **Save offline**, then **Test**. An extra **ssh** stage appears. Enable the connection and ask Claude:

> Count the customers in shop-ssh.

The answer is 4, the same as in `shop`.

## Step 6: see it fail

Knowing what a failure looks like saves time later.

| Change | Result |
| --- | --- |
| Change one character of the fingerprint | **ssh** fails. Argos does not send your login |
| Set **Host** to another name | **ssh** passes, the database stages fail. `permitopen` blocks it |
| Run `docker stop argos-bastion` | **ssh** fails, because nothing answers |

Restore each change before the next.

## Clean up

Disable `shop-ssh` in setup, then:

```sh
docker rm -f argos-bastion
docker network disconnect argos-net argos-shop
docker network rm argos-net
rm ~/argos-ssh/id_ed25519 ~/argos-ssh/id_ed25519.pub
```

## With a real server

Keep TLS on for the database, use a key with a passphrase in an SSH agent, and get the fingerprint from the administrator. [How tunnels behave](../features/enhanced-ssh-tunneling.md) covers ports, reconnects and supported algorithms.
