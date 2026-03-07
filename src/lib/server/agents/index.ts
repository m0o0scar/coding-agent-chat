import type { AgentProvider, ProviderCatalogEntry } from "@/lib/types";

import { codexAdapter } from "./codex";
import type { AgentAdapter } from "./types";

const catalog: ProviderCatalogEntry[] = [
  {
    id: "codex",
    label: "Codex CLI",
    description: "Official OpenAI coding agent runtime.",
    available: true,
  },
  {
    id: "claude",
    label: "Claude Code",
    description: "Reserved adapter slot for Anthropic's CLI.",
    available: false,
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    description: "Reserved adapter slot for Google's CLI.",
    available: false,
  },
];

const adapters = new Map<AgentProvider, AgentAdapter>([["codex", codexAdapter]]);

export function listProviders() {
  return catalog;
}

export function getDefaultProvider(): AgentProvider {
  return "codex";
}

export function getAdapter(provider: AgentProvider) {
  const adapter = adapters.get(provider);

  if (!adapter) {
    throw new Error(`${provider} is not implemented yet.`);
  }

  return adapter;
}
