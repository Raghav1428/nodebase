import type { AgentMessage } from "../types";

export const MEMORY_LIMITS = {
  maxTextChars: 20_000,
  maxSerializedContentChars: 100_000,
  maxSerializedMetadataChars: 10_000,
  maxToolOutputChars: 50_000,
} as const;

export type MemoryMessageInput = {
  role: string;
  content: unknown;
  metadata?: Record<string, unknown>;
};

export type SerializedMemoryMessage = {
  role: string;
  contentText: string;
  contentJson: unknown;
  metadata: Record<string, unknown>;
};

export function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify(String(value));
  }
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n[truncated ${value.length - maxChars} chars]`;
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") return content;

  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (!part || typeof part !== "object") return "";

        const obj = part as Record<string, unknown>;
        if (typeof obj.text === "string") return obj.text;

        const output = obj.output as Record<string, unknown> | undefined;
        if (output && "value" in output) {
          return typeof output.value === "string"
            ? output.value
            : safeStringify(output.value);
        }

        return "";
      })
      .filter(Boolean)
      .join("\n");
  }

  return content == null ? "" : safeStringify(content);
}

function sanitizeToolOutput(output: unknown): unknown {
  if (!output || typeof output !== "object") return output;

  const obj = output as Record<string, unknown>;
  if (!("value" in obj)) return output;

  const value = obj.value;
  const serialized = typeof value === "string" ? value : safeStringify(value);

  if (serialized.length <= MEMORY_LIMITS.maxToolOutputChars) {
    return output;
  }

  return {
    ...obj,
    value: truncateText(serialized, MEMORY_LIMITS.maxToolOutputChars),
    truncated: true,
  };
}

function sanitizeContent(content: unknown): unknown {
  if (typeof content === "string") {
    return truncateText(content, MEMORY_LIMITS.maxTextChars);
  }

  if (!Array.isArray(content)) {
    return content;
  }

  return content.map((part) => {
    if (!part || typeof part !== "object") return part;
    const obj = part as Record<string, unknown>;

    if (typeof obj.text === "string") {
      return {
        ...obj,
        text: truncateText(obj.text, MEMORY_LIMITS.maxTextChars),
      };
    }

    if (obj.output) {
      return {
        ...obj,
        output: sanitizeToolOutput(obj.output),
      };
    }

    return obj;
  });
}

export function serializeMemoryMessage(
  message: MemoryMessageInput,
): SerializedMemoryMessage {
  const contentJson = sanitizeContent(message.content);
  const contentText = truncateText(
    textFromContent(contentJson),
    MEMORY_LIMITS.maxTextChars,
  );
  const metadata = message.metadata ?? {};

  const contentSize = safeStringify(contentJson).length;
  if (contentSize > MEMORY_LIMITS.maxSerializedContentChars) {
    throw new Error(
      `Memory message content is too large (${contentSize} chars, max ${MEMORY_LIMITS.maxSerializedContentChars})`,
    );
  }

  const metadataSize = safeStringify(metadata).length;
  if (metadataSize > MEMORY_LIMITS.maxSerializedMetadataChars) {
    throw new Error(
      `Memory message metadata is too large (${metadataSize} chars, max ${MEMORY_LIMITS.maxSerializedMetadataChars})`,
    );
  }

  return {
    role: message.role,
    contentText,
    contentJson,
    metadata,
  };
}

export function toMemoryMessageInput(
  message: AgentMessage,
  metadata?: Record<string, unknown>,
): MemoryMessageInput {
  return {
    role: message.role,
    content: message.content ?? "",
    metadata,
  };
}

/** Anthropic rejects empty user/assistant text blocks; tool-only turns become this after strip. */
export const ASSISTANT_PLACEHOLDER_AFTER_TOOL_STRIP =
  "(Previous assistant turn used tools only.)";

/** Part types that must never be replayed from DB without matching tool results (Anthropic). */
const ASSISTANT_TOOL_INVOCATION_TYPES = new Set(["tool-call", "tool_call"]);

/**
 * Removes tool-call parts from assistant messages so persisted / loaded history
 * never contains `tool_use` without a following tool-result turn (which we do not store).
 */
export function stripAssistantToolInvocationParts(
  message: AgentMessage,
): AgentMessage {
  if (message.role !== "assistant") return message;

  const c = message.content;
  if (typeof c === "string") {
    return c.trim().length > 0
      ? message
      : { ...message, content: ASSISTANT_PLACEHOLDER_AFTER_TOOL_STRIP };
  }
  if (c == null) {
    return { ...message, content: ASSISTANT_PLACEHOLDER_AFTER_TOOL_STRIP };
  }
  if (!Array.isArray(c)) return message;

  const kept = c.filter((part) => {
    if (!part || typeof part !== "object") return true;
    const t = (part as { type?: string }).type;
    return !ASSISTANT_TOOL_INVOCATION_TYPES.has(t ?? "");
  });

  if (kept.length === 0) {
    return { ...message, content: ASSISTANT_PLACEHOLDER_AFTER_TOOL_STRIP };
  }

  const textFromParts = kept
    .filter(
      (p) =>
        p &&
        typeof p === "object" &&
        (p as { type?: string }).type === "text",
    )
    .map((p) => (p as { text?: string }).text)
    .filter((t): t is string => typeof t === "string")
    .join("\n")
    .trim();

  if (textFromParts.length > 0) {
    return { ...message, content: textFromParts };
  }

  return { ...message, content: ASSISTANT_PLACEHOLDER_AFTER_TOOL_STRIP };
}
