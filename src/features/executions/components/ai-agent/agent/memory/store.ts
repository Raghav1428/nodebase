import type { WorkflowContext } from "@/features/executions/types";
import type {
  AgentMessage,
  ChatMessageWithRole,
  ConnectedNode,
  MemoryMessageRecord,
  OrchestratorDeps,
} from "../types";
import {
  type MemoryMessageInput,
  type SerializedMemoryMessage,
  serializeMemoryMessage,
  stripAssistantToolInvocationParts,
} from "./limits";

type MemoryConfig = {
  workflowId: string;
  agentNodeId: string;
  sessionId?: string;
  runId?: string;
};

function getSessionId(config: MemoryConfig): string {
  return config.sessionId || "default";
}

function toAgentMessage(record: MemoryMessageRecord): AgentMessage {
  return {
    role: record.role,
    content: record.contentJson ?? record.contentText,
  };
}

function toChatHistory(records: MemoryMessageRecord[]): ChatMessageWithRole[] {
  return records
    .filter(
      (msg): msg is MemoryMessageRecord & { role: "user" | "assistant" } =>
        msg.role === "user" || msg.role === "assistant",
    )
    .map((msg) => ({
      role: msg.role,
      content: msg.contentText,
    }));
}

/**
 * Loads chat history from the connected database node.
 * Delegates to the existing postgres/mongodb executor in 'query' mode.
 */
export async function loadChatHistory(
  dbNode: ConnectedNode,
  config: MemoryConfig,
  deps: OrchestratorDeps,
): Promise<{
  chatHistory: ChatMessageWithRole[];
  messages: AgentMessage[];
  rawResult: Record<string, unknown>;
}> {
  const operationKey =
    dbNode.type === "POSTGRES" ? "_postgresOperation" : "_mongodbOperation";

  const dbExecutor = deps.getExecutor(dbNode.type);
  const updatedContext = await dbExecutor({
    data: dbNode.data,
    nodeId: dbNode.id,
    userId: deps.userId,
    context: {
      ...deps.context,
      _workflowId: config.workflowId,
      _agentNodeId: config.agentNodeId,
      _sessionId: getSessionId(config),
      [operationKey]: "query",
    },
    step: deps.step,
    publish: deps.publish,
  });

  const resultKey =
    dbNode.type === "POSTGRES" ? "_postgresResult" : "_mongodbResult";
  const dbResult = (updatedContext[resultKey] as Record<string, unknown>) || {};
  const memoryMessages =
    (dbResult.messages as MemoryMessageRecord[] | undefined) || [];
  const chatHistory =
    memoryMessages.length > 0
      ? toChatHistory(memoryMessages)
      : (dbResult.chatHistory as ChatMessageWithRole[]) || [];

  const messages: AgentMessage[] =
    memoryMessages.length > 0
      ? memoryMessages
          // Tool-role messages are ephemeral to a single run — they must
          // never be replayed because the matching tool_use assistant turn
          // is stripped, causing Anthropic's strict ordering to reject.
          .filter((r) => r.role !== "tool")
          .map((r) =>
            stripAssistantToolInvocationParts(toAgentMessage(r)),
          )
      : chatHistory.map((msg) => ({
          role: msg.role,
          content: msg.content,
        }));

  return { chatHistory, messages, rawResult: dbResult };
}

/**
 * Saves a single message (user or assistant) to the connected database node.
 * Delegates to the existing postgres/mongodb executor in 'save' mode.
 */
export async function saveMessage(
  dbNode: ConnectedNode,
  message: string,
  role: "user" | "assistant",
  config: MemoryConfig,
  deps: OrchestratorDeps,
): Promise<WorkflowContext> {
  if (!message) return deps.context;

  return saveMessages(dbNode, [{ role, content: message }], config, deps);
}

/**
 * Saves a completed set of memory messages atomically.
 */
export async function saveMessages(
  dbNode: ConnectedNode,
  messages: MemoryMessageInput[],
  config: MemoryConfig,
  deps: OrchestratorDeps,
): Promise<WorkflowContext> {
  if (messages.length === 0) return deps.context;

  const operationKey =
    dbNode.type === "POSTGRES" ? "_postgresOperation" : "_mongodbOperation";

  const serializedMessages: SerializedMemoryMessage[] = messages.map(
    (message) => serializeMemoryMessage(message),
  );

  const dbExecutor = deps.getExecutor(dbNode.type);
  return dbExecutor({
    data: dbNode.data,
    nodeId: dbNode.id,
    userId: deps.userId,
    context: {
      ...deps.context,
      _workflowId: config.workflowId,
      _agentNodeId: config.agentNodeId,
      _sessionId: getSessionId(config),
      _runId: config.runId,
      [operationKey]: "saveMany",
      _messagesToSave: serializedMessages,
    },
    step: deps.step,
    publish: deps.publish,
  });
}

/**
 * Saves both user input and assistant response as a turn.
 * Only saves non-empty messages.
 */
export async function saveTurn(
  dbNode: ConnectedNode,
  userMessage: string,
  assistantMessage: string,
  config: MemoryConfig,
  deps: OrchestratorDeps,
): Promise<WorkflowContext> {
  const messages: MemoryMessageInput[] = [];
  if (userMessage) messages.push({ role: "user", content: userMessage });
  if (assistantMessage) {
    messages.push({ role: "assistant", content: assistantMessage });
  }
  return saveMessages(dbNode, messages, config, deps);
}
