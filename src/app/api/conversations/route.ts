import { NextResponse } from "next/server";

import { listConversationSummaries } from "@/lib/server/a2a/store";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const agentId = url.searchParams.get("agentId")?.trim();

  if (!agentId) {
    return NextResponse.json({ error: "agentId is required." }, { status: 400 });
  }

  const conversations = await listConversationSummaries(agentId);
  return NextResponse.json({ conversations });
}
