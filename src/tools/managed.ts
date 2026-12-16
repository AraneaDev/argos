import {
  evaluate,
  type Parameter,
  type QueryInput,
  type QueryRequest,
} from '../policy/evaluate.js';
import { ExecutionFailure, type createExecution } from '../service/execute.js';
import type { Session } from '../service/protocol.js';
import type { Connections } from '../management/connections.js';
import type { MCPToolResponse } from '../types/index.js';
import { managedTools } from './tool-definitions.js';

const tools = new Set(managedTools().map((t) => t.name));
function invalid(): never {
  throw Error('Unsupported request');
}
function keys(value: unknown, ...allowed: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !allowed.includes(k))
  )
    invalid();
}
function text(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) invalid();
  return value;
}
function statement({ query, params = [] }: Record<string, unknown>) {
  if (!Array.isArray(params)) invalid();
  return { sql: text(query), parameters: params };
}
function input(
  name: string,
  args: Record<string, unknown>
): Omit<QueryInput, 'session' | 'client'> {
  switch (name) {
    case 'sql_query':
    case 'sql_analyze_performance':
      keys(args, 'database', 'query', ...(name === 'sql_query' ? ['params'] : []));
      return { path: name === 'sql_query' ? 'query' : 'analysis', statements: [statement(args)] };
    case 'sql_batch_query': {
      keys(args, 'database', 'queries', 'transaction');
      const { transaction = false, queries } = args;
      if (typeof transaction !== 'boolean' || !Array.isArray(queries)) invalid();
      const options: Record<string, Parameter> = { transaction };
      const statements = queries.map((value, i) => {
        keys(value, 'query', 'params', 'label');
        if (value.label !== undefined) options['label' + (i + 1)] = text(value.label);
        return statement(value);
      });
      return { path: 'batch', statements, options };
    }
    case 'sql_get_schema':
    case 'sql_refresh_schema':
    case 'sql_test_connection':
    case 'sql_get_metrics':
    case 'sql_list_databases': {
      keys(
        args,
        ...(name === 'sql_list_databases' ? [] : ['database']),
        ...(name === 'sql_get_schema' ? ['table'] : [])
      );
      const options: Record<string, Parameter> = { operation: name };
      if (args.table !== undefined) options.table = text(args.table);
      return { path: 'discovery', statements: [], options };
    }
    default:
      return invalid();
  }
}
function response(text: string, isError = false): MCPToolResponse {
  return { content: [{ type: 'text', text }], isError, _meta: { progressToken: null } };
}
async function deliver(session: Session, run: () => Promise<unknown>) {
  try {
    const result = await run();
    session.signal.throwIfAborted();
    const reply = response(JSON.stringify(result));
    if (Buffer.byteLength(JSON.stringify(reply)) > 1000000) {
      if (result && typeof result === 'object' && 'tables' in result)
        return response(
          'Schema too large. Request one table with sql_get_schema or open the schema explorer.',
          true
        );
      return response(
        'Result too large. Outcome unknown. Do not retry writes automatically.',
        true
      );
    }
    return reply;
  } catch (error) {
    return response(
      error instanceof ExecutionFailure
        ? error.message
        : 'Request unavailable or refused. Do not retry writes automatically.',
      true
    );
  }
}

/** Strict managed IPC dispatch. No legacy handlers, configuration mutation queue or journals. */
export function managedDispatcher(
  connections: Connections,
  execution: ReturnType<typeof createExecution>
) {
  function tool(session: Session, name: string, args: Record<string, unknown>) {
    return deliver(session, async () => {
      if (!tools.has(name)) invalid();
      const q = { ...input(name, args), session: session.id, client: 'MCP' };
      const revision = connections.revision();
      const rows = connections.discover();
      if (
        name === 'sql_list_databases' ||
        (name === 'sql_get_metrics' && args.database === undefined)
      ) {
        const results = [];
        for (const { id, name: label, revision: version } of rows) {
          const request = execution.prepare(id, q);
          if (evaluate(request) !== 'allow') continue;
          const item = { id, name: label, revision: version };
          results.push(
            name === 'sql_list_databases'
              ? item
              : {
                  ...item,
                  metrics: await execution.execute(request, session.signal, session.disconnected),
                }
          );
        }
        if (revision !== connections.revision()) invalid();
        return results;
      }
      const db = text(args.database);
      const matches = rows.filter((row) => row.id === db || row.name === db);
      if (matches.length !== 1) invalid();
      const request = execution.prepare(matches[0].id, q);
      const result = await execution.execute(request, session.signal, session.disconnected);
      execution.current(request, session.signal);
      if ('tables' in result) session.guardResponse?.(execution.schemaGuard(result));
      return result;
    });
  }
  function editor(session: Session, id: string, revision: number, sql: string) {
    return deliver(session, async () => {
      const q: QueryRequest = execution.prepare(id, {
        session: session.id,
        client: 'Editor',
        path: 'editor',
        statements: [{ sql: text(sql) }],
      });
      if (q.target.revision !== revision) invalid();
      const result = await execution.execute(q, session.signal, session.disconnected);
      execution.current(q, session.signal);
      return result;
    });
  }
  return { tool, editor };
}
