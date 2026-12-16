#!/usr/bin/env node

/**
 * Argos - the `argos` command
 * Dispatches to the MCP server (`argos serve`) or the setup wizard (`argos setup`).
 */

import { isAbsolute } from 'node:path';
import { resolveCommand, usage } from './cli/commands.js';
import { SERVER_VERSION } from './types/index.js';

const command = resolveCommand(process.argv.slice(2));

switch (command.kind) {
  case 'doctor': {
    const [flag, home] = command.args;
    if (flag !== '--managed-home' || !home || !isAbsolute(home) || command.args.length !== 2) {
      process.stderr.write('Usage: argos doctor --managed-home <absolute path>\n');
      process.exitCode = 1;
      break;
    }
    const { doctor } = await import('./cli/doctor.js');
    const report = await doctor(home);
    process.stdout.write(JSON.stringify(report) + '\n');
    if (Object.values(report).includes('failed')) process.exitCode = 1;
    break;
  }
  case 'tui': {
    const [flag, home] = command.args;
    const encrypt = command.args.length === 3 && command.args[2] === '--encrypt';
    if (
      flag !== '--managed-home' ||
      !home ||
      !isAbsolute(home) ||
      (!encrypt && command.args.length !== 2)
    ) {
      process.stderr.write('Usage: argos tui --managed-home <absolute path> [--encrypt]\n');
      process.exitCode = 1;
      break;
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      process.stdout.write(usage());
      break;
    }
    try {
      const { connectLocal } = await import('./service/lifecycle.js');
      const { runManagedTerminal } = await import('./terminal/run.js');
      if (encrypt) {
        const { reserveEncryption } = await import('./storage/bootstrap.js');
        try {
          await reserveEncryption(home);
        } catch {
          process.stderr.write(
            'Setup requires an empty private home. Omit --encrypt to reopen or use Encrypted backup in management.\n'
          );
          process.exitCode = 1;
          break;
        }
      }
      const client = await connectLocal(home);
      try {
        await runManagedTerminal(client);
      } finally {
        client.close();
      }
    } catch {
      process.stderr.write('Argos terminal unavailable.\n');
      process.exitCode = 1;
    }
    break;
  }
  case 'serve': {
    // stdout belongs to the MCP JSON-RPC stream from here on
    if (command.args.some((arg) => arg.startsWith('--managed-home'))) {
      const [flag, home] = command.args;
      if (flag !== '--managed-home' || !home || !isAbsolute(home) || command.args.length !== 2) {
        process.stderr.write('Usage: argos serve --managed-home <absolute path>\n');
        process.exitCode = 1;
        break;
      }
      try {
        const { managedStdio } = await import('./service/stdio.js');
        await managedStdio(home);
      } catch {
        process.stderr.write(
          'Managed Argos service unavailable. Check storage and local permissions.\n'
        );
        process.exitCode = 1;
      }
      break;
    }
    const { startServer } = await import('./server.js');
    startServer();
    break;
  }
  case 'setup': {
    const { startSetup } = await import('./setup/cli.js');
    startSetup(command.args);
    break;
  }
  case 'version':
    process.stdout.write(`Argos v${SERVER_VERSION}\n`);
    break;
  case 'help':
    process.stdout.write(usage());
    break;
  case 'connections':
  case 'schema':
  case 'query':
  case 'history':
  case 'result':
  case 'pin':
  case 'unpin':
  case 'pins': {
    if (command.args.some((arg) => arg.startsWith('--managed-home'))) {
      process.stderr.write('Use argos tui --managed-home <absolute path> for managed sessions.\n');
      process.exitCode = 1;
      break;
    }
    const { runPaneCommand } = await import('./cli/pane-commands.js');
    const { json, code } = await runPaneCommand(command.kind, command.args);
    process.stdout.write(JSON.stringify(json) + '\n');
    process.exitCode = code;
    break;
  }
  case 'pane-helper': {
    try {
      const { paneHelper } = await import('./cli/helper.js');
      const reply = await paneHelper(command.args);
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n');
    } catch {
      process.stderr.write('Argos pane unavailable.\n');
      process.exitCode = 1;
    }
    break;
  }
  case 'install-plugin': {
    const { runInstallPlugin } = await import('./cli/install-plugin.js');
    process.exitCode = await runInstallPlugin(command.args);
    break;
  }
  case 'unknown':
    process.stderr.write(`argos: unknown command '${command.name}'\n\n${usage()}`);
    process.exitCode = 1;
    break;
}
