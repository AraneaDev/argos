import { connectLocal } from '../service/lifecycle.js';
import { request, serviceDispatcher } from '../service/router.js';
import { options } from './commands.js';

/** Same public projection, revision check, policy and approvals as stdio. */
export async function inspect(kind: 'connections' | 'schema', args: string[]) {
  const database = kind === 'schema' ? args.shift() : undefined;
  if (kind === 'schema' && (!database || database.startsWith('-')))
    throw Error('Expected database');
  const refresh = kind === 'schema' && args.includes('--refresh');
  if (refresh) args.splice(args.indexOf('--refresh'), 1);
  const { home } = options(args, 'doctor');
  const client = await connectLocal(home);
  try {
    const { sequence } = await request(client, 'changes', null);
    const name = database
      ? refresh
        ? 'sql_refresh_schema'
        : 'sql_get_schema'
      : 'sql_list_databases';
    const result = await serviceDispatcher(client, sequence)(name, database ? { database } : {});
    if (result.isError) throw Error('Inspection failed');
    process.stdout.write(result.content[0].text + '\n');
  } finally {
    client.close();
  }
}
