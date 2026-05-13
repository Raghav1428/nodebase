import { createId } from "@paralleldrive/cuid2";
import Handlebars from "handlebars";
import { aiAgentChannel } from "@/inngest/channels/ai-agent";
import { createActionRequests } from "./engine/create-action-requests";
import { executeActions } from "./engine/execute-actions";
import { toMemoryMessageInput, stripAssistantToolInvocationParts } from "./memory/limits";
import { loadChatHistory, saveMessages } from "./memory/store";
import { trimMessages } from "./memory/trim";
import { createOutputParser } from "./output-parser";
import { createDbTools } from "./tools/db-tools";
import { loadMcpTools, type McpLoadResult } from "./tools/mcp-adapter";
import { ToolRegistry } from "./tools/registry";
import type {
  AgentConfig,
  AgentMessage,
  AgentResult,
  ChatMessageWithRole,
  OrchestratorDeps,
  RawToolCall,
} from "./types";
import { DEFAULT_AGENT_CONFIG } from "./types";

export function shouldExposeMemoryAsTools(
  config: Pick<AgentConfig, "databaseNode" | "exposeMemoryAsTools">,
): boolean {
  return !!config.databaseNode && config.exposeMemoryAsTools === true;
}

function toolCallIdSetFromLoop(
  loopToolCalls: Array<{ toolCallId?: string; id?: string }>,
): Set<string> {
  return new Set(
    loopToolCalls
      .map((t) => (t.toolCallId || t.id) as string | undefined)
      .filter((x): x is string => !!x),
  );
}

function assistantMessageCoversToolCallIds(
  msg: { role: string; content: unknown },
  requiredIds: Set<string>,
): boolean {
  if (msg.role !== "assistant" || requiredIds.size === 0) return false;
  const c = msg.content;
  if (!Array.isArray(c)) return false;
  const found = new Set<string>();
  for (const part of c) {
    if (!part || typeof part !== "object") continue;
    const p = part as Record<string, unknown>;
    if (p.type === "tool-call" && typeof p.toolCallId === "string") {
      found.add(p.toolCallId);
    }
  }
  for (const id of requiredIds) {
    if (!found.has(id)) return false;
  }
  return true;
}

/**
 * AI Agent Orchestrator — the heart of the ReAct loop.
 *
 * Implements a bounded ReAct (Reason + Act) loop:
 * 1. Load chat history + trim to token budget
 * 2. Call chat model (with tools if available)
 * 3. If tool calls → validate → execute → feed observations back → repeat
 * 4. If final answer → optionally parse structured output → save → return
 * 5. If max iterations reached → return with limitReached flag
 *
 * Falls back to secondary model if primary model throws (when configured).
 */
