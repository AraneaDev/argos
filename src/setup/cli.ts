import { options, usage } from '../cli/commands.js';
import { SERVER_VERSION } from '../types/index.js';

/** Setup and the terminal share the same service-owned, authenticated workflows. */
export async function startSetup(args: string[], setup = true) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0]))
    return void process.stdout.write(usage());
  if (args.length === 1 && ['--version', '-v'].includes(args[0]))
    return void process.stdout.write(`Argos v${SERVER_VERSION}\n`);
  let parsed;
  try {
    parsed = options(args, 'tui');
  } catch {
    process.stderr.write(usage());
    process.exitCode = 1;
    return;
  }
  const { home, config, encrypt } = parsed;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    if (setup || config) {
      process.stderr.write('Run argos setup in an interactive terminal.\n');
      process.exitCode = 1;
    } else process.stdout.write(usage());
    return;
  }
  try {
    if (!setup && !config && !encrypt) {
      const { offerUpdate } = await import('../update/offer.js');
      const exit = await offerUpdate(home, args);
      if (exit !== undefined) {
        process.exitCode = exit;
        return;
      }
    }
    if (encrypt) {
      const { reserveEncryption } = await import('../storage/bootstrap.js');
      try {
        await reserveEncryption(home);
      } catch {
        process.stderr.write(
          'Setup requires an empty private home. Leave this directory untouched and keep clients closed. ' +
            'If unsure, use a fresh home with argos setup --encrypt --managed-home /absolute/new/private/home. ' +
            'Resume only if this home is already encrypted or its original storage.kdf contains exactly pending. ' +
            'When resuming with argos setup, repeat the same --managed-home path if you selected a custom home.\n'
        );
        process.exitCode = 1;
        return;
      }
    }
    const { connectLocal } = await import('../service/lifecycle.js');
    const { request } = await import('../service/router.js');
    const { runTerminal } = await import('../terminal/run.js');
    const client = await connectLocal(home);
    try {
      const mode = await request(client, 'storage.status', null);
      const first =
        mode === 'setup' ||
        ((mode === 'plain' || mode === 'open') &&
          !(await request(client, 'management.status', null)).configured);
      const location = config
        ? { target: 'import', legacyPath: config }
        : setup || first
          ? { target: 'home' }
          : undefined;
      await runTerminal(client, undefined, location, mode);
    } finally {
      client.close();
    }
  } catch {
    process.stderr.write(
      'Argos terminal unavailable. Check storage and local permissions or restart after upgrading.\n'
    );
    process.exitCode = 1;
  }
}
