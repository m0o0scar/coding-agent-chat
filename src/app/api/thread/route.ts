import { NextResponse } from "next/server";

import { getAdapter, getDefaultProvider } from "@/lib/server/agents";
import { errorMessage } from "@/lib/server/http";
import type { AgentProvider } from "@/lib/types";

export const runtime = "nodejs";

function normalizeProvider(value: string | null): AgentProvider {
  if (value === "claude" || value === "cursor" || value === "gemini" || value === "codex") {
    return value;
  }

  return getDefaultProvider();
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const threadId = url.searchParams.get("threadId");
  const provider = normalizeProvider(url.searchParams.get("provider"));

  if (!threadId) {
    return NextResponse.json({ error: "threadId is required." }, { status: 400 });
  }

  try {
    const adapter = getAdapter(provider);
    const thread = await adapter.readThreadHistory(threadId);
    return NextResponse.json(thread);
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}
