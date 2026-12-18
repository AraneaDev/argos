import { SERVER_VERSION } from '../types/index.js';
import { changeState, isNewer } from '../update/check.js';
import { latestVersion } from '../update/release.js';
import { options } from './commands.js';

/** `argos updates` looks now. `on` and `off` decide whether Argos looks by itself. */
export async function updates(args: string[]): Promise<number> {
  const [first, ...rest] = args;
  const choice = first === 'on' || first === 'off' ? first : undefined;
  let home: string;
  try {
    ({ home } = options(choice ? rest : args, 'doctor'));
  } catch {
    process.stderr.write('Usage: argos updates [on|off] [--managed-home <absolute path>]\n');
    return 1;
  }
  try {
    if (choice) {
      changeState(home, { enabled: choice === 'on' });
      process.stdout.write(
        choice === 'on'
          ? 'Argos checks for a new version once a day.\n'
          : 'Argos no longer checks for new versions.\n'
      );
      return 0;
    }
  } catch {
    process.stderr.write('Could not save this. Run argos setup first.\n');
    return 1;
  }
  try {
    const latest = await latestVersion(10000);
    process.stdout.write(
      isNewer(latest, SERVER_VERSION)
        ? `Argos ${latest} is available. You have ${SERVER_VERSION}. Run argos to update.\n`
        : `Argos ${SERVER_VERSION} is the latest version.\n`
    );
    return 0;
  } catch {
    process.stderr.write('Could not look for a new version. Check your connection.\n');
    return 1;
  }
}
