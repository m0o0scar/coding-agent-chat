import { NextResponse } from "next/server";

import { refreshStoredAgentCard } from "@/lib/server/a2a/client";
import { submitAgentAuth } from "@/lib/server/a2a/auth";
import { storedAgentToDetail } from "@/lib/server/a2a/store";
import { errorMessage } from "@/lib/server/http";
import type { AgentAuthRequest } from "@/lib/types";

export const runtime = "nodejs";

type Params = {
  params: Promise<{
    agentId: string;
  }>;
};

export async function POST(request: Request, context: Params) {
  const { agentId } = await context.params;
  const body = (await request.json().catch(() => null)) as AgentAuthRequest | null;

  if (!body?.schemeId) {
    return NextResponse.json({ error: "schemeId is required." }, { status: 400 });
  }

  try {
    const origin = new URL(request.url).origin;
    const result = await submitAgentAuth(agentId, body, origin);

    if (result.kind === "saved") {
      try {
        const refreshed = await refreshStoredAgentCard(agentId);
        return NextResponse.json({
          kind: "saved",
          agent: storedAgentToDetail(refreshed),
        });
      } catch {
        return NextResponse.json(result);
      }
    }

    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}
