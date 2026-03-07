import { NextResponse } from "next/server";

import { getAdapter, getDefaultProvider, listProviders } from "@/lib/server/agents";
import { errorMessage } from "@/lib/server/http";
import type { AgentProvider } from "@/lib/types";

export const runtime = "nodejs";

function providerFromUrl(request: Request): AgentProvider {
  const url = new URL(request.url);
  const value = url.searchParams.get("provider");

  if (value === "claude" || value === "cursor" || value === "gemini" || value === "codex") {
    return value;
  }

  return getDefaultProvider();
}

export async function GET(request: Request) {
  const provider = providerFromUrl(request);
  const providers = listProviders();

  try {
    const adapter = getAdapter(provider);
    const status = await adapter.getStatus();

    return NextResponse.json({
      providers,
      defaultProvider: getDefaultProvider(),
      status,
    });
  } catch (error) {
    return NextResponse.json(
      {
        providers,
        defaultProvider: getDefaultProvider(),
        status: null,
        error: errorMessage(error),
      },
      { status: 400 },
    );
  }
}
