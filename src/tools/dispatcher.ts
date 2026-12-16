import type { MCPToolResponse } from '../types/index.js';

export type ToolDispatchFn = (
  name: string,
  args: Record<string, unknown>
) => Promise<MCPToolResponse>;
