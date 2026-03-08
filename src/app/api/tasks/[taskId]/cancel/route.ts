import { NextResponse } from "next/server";

import { createA2AClient } from "@/lib/server/a2a/client";
import { statusEntry } from "@/lib/server/a2a/conversations";
import { errorMessage } from "@/lib/server/http";
import {
  findConversationByTaskId,
  getStoredAgent,
  upsertConversationEntries,
} from "@/lib/server/a2a/store";

export const runtime = "nodejs";

type Params = {
  params: Promise<{
    taskId: string;
  }>;
};

export async function POST(request: Request, context: Params) {
  const { taskId } = await context.params;
  const url = new URL(request.url);
  const agentId = url.searchParams.get("agentId")?.trim();

  if (!agentId) {
    return NextResponse.json({ error: "agentId is required." }, { status: 400 });
  }

  try {
    const agent = await getStoredAgent(agentId);
    if (!agent) {
      return NextResponse.json({ error: "Agent not found." }, { status: 404 });
    }

    const client = await createA2AClient(agent);
    const task = await client.cancelTask({ id: taskId });
    const conversation = await findConversationByTaskId(agentId, taskId);

    if (conversation) {
      await upsertConversationEntries(
        agentId,
        conversation.contextId,
        [statusEntry(task.id, task.status, true)],
        {
          latestTaskId: task.id,
          latestState: task.status.state,
        },
      );
    }

    return NextResponse.json({
      ok: true,
      taskId: task.id,
      state: task.status.state,
    });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}
