# Verify your installation

The repository tracks its package version here for release checks.

<!-- x-release-please-start-version -->
```text
Argos v6.2.1
```
<!-- x-release-please-end-version -->

For the managed build, verify the actual command set as well as the version. Follow [installation](../install.md) to install a tarball and put its executable on your path.

```sh
argos version
argos help
argos install-plugin
```

Look for `tui`, `--encrypt` and `--managed-home` in help. The installer preview should show separate marketplace and managed directories. These commands do not start a service. Before opening an empty home, choose [storage protection](../install.md#decide-on-storage-first). Then try the [SQLite walkthrough](../guides/quick-start.md) or [migrate from Argos 6](../commands.md#import-an-existing-ini).
