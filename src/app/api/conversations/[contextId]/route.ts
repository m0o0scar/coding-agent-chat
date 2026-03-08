import { NextResponse } from "next/server";

import { syncConversation } from "@/lib/server/a2a/conversations";
import { errorMessage } from "@/lib/server/http";

export const runtime = "nodejs";

type Params = {
  params: Promise<{
    contextId: string;
  }>;
};

export async function GET(request: Request, context: Params) {
  const { contextId } = await context.params;
  const url = new URL(request.url);
  const agentId = url.searchParams.get("agentId")?.trim();

  if (!agentId) {
    return NextResponse.json({ error: "agentId is required." }, { status: 400 });
  }

  try {
    const conversation = await syncConversation(agentId, contextId);
    if (!conversation) {
      return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
    }

    return NextResponse.json(conversation);
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}
