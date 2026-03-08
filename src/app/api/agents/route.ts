import { NextResponse } from "next/server";

import { chooseTransport, fetchAgentCardFromInput } from "@/lib/server/a2a/agent-card";
import {
  listStoredAgents,
  saveStoredAgent,
  storedAgentToDetail,
  storedAgentsToDetails,
} from "@/lib/server/a2a/store";
import { errorMessage } from "@/lib/server/http";
import type { AgentImportRequest } from "@/lib/types";

export const runtime = "nodejs";

export async function GET() {
  const agents = await listStoredAgents();
  return NextResponse.json({
    agents: storedAgentsToDetails(agents),
  });
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as AgentImportRequest | null;
  const url = body?.url?.trim();

  if (!url) {
    return NextResponse.json({ error: "url is required." }, { status: 400 });
  }

  try {
    const imported = await fetchAgentCardFromInput(url);
    const { transport } = chooseTransport(imported.card);
    const existing = (await listStoredAgents()).find(
      (agent) =>
        agent.agentCardUrl === imported.agentCardUrl || agent.baseUrl === imported.baseUrl,
    );

    const saved = await saveStoredAgent({
      id: existing?.id,
      label: body?.label?.trim() || imported.card.name,
      baseUrl: imported.baseUrl,
      agentCardUrl: imported.agentCardUrl,
      transport,
      card: imported.card,
      hasExtendedCard: existing?.hasExtendedCard ?? false,
      auth: existing?.auth ?? {
        selectedRequirementIndex: null,
        configuredCredentials: {},
        pendingOAuth: false,
        lastError: null,
        authenticatedAt: null,
      },
      createdAt: existing?.createdAt,
    });

    return NextResponse.json(storedAgentToDetail(saved));
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
  }
}
