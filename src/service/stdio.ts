import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { SERVER_NAME, SERVER_VERSION } from '../types/index.js';
import { managedTools } from '../tools/tool-definitions.js';
import { connectLocal } from './lifecycle.js';
import { request, serviceDispatcher } from './router.js';

/** One private connection per MCP client. Never reconnect or resubmit an interrupted call. */
export async function managedStdio(home: string, legacyPath?: string) {
  // The service owns all mappings. An uninitialized home cannot contain one.
  // Avoid creating plaintext storage before the user chooses setup encryption.
  if (legacyPath !== undefined && !existsSync(join(home, 'argos.db'))) throw Error('Unmapped INI');
  const client = await connectLocal(home);
  if (legacyPath !== undefined) {
    try {
      if (!(await request(client, 'migration.mapped', legacyPath))) throw Error('Unmapped INI');
    } catch (error) {
      client.close();
      throw error;
    }
  }
  const mcp = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } }
  );
  const lifetime = new AbortController();
  function close() {
    lifetime.abort();
    client.close();
  }
  process.stdin.once('end', close);
  process.stdin.once('close', close);
  mcp.onclose = close;
  mcp.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: managedTools() }));
  mcp.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const signal = AbortSignal.any([extra.signal, lifetime.signal]);
    try {
      const { sequence } = await request(client, 'changes', null, signal);
      const response = await serviceDispatcher(
        client,
        sequence,
        signal
      )(params.name, params.arguments ?? {});
      return { content: response.content, isError: response.isError };
    } catch (error) {
      const text =
        error instanceof Error && error.message.startsWith('Storage locked.')
          ? 'Storage locked. Open argos tui for local unlock or restore a complete backup.'
          : 'Service unavailable or request interrupted. Outcome unknown. Do not retry writes automatically.';
      return { isError: true, content: [{ type: 'text' as const, text }] };
    }
  });
  try {
    await mcp.connect(new StdioServerTransport());
  } catch (error) {
    close();
    throw error;
  }
}
