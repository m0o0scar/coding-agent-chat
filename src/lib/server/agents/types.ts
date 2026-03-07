import type {
  AgentProvider,
  AppStatus,
  ChatStreamEvent,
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
  startLogin(): Promise<{
    authUrl: string;
    loginId: string | null;
  }>;
  readThreadHistory(threadId: string): Promise<ThreadHistoryResponse>;
  streamChat(
    input: { threadId?: string | null; message: string },
    onEvent: (event: ChatStreamEvent) => void,
    signal?: AbortSignal,
  ): Promise<void>;
};
