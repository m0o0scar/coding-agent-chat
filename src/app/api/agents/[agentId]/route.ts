import { NextResponse } from "next/server";

import {
  deleteStoredAgent,
  getStoredAgent,
  patchStoredAgent,
  storedAgentToDetail,
} from "@/lib/server/a2a/store";
import { errorMessage } from "@/lib/server/http";

export const runtime = "nodejs";

type Params = {
  params: Promise<{
    agentId: string;
  }>;
};

export async function GET(_request: Request, context: Params) {
  const { agentId } = await context.params;
  const agent = await getStoredAgent(agentId);

  if (!agent) {
    return NextResponse.json({ error: "Agent not found." }, { status: 404 });
  }

  return NextResponse.json(storedAgentToDetail(agent));
}

export async function PATCH(request: Request, context: Params) {
  const { agentId } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { label?: string | null };
  const label = body.label?.trim();

  if (!label) {
    return NextResponse.json({ error: "label is required." }, { status: 400 });
  }

  try {
    const agent = await patchStoredAgent(agentId, (current) => ({
      ...current,
      label,
    }));
    return NextResponse.json(storedAgentToDetail(agent));
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 404 });
  }
}

export async function DELETE(_request: Request, context: Params) {
  const { agentId } = await context.params;
  await deleteStoredAgent(agentId);
  return NextResponse.json({ ok: true });
}
