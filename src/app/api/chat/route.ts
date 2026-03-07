import { getAdapter, getDefaultProvider } from "@/lib/server/agents";
import { errorMessage, jsonLine, streamHeaders } from "@/lib/server/http";
import type { AgentProvider, ChatRequest, ChatStreamEvent } from "@/lib/types";

export const runtime = "nodejs";

function normalizeProvider(value: unknown): AgentProvider {
  if (value === "claude" || value === "cursor" || value === "gemini" || value === "codex") {
    return value;
  }

  return getDefaultProvider();
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as ChatRequest | null;
  const provider = normalizeProvider(body?.provider);
  const message = body?.message?.trim();

  if (!message) {
    return Response.json({ error: "message is required." }, { status: 400 });
  }

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: ChatStreamEvent) => controller.enqueue(jsonLine(event));

      try {
        const adapter = getAdapter(provider);
        await adapter.streamChat(
          {
            threadId: body?.threadId,
            message,
            model: body?.model,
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
