import {
  ensureCodexInstalled,
  getAppStatus,
  readThreadHistory,
  startLogin,
  streamChat,
} from "../codex";
import type { AgentAdapter } from "./types";

export const codexAdapter: AgentAdapter = {
  provider: "codex",
  metadata: {
    id: "codex",
    label: "Codex CLI",
    description: "Official OpenAI coding agent runtime.",
    available: true,
  },
  getStatus: getAppStatus,
  ensureInstalled: ensureCodexInstalled,
  startLogin,
  readThreadHistory,
  streamChat,
};
