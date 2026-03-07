import type {
  AgentProvider,
  AppStatus,
  ChatStreamEvent,
  LoginStartResponse,
  ProviderCatalogEntry,
  ThreadHistoryResponse,
} from "@/lib/types";

export type InstallLogEvent = {
  stream: "stdout" | "stderr";
  text: string;
};

export type AgentAdapter = {
  provider: AgentProvider;
  metadata: ProviderCatalogEntry;
  getStatus(): Promise<AppStatus>;
  ensureInstalled(onEvent: (event: InstallLogEvent) => void): Promise<AppStatus>;
  startLogin(): Promise<LoginStartResponse>;
  readThreadHistory(threadId: string): Promise<ThreadHistoryResponse>;
  streamChat(
    input: { threadId?: string | null; message: string; model?: string | null },
    onEvent: (event: ChatStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void>;
};
