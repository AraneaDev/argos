import { options } from './cli/commands.js';
import { managedStdio } from './service/stdio.js';

/** Both stdio binaries reserve stdout exclusively for protocol frames. */
export async function startServer(args: string[]) {
  try {
    const { home, config } = options(args, 'serve');
    await managedStdio(home, config);
  } catch {
    process.stderr.write(
      'Argos could not start. Check --managed-home, unlock storage in argos tui or restart after upgrading. ' +
        'For a legacy path, run argos setup --config <path> in the same managed home and confirm the import before using --config.\n'
    );
    process.exitCode = 1;
  }
}
