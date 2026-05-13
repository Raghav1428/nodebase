import { NonRetriableError } from "inngest";
import { Client } from "pg";
import type { NodeExecutor } from "@/features/executions/types";
import { postgresChannel } from "@/inngest/channels/postgres";
import prisma from "@/lib/db";
import { decrypt } from "@/lib/encryption";

type PostgresNodeData = {
  credentialId?: string;
  host?: string;
  port?: string;
  database?: string;
  tableName?: string;
  contextWindow?: string;
};

// Chat message with role for proper conversation history
type ChatMessageWithRole = {
  role: "user" | "assistant";
  content: string;
};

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
 * Validates table name to prevent SQL injection
 * Only allows alphanumeric characters and underscores, must start with letter or underscore
 */
function validateTableName(name: string): string {
  // Only allow alphanumeric characters and underscores, must start with letter or underscore
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
    throw new NonRetriableError(
      `PostgreSQL Node: Invalid table name: ${name}. Only alphanumeric characters and underscores are allowed, and must start with a letter or underscore.`,
    );
  }
  // PostgreSQL identifier limit is 63 characters
  if (name.length > 63) {
    throw new NonRetriableError(
      `PostgreSQL Node: Table name too long: ${name}. Maximum 63 characters allowed.`,
    );
  }
  return name;
}

/**
 * Ensures the chat history table exists in the database
 */
async function ensureChatHistoryTable(
  client: Client,
  tableName: string,
): Promise<void> {
  const safeName = validateTableName(tableName);

  await client.query(`
        CREATE TABLE IF NOT EXISTS ${safeName} (
            id SERIAL PRIMARY KEY,
            workflow_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'assistant',
            content TEXT NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        )
    `);

  await client.query(`
        ALTER TABLE ${safeName}
        ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS session_id TEXT NOT NULL DEFAULT 'default',
        ADD COLUMN IF NOT EXISTS run_id TEXT,
        ADD COLUMN IF NOT EXISTS sequence INTEGER,
        ADD COLUMN IF NOT EXISTS content_text TEXT,
        ADD COLUMN IF NOT EXISTS content_json JSONB,
        ADD COLUMN IF NOT EXISTS metadata_json JSONB
    `);

  await client.query(`
        CREATE INDEX IF NOT EXISTS idx_${safeName}_lookup 
        ON ${safeName}(workflow_id, node_id, user_id, session_id, created_at DESC)
    `);
}

/**
 * Retrieves chat history from the database with roles
 */
async function getChatHistory(
  client: Client,
  tableName: string,
  workflowId: string,
  agentNodeId: string,
  userId: string,
  sessionId: string,
  limit: number,
): Promise<MemoryMessageRecord[]> {
  const safeName = validateTableName(tableName);

  const result = await client.query(
    `SELECT role, content, content_text, content_json, metadata_json
         FROM ${safeName} 
         WHERE workflow_id = $1 AND node_id = $2 AND user_id = $3 AND session_id = $4
         ORDER BY created_at DESC, id DESC
         LIMIT $5`,
    [workflowId, agentNodeId, userId, sessionId, limit],
  );

  return result.rows.reverse().map((row) => ({
    role: row.role as string,
    contentText: (row.content_text || row.content || "") as string,
    contentJson: row.content_json ?? undefined,
    metadata: row.metadata_json ?? undefined,
  }));
}

/**
 * Saves a chat message to the database with role
 */
async function saveChatMessage(
  client: Client,
  tableName: string,
  workflowId: string,
  agentNodeId: string,
  userId: string,
  sessionId: string,
  runId: string | undefined,
  content: string,
  role: "user" | "assistant",
): Promise<void> {
  const safeName = validateTableName(tableName);

  await client.query(
    `INSERT INTO ${safeName} (
            workflow_id, node_id, user_id, session_id, run_id, sequence,
            role, content, content_text, content_json, metadata_json
         ) 
         VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $7, $8::jsonb, $9::jsonb)`,
    [
      workflowId,
      agentNodeId,
      userId,
      sessionId,
      runId || null,
      role,
      content,
      JSON.stringify(content),
      JSON.stringify({}),
    ],
  );
}

