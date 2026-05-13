import { NonRetriableError } from "inngest";
import { type Collection, type Db, type Document, MongoClient } from "mongodb";
import type { NodeExecutor } from "@/features/executions/types";
import { mongodbChannel } from "@/inngest/channels/mongodb";
import prisma from "@/lib/db";
import { decrypt } from "@/lib/encryption";

type MongoDBNodeData = {
  credentialId?: string;
  database?: string;
  collectionName?: string;
  contextWindow?: string;
};

// Chat message with role for proper conversation history
type ChatMessageWithRole = {
  role: "user" | "assistant";
  content: string;
};

interface ChatHistoryDocument extends Document {
  workflowId: string;
  nodeId: string;
  userId?: string;
  sessionId?: string;
  runId?: string;
  sequence?: number;
  status?: "completed";
  role?: string;
  content?: string;
  contentText?: string;
  contentJson?: unknown;
  metadata?: Record<string, unknown>;
  messages?: SerializedMemoryMessage[];
  createdAt: Date;
}

type MemoryMessageRecord = {
  role: string;
  contentText: string;
  contentJson?: unknown;
  metadata?: Record<string, unknown>;
};

type SerializedMemoryMessage = {
  role: string;
  contentText: string;
  contentJson: unknown;
  metadata: Record<string, unknown>;
};

/**
 * Ensures the chat history collection exists with proper indexes
 */
async function ensureChatHistoryCollection(
  db: Db,
  collectionName: string,
): Promise<Collection<ChatHistoryDocument>> {
  const collection = db.collection<ChatHistoryDocument>(collectionName);

  // Create index for efficient lookups
  await collection.createIndex(
    { workflowId: 1, nodeId: 1, userId: 1, sessionId: 1, createdAt: -1 },
    { background: true },
  );

  return collection;
}

/**
 * Retrieves chat history from the database with roles
 */