export async function runAgent(
  config: AgentConfig,
  deps: OrchestratorDeps,
): Promise<{ result: AgentResult; updatedContext: Record<string, unknown> }> {
  const maxIterations =
    config.maxIterations || DEFAULT_AGENT_CONFIG.maxIterations;
  const tokenBudget = config.tokenBudget || DEFAULT_AGENT_CONFIG.tokenBudget;
  const trimStrategy = config.trimStrategy || DEFAULT_AGENT_CONFIG.trimStrategy;
  const sessionId =
    typeof deps.context._sessionId === "string" && deps.context._sessionId
      ? deps.context._sessionId
      : "default";
  const runId = createId();

  // Track state
  const toolsUsed = new Set<string>();
  let mcpLoadResult: McpLoadResult | undefined;
  let updatedContext = { ...deps.context };
  const memoryConfig = {
    workflowId: config.workflowId,
    agentNodeId: config.agentNodeId,
    sessionId,
    runId,
  };

  try {
    // -----------------------------------------------------------------------
    // Step 0: Build tool registry
    // -----------------------------------------------------------------------
    const registry = new ToolRegistry();

    // Load MCP tools if tools node is connected
    if (config.toolsNode) {
      const toolsNode = config.toolsNode;
      // Publish MCP loading status so the frontend shows the indicator
      await deps.step.run(`publish-mcp-loading-${toolsNode.id}`, async () => {
        await deps.publish(
          (await import("@/inngest/channels/mcp-tools"))
            .mcpToolsChannel()
            .status({
              nodeId: toolsNode.id,
              status: "loading",
            }),
        );
      });

      try {
        mcpLoadResult = await loadMcpTools(toolsNode, deps);
        registry.registerBulk(mcpLoadResult.tools);

        // Publish MCP success status
        await deps.step.run(`publish-mcp-success-${toolsNode.id}`, async () => {
          await deps.publish(
            (await import("@/inngest/channels/mcp-tools"))
              .mcpToolsChannel()
              .status({
                nodeId: toolsNode.id,
                status: "success",
              }),
          );
        });
      } catch (mcpError) {
        // Publish MCP error status
        await deps.step.run(`publish-mcp-error-${toolsNode.id}`, async () => {
          await deps.publish(
            (await import("@/inngest/channels/mcp-tools"))
              .mcpToolsChannel()
              .status({
                nodeId: toolsNode.id,
                status: "error",
              }),
          );
        });
        throw mcpError;
      }
    }

    // Memory nodes are not exposed as tools unless explicitly enabled.
    if (config.databaseNode && shouldExposeMemoryAsTools(config)) {
      const dbTools = createDbTools(config.databaseNode, memoryConfig, deps);
      registry.registerBulk(dbTools);
    }

    // -----------------------------------------------------------------------
    // Step 1: Load chat history and build initial messages
    // -----------------------------------------------------------------------
    let chatHistory: ChatMessageWithRole[] = [];
    let memoryMessages: AgentMessage[] = [];

    if (config.databaseNode) {
      const historyResult = await loadChatHistory(
        config.databaseNode,
        memoryConfig,
        deps,
      );
      chatHistory = historyResult.chatHistory;
      memoryMessages = historyResult.messages;
    }

    // Build user prompt from the model node's data
    const modelData = config.modelNode.data;
    const userPromptTemplate = (modelData.userPrompt as string) || "";
    const userPrompt = userPromptTemplate
      ? Handlebars.compile(userPromptTemplate)(deps.context)
      : "";

    // Build messages array
    let messages: AgentMessage[] = [
      ...(config.databaseNode
        ? memoryMessages
        : chatHistory.map((msg) => ({ role: msg.role, content: msg.content }))),
      { role: "user", content: userPrompt },
    ];
    const turnMessages: AgentMessage[] = userPrompt
      ? [{ role: "user", content: userPrompt }]
      : [];

    // Trim messages to token budget
    messages = trimMessages(messages, tokenBudget, trimStrategy);

    // -----------------------------------------------------------------------
    // Step 2: ReAct loop
    // -----------------------------------------------------------------------
    let finalResponse = "";
    let iterations = 0;
    let limitReached = false;

    // Prepare AI SDK tools for generateText.
    // Merge MCP native schemas (with real JSON Schema param definitions) and
    // registry tools (DB tools like query_chat_history) so both are available.
    let agentToolsForModel: Record<string, unknown> | undefined;
    const mergedTools: Record<string, unknown> = {};

    // Add registry tools (DB tools, etc.) — uses toAISDKTools() conversion
    const aiSdkTools = registry.size > 0 ? registry.toAISDKTools() : undefined;
    if (aiSdkTools) {
      Object.assign(mergedTools, aiSdkTools);
    }

    // Overlay MCP native schemas (they have the real JSON Schema parameter defs)
    // This overwrites any registry entries for MCP tools with the native versions
    if (
      mcpLoadResult &&
      Object.keys(mcpLoadResult.nativeToolSchemas).length > 0
    ) {
      Object.assign(mergedTools, mcpLoadResult.nativeToolSchemas);
    }

    if (Object.keys(mergedTools).length > 0) {
      agentToolsForModel = mergedTools;
    }

    while (iterations < maxIterations) {
      iterations++;

      // Publish iteration status
      await deps.step.run(
        `agent-status-iter-${iterations}-${config.agentNodeId}`,
        async () => {
          await deps.publish(
            aiAgentChannel().status({
              nodeId: config.agentNodeId,
              status: "loading",
            }),
          );
        },
      );

      // Call the chat model executor
      let modelNode = config.modelNode;

      try {
        const chatModelExecutor = deps.getExecutor(modelNode.type);
        updatedContext = await chatModelExecutor({
          data: modelNode.data,
          nodeId: modelNode.id,
          userId: deps.userId,
          context: {
            ...updatedContext,
            _agentMessages: messages,
            _agentTools: agentToolsForModel,
            _agentIteration: iterations,
          },
          step: deps.step,
          publish: deps.publish,
        });
      } catch (primaryError) {
        // Fallback to secondary model if configured
        if (config.fallbackModelNode) {
          modelNode = config.fallbackModelNode;
          const fallbackExecutor = deps.getExecutor(modelNode.type);
          updatedContext = await fallbackExecutor({
            data: modelNode.data,
            nodeId: modelNode.id,
            userId: deps.userId,
            context: {
              ...updatedContext,
              _agentMessages: messages,
              _agentTools: agentToolsForModel,
              _agentIteration: iterations,
            },
            step: deps.step,
            publish: deps.publish,
          });
        } else {
          throw primaryError;
        }
      }

      const loopResponse = (updatedContext._chatModelResponse as string) || "";
      const loopToolCalls = updatedContext._chatModelToolCalls as
        | Array<{
            toolCallId?: string;
            id?: string;
            toolName?: string;
            name?: string;
            args?: Record<string, unknown>;
            arguments?: Record<string, unknown>;
            input?: Record<string, unknown>;
          }>
        | undefined;

      // -------------------------------------------------------------------
      // Tool calls detected — execute via engine
      // -------------------------------------------------------------------
      if (loopToolCalls && loopToolCalls.length > 0) {
        // Push assistant tool-call message into history.
        // CRITICAL: Use the SDK's response.messages when available — they include
        // provider-specific metadata (e.g. Gemini thought_signature) that is required
        // when replaying tool calls back to the model. Manually reconstructed messages
        // lose this metadata and cause API errors.
        const responseMessages = updatedContext._chatModelResponseMessages as
          | Array<{ role: string; content: unknown }>
          | undefined;

        const requiredToolCallIds = toolCallIdSetFromLoop(loopToolCalls);

        let sdkAssistantMsg: { role: string; content: unknown } | undefined;
        if (responseMessages?.length) {
          for (let i = responseMessages.length - 1; i >= 0; i--) {
            const m = responseMessages[i];
            if (assistantMessageCoversToolCallIds(m, requiredToolCallIds)) {
              sdkAssistantMsg = m;
              break;
            }
          }
        }

        if (sdkAssistantMsg) {
          // Use the SDK's pre-built assistant message (preserves thought_signature etc.)
          const assistantMessage =
            sdkAssistantMsg as unknown as (typeof messages)[number];
          messages.push(assistantMessage);
          turnMessages.push(assistantMessage);
        } else {
          // Fallback: manually construct (works for providers that don't need extra metadata)
          const assistantMessage: AgentMessage = {
            role: "assistant",
            content: [
              ...(loopResponse
                ? [{ type: "text" as const, text: loopResponse }]
                : []),
              ...loopToolCalls.map((t) => ({
                type: "tool-call" as const,
                toolCallId: (t.toolCallId || t.id) as string,
                toolName: (t.toolName || t.name) as string,
                input: t.args || t.arguments || t.input || {},
              })),
            ] as unknown,
          };
          messages.push(assistantMessage);
          turnMessages.push(assistantMessage);
        }

        // Normalize raw tool calls
        const rawToolCalls: RawToolCall[] = loopToolCalls.map((t) => ({
          toolCallId: (t.toolCallId || t.id) as string,
          toolName: (t.toolName || t.name) as string,
          args: (t.args || t.arguments || t.input || {}) as Record<
            string,
            unknown
          >,
        }));

        // Create validated action requests
        const actionRequests = createActionRequests(rawToolCalls, registry);

        // Execute actions with retry policy
        const toolResults = await executeActions(actionRequests, registry, {
          onToolStart: (toolName) => {
            toolsUsed.add(toolName);
          },
        });

        // One `role: tool` message with all results (AI SDK v5). Anthropic rejects
        // multiple consecutive tool messages after a single assistant `tool_use` turn.
        const toolResultParts: Array<{
          type: "tool-result";
          toolCallId: string;
          toolName: string;
          output: { type: string; value: unknown };
        }> = [];

        for (const toolResult of toolResults) {
          let outputObj: { type: string; value: unknown };

          if (toolResult.isError) {
            outputObj = {
              type: "error-text",
              value: String(toolResult.output),
            };
          } else {
            try {
              const parsed = JSON.parse(toolResult.output);
              outputObj = { type: "json", value: parsed };
            } catch {
              outputObj = { type: "text", value: toolResult.output };
            }
          }

          toolResultParts.push({
            type: "tool-result",
            toolCallId: toolResult.toolCallId,
            toolName: toolResult.toolName,
            output: outputObj,
          });
        }

        const toolMessage: AgentMessage = {
          role: "tool",
          content: toolResultParts as unknown,
        };
        messages.push(toolMessage);
        turnMessages.push(toolMessage);

        // Re-trim messages if they've grown
        messages = trimMessages(messages, tokenBudget, trimStrategy);

        continue; // Next iteration
      }

      // -------------------------------------------------------------------
      // Final answer — no tool calls
      // -------------------------------------------------------------------
      if (loopResponse) {
        finalResponse = loopResponse;
        turnMessages.push({ role: "assistant", content: finalResponse });
        break;
      }
    }

    // If we exhausted iterations without a final answer
    if (!finalResponse && iterations >= maxIterations) {
      limitReached = true;
      finalResponse =
        "I've reached the maximum number of reasoning steps. " +
        "Based on what I've gathered so far, I wasn't able to formulate a complete answer. " +
        "Please try again with a more specific question or increase the iteration limit.";
      turnMessages.push({ role: "assistant", content: finalResponse });
    }

    // -----------------------------------------------------------------------
    // Step 4: Parse structured output (if configured)
    // -----------------------------------------------------------------------
    let structuredOutput: unknown;
    let parseError: string | undefined;

    if (config.outputSchema && finalResponse) {
      const parser = createOutputParser(
        config.outputSchema,
        config.outputParserStrict,
      );
      const parseResult = parser.parse(finalResponse);
      if (parseResult.success) {
        structuredOutput = parseResult.data;
      } else {
        parseError = parseResult.error;
        // In non-strict mode, we continue with the raw response
      }
    }

    // -----------------------------------------------------------------------
    // Step 5: Save completed turn to DB and cleanup
    // -----------------------------------------------------------------------
    const messagesToPersist = turnMessages.filter(
      (m) => m.role === "user" || m.role === "assistant",
    );
    if (config.databaseNode && messagesToPersist.length > 0 && finalResponse) {
      updatedContext = await saveMessages(
        config.databaseNode,
        messagesToPersist.map((message, sequence) =>
          toMemoryMessageInput(
            stripAssistantToolInvocationParts(message),
            {
              runId,
              sequence,
              completed: true,
            },
          ),
        ),
        memoryConfig,
        { ...deps, context: updatedContext },
      );
    }

    // Cleanup MCP client
    if (mcpLoadResult?.cleanup) {
      try {
        await mcpLoadResult.cleanup();
      } catch {
        // Ignore cleanup errors
      }
    }

    // -----------------------------------------------------------------------
    // Build result
    // -----------------------------------------------------------------------
    const agentResult: AgentResult = {
      response: finalResponse,
      structuredOutput,
      parseError,
      model: config.modelNode.data.model as string | undefined,
      provider: config.modelNode.type,
      iterations,
      limitReached,
      toolsUsed: Array.from(toolsUsed),
      chatHistoryLength: chatHistory.length,
    };

    // Add MCP tools info
    if (mcpLoadResult) {
      agentResult.mcpTools = {
        available: true,
        toolNames: mcpLoadResult.toolNames,
        toolCount: mcpLoadResult.toolNames.length,
        transportType: mcpLoadResult.transportType,
      };
    }

    // Add DB result info
    if (config.databaseNode) {
      const postgresResult = updatedContext._postgresResult as
        | Record<string, unknown>
        | undefined;
      const mongodbResult = updatedContext._mongodbResult as
        | Record<string, unknown>
        | undefined;

      if (config.databaseNode.type === "POSTGRES" && postgresResult) {
        agentResult.postgresResult = {
          chatHistory:
            (postgresResult.chatHistory as ChatMessageWithRole[]) || [],
          saved: (postgresResult.saved as boolean) || false,
          tableName: (postgresResult.tableName as string) || "",
        };
      }

      if (config.databaseNode.type === "MONGODB" && mongodbResult) {
        agentResult.mongodbResult = {
          chatHistory:
            (mongodbResult.chatHistory as ChatMessageWithRole[]) || [],
          saved: (mongodbResult.saved as boolean) || false,
          collectionName: (mongodbResult.collectionName as string) || "",
        };
      }
    }

    return { result: agentResult, updatedContext };
  } catch (error) {
    // Cleanup MCP client on error
    if (mcpLoadResult?.cleanup) {
      try {
        await mcpLoadResult.cleanup();
      } catch {
        // Ignore
      }
    }
    throw error;
  }
}
