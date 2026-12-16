/** Managed sessions use a positive registry, independent of legacy configuration handlers. */
export function managedTools() {
  const database = { type: 'string', description: 'Enabled database name or connection ID' };
  const query = { type: 'string', description: 'One SQL statement' };
  const params = { type: 'array', items: { type: ['string', 'number', 'boolean', 'null'] } };
  function schema(properties: Record<string, unknown>, required: string[] = []) {
    return { type: 'object' as const, properties, required, additionalProperties: false };
  }
  function tool(name: string, description: string, inputSchema: ReturnType<typeof schema>) {
    return { name, description, inputSchema };
  }
  return [
    tool(
      'sql_query',
      'Execute a permitted statement with bound values.',
      schema({ database, query, params }, ['database', 'query'])
    ),
    tool(
      'sql_batch_query',
      'Execute an ordered batch subject to one policy decision.',
      schema(
        {
          database,
          queries: {
            type: 'array',
            minItems: 1,
            items: schema({ query, params, label: { type: 'string' } }, ['query']),
          },
          transaction: { type: 'boolean', default: false },
        },
        ['database', 'queries']
      )
    ),
    tool(
      'sql_analyze_performance',
      'Measure a permitted read once. Returns elapsed time, row count and tuning suggestions.',
      schema({ database, query }, ['database', 'query'])
    ),
    tool('sql_list_databases', 'List enabled databases visible to this client.', schema({})),
    tool(
      'sql_get_schema',
      'Inspect permitted tables, columns, indexes, keys and relationships. Check stale and refreshedAt before use.',
      schema({ database, table: { type: 'string' } }, ['database'])
    ),
    tool(
      'sql_refresh_schema',
      'Refresh the permitted schema. A failed refresh may return a stale snapshot.',
      schema({ database }, ['database'])
    ),
    tool('sql_test_connection', 'Test an enabled connection.', schema({ database }, ['database'])),
    tool(
      'sql_get_metrics',
      'Show current execution counts, errors and cache hits.',
      schema({ database })
    ),
  ];
}
