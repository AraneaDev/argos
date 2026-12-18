#!/usr/bin/env node

import { options, resolveCommand, usage } from './cli/commands.js';
import { SERVER_VERSION } from './types/index.js';

const command = resolveCommand(process.argv.slice(2));
switch (command.kind) {
  case 'connections':
  case 'schema': {
    try {
      const { inspect } = await import('./cli/inspect.js');
      await inspect(command.kind, command.args);
    } catch {
      process.stderr.write(
        'Inspection unavailable. Check arguments, access and storage in argos. For legacy paths run argos setup --config <path>.\n'
      );
      process.exitCode = 1;
    }
    break;
  }
  case 'doctor': {
    try {
      const { home } = options(command.args, 'doctor');
      const { doctor } = await import('./cli/doctor.js');
      const report = await doctor(home);
      process.stdout.write(JSON.stringify(report) + '\n');
      if (Object.values(report).includes('failed')) process.exitCode = 1;
    } catch {
      process.stderr.write('Usage: argos doctor [--managed-home <absolute path>]\n');
      process.exitCode = 1;
    }
    break;
  }
  case 'tui':
  case 'setup': {
    const { startSetup } = await import('./setup/cli.js');
    await startSetup(command.args, command.kind === 'setup');
    break;
  }
  case 'serve': {
    const { startServer } = await import('./server.js');
    await startServer(command.args);
    break;
  }
  case 'version':
    process.stdout.write(`Argos v${SERVER_VERSION}\n`);
    break;
  case 'help':
    process.stdout.write(usage());
    break;
  case 'pane-helper': {
    try {
      const { paneHelper } = await import('./cli/helper.js');
      const reply = await paneHelper(command.args);
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
    } catch (error) {
      const { PaneLocked, LOCKED_EXIT } = await import('./cli/helper.js');
      const locked = error instanceof PaneLocked;
      process.stderr.write(locked ? 'Argos storage locked.\n' : 'Argos pane unavailable.\n');
      process.exitCode = locked ? LOCKED_EXIT : 1;
    }
    break;
  }
  case 'install-plugin': {
    const { runInstallPlugin } = await import('./cli/install-plugin.js');
    process.exitCode = await runInstallPlugin(command.args);
    break;
  }
  case 'updates': {
    const { updates } = await import('./cli/updates.js');
    process.exitCode = await updates(command.args);
    break;
  }
  case 'unknown':
    process.stderr.write(
      'Unknown or retired command. Use argos for interactive management and inspection.\n' + usage()
    );
    process.exitCode = 1;
    break;
}
