import { NextResponse } from "next/server";

import { completeImplicitFlow, failPendingOAuth } from "@/lib/server/a2a/auth";
import { refreshStoredAgentCard } from "@/lib/server/a2a/client";
import { errorMessage } from "@/lib/server/http";

export const runtime = "nodejs";

type Params = {
  params: Promise<{
    agentId: string;
  }>;
};

export async function POST(request: Request, context: Params) {
  const { agentId } = await context.params;
  const body = (await request.json().catch(() => ({}))) as {
    state?: string | null;
    access_token?: string | null;
    token_type?: string | null;
    expires_in?: string | null;
    error?: string | null;
    error_description?: string | null;
  };

  if (body.error) {
    await failPendingOAuth(agentId, body.error_description || body.error);
    return NextResponse.json({ error: body.error_description || body.error }, { status: 400 });
  }

  if (!body.state || !body.access_token) {
    return NextResponse.json(
      { error: "state and access_token are required." },
      { status: 400 },
    );
  }

  try {
    await completeImplicitFlow(agentId, body.state, {
      accessToken: body.access_token,
      tokenType: body.token_type,
      expiresIn: body.expires_in,
    });
    await refreshStoredAgentCard(agentId).catch(() => {});
    return NextResponse.json({
      ok: true,
      message: "Authentication complete. You can close this window and return to the app.",
    });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}
