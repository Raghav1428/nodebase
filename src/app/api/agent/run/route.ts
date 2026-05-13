import { createId } from "@paralleldrive/cuid2";
import { headers } from "next/headers";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { inngest } from "@/inngest/client";
import { auth } from "@/lib/auth";
import prisma from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const requestSchema = z.object({
  workflowId: z.string().min(1, "workflowId is required"),
  input: z.string().optional(),
  sessionId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9:_-]+$/, "sessionId contains unsupported characters")
    .optional(),
  initialData: z.record(z.string(), z.unknown()).optional(),
});

/**
 * POST /api/agent/run
 *
 * Non-streaming agent execution endpoint.
 * Triggers an Inngest workflow execution and returns the event ID.
 *
 * The actual result is available via the execution record once the
 * workflow completes (poll via tRPC executions.getOne).
 */
export async function POST(request: NextRequest) {
  try {
    // Authenticate
    const session = await auth.api.getSession({
      headers: await headers(),
    });

    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Validate request body
    let body: unknown;
    try {
      body = await request.json();
    } catch (error) {
      return NextResponse.json(
        {
          error: "Invalid JSON",
          details:
            error instanceof Error ? error.message : "Malformed request body",
        },
        { status: 400 },
      );
    }

    const parsed = requestSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid request",
          details: parsed.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        },
        { status: 400 },
      );
    }

    const { workflowId, input, sessionId, initialData } = parsed.data;

    const workflow = await prisma.workflow.findFirst({
      where: {
        id: workflowId,
        userId: session.user.id,
      },
      select: { id: true },
    });

    if (!workflow) {
      return NextResponse.json(
        { error: "Workflow not found" },
        { status: 404 },
      );
    }

    // Trigger workflow execution via Inngest
    const eventId = createId();
    const safeInitialData = { ...(initialData || {}) };
    delete safeInitialData._sessionId;
    delete safeInitialData._workflowId;
    delete safeInitialData._agentNodeId;

    await inngest.send({
      name: "workflows/execute.workflow",
      data: {
        workflowId,
        initialData: {
          ...safeInitialData,
          ...(input ? { _userInput: input } : {}),
          _sessionId: sessionId || "default",
        },
      },
      id: eventId,
    });

    return NextResponse.json({
      success: true,
      eventId,
      workflowId,
      message: "Agent execution started. Poll executions API for results.",
    });
  } catch (error) {
    console.error("[/api/agent/run] Error:", error);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 },
    );
  }
}
