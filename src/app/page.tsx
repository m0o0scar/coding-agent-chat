"use client";

import {
  startTransition,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import type {
  AgentProvider,
  AppStatus,
  ChatStreamEvent,
  HistoryEntry,
  InstallStreamEvent,
  LoginStartResponse,
  ProviderCatalogEntry,
  ThreadHistoryResponse,
} from "@/lib/types";

import styles from "./page.module.css";

type AssistantEntry = Extract<HistoryEntry, { kind: "assistant" }> & { live?: boolean };
type ReasoningEntry = Extract<HistoryEntry, { kind: "reasoning" }> & { live?: boolean };
type CommandEntry = Extract<HistoryEntry, { kind: "command" }> & { live?: boolean };
type ToolEntry = Extract<HistoryEntry, { kind: "tool" }> & { live?: boolean };
type FileChangeEntry = Extract<HistoryEntry, { kind: "fileChange" }> & { live?: boolean };
type PlanEntry = Extract<HistoryEntry, { kind: "plan" }> & {
  live?: boolean;
  steps?: Array<{ title: string; status: string }>;
};
type UserEntry = Extract<HistoryEntry, { kind: "user" }>;

type UiEntry =
  | AssistantEntry
  | ReasoningEntry
  | CommandEntry
  | ToolEntry
  | FileChangeEntry
  | PlanEntry
  | UserEntry;

type StatusResponse = {
  providers: ProviderCatalogEntry[];
  defaultProvider: AgentProvider;
  status: AppStatus | null;
  error?: string;
};

function threadStorageKey(provider: AgentProvider) {
  return `codex-chat.thread.${provider}`;
}

function historyStorageKey(provider: AgentProvider, threadId: string) {
  return `codex-chat.history.${provider}.${threadId}`;
}

function modelStorageKey(provider: AgentProvider) {
  return `codex-chat.model.${provider}`;
}

function planSummary(steps: Array<{ title: string; status: string }>) {
  return steps.map((step) => `${step.status.toUpperCase()} ${step.title}`).join("\n");
}

function selectedModelOption(status: AppStatus | null, model: string | null) {
  if (!status || !model) {
    return null;
  }

  return status.models.find((option) => option.id === model) ?? null;
}

function stringifyValue(value: unknown): string | null {
  if (value == null) {
    return null;
  }

  if (typeof value === "string") {
    return value;
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toolLabel(entry: ToolEntry) {
  switch (entry.source) {
    case "mcp":
      return "MCP Tool";
    case "web_search":
      return "Web Search";
    case "local_shell":
      return "Local Shell";
    case "acp":
      return "ACP Tool";
    case "custom":
      return "Custom Tool";
    case "dynamic":
      return "Dynamic Tool";
    default:
      return "Tool Call";
  }
}

function toolMeta(entry: ToolEntry) {
  if (entry.source === "mcp" && entry.server) {
    return `${entry.server} / ${entry.tool}`;
  }

  return entry.tool;
}

function fileChangeLabel(entry: FileChangeEntry) {
  if (entry.changes.length === 0) {
    return "No file details captured.";
  }

  return entry.changes.map((change) => `${change.kind.toUpperCase()} ${change.path}`).join("\n");
}

function loginButtonLabel(provider: AgentProvider) {
  switch (provider) {
    case "cursor":
      return "Open Cursor login";
    case "gemini":
      return "Start Google login";
    default:
      return "Open ChatGPT login";
  }
}

function loginHint(provider: AgentProvider) {
  switch (provider) {
    case "cursor":
      return "Cursor will open its browser sign-in flow. Finish it, then come back here.";
    case "gemini":
      return "Gemini uses Google sign-in. Finish the browser flow if one opens, then come back here.";
    default:
      return "Finish the browser sign-in, then come back here.";
  }
}

function normalizeHistory(entries: HistoryEntry[]): UiEntry[] {
  return entries
    .filter((entry) =>
      entry.kind === "reasoning" ? Boolean(entry.summary.trim() || entry.text.trim()) : true,
    )
    .map((entry) => ({ ...entry, live: false })) as UiEntry[];
}

function historyForStorage(entries: UiEntry[]): HistoryEntry[] {
  return entries.map((entry) => {
    switch (entry.kind) {
      case "assistant":
        return {
          kind: "assistant",
          id: entry.id,
          text: entry.text,
          phase: entry.phase,
        };
      case "reasoning":
        return {
          kind: "reasoning",
          id: entry.id,
          summary: entry.summary,
          text: entry.text,
        };
      case "command":
        return {
          kind: "command",
          id: entry.id,
          command: entry.command,
          cwd: entry.cwd,
          output: entry.output,
          status: entry.status,
          exitCode: entry.exitCode,
          toolName: entry.toolName,
          toolInput: entry.toolInput,
        };
      case "tool":
        return {
          kind: "tool",
          id: entry.id,
          source: entry.source,
          server: entry.server,
          tool: entry.tool,
          status: entry.status,
          input: entry.input,
          message: entry.message,
          result: entry.result,
          error: entry.error,
        };
      case "fileChange":
        return {
          kind: "fileChange",
          id: entry.id,
          status: entry.status,
          output: entry.output,
          changes: entry.changes,
        };
      case "plan":
        return {
          kind: "plan",
          id: entry.id,
          text: entry.text,
        };
      case "user":
        return entry;
    }
  });
}

async function readJson<T>(input: RequestInfo | URL, init?: RequestInit) {
  const response = await fetch(input, init);
  const body = (await response.json()) as T & { error?: string };

  if (!response.ok) {
    throw new Error(body.error || "Request failed.");
  }

  return body;
}

async function consumeJsonLines<T>(response: Response, onEvent: (event: T) => void) {
  if (!response.body) {
    throw new Error("Missing response body.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  for (;;) {
    const { value, done } = await reader.read();

    if (done) {
      buffer += decoder.decode();
    } else {
      buffer += decoder.decode(value, { stream: true });
    }

    for (;;) {
      const lineBreak = buffer.indexOf("\n");
      if (lineBreak === -1) {
        break;
      }

      const line = buffer.slice(0, lineBreak).trim();
      buffer = buffer.slice(lineBreak + 1);
      if (!line) {
        continue;
      }

      onEvent(JSON.parse(line) as T);
    }

    if (done) {
      break;
    }
  }
}

function resolveModelSelection(status: AppStatus | null, storedModel: string | null) {
  const options = status?.models ?? [];
  if (options.length === 0) {
    return "";
  }

  if (storedModel && options.some((option) => option.id === storedModel)) {
    return storedModel;
  }

  if (status?.defaultModel && options.some((option) => option.id === status.defaultModel)) {
    return status.defaultModel;
  }

  return options[0]?.id ?? "";
}

export default function Home() {
  const [providers, setProviders] = useState<ProviderCatalogEntry[]>([]);
  const [provider, setProvider] = useState<AgentProvider>("codex");
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [model, setModel] = useState<string>("");
  const [entries, setEntries] = useState<UiEntry[]>([]);
  const [message, setMessage] = useState("");
  const [threadId, setThreadId] = useState<string | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loginPending, setLoginPending] = useState(false);
  const [setupLogs, setSetupLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const currentStatus = status?.provider === provider ? status : null;

  const refreshStatus = useEffectEvent(async (targetProvider: AgentProvider) => {
    setLoadingStatus(true);

    try {
      const data = await readJson<StatusResponse>(`/api/status?provider=${targetProvider}`);
      setProviders(data.providers);
      setStatus(data.status);
      setStatusError(data.error ?? null);
    } catch (fetchError) {
      setStatus(null);
      setStatusError(fetchError instanceof Error ? fetchError.message : "Failed to load status.");
    } finally {
      setLoadingStatus(false);
    }
  });

  const loadThread = useEffectEvent(async (targetProvider: AgentProvider, savedThreadId: string) => {
    const storedHistory = localStorage.getItem(historyStorageKey(targetProvider, savedThreadId));
    if (storedHistory) {
      try {
        const parsed = JSON.parse(storedHistory) as HistoryEntry[];
        startTransition(() => {
          setEntries(normalizeHistory(parsed));
          setThreadId(savedThreadId);
        });
      } catch {
        localStorage.removeItem(historyStorageKey(targetProvider, savedThreadId));
      }
    }

    try {
      const thread = await readJson<ThreadHistoryResponse>(
        `/api/thread?provider=${targetProvider}&threadId=${savedThreadId}`,
      );
      startTransition(() => {
        if (thread.entries.length > 0 || !storedHistory) {
          setEntries(normalizeHistory(thread.entries));
        }
        setThreadId(thread.threadId);
      });
    } catch {
      if (!storedHistory) {
        localStorage.removeItem(threadStorageKey(targetProvider));
        setThreadId(null);
        setEntries([]);
      }
    }
  });

  function applyStreamEvent(event: ChatStreamEvent) {
    startTransition(() => {
      switch (event.type) {
        case "thread_ready":
          setThreadId(event.threadId);
          localStorage.setItem(threadStorageKey(provider), event.threadId);
          return;
        case "item_started":
          setEntries((current) => {
            const item = event.item;
            const itemId = typeof item.id === "string" ? item.id : `${event.turnId}-${current.length}`;

            switch (item.type) {
              case "agentMessage": {
                const nextEntry: AssistantEntry = {
                  kind: "assistant",
                  id: itemId,
                  text: typeof item.text === "string" ? item.text : "",
                  phase: typeof item.phase === "string" ? item.phase : null,
                  live: true,
                };

                if (!current.some((entry) => entry.id === itemId)) {
                  return [...current, nextEntry];
                }

                return current.map((entry) =>
                  entry.id === itemId && entry.kind === "assistant" ? nextEntry : entry,
                );
              }
              case "reasoning":
                return current;
              case "commandExecution": {
                const existing = current.find(
                  (entry): entry is CommandEntry => entry.id === itemId && entry.kind === "command",
                );
                const nextEntry: CommandEntry = {
                  kind: "command",
                  id: itemId,
                  command: typeof item.command === "string" ? item.command : existing?.command || "",
                  cwd: typeof item.cwd === "string" ? item.cwd : existing?.cwd || "",
                  output:
                    typeof item.aggregatedOutput === "string"
                      ? item.aggregatedOutput
                      : existing?.output || "",
                  status: typeof item.status === "string" ? item.status : existing?.status || "in_progress",
                  exitCode:
                    typeof item.exitCode === "number" ? item.exitCode : existing?.exitCode || null,
                  toolName: existing?.toolName || null,
                  toolInput: existing?.toolInput || null,
                  live: true,
                };

                if (!existing) {
                  return [...current, nextEntry];
                }

                return current.map((entry) =>
                  entry.id === itemId && entry.kind === "command" ? nextEntry : entry,
                );
              }
              case "fileChange": {
                const nextEntry: FileChangeEntry = {
                  kind: "fileChange",
                  id: itemId,
                  status: typeof item.status === "string" ? item.status : "in_progress",
                  output: "",
                  changes: Array.isArray(item.changes)
                    ? item.changes.map((change) => ({
                        path: typeof change?.path === "string" ? change.path : "",
                        kind: typeof change?.kind === "string" ? change.kind : "updated",
                        diff: typeof change?.diff === "string" ? change.diff : "",
                      }))
                    : [],
                  live: true,
                };

                if (!current.some((entry) => entry.id === itemId)) {
                  return [...current, nextEntry];
                }

                return current.map((entry) =>
                  entry.id === itemId && entry.kind === "fileChange"
                    ? { ...entry, ...nextEntry, output: entry.output }
                    : entry,
                );
              }
              case "mcpToolCall":
              case "dynamicToolCall":
              case "webSearch": {
                const source =
                  item.type === "mcpToolCall"
                    ? "mcp"
                    : item.type === "dynamicToolCall"
                      ? "dynamic"
                      : "web_search";
                const nextEntry: ToolEntry = {
                  kind: "tool",
                  id: itemId,
                  source,
                  server:
                    item.type === "mcpToolCall" && typeof item.server === "string" ? item.server : null,
                  tool:
                    item.type === "webSearch"
                      ? "web_search"
                      : typeof item.tool === "string"
                        ? item.tool
                        : "",
                  status:
                    typeof item.status === "string"
                      ? item.status
                      : item.type === "webSearch"
                        ? "completed"
                        : "in_progress",
                  input:
                    item.type === "webSearch"
                      ? typeof item.query === "string"
                        ? item.query
                        : null
                      : stringifyValue(item.arguments),
                  message: item.type === "webSearch" ? stringifyValue(item.action) : null,
                  result: null,
                  error: null,
                  live: true,
                };

                if (!current.some((entry) => entry.id === itemId)) {
                  return [...current, nextEntry];
                }

                return current.map((entry) =>
                  entry.id === itemId && entry.kind === "tool"
                    ? {
                        ...entry,
                        ...nextEntry,
                        result: entry.result,
                        error: entry.error,
                      }
                    : entry,
                );
              }
              case "plan": {
                const nextEntry: PlanEntry = {
                  kind: "plan",
                  id: itemId,
                  text: typeof item.text === "string" ? item.text : "",
                  live: true,
                };

                if (!current.some((entry) => entry.id === itemId)) {
                  return [...current, nextEntry];
                }

                return current.map((entry) =>
                  entry.id === itemId && entry.kind === "plan" ? nextEntry : entry,
                );
              }
              default:
                return current;
            }
          });
          return;
        case "item_completed":
          setEntries((current) => {
            const itemId = typeof event.item.id === "string" ? event.item.id : "";
            const hasEntry = current.some((entry) => entry.id === itemId);

            if (!hasEntry) {
              switch (event.item.type) {
                case "agentMessage":
                  return [
                    ...current,
                    {
                      kind: "assistant",
                      id: itemId,
                      text: typeof event.item.text === "string" ? event.item.text : "",
                      phase: typeof event.item.phase === "string" ? event.item.phase : null,
                      live: false,
                    },
                  ];
                case "reasoning": {
                  const summary = Array.isArray(event.item.summary)
                    ? event.item.summary.join("\n").trim()
                    : "";
                  const text = Array.isArray(event.item.content)
                    ? event.item.content.join("\n").trim()
                    : "";

                  if (!summary && !text) {
                    return current;
                  }

                  return [
                    ...current,
                    {
                      kind: "reasoning",
                      id: itemId,
                      summary,
                      text,
                      live: false,
                    },
                  ];
                }
                case "commandExecution":
                  return [
                    ...current,
                    {
                      kind: "command",
                      id: itemId,
                      command: typeof event.item.command === "string" ? event.item.command : "",
                      cwd: typeof event.item.cwd === "string" ? event.item.cwd : "",
                      output:
                        typeof event.item.aggregatedOutput === "string"
                          ? event.item.aggregatedOutput
                          : "",
                      status: typeof event.item.status === "string" ? event.item.status : "completed",
                      exitCode:
                        typeof event.item.exitCode === "number" ? event.item.exitCode : null,
                      toolName: null,
                      toolInput: null,
                      live: false,
                    },
                  ];
                case "fileChange":
                  return [
                    ...current,
                    {
                      kind: "fileChange",
                      id: itemId,
                      status: typeof event.item.status === "string" ? event.item.status : "completed",
                      output: "",
                      changes: Array.isArray(event.item.changes)
                        ? event.item.changes.map((change) => ({
                            path: typeof change?.path === "string" ? change.path : "",
                            kind: typeof change?.kind === "string" ? change.kind : "updated",
                            diff: typeof change?.diff === "string" ? change.diff : "",
                          }))
                        : [],
                      live: false,
                    },
                  ];
                case "mcpToolCall":
                case "dynamicToolCall":
                case "webSearch": {
                  const source =
                    event.item.type === "mcpToolCall"
                      ? "mcp"
                      : event.item.type === "dynamicToolCall"
                        ? "dynamic"
                        : "web_search";

                  return [
                    ...current,
                    {
                      kind: "tool",
                      id: itemId,
                      source,
                      server:
                        event.item.type === "mcpToolCall" && typeof event.item.server === "string"
                          ? event.item.server
                          : null,
                      tool:
                        event.item.type === "webSearch"
                          ? "web_search"
                          : typeof event.item.tool === "string"
                            ? event.item.tool
                            : "",
                      status:
                        typeof event.item.status === "string"
                          ? event.item.status
                          : event.item.type === "webSearch"
                            ? "completed"
                            : "completed",
                      input:
                        event.item.type === "webSearch"
                          ? typeof event.item.query === "string"
                            ? event.item.query
                            : null
                          : stringifyValue(event.item.arguments),
                      message:
                        event.item.type === "webSearch" ? stringifyValue(event.item.action) : null,
                      result:
                        event.item.type === "mcpToolCall"
                          ? stringifyValue(event.item.result)
                          : event.item.type === "dynamicToolCall"
                            ? stringifyValue(event.item.contentItems)
                            : null,
                      error:
                        event.item.type === "mcpToolCall"
                          ? stringifyValue(event.item.error)
                          : event.item.type === "dynamicToolCall" && event.item.success === false
                            ? "Tool call failed."
                            : null,
                      live: false,
                    },
                  ];
                }
                case "plan":
                  return [
                    ...current,
                    {
                      kind: "plan",
                      id: itemId,
                      text: typeof event.item.text === "string" ? event.item.text : "",
                      live: false,
                    },
                  ];
              }
            }

            return current.map((entry) => {
              if (entry.id !== event.item.id) {
                return entry;
              }

              switch (entry.kind) {
                case "assistant":
                  return {
                    ...entry,
                    text: typeof event.item.text === "string" ? event.item.text : entry.text,
                    phase: typeof event.item.phase === "string" ? event.item.phase : entry.phase,
                    live: false,
                  };
                case "reasoning": {
                  const summary = Array.isArray(event.item.summary)
                    ? event.item.summary.join("\n")
                    : entry.summary;
                  const text = Array.isArray(event.item.content)
                    ? event.item.content.join("\n")
                    : entry.text;

                  return {
                    ...entry,
                    summary,
                    text,
                    live: false,
                  };
                }
                case "command":
                  return {
                    ...entry,
                    command:
                      typeof event.item.command === "string" ? event.item.command : entry.command,
                    cwd: typeof event.item.cwd === "string" ? event.item.cwd : entry.cwd,
                    output:
                      typeof event.item.aggregatedOutput === "string"
                        ? event.item.aggregatedOutput
                        : entry.output,
                    status: typeof event.item.status === "string" ? event.item.status : entry.status,
                    exitCode:
                      typeof event.item.exitCode === "number" ? event.item.exitCode : entry.exitCode,
                    live: false,
                  };
                case "tool":
                  return {
                    ...entry,
                    source:
                      event.item.type === "mcpToolCall"
                        ? "mcp"
                        : event.item.type === "dynamicToolCall"
                          ? "dynamic"
                          : event.item.type === "webSearch"
                            ? "web_search"
                            : entry.source,
                    server:
                      event.item.type === "mcpToolCall" && typeof event.item.server === "string"
                        ? event.item.server
                        : entry.server,
                    tool:
                      event.item.type === "webSearch"
                        ? "web_search"
                        : typeof event.item.tool === "string"
                          ? event.item.tool
                          : entry.tool,
                    status: typeof event.item.status === "string" ? event.item.status : entry.status,
                    input:
                      event.item.type === "webSearch"
                        ? typeof event.item.query === "string"
                          ? event.item.query
                          : entry.input
                        : event.item.type === "mcpToolCall" || event.item.type === "dynamicToolCall"
                          ? stringifyValue(event.item.arguments) ?? entry.input
                          : entry.input,
                    message:
                      event.item.type === "webSearch"
                        ? stringifyValue(event.item.action) ?? entry.message
                        : entry.message,
                    result:
                      event.item.type === "mcpToolCall"
                        ? stringifyValue(event.item.result) ?? entry.result
                        : event.item.type === "dynamicToolCall"
                          ? stringifyValue(event.item.contentItems) ?? entry.result
                          : entry.result,
                    error:
                      event.item.type === "mcpToolCall"
                        ? stringifyValue(event.item.error) ?? entry.error
                        : event.item.type === "dynamicToolCall" && event.item.success === false
                          ? entry.error || "Tool call failed."
                          : entry.error,
                    live: false,
                  };
                case "fileChange":
                  return {
                    ...entry,
                    status: typeof event.item.status === "string" ? event.item.status : entry.status,
                    changes: Array.isArray(event.item.changes)
                      ? event.item.changes.map((change) => ({
                          path: typeof change?.path === "string" ? change.path : "",
                          kind: typeof change?.kind === "string" ? change.kind : "updated",
                          diff: typeof change?.diff === "string" ? change.diff : "",
                        }))
                      : entry.changes,
                    live: false,
                  };
                case "plan":
                  return {
                    ...entry,
                    text: typeof event.item.text === "string" ? event.item.text : entry.text,
                    live: false,
                  };
                default:
                  return entry;
              }
            });
          });
          return;
        case "agent_message_delta":
          setEntries((current) =>
            current.map((entry) =>
              entry.id === event.itemId && entry.kind === "assistant"
                ? { ...entry, text: entry.text + event.delta }
                : entry,
            ),
          );
          return;
        case "reasoning_delta":
          setEntries((current) => {
            const existing = current.find(
              (entry) => entry.id === event.itemId && entry.kind === "reasoning",
            );

            if (!existing) {
              return [
                ...current,
                {
                  kind: "reasoning",
                  id: event.itemId,
                  summary: "",
                  text: event.delta,
                  live: true,
                },
              ];
            }

            return current.map((entry) =>
              entry.id === event.itemId && entry.kind === "reasoning"
                ? { ...entry, text: entry.text + event.delta }
                : entry,
            );
          });
          return;
        case "reasoning_summary_delta":
          setEntries((current) => {
            const existing = current.find(
              (entry) => entry.id === event.itemId && entry.kind === "reasoning",
            );

            if (!existing) {
              return [
                ...current,
                {
                  kind: "reasoning",
                  id: event.itemId,
                  summary: event.delta,
                  text: "",
                  live: true,
                },
              ];
            }

            return current.map((entry) =>
              entry.id === event.itemId && entry.kind === "reasoning"
                ? { ...entry, summary: entry.summary + event.delta }
                : entry,
            );
          });
          return;
        case "command_seed":
          setEntries((current) => {
            const existing = current.find(
              (entry): entry is CommandEntry => entry.id === event.itemId && entry.kind === "command",
            );

            const nextEntry: CommandEntry = {
              kind: "command",
              id: event.itemId,
              command: event.command,
              cwd: event.cwd,
              output: existing?.output || "",
              status: existing?.status || "requested",
              exitCode: existing?.exitCode || null,
              toolName: event.toolName,
              toolInput: event.toolInput,
              live: true,
            };

            if (!existing) {
              return [...current, nextEntry];
            }

            return current.map((entry) =>
              entry.id === event.itemId && entry.kind === "command"
                ? {
                    ...entry,
                    command: event.command || entry.command,
                    cwd: event.cwd || entry.cwd,
                    toolName: event.toolName,
                    toolInput: event.toolInput,
                    live: true,
                  }
                : entry,
            );
          });
          return;
        case "command_output_delta":
          setEntries((current) => {
            if (!current.some((entry) => entry.id === event.itemId && entry.kind === "command")) {
              return [
                ...current,
                {
                  kind: "command",
                  id: event.itemId,
                  command: "",
                  cwd: "",
                  output: event.delta,
                  status: "in_progress",
                  exitCode: null,
                  toolName: null,
                  toolInput: null,
                  live: true,
                },
              ];
            }

            return current.map((entry) =>
              entry.id === event.itemId && entry.kind === "command"
                ? { ...entry, output: entry.output + event.delta }
                : entry,
            );
          });
          return;
        case "file_change_delta":
          setEntries((current) => {
            if (!current.some((entry) => entry.id === event.itemId && entry.kind === "fileChange")) {
              return [
                ...current,
                {
                  kind: "fileChange",
                  id: event.itemId,
                  status: "in_progress",
                  output: event.delta,
                  changes: [],
                  live: true,
                },
              ];
            }

            return current.map((entry) =>
              entry.id === event.itemId && entry.kind === "fileChange"
                ? { ...entry, output: entry.output + event.delta }
                : entry,
            );
          });
          return;
        case "plan_updated":
          setEntries((current) => {
            const id = `plan-${event.turnId}`;
            const nextEntry: PlanEntry = {
              kind: "plan",
              id,
              text: planSummary(event.steps),
              steps: event.steps,
              live: true,
            };

            if (!current.some((entry) => entry.id === id)) {
              return [...current, nextEntry];
            }

            return current.map((entry) => (entry.id === id ? nextEntry : entry));
          });
          return;
        case "tool_progress":
          setEntries((current) => {
            const nextEntry: ToolEntry = {
              kind: "tool",
              id: event.itemId,
              source: event.source,
              server: event.server,
              tool: event.tool,
              status: event.status,
              input: event.input,
              message: event.message,
              result: event.result,
              error: event.error,
              live: true,
            };

            if (!current.some((entry) => entry.id === event.itemId)) {
              return [...current, nextEntry];
            }

            return current.map((entry) =>
              entry.id === event.itemId && entry.kind === "command"
                ? {
                    ...entry,
                    toolName: entry.toolName || event.tool,
                    toolInput: entry.toolInput || event.input,
                    live: true,
                  }
                : entry.id === event.itemId && entry.kind === "tool"
                  ? {
                      ...entry,
                      source: event.source,
                      server: event.server ?? entry.server,
                      tool: event.tool || entry.tool,
                      status: event.status || entry.status,
                      input: event.input ?? entry.input,
                      message: event.message ?? entry.message,
                      result: event.result ?? entry.result,
                      error: event.error ?? entry.error,
                      live: true,
                    }
                  : entry,
            );
          });
          return;
        case "turn_completed":
          setBusy(false);
          if (event.error) {
            setError(event.error);
          }
          setEntries((current) =>
            current.map((entry) =>
              "live" in entry && entry.live ? { ...entry, live: false } : entry,
            ),
          );
          return;
        case "error":
          setBusy(false);
          setError(event.message);
          setEntries((current) =>
            current.map((entry) =>
              "live" in entry && entry.live ? { ...entry, live: false } : entry,
            ),
          );
          return;
      }
    });
  }

  useEffect(() => {
    setStatus(null);
    setStatusError(null);
    void refreshStatus(provider);
  }, [provider]);

  useEffect(() => {
    const storedModel = localStorage.getItem(modelStorageKey(provider));
    if (!currentStatus) {
      setModel((current) => (current === (storedModel ?? "") ? current : (storedModel ?? "")));
      return;
    }

    const nextModel = resolveModelSelection(currentStatus, storedModel);
    setModel((current) => (current === nextModel ? current : nextModel));

    if (nextModel) {
      localStorage.setItem(modelStorageKey(provider), nextModel);
      return;
    }

    localStorage.removeItem(modelStorageKey(provider));
  }, [currentStatus, provider]);

  useEffect(() => {
    const savedThread = localStorage.getItem(threadStorageKey(provider));
    if (!savedThread) {
      setThreadId(null);
      setEntries([]);
      return;
    }

    setThreadId(savedThread);
    if (currentStatus?.loggedIn) {
      void loadThread(provider, savedThread);
      return;
    }

    const storedHistory = localStorage.getItem(historyStorageKey(provider, savedThread));
    if (storedHistory) {
      try {
        setEntries(normalizeHistory(JSON.parse(storedHistory) as HistoryEntry[]));
      } catch {
        localStorage.removeItem(historyStorageKey(provider, savedThread));
      }
    }
  }, [currentStatus?.loggedIn, provider]);

  useEffect(() => {
    if (!threadId) {
      return;
    }

    localStorage.setItem(historyStorageKey(provider, threadId), JSON.stringify(historyForStorage(entries)));
  }, [entries, provider, threadId]);

  useEffect(() => {
    if (!currentStatus || currentStatus.installed || installing) {
      return;
    }

    const runInstall = async () => {
      setInstalling(true);
      setSetupLogs([]);
      setError(null);

      try {
        const response = await fetch("/api/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider }),
        });

        await consumeJsonLines<InstallStreamEvent>(response, (event) => {
          startTransition(() => {
            switch (event.type) {
              case "install_started":
                setSetupLogs([`$ ${event.command}`]);
                break;
              case "install_log":
                setSetupLogs((current) => [...current, event.text.trimEnd()]);
                break;
              case "install_completed":
                setStatus(event.status);
                break;
              case "error":
                setError(event.message);
                break;
            }
          });
        });

        await refreshStatus(provider);
      } catch (installError) {
        setError(installError instanceof Error ? installError.message : "Install failed.");
      } finally {
        setInstalling(false);
      }
    };

    void runInstall();
  }, [currentStatus, installing, provider]);

  useEffect(() => {
    if (!loginPending || currentStatus?.loggedIn) {
      return;
    }

    const timer = window.setInterval(() => {
      void refreshStatus(provider);
    }, 3000);

    return () => window.clearInterval(timer);
  }, [currentStatus?.loggedIn, loginPending, provider]);

  useEffect(() => {
    if (currentStatus?.loggedIn) {
      setLoginPending(false);
    }
  }, [currentStatus?.loggedIn]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function handleLogin() {
    setError(null);

    try {
      const result = await readJson<LoginStartResponse>("/api/login/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider }),
      });

      if (result.message) {
        setSetupLogs([result.message]);
      }

      if (result.kind === "browser") {
        window.open(result.authUrl, "_blank", "noopener,noreferrer");
      }

      setLoginPending(true);
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : "Login failed.");
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextMessage = message.trim();
    if (!nextMessage || busy) {
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setBusy(true);
    setError(null);
    setMessage("");
    setEntries((current) => [
      ...current,
      {
        kind: "user",
        id: `user-${Date.now()}`,
        text: nextMessage,
      },
    ]);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          model: model || null,
          threadId,
          message: nextMessage,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const failed = (await response.json()) as { error?: string };
        throw new Error(failed.error || "Chat request failed.");
      }

      await consumeJsonLines<ChatStreamEvent>(response, applyStreamEvent);
    } catch (chatError) {
      if (!controller.signal.aborted) {
        setError(chatError instanceof Error ? chatError.message : "Chat failed.");
      }
      setBusy(false);
    }
  }

  function handleNewConversation() {
    abortRef.current?.abort();
    abortRef.current = null;
    if (threadId) {
      localStorage.removeItem(historyStorageKey(provider, threadId));
    }
    localStorage.removeItem(threadStorageKey(provider));
    setBusy(false);
    setError(null);
    setMessage("");
    setThreadId(null);
    setEntries([]);
  }

  function handleModelChange(nextModel: string) {
    if (nextModel === model) {
      return;
    }

    abortRef.current?.abort();
    abortRef.current = null;
    localStorage.setItem(modelStorageKey(provider), nextModel);
    setModel(nextModel);
    handleNewConversation();
  }

  const selectedProvider = providers.find((entry) => entry.id === provider);
  const currentModel = selectedModelOption(currentStatus, model);
  const appReady = Boolean(currentStatus?.installed && currentStatus.loggedIn);

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <div className={styles.brandBlock}>
          <p className={styles.kicker}>Agent Console</p>
          <h1>Multi-agent shell for Codex, Gemini, and Cursor runtimes.</h1>
          <p className={styles.lead}>
            Codex runs through its supported app-server transport. Gemini CLI and Cursor Agent CLI
            run through ACP, so the provider picker can swap runtimes without changing the
            client-side timeline model.
          </p>
        </div>

        <section className={styles.providerSection}>
          <div className={styles.sectionHeader}>
            <span>Provider</span>
            {selectedProvider ? (
              <span className={styles.statusChip}>
                {selectedProvider.available ? "Live" : "Planned"}
              </span>
            ) : null}
          </div>
          <div className={styles.providerGrid}>
            {providers.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={entry.id === provider ? styles.providerCardActive : styles.providerCard}
                onClick={() => setProvider(entry.id)}
                disabled={!entry.available}
              >
                <strong>{entry.label}</strong>
                <span>{entry.description}</span>
              </button>
            ))}
          </div>
        </section>

        <section className={styles.runtimeSection}>
          <div className={styles.sectionHeader}>
            <span>Runtime</span>
            <span className={styles.inlineMeta}>
              {loadingStatus ? "Checking" : currentStatus?.version || "Not installed"}
            </span>
          </div>
          <div className={styles.runtimeCard}>
            <div>
              <p className={styles.runtimeLabel}>Install</p>
              <strong>{currentStatus?.installed ? "Ready" : installing ? "Installing" : "Missing"}</strong>
            </div>
            <div>
              <p className={styles.runtimeLabel}>Login</p>
              <strong>
                {currentStatus?.loggedIn
                  ? currentStatus.account?.email || "Authenticated"
                  : loginPending
                    ? "Waiting"
                    : "Required"}
              </strong>
            </div>
            <div>
              <p className={styles.runtimeLabel}>Plan</p>
              <strong>{currentStatus?.account?.planType || "Unknown"}</strong>
            </div>
          </div>
          {setupLogs.length > 0 ? <pre className={styles.logPanel}>{setupLogs.join("\n")}</pre> : null}
          {!loadingStatus && currentStatus && !currentStatus.installed ? (
            <p className={styles.hint}>The app auto-installs the selected CLI on first load.</p>
          ) : null}
          {!loadingStatus && currentStatus?.installed && !currentStatus.loggedIn ? (
            <div className={styles.loginCard}>
              <p>{selectedProvider?.label || "This provider"} is installed but not authenticated yet.</p>
              <button type="button" className={styles.primaryButton} onClick={handleLogin}>
                {loginButtonLabel(provider)}
              </button>
              <p className={styles.hint}>{loginHint(provider)}</p>
            </div>
          ) : null}
          {statusError ? <p className={styles.errorText}>{statusError}</p> : null}
          {error ? <p className={styles.errorText}>{error}</p> : null}
        </section>

        <section className={styles.modelSection}>
          <div className={styles.sectionHeader}>
            <span>Model</span>
            <span className={styles.inlineMeta}>{currentModel?.label || "Unavailable"}</span>
          </div>
          <div className={styles.modelCard}>
            <label className={styles.modelLabel} htmlFor="provider-model">
              Choose the model used when this provider starts a conversation.
            </label>
            <select
              id="provider-model"
              className={styles.modelSelect}
              value={model}
              onChange={(event) => handleModelChange(event.target.value)}
              disabled={!currentStatus || currentStatus.models.length === 0 || busy}
            >
              {(currentStatus?.models ?? []).map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className={styles.modelMeta}>
              {currentModel?.description ||
                "Changing models starts a fresh conversation so the provider does not resume a thread with mixed model settings."}
            </p>
          </div>
        </section>
      </aside>

      <main className={styles.main}>
        <div className={styles.chatHeader}>
          <div>
            <p className={styles.kicker}>Conversation</p>
            <h2>{selectedProvider?.label || "Agent"} stream</h2>
          </div>
          <div className={styles.headerMeta}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={handleNewConversation}
              disabled={!threadId && entries.length === 0 && !message.trim() && !busy}
            >
              New conversation
            </button>
            <span className={styles.headerChip}>{appReady ? "Ready" : "Setup required"}</span>
            {currentModel ? <span className={styles.headerChip}>{currentModel.label}</span> : null}
            {threadId ? <code className={styles.threadTag}>{threadId.slice(0, 12)}</code> : null}
          </div>
        </div>

        <div className={styles.timeline}>
          {entries.length === 0 ? (
            <div className={styles.emptyState}>
              <p className={styles.emptyTitle}>No turns yet.</p>
              <p className={styles.emptyBody}>
                Once setup is complete, your messages stream reasoning, command output, tool
                progress, and final answers into this timeline.
              </p>
            </div>
          ) : (
            entries.map((entry) => {
              switch (entry.kind) {
                case "user":
                  return (
                    <article key={entry.id} className={styles.userBubble}>
                      <span className={styles.entryLabel}>User</span>
                      <p>{entry.text}</p>
                    </article>
                  );
                case "assistant":
                  return (
                    <article key={entry.id} className={styles.assistantBubble}>
                      <span className={styles.entryLabel}>Assistant</span>
                      <p>{entry.text || (entry.live ? "..." : "")}</p>
                    </article>
                  );
                case "reasoning":
                  return (
                    <article key={entry.id} className={styles.eventCard}>
                      <div className={styles.eventHeader}>
                        <span className={styles.entryLabel}>Reasoning</span>
                        <span className={styles.eventState}>{entry.live ? "streaming" : "done"}</span>
                      </div>
                      {entry.summary ? <p className={styles.reasoningSummary}>{entry.summary}</p> : null}
                      {entry.text ? <pre className={styles.eventBody}>{entry.text}</pre> : null}
                    </article>
                  );
                case "command":
                  return (
                    <article key={entry.id} className={styles.eventCard}>
                      <div className={styles.eventHeader}>
                        <span className={styles.entryLabel}>Command</span>
                        <span className={styles.eventState}>{entry.status}</span>
                      </div>
                      {entry.toolName ? (
                        <p className={styles.commandMeta}>Tool: {entry.toolName}</p>
                      ) : null}
                      <p className={styles.commandMeta}>{entry.cwd}</p>
                      <code className={styles.commandLine}>
                        {entry.command || entry.toolInput || "Waiting for command..."}
                      </code>
                      {entry.toolInput && entry.toolInput !== entry.command ? (
                        <>
                          <span className={styles.eventSubLabel}>Tool Input</span>
                          <pre className={styles.eventBody}>{entry.toolInput}</pre>
                        </>
                      ) : null}
                      <pre className={styles.eventBody}>{entry.output || "Waiting for output..."}</pre>
                    </article>
                  );
                case "tool":
                  return (
                    <article key={entry.id} className={styles.eventCard}>
                      <div className={styles.eventHeader}>
                        <span className={styles.entryLabel}>{toolLabel(entry)}</span>
                        <span className={styles.eventState}>{entry.status}</span>
                      </div>
                      <p className={styles.commandMeta}>{toolMeta(entry)}</p>
                      {entry.input ? (
                        <>
                          <span className={styles.eventSubLabel}>Input</span>
                          <pre className={styles.eventBody}>{entry.input}</pre>
                        </>
                      ) : null}
                      {entry.message ? <p className={styles.toolMessage}>{entry.message}</p> : null}
                      {entry.result ? (
                        <>
                          <span className={styles.eventSubLabel}>Result</span>
                          <pre className={styles.eventBody}>{entry.result}</pre>
                        </>
                      ) : null}
                      {entry.error ? (
                        <>
                          <span className={styles.eventSubLabel}>Error</span>
                          <pre className={styles.eventBody}>{entry.error}</pre>
                        </>
                      ) : null}
                    </article>
                  );
                case "fileChange":
                  return (
                    <article key={entry.id} className={styles.eventCard}>
                      <div className={styles.eventHeader}>
                        <span className={styles.entryLabel}>File Changes</span>
                        <span className={styles.eventState}>{entry.status}</span>
                      </div>
                      <pre className={styles.eventBody}>{fileChangeLabel(entry)}</pre>
                      {entry.output ? (
                        <>
                          <span className={styles.eventSubLabel}>Patch Output</span>
                          <pre className={styles.eventBody}>{entry.output}</pre>
                        </>
                      ) : null}
                      {entry.changes.map((change) =>
                        change.diff ? (
                          <div key={`${entry.id}-${change.path}-${change.kind}`} className={styles.fileChangeBlock}>
                            <p className={styles.commandMeta}>
                              {change.kind.toUpperCase()} {change.path}
                            </p>
                            <pre className={styles.eventBody}>{change.diff}</pre>
                          </div>
                        ) : null,
                      )}
                    </article>
                  );
                case "plan":
                  return (
                    <article key={entry.id} className={styles.eventCard}>
                      <div className={styles.eventHeader}>
                        <span className={styles.entryLabel}>Plan</span>
                        <span className={styles.eventState}>{entry.live ? "live" : "snapshot"}</span>
                      </div>
                      <pre className={styles.eventBody}>
                        {entry.steps ? planSummary(entry.steps) : entry.text}
                      </pre>
                    </article>
                  );
              }
            })
          )}
        </div>

        <form className={styles.composer} onSubmit={handleSubmit}>
          <textarea
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder={
              appReady
                ? "Ask the agent to inspect, edit, or explain this workspace..."
                : "Finish install and login before chatting."
            }
            disabled={!appReady || busy}
            rows={4}
          />
          <div className={styles.composerFooter}>
            <p className={styles.hint}>
              Workspace root: <code>/Users/treeee/Downloads/projects/acp-demo/codex-chat</code>
            </p>
            <button
              type="submit"
              className={styles.primaryButton}
              disabled={!appReady || busy || !message.trim()}
            >
              {busy ? "Streaming..." : "Send"}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
