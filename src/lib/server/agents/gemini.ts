import {
  ensureAcpInstalled,
  getAcpAppStatus,
  readAcpThreadHistory,
  startAcpLogin,
  streamAcpChat,
} from "../acp";
import type { AgentAdapter } from "./types";

export const geminiAdapter: AgentAdapter = {
  provider: "gemini",
  metadata: {
    id: "gemini",
    label: "Gemini CLI",
    description: "Google's coding agent runtime over ACP.",
    available: true,
  },
  getStatus: async () => await getAcpAppStatus("gemini"),
  ensureInstalled: async (onEvent) => await ensureAcpInstalled("gemini", onEvent),
  startLogin: async () => await startAcpLogin("gemini"),
  readThreadHistory: async (threadId) => await readAcpThreadHistory("gemini", threadId),
  streamChat: async (input, onEvent, signal) =>
    await streamAcpChat("gemini", input, onEvent, signal),
};