async function getChatHistory(
  collection: Collection<ChatHistoryDocument>,
  workflowId: string,
  agentNodeId: string,
  userId: string,
  sessionId: string,
  limit: number,
): Promise<MemoryMessageRecord[]> {
  const results = await collection
    .find({ workflowId, nodeId: agentNodeId, userId, sessionId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();

  const messages: MemoryMessageRecord[] = [];

  for (const doc of results.reverse()) {
    if (Array.isArray(doc.messages)) {
      for (const message of doc.messages) {
        messages.push({
          role: message.role,
          contentText: message.contentText,
          contentJson: message.contentJson,
          metadata: message.metadata,
        });
      }
      continue;
    }

    if (!doc.role) continue;
    messages.push({
      role: doc.role,
      contentText: doc.contentText || doc.content || "",
      contentJson: doc.contentJson,
      metadata: doc.metadata,
    });
  }

  return messages;
}

/**
 * Saves a chat message to the database with role
 */
async function saveChatMessage(
  collection: Collection<ChatHistoryDocument>,
  workflowId: string,
  agentNodeId: string,
  userId: string,
  sessionId: string,
  runId: string | undefined,
  content: string,
  role: "user" | "assistant",
): Promise<void> {
  await collection.insertOne({
    workflowId,
    nodeId: agentNodeId,
    userId,
    sessionId,
    runId,
    sequence: 0,
    role,
    content,
    contentText: content,
    contentJson: content,
    metadata: {},
    createdAt: new Date(),
  });
}

async function saveMemoryMessages(
  collection: Collection<ChatHistoryDocument>,
  workflowId: string,
  agentNodeId: string,
  userId: string,
  sessionId: string,
  runId: string | undefined,
  messages: SerializedMemoryMessage[],
): Promise<void> {
  // One document per completed turn gives MongoDB single-document atomicity.
  await collection.insertOne({
    workflowId,
    nodeId: agentNodeId,
    userId,
    sessionId,
    runId,
    status: "completed",
    messages,
    createdAt: new Date(),
  });
}

/**
 * MongoDB executor for chat history operations.
 *
 * When called by AI Agent, it can:
 * 1. Query chat history (when context._mongodbOperation === 'query')
 * 2. Save a message (when context._mongodbOperation === 'save')
 */
export const mongodbExecutor: NodeExecutor<MongoDBNodeData> = async ({
  data,
  nodeId,
  userId,
  context,
  step,
  publish,
}) => {
  const operation = (context._mongodbOperation as string) || "query";
  const messageRole =
    (context._messageRole as "user" | "assistant") || "assistant";

  await step.run(
    `publish-mongodb-loading-${operation}-${messageRole}-${nodeId}`,
    async () => {
      await publish(
        mongodbChannel().status({
          nodeId,
          status: "loading",
        }),
      );
    },
  );

  if (!data.credentialId) {
    await publish(mongodbChannel().status({ nodeId, status: "error" }));
    throw new NonRetriableError("MongoDB Node: Credential is required");
  }

  if (!data.database) {
    await publish(mongodbChannel().status({ nodeId, status: "error" }));
    throw new NonRetriableError("MongoDB Node: Database is required");
  }

  const credential = await step.run(
    `get-mongodb-credential-${nodeId}`,
    async () => {
      return prisma.credential.findUnique({
        where: { id: data.credentialId, userId },
      });
    },
  );

  if (!credential) {
    await publish(mongodbChannel().status({ nodeId, status: "error" }));
    throw new NonRetriableError("MongoDB Node: Credential not found");
  }

  const collectionName = data.collectionName || "nodebase_chat_histories";
  const contextWindow = parseInt(data.contextWindow || "20", 10);

  const workflowId = (context._workflowId as string) || "";
  const agentNodeId = (context._agentNodeId as string) || nodeId;
  const sessionId = (context._sessionId as string) || "default";
  const runId = context._runId as string | undefined;
  const messageToSave = (context._messageToSave as string) || "";
  const messagesToSave =
    (context._messagesToSave as SerializedMemoryMessage[] | undefined) || [];

  try {
    const stepName = `mongodb-${operation}-${messageRole}-${nodeId}`;
    const result = await step.run(stepName, async () => {
      const connectionString = decrypt(credential.value);

      const client = new MongoClient(connectionString, {
        serverSelectionTimeoutMS: 10000,
        connectTimeoutMS: 10000,
      });
      await client.connect();

      try {
        const db = client.db(data.database);
        const collection = await ensureChatHistoryCollection(
          db,
          collectionName,
        );

        if (operation === "saveMany" && messagesToSave.length > 0) {
          await saveMemoryMessages(
            collection,
            workflowId,
            agentNodeId,
            userId,
            sessionId,
            runId,
            messagesToSave,
          );
          return {
            saved: true,
            chatHistory: [] as ChatMessageWithRole[],
            messages: [] as MemoryMessageRecord[],
          };
        } else if (operation === "save" && messageToSave) {
          await saveChatMessage(
            collection,
            workflowId,
            agentNodeId,
            userId,
            sessionId,
            runId,
            messageToSave,
            messageRole,
          );
          return {
            saved: true,
            chatHistory: [] as ChatMessageWithRole[],
            messages: [] as MemoryMessageRecord[],
          };
        } else {
          const messages = await getChatHistory(
            collection,
            workflowId,
            agentNodeId,
            userId,
            sessionId,
            contextWindow,
          );
          const history = messages
            .filter(
              (
                message,
              ): message is MemoryMessageRecord & {
                role: "user" | "assistant";
              } => message.role === "user" || message.role === "assistant",
            )
            .map((message) => ({
              role: message.role,
              content: message.contentText,
            }));
          return { saved: false, chatHistory: history, messages };
        }
      } finally {
        await client.close();
      }
    });

    await step.run(
      `publish-mongodb-success-${operation}-${messageRole}-${nodeId}`,
      async () => {
        await publish(
          mongodbChannel().status({
            nodeId,
            status: "success",
          }),
        );
      },
    );

    return {
      ...context,
      _mongodbResult: {
        chatHistory: result.chatHistory,
        messages: result.messages,
        saved: result.saved,
        collectionName,
      },
      _mongodbOperation: undefined,
      _messageToSave: undefined,
      _messageRole: undefined,
      _messagesToSave: undefined,
      _runId: undefined,
    };
  } catch (error) {
    await step.run(
      `publish-mongodb-error-${operation}-${messageRole}-${nodeId}`,
      async () => {
        await publish(
          mongodbChannel().status({
            nodeId,
            status: "error",
          }),
        );
      },
    );

    throw new NonRetriableError("MongoDB Node: Operation failed", {
      cause: error,
    });
  }
};
