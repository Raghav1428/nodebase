import { getMcpConfigFromNodeData } from "@/features/executions/tools/mcp-tools/executor";
import {
  executeMcpTool,
  getMcpToolSchemas,
} from "@/features/executions/tools/mcp-tools/native-mcp-tools";
import type { ConnectedNode, OrchestratorDeps, ToolDefinition } from "../types";
import { DEFAULT_TOOL_METADATA } from "../types";

/**
 * Result of loading MCP tools — includes tool definitions and cleanup function.
 */
export interface McpLoadResult {
  tools: ToolDefinition[];
  toolNames: string[];
  cleanup: () => Promise<void>;
  transportType: string;
  /** The original AI SDK tool schemas from the MCP server (with real JSON Schema parameters) */
  nativeToolSchemas: Record<string, unknown>;
}

/**
 * Loads MCP tool schemas from the connected MCP server and converts them
 * to ToolDefinition[] for use in the tool registry.
 *
 * Each MCP tool is flagged as non-idempotent by default (safe assumption
 * since we can't know if an MCP tool has side effects).
 */
export async function loadMcpTools(
  toolsNode: ConnectedNode,
  _deps: OrchestratorDeps,
): Promise<McpLoadResult> {
  const data = toolsNode.data as {
    serverUrl?: string;
    transportType?: "sse" | "stdio" | "http";
    command?: string;
    args?: string;
    credentialId?: string;
  };

  let headers: Record<string, string> | undefined;

  if (data.credentialId && (data.transportType === "sse" || data.transportType === "http")) {
    const credential = await _deps.step.run(`get-mcp-credential-${toolsNode.id}`, async () => {
        // dynamic imports to avoid breaking edge configs if any, though Inngest runs on node
        const { default: prisma } = await import("@/lib/db");
        return prisma.credential.findUnique({
            where: { id: data.credentialId as string, userId: _deps.userId },
        });
    });

    if (credential) {
        const { decrypt } = await import("@/lib/encryption");
        try {
            headers = JSON.parse(decrypt(credential.value));
        } catch (e) {
            console.error("Failed to parse MCP HTTP Auth credential", e);
        }
    }
  }

  const mcpConfig = getMcpConfigFromNodeData(data, headers);

  const schemasResult = await getMcpToolSchemas(mcpConfig);

  // Convert MCP tool schemas to ToolDefinition[]
  const tools: ToolDefinition[] = [];
  const { z } = await import("zod");

  for (const [toolName, toolSchema] of Object.entries(schemasResult.tools)) {
    const schema = toolSchema as {
      description?: string;
      parameters?: unknown;
      inputSchema?: unknown;
    };

    tools.push({
      name: toolName,
      source: "mcp",
      description: schema.description || `MCP tool: ${toolName}`,
      // MCP tools accept arbitrary JSON args — use permissive schema
      parameters: z.record(z.string(), z.unknown()),
      metadata: {
        ...DEFAULT_TOOL_METADATA,
        idempotent: false, // MCP tools assumed non-idempotent
        timeoutMs: 30_000,
      },
      execute: async (args: Record<string, unknown>): Promise<string> => {
        if (schemasResult.client) {
             const result = await schemasResult.client.callTool({
                name: toolName,
                arguments: args,
             });
             // Extract text content from MCP result format
             if (result.content && Array.isArray(result.content)) {
                 const textContent = result.content
                     .filter((c: { type: string }) => c.type === 'text')
                     .map((c: { type: string; text?: string }) => c.text || '')
                     .join('\n');
                 return textContent || JSON.stringify(result);
             }
             return JSON.stringify(result);
        }
        // fallback
        return executeMcpTool(mcpConfig, toolName, args);
      },
    });
  }

  return {
    tools,
    toolNames: schemasResult.toolNames,
    cleanup: schemasResult.cleanup,
    transportType: mcpConfig.transportType,
    nativeToolSchemas: schemasResult.tools,
  };
}
