import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

const commands = [
  'connections',
  'schema',
  'doctor',
  'serve',
  'setup',
  'tui',
  'pane-helper',
  'install-plugin',
  'updates',
] as const;
type Command = { kind: (typeof commands)[number] | 'version' | 'help' | 'unknown'; args: string[] };

/** A bare command opens the interactive client. Piped input never starts stdio implicitly. */
export function resolveCommand(args: readonly string[]): Command {
  const [first, ...rest] = args;
  if (
    first === undefined ||
    ['--managed-home', '--encrypt', '--config'].includes(first) ||
    first.startsWith('--config=')
  )
    return { kind: 'tui', args: [...args] };
  if (['help', '--help', '-h'].includes(first)) return { kind: 'help', args: [] };
  if (['version', '--version', '-v'].includes(first)) return { kind: 'version', args: [] };
  return { kind: commands.find((name) => name === first) ?? 'unknown', args: rest };
}

/** Keep managed state separate from legacy .argos history and from the installation. */
export function defaultHome() {
  return join(homedir(), '.argos7');
}

/** Reject duplicates, missing values and unrelated flags. Never echo values in errors. */
export function options(args: string[], command: 'serve' | 'doctor' | 'tui') {
  let home: string | undefined, config: string | undefined;
  let encrypt = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--managed-home' && home === undefined) {
      home = args[++i];
      if (!home || !isAbsolute(home)) throw Error('Expected absolute managed home');
      home = resolve(home);
    } else if (
      command !== 'doctor' &&
      config === undefined &&
      (flag === '--config' || flag.startsWith('--config='))
    ) {
      const path = flag === '--config' ? args[++i] : flag.slice(9);
      if (!path || path.startsWith('-')) throw Error('Expected legacy path');
      config = resolve(path);
    } else if (command === 'tui' && flag === '--encrypt' && !encrypt) encrypt = true;
    else throw Error('Unsupported option');
  }
  return { home: home ?? defaultHome(), config, encrypt };
}

/** Usage for interactive commands only. */
export function usage(): string {
  return `Argos — local SQL management and MCP server

USAGE:
  argos                          Open the interactive terminal
  argos tui [--encrypt]           Manage connections, security and activity
  argos setup [--encrypt]         Start setup or open management
  argos setup --config <path>     Review and confirm an INI import
  argos serve [--config <path>]   Start MCP over stdio (confirmed mappings only)
  argos connections               List permitted connections as JSON
  argos schema <db> [--refresh]   Inspect permitted schema as JSON
  argos doctor                    Check installation and running service
  argos install-plugin [--scope user|project|local] [--execute]
                                  Preview or install the Claude Code pane
  argos updates [on|off]          Check for a new version, or turn that off
  argos help                      Show this help
  argos version                   Show the version

Use --managed-home <absolute path> to select a private directory instead of ~/.argos7.
Use --encrypt only for an empty directory, before starting the service.
Register in Claude Code with claude mcp add argos -- argos serve
`;
}
