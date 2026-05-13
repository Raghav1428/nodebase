import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  serializeMemoryMessage,
  stripAssistantToolInvocationParts,
  ASSISTANT_PLACEHOLDER_AFTER_TOOL_STRIP,
} from "@/features/executions/components/ai-agent/agent/memory/limits";
import { shouldExposeMemoryAsTools } from "@/features/executions/components/ai-agent/agent/orchestrator";
import { ToolRegistry } from "@/features/executions/components/ai-agent/agent/tools/registry";
import { DEFAULT_TOOL_METADATA } from "@/features/executions/components/ai-agent/agent/types";

describe("memory message serialization", () => {
  it("preserves structured tool-result content", () => {
    const message = serializeMemoryMessage({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "tc1",
          toolName: "lookup",
          output: { type: "json", value: { ok: true } },
        },
      ],
    });

    expect(message.role).toBe("tool");
    expect(message.contentJson).toEqual([
      {
        type: "tool-result",
        toolCallId: "tc1",
        toolName: "lookup",
        output: { type: "json", value: { ok: true } },
      },
    ]);
    expect(message.contentText).toContain("ok");
  });

  it("truncates pathological tool output before DB write", () => {
    const hugeOutput = "x".repeat(60_000);
    const message = serializeMemoryMessage({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "tc1",
          toolName: "large_tool",
          output: { type: "text", value: hugeOutput },
        },
      ],
    });

    const part = (
      message.contentJson as Array<{
        output: { value: string; truncated?: boolean };
      }>
    )[0];
    expect(part.output.value.length).toBeLessThan(hugeOutput.length);
    expect(part.output.truncated).toBe(true);
  });
});

describe("stripAssistantToolInvocationParts", () => {
  it("removes tool-call parts and collapses remaining text", () => {
    const out = stripAssistantToolInvocationParts({
      role: "assistant",
      content: [
        { type: "text", text: "Hello" },
        {
          type: "tool-call",
          toolCallId: "toolu_01",
          toolName: "search",
          input: {},
        },
      ],
    });
    expect(out.content).toBe("Hello");
  });

  it("uses a non-empty placeholder when assistant message is only tool calls", () => {
    const out = stripAssistantToolInvocationParts({
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "a",
          toolName: "x",
          input: {},
        },
      ],
    });
    expect(out.content).toBe(ASSISTANT_PLACEHOLDER_AFTER_TOOL_STRIP);
  });

  it("replaces whitespace-only assistant string with placeholder", () => {
    const out = stripAssistantToolInvocationParts({
      role: "assistant",
      content: "   \n\t  ",
    });
    expect(out.content).toBe(ASSISTANT_PLACEHOLDER_AFTER_TOOL_STRIP);
  });

  it("uses placeholder when only empty text parts remain after strip", () => {
    const out = stripAssistantToolInvocationParts({
      role: "assistant",
      content: [
        { type: "text", text: "" },
        { type: "tool-call", toolCallId: "x", toolName: "t", input: {} },
      ],
    });
    expect(out.content).toBe(ASSISTANT_PLACEHOLDER_AFTER_TOOL_STRIP);
  });

  it("does not modify user or tool roles", () => {
    const user = { role: "user" as const, content: "hi" };
    expect(stripAssistantToolInvocationParts(user)).toBe(user);
  });
});

describe("memory tool exposure contract", () => {
  const databaseNode = {
    id: "db1",
    type: "POSTGRES",
    data: {},
  };

  it("does not expose memory tools unless explicitly enabled", () => {
    expect(shouldExposeMemoryAsTools({ databaseNode })).toBe(false);
    expect(
      shouldExposeMemoryAsTools({
        databaseNode,
        exposeMemoryAsTools: false,
      }),
    ).toBe(false);
    expect(
      shouldExposeMemoryAsTools({
        databaseNode,
        exposeMemoryAsTools: true,
      }),
    ).toBe(true);
  });

  it("can detect registered memory-source tools without hard-coded names", () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "query_chat_history",
      source: "memory",
      description: "Query chat memory",
      parameters: z.object({}),
      metadata: DEFAULT_TOOL_METADATA,
      execute: async () => "[]",
    });

    const memoryTools = registry
      .listTools()
      .filter((tool) => tool.source === "memory");

    expect(memoryTools).toHaveLength(1);
  });
});
