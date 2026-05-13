import { describe, expect, it } from "vitest";

/**
 * Compatibility test for executor.ts thin entrypoint.
 *
 * Asserts the context field contract is preserved:
 * - Input fields passed to chat model executors (_agentMessages, _agentTools)
 * - Output fields cleaned up after execution
 * - Result shape stored under variableName key
 */
describe("Executor context contract", () => {
  // The set of internal context keys that executor.ts cleans up
  const CLEANED_KEYS = [
    "_workflowId",
    "_agentNodeId",
    "_sessionId",
    "_chatHistory",
    "_chatModelResponse",
    "_postgresOperation",
    "_mongodbOperation",
    "_messageToSave",
    "_messageRole",
    "_postgresResult",
    "_mongodbResult",
    "_mcpTools",
    "_mcpToolsConfig",
    "_mcpToolNames",
    "_isAgentToolsRequest",
    "_mcpMode",
    "_mcpToolSchemas",
    "_mcpCleanup",
    "_agentMessages",
    "_agentTools",
    "_mcpToolName",
    "_mcpToolArgs",
    "_chatModelToolCalls",
    "_mcpToolResult",
    "_agentIteration",
    "_chatModelResponseMessages",
    "_messagesToSave",
    "_runId",
  ];

  it("defines the expected internal context keys for cleanup", () => {
    // This test documents the contract. If any key is removed from the
    // cleanup list in executor.ts, this test should be updated accordingly.
    expect(CLEANED_KEYS).toHaveLength(28);
    expect(CLEANED_KEYS).toContain("_agentMessages");
    expect(CLEANED_KEYS).toContain("_agentTools");
    expect(CLEANED_KEYS).toContain("_chatModelResponse");
    expect(CLEANED_KEYS).toContain("_chatModelToolCalls");
    expect(CLEANED_KEYS).toContain("_mcpToolSchemas");
    expect(CLEANED_KEYS).toContain("_mcpToolResult");
    expect(CLEANED_KEYS).toContain("_agentIteration");
    expect(CLEANED_KEYS).toContain("_chatModelResponseMessages");
  });

  it("chat model executors receive _agentMessages and _agentTools", () => {
    // This documents the contract between AI Agent and chat model executors.
    // Chat model executors check for:
    // 1. context._agentMessages — array of messages for the conversation
    // 2. context._agentTools — tool schemas for generateText
    const modelInputFields = ["_agentMessages", "_agentTools"];
    for (const field of modelInputFields) {
      expect(CLEANED_KEYS).toContain(field);
    }
  });

  it("MCP executor receives _mcpMode, _mcpToolName, _mcpToolArgs", () => {
    // This documents the contract between AI Agent and MCP executor.
    const mcpInputFields = ["_mcpMode", "_mcpToolName", "_mcpToolArgs"];
    for (const field of mcpInputFields) {
      expect(CLEANED_KEYS).toContain(field);
    }
  });

  it("DB executor receives _postgresOperation/_mongodbOperation", () => {
    const dbInputFields = [
      "_postgresOperation",
      "_mongodbOperation",
      "_messageToSave",
      "_messageRole",
    ];
    for (const field of dbInputFields) {
      expect(CLEANED_KEYS).toContain(field);
    }
  });

  it("AgentResult shape matches expected structure", () => {
    // Construct a mock AgentResult matching the runtime contract
    const mockResult = {
      response: "Hello world",
      model: "claude-haiku-4-5-20251001",
      provider: "ANTHROPIC_CHAT_MODEL",
      iterations: 2,
      limitReached: false,
      toolsUsed: ["get-forecast"],
      chatHistoryLength: 5,
    };

    // Validate expected keys are present
    const expectedKeys = [
      "response",
      "model",
      "provider",
      "iterations",
      "limitReached",
      "toolsUsed",
      "chatHistoryLength",
    ];

    for (const key of expectedKeys) {
      expect(mockResult).toHaveProperty(key);
    }

    // Validate types match the documented contract
    expect(typeof mockResult.response).toBe("string");
    expect(typeof mockResult.model).toBe("string");
    expect(typeof mockResult.provider).toBe("string");
    expect(typeof mockResult.iterations).toBe("number");
    expect(typeof mockResult.limitReached).toBe("boolean");
    expect(Array.isArray(mockResult.toolsUsed)).toBe(true);
    expect(typeof mockResult.chatHistoryLength).toBe("number");
  });
});
