/**
 * MCP Protocol Types for SQL Database Server
 * Based on MCP Protocol 2025-06-18
 */

// ============================================================================
// MCP Core Protocol Types
// ============================================================================

// ============================================================================
// MCP Capabilities and Server Info
// ============================================================================

// ============================================================================
// MCP Tool Types
// ============================================================================

export interface MCPToolContent {
  type: 'text';
  text: string;
}

export interface MCPToolResponse {
  content: MCPToolContent[];
  isError?: boolean;
  _meta: {
    progressToken: null;
    argos?: {
      journalId: string | null;
      spool: string | null;
    };
  };
}
