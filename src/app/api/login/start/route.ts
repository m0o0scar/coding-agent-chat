import { NextResponse } from "next/server";

import { getAdapter, getDefaultProvider } from "@/lib/server/agents";
import { errorMessage } from "@/lib/server/http";
import type { AgentProvider } from "@/lib/types";

export const runtime = "nodejs";

function normalizeProvider(value: unknown): AgentProvider {
  if (value === "claude" || value === "cursor" || value === "gemini" || value === "codex") {
    return value;
  }

  return getDefaultProvider();
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { provider?: AgentProvider };
  const provider = normalizeProvider(body.provider);

  try {
    const adapter = getAdapter(provider);
    const login = await adapter.startLogin();
    return NextResponse.json(login);
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}
