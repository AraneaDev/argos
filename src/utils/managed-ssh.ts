/** Resolve localhost to a literal so name resolution cannot expose a managed listener. */
export function managedSshBind(host?: string): string {
  if (host === undefined || host === 'localhost' || host === '127.0.0.1') return '127.0.0.1';
  if (host === '::1') return host;
  throw Error('SSH requires a loopback address (127.0.0.1 or ::1)');
}
