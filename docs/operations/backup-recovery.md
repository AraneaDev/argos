# Backup and recovery

Open `argos setup` in a private terminal. Sign in and choose a destination outside the active managed home, installation directory and `~/.argos7-plugin`. Keep backups private. Neither procedure backs up the databases you connect to.

## Export settings

Choose **Export · new absolute path**. Check the proposed contents and confirm **Write export**. Treat the JSON as sensitive. It contains group and connection settings, including names and endpoints. Dependencies such as credentials, SSH profiles and custom permission and redaction profiles appear as **opaque reference IDs**. The file contains no credential values, private keys or login tokens.

![Files section of setup with Import INI, Export, Restore and Encrypted backup](../images/terminal/manage-files.png)

Choose **Restore · absolute path** and review **Restore disabled**. The destination must already have the same referenced IDs. A matching display name is insufficient. A missing dependency, invalid entry or conflict blocks the whole import. Resolve it before retrying. Successful restores start disabled. Test each connection and confirm shared access before enabling it.

## Make an encrypted backup

Choose **Encrypted backup · new absolute directory** and supply a new path in an existing private parent directory. Review **Create encrypted copy** and enter a separate storage passphrase. Argos verifies the new copy. The original home stays active and retains its previous encryption state.

The copy preserves configuration, access settings and the encrypted vault, including the need for its original **vault password**. Recorded queries and results are excluded. External dependencies such as native credentials, SSH keys, environment variables, SSH agent and Azure CLI sessions remain external.

**Native credentials are shared.** Homes copied from a backup refer to the same entries in the operating-system credential store. Explicitly removing an entry in one home also removes it for the others. Create and assign separate credentials first if the homes need independent lifecycles.

Argos refuses to copy a home while a credential write or cleanup is pending. Finish the operation, restore access to the credential provider if needed and retry after recovery. Avoid manually copying a live home. A copy made during a credential change can contain cleanup instructions that affect the original.

To recover or move from plaintext storage, close clients and open the copy separately.

```sh
argos tui --managed-home /absolute/private/recovered
```

Unlock storage with the **copy's** passphrase. Use the existing management password where applicable. Open **Security and vault** → **Unlock vault** if needed. Review enabled connections, check providers, test a known read and verify policy before reconnecting clients. Update every server and plugin registration to select that directory. A backup can preserve enabled access. Keep the original protected until you have verified recovery and decided its retention.

## Lost keys and damaged storage

- **Storage passphrase** protects the configuration, activity and cache records. File sizes, SQLite structure, counts, lengths and some metadata remain visible. Record encryption cannot detect deletion or replay. Lost keys prevent recovery from that copy. Restore another complete verified copy whose passphrase you have.
- **Management password** protects interactive access in Protected and Strict modes. There is no password bypass. Recover a backup with known credentials or start a separate clean home and reconfigure access.
- **Vault password** protects stored credentials independently. A storage backup alone cannot unlock them. If lost, recover a usable vault backup or rotate and provision replacement credentials in a fresh home. If native credentials are missing, recover them through their provider or replace them.
- **Storage locked · recovery required** can indicate inconsistent files, missing metadata or unavailable encryption. Preserve the entire home, including `storage.kdf`, `argos.db`, `activity.db` and `cache.db`. Check ownership, private permissions and runtime support for AES-256-GCM and scrypt. Never delete key metadata or mix files from different copies. Open a separate verified backup. To start over, run `argos setup --encrypt --managed-home /absolute/new/private/home` and rebuild settings there.

Keep passphrases outside the protected home. If you suspect compromise, revoke database credentials at the provider and review enabled access and audit events. For an INI installation, follow [legacy rollback](../commands.md#roll-back-to-argos-6).