async function saveMemoryMessages(
  client: Client,
  tableName: string,
  workflowId: string,
  agentNodeId: string,
  userId: string,
  sessionId: string,
  runId: string | undefined,
  messages: SerializedMemoryMessage[],
): Promise<void> {
  const safeName = validateTableName(tableName);

  await client.query("BEGIN");
  try {
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index];
      await client.query(
        `INSERT INTO ${safeName} (
                    workflow_id, node_id, user_id, session_id, run_id, sequence,
                    role, content, content_text, content_json, metadata_json
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb)`,
        [
          workflowId,
          agentNodeId,
          userId,
          sessionId,
          runId || null,
          index,
          message.role,
          message.contentText,
          message.contentText,
          JSON.stringify(message.contentJson),
          JSON.stringify(message.metadata),
        ],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

/**
 * PostgreSQL executor for chat history operations.
 *
 * When called by AI Agent, it can:
 * 1. Query chat history (when context._postgresOperation === 'query')
 * 2. Save a message (when context._postgresOperation === 'save')
 */
export const postgresExecutor: NodeExecutor<PostgresNodeData> = async ({
  data,
  nodeId,
  userId,
  context,
  step,
  publish,
}) => {
  // Get operation early for unique step ID
  const operation = (context._postgresOperation as string) || "query";
  const messageRole =
    (context._messageRole as "user" | "assistant") || "assistant";

  // Use unique step ID for publish to avoid Inngest parallel step warnings
  await step.run(
    `publish-postgres-loading-${operation}-${messageRole}-${nodeId}`,
    async () => {
      await publish(
        postgresChannel().status({
          nodeId,
          status: "loading",
        }),
      );
    },
  );

  if (!data.credentialId) {
    await publish(postgresChannel().status({ nodeId, status: "error" }));
    throw new NonRetriableError("PostgreSQL Node: Credential is required");
  }

  if (!data.host) {
    await publish(postgresChannel().status({ nodeId, status: "error" }));
    throw new NonRetriableError("PostgreSQL Node: Host is required");
  }

  const credential = await step.run("get-postgres-credential", async () => {
    return prisma.credential.findUnique({
      where: { id: data.credentialId, userId },
    });
  });

  if (!credential) {
    await publish(postgresChannel().status({ nodeId, status: "error" }));
    throw new NonRetriableError("PostgreSQL Node: Credential not found");
  }

  const tableName = data.tableName || "nodebase_chat_histories";
  const contextWindow = parseInt(data.contextWindow || "20", 10);

  const workflowId = (context._workflowId as string) || "";
  const agentNodeId = (context._agentNodeId as string) || nodeId;
  const sessionId = (context._sessionId as string) || "default";
  const runId = context._runId as string | undefined;
  const messageToSave = (context._messageToSave as string) || "";
  const messagesToSave =
    (context._messagesToSave as SerializedMemoryMessage[] | undefined) || [];

  try {
    const stepName = `postgres-${operation}-${messageRole}-${nodeId}`;
    const result = await step.run(stepName, async () => {
      const client = new Client({
        host: data.host || "localhost",
        port: parseInt(data.port || "5432", 10),
        database: data.database || "postgres",
        password: decrypt(credential.value),
        user: credential.name,
        ssl: { rejectUnauthorized: false },
      });
      await client.connect();

      try {
        await ensureChatHistoryTable(client, tableName);

        if (operation === "saveMany" && messagesToSave.length > 0) {
          await saveMemoryMessages(
            client,
            tableName,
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
          await client.query("BEGIN");
          try {
            await saveChatMessage(
              client,
              tableName,
              workflowId,
              agentNodeId,
              userId,
              sessionId,
              runId,
              messageToSave,
              messageRole,
            );
            await client.query("COMMIT");
          } catch (error) {
            await client.query("ROLLBACK");
            throw error;
          }
          return {
            saved: true,
            chatHistory: [] as ChatMessageWithRole[],
            messages: [] as MemoryMessageRecord[],
          };
        } else {
          const messages = await getChatHistory(
            client,
            tableName,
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
        await client.end();
      }
    });

    await step.run(
      `publish-postgres-success-${operation}-${messageRole}-${nodeId}`,
      async () => {
        await publish(
          postgresChannel().status({
            nodeId,
            status: "success",
          }),
        );
      },
    );

    return {
      ...context,
      _postgresResult: {
        chatHistory: result.chatHistory,
        messages: result.messages,
        saved: result.saved,
        tableName,
      },
      // Clean up internal context fields
      _postgresOperation: undefined,
      _messageToSave: undefined,
      _messageRole: undefined,
      _messagesToSave: undefined,
      _runId: undefined,
    };
  } catch (error) {
    await step.run(
      `publish-postgres-error-${operation}-${messageRole}-${nodeId}`,
      async () => {
        await publish(
          postgresChannel().status({
            nodeId,
            status: "error",
          }),
        );
      },
    );

    throw new NonRetriableError("PostgreSQL Node: Operation failed", {
      cause: error,
    });
  }
};
