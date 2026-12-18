# How SSH tunnels behave

What Argos does between **Enable** and the first row: which port it uses, when a tunnel opens and closes, and what it refuses. To set one up, follow [Connect through SSH](../databases/ssh-tunneling.md).

## When a tunnel opens

Argos opens nothing when you save or enable a connection. The first request that needs the database opens the tunnel, checks the host key and then connects the driver. Later requests reuse both.

The tunnel closes when:

- you edit, disable or delete the connection, its credential or its SSH profile,
- the service stops, by default 60 seconds after the last client disconnects,
- the SSH connection drops.

Each saved version of a connection has its own tunnel. After an edit the old one is closed, so a request never travels over settings you just replaced.

## Local ports

The local end of the tunnel listens on `127.0.0.1`. Leave **local port** empty to let Argos find a free one, so two connections never fight over a port. Fix it only when another tool must use the same number.

A listener on the local machine has no password of its own. Any program on the machine can connect to it while the tunnel is open, and it still needs the database login. That is why Argos accepts only `127.0.0.1` and `::1` and refuses `0.0.0.0` or an external address. `localhost` becomes `127.0.0.1`.

## Host key check

Argos compares the key of the bastion with the fingerprint in the profile before it sends your login.

| Situation | Result |
| --- | --- |
| Fingerprint matches | Connects |
| Fingerprint differs | Refuses. Someone may be in between, or the server was rebuilt |
| No fingerprint, checking on | Refuses |
| No fingerprint, checking off | Connects to any server. Avoid this outside a throwaway test |

Fingerprints are accepted as `SHA256:...`, as bare base64 or as hexadecimal.

## Dropped connections

Argos sends a keepalive every 10 seconds and gives up after three without an answer. A dropped tunnel interrupts the running statement. That request returns an error and is never repeated automatically, because the database may already have carried it out. The next request opens a new tunnel.

## Algorithms

| Kind | Accepted |
| --- | --- |
| Key exchange | curve25519, ECDH with NIST curves, Diffie-Hellman group 14 (SHA-256) and 16 (SHA-512) |
| Cipher | AES-GCM and AES-CTR, 128 to 256 bits |
| Integrity | HMAC-SHA2-256 and HMAC-SHA2-512 |

SHA-1 integrity, CBC ciphers and SHA-1 key exchange are not offered. A bastion that supports nothing newer fails at the **ssh** stage. Update it rather than looking for a switch.

## Limits

- One hop. For several bastions, use `ProxyJump` in your own SSH configuration and point Argos at the local port.
- `~/.ssh/config` and `known_hosts` are not read. The profile holds everything.
- Login methods that ask for a code or a browser do not work, because nobody is there to answer.
