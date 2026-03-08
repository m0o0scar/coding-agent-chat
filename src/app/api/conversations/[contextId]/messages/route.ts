import { randomUUID } from "node:crypto";

import { errorMessage, jsonLine, streamHeaders } from "@/lib/server/http";
import { streamConversationMessage } from "@/lib/server/a2a/stream";
import type { ConversationMessageRequest, ConversationStreamEvent } from "@/lib/types";

export const runtime = "nodejs";

type Params = {
  params: Promise<{
    contextId: string;
  }>;
};

export async function POST(request: Request, context: Params) {
  const { contextId } = await context.params;
  const body = (await request.json().catch(() => null)) as ConversationMessageRequest | null;
  const agentId = body?.agentId?.trim();
  const message = body?.message?.trim();

  if (!agentId) {
    return Response.json({ error: "agentId is required." }, { status: 400 });
  }

  if (!message) {
    return Response.json({ error: "message is required." }, { status: 400 });
  }

  const resolvedContextId =
    contextId === "new" ? randomUUID() : contextId.trim() || randomUUID();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: ConversationStreamEvent) => controller.enqueue(jsonLine(event));

      try {
        await streamConversationMessage(
          {
            agentId,
            contextId: resolvedContextId,
            message,
            taskId: body?.taskId?.trim() || null,
          },
          send,
          request.signal,
        );
      } catch (error) {
        send({
          type: "error",
          message: errorMessage(error),
        });
      } finally {
        controller.close();
      }
    },
    cancel() {
      request.signal.throwIfAborted?.();
    },
  });

  return new Response(stream, { headers: streamHeaders() });
}
