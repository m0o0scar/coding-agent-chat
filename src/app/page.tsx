"use client";

import {
  startTransition,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";

import type {
  AgentAuthRequest,
  AgentAuthResponse,
  ConversationDetail,
  ConversationEntry,
  ConversationMessageRequest,
  ConversationStreamEvent,
  ConversationSummary,
  ImportedAgentDetail,
  ImportedAgentSummary,
  OAuthCredentialInput,
  RenderedPart,
  SecuritySchemeSnapshot,
} from "@/lib/types";

import styles from "./page.module.css";

type UiEntry = ConversationEntry & { live?: boolean };

const SELECTED_AGENT_KEY = "codex-chat.a2a.agent";

function selectedConversationKey(agentId: string) {
  return `codex-chat.a2a.context.${agentId}`;
}

function cleanupLegacyStorage() {
  const keys = Object.keys(localStorage);
  for (const key of keys) {
    if (
      key.startsWith("codex-chat.thread.") ||
      key.startsWith("codex-chat.history.") ||
      key.startsWith("codex-chat.model.")
    ) {
      localStorage.removeItem(key);
    }
  }
}

async function readJson<T>(input: RequestInfo | URL, init?: RequestInit) {
  const response = await fetch(input, init);
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };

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

function normalizeEntries(entries: ConversationEntry[]) {
  return entries.map((entry) => ({ ...entry, live: false })) as UiEntry[];
}

function schemeLabel(scheme: SecuritySchemeSnapshot) {
  switch (scheme.type) {
    case "apiKey":
      return `API Key (${scheme.in})`;
    case "http":
      return `HTTP ${scheme.scheme}`;
    case "oauth2":
      return "OAuth 2.0";
    case "openIdConnect":
      return "OpenID Connect";
    case "mutualTLS":
      return "mTLS";
  }
}

function initialRequirementIndex(agent: ImportedAgentDetail | null) {
  if (!agent || agent.card.securityRequirements.length === 0) {
    return 0;
  }

  const selected = agent.auth.selectedRequirementSchemeIds;
  const index = agent.card.securityRequirements.findIndex(
    (requirement) =>
      requirement.schemeIds.length === selected.length &&
      requirement.schemeIds.every((schemeId) => selected.includes(schemeId)),
  );

  return index >= 0 ? index : 0;
}

function formatRelativeTime(value: string) {
  const date = new Date(value);
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const diffMinutes = Math.round((date.getTime() - Date.now()) / 60_000);

  if (Math.abs(diffMinutes) < 60) {
    return formatter.format(diffMinutes, "minute");
  }

  const diffHours = Math.round(diffMinutes / 60);
  if (Math.abs(diffHours) < 48) {
    return formatter.format(diffHours, "hour");
  }

  return date.toLocaleString();
}

function fileHref(part: Extract<RenderedPart, { kind: "file" }>) {
  if (part.uri) {
    return part.uri;
  }

  if (!part.bytes) {
    return null;
  }

  const mimeType = part.mimeType || "application/octet-stream";
  return `data:${mimeType};base64,${part.bytes}`;
}

function conversationTitle(conversation: ConversationSummary) {
  return conversation.title.trim() || "Untitled conversation";
}

const AGENT_IMPORT_EXAMPLES = [
  {
    label: "Gemini via Google ADK (local)",
    url: "http://localhost:8001/.well-known/agent-card.json",
    note: "Official Google ADK A2A quickstarts expose Gemini-backed demo agents here by default.",
  },
  {
    label: "Any hosted A2A agent",
    url: "https://agent.example.com/.well-known/agent-card.json",
    note: "The A2A spec standardizes the well-known Agent Card path at `/.well-known/agent-card.json`.",
  },
] as const;

export default function Home() {
  const [agents, setAgents] = useState<ImportedAgentSummary[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<ImportedAgentDetail | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [selectedContextId, setSelectedContextId] = useState<string | null>(null);
  const [entries, setEntries] = useState<UiEntry[]>([]);
  const [latestTaskId, setLatestTaskId] = useState<string | null>(null);
  const [latestState, setLatestState] = useState<ConversationDetail["latestState"]>(null);
  const [message, setMessage] = useState("");
  const [importUrl, setImportUrl] = useState("");
  const [importLabel, setImportLabel] = useState("");
  const [authSchemeId, setAuthSchemeId] = useState("");
  const [authRequirementIndex, setAuthRequirementIndex] = useState(0);
  const [apiKeyValue, setApiKeyValue] = useState("");
  const [httpToken, setHttpToken] = useState("");
  const [httpUsername, setHttpUsername] = useState("");
  const [httpPassword, setHttpPassword] = useState("");
  const [oauthFlow, setOauthFlow] = useState("authorizationCode");
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthScopes, setOauthScopes] = useState("");
  const [oauthUsername, setOauthUsername] = useState("");
  const [oauthPassword, setOauthPassword] = useState("");
  const [mtlsCert, setMtlsCert] = useState("");
  const [mtlsKey, setMtlsKey] = useState("");
  const [mtlsCa, setMtlsCa] = useState("");
  const [mtlsPassphrase, setMtlsPassphrase] = useState("");
  const [loadingAgents, setLoadingAgents] = useState(true);
  const [loadingConversation, setLoadingConversation] = useState(false);
  const [busy, setBusy] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const selectedScheme = useMemo(
    () =>
      selectedAgent?.card.securitySchemes.find((scheme) => scheme.id === authSchemeId) ?? null,
    [authSchemeId, selectedAgent],
  );

  const loadAgents = useEffectEvent(async () => {
    setLoadingAgents(true);

    try {
      const data = await readJson<{ agents: ImportedAgentSummary[] }>("/api/agents");
      setAgents(data.agents);

      const storedAgentId = localStorage.getItem(SELECTED_AGENT_KEY);
      const nextAgentId =
        (storedAgentId && data.agents.some((agent) => agent.id === storedAgentId)
          ? storedAgentId
          : data.agents[0]?.id) ?? null;
      setSelectedAgentId(nextAgentId);
      if (!nextAgentId) {
        setSelectedAgent(null);
        setConversations([]);
        setSelectedContextId(null);
        setEntries([]);
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Failed to load agents.");
    } finally {
      setLoadingAgents(false);
    }
  });

  const loadAgentDetail = useEffectEvent(async (agentId: string) => {
    try {
      const agent = await readJson<ImportedAgentDetail>(`/api/agents/${agentId}`);
      setSelectedAgent(agent);
      const nextRequirementIndex = initialRequirementIndex(agent);
      setAuthRequirementIndex(nextRequirementIndex);
      setAuthSchemeId(
        agent.auth.selectedRequirementSchemeIds[0] ||
          agent.card.securityRequirements[nextRequirementIndex]?.schemeIds[0] ||
          agent.card.securitySchemes[0]?.id ||
          "",
      );
    } catch (loadError) {
      setSelectedAgent(null);
      setError(loadError instanceof Error ? loadError.message : "Failed to load agent.");
    }
  });

  const loadConversations = useEffectEvent(async (agentId: string) => {
    const data = await readJson<{ conversations: ConversationSummary[] }>(
      `/api/conversations?agentId=${agentId}`,
    );
    setConversations(data.conversations);

    const storedContextId = localStorage.getItem(selectedConversationKey(agentId));
    const nextContextId =
      (storedContextId &&
      data.conversations.some((conversation) => conversation.contextId === storedContextId)
        ? storedContextId
        : data.conversations[0]?.contextId) ?? null;

    setSelectedContextId(nextContextId);
  });

  const loadConversation = useEffectEvent(async (agentId: string, contextId: string) => {
    setLoadingConversation(true);

    try {
      const detail = await readJson<ConversationDetail>(
        `/api/conversations/${contextId}?agentId=${agentId}`,
      );

      startTransition(() => {
        setEntries(normalizeEntries(detail.entries));
        setLatestTaskId(detail.latestTaskId);
        setLatestState(detail.latestState);
      });
    } catch (loadError) {
      setEntries([]);
      setLatestTaskId(null);
      setLatestState(null);
      setError(loadError instanceof Error ? loadError.message : "Failed to load conversation.");
    } finally {
      setLoadingConversation(false);
    }
  });

  async function refreshAgentsNow(preferredAgentId?: string | null) {
    const data = await readJson<{ agents: ImportedAgentSummary[] }>("/api/agents");
    setAgents(data.agents);

    const storedAgentId = localStorage.getItem(SELECTED_AGENT_KEY);
    const nextAgentId =
      (preferredAgentId && data.agents.some((agent) => agent.id === preferredAgentId)
        ? preferredAgentId
        : storedAgentId && data.agents.some((agent) => agent.id === storedAgentId)
        ? storedAgentId
        : data.agents[0]?.id) ?? null;
    setSelectedAgentId(nextAgentId);
  }

  async function refreshAgentDetailNow(agentId: string) {
    const agent = await readJson<ImportedAgentDetail>(`/api/agents/${agentId}`);
    setSelectedAgent(agent);
    const nextRequirementIndex = initialRequirementIndex(agent);
    setAuthRequirementIndex(nextRequirementIndex);
    setAuthSchemeId(
      agent.auth.selectedRequirementSchemeIds[0] ||
        agent.card.securityRequirements[nextRequirementIndex]?.schemeIds[0] ||
        agent.card.securitySchemes[0]?.id ||
        "",
    );
  }

  async function refreshConversationsNow(agentId: string) {
    const data = await readJson<{ conversations: ConversationSummary[] }>(
      `/api/conversations?agentId=${agentId}`,
    );
    setConversations(data.conversations);
  }

  async function refreshConversationNow(agentId: string, contextId: string) {
    const detail = await readJson<ConversationDetail>(
      `/api/conversations/${contextId}?agentId=${agentId}`,
    );
    startTransition(() => {
      setEntries(normalizeEntries(detail.entries));
      setLatestTaskId(detail.latestTaskId);
      setLatestState(detail.latestState);
    });
  }

  function applyStreamEvent(event: ConversationStreamEvent) {
    startTransition(() => {
      switch (event.type) {
        case "conversation_ready":
          setSelectedContextId(event.contextId);
          localStorage.setItem(selectedConversationKey(event.agentId), event.contextId);
          return;
        case "task_started":
          setLatestTaskId(event.taskId);
          setLatestState(event.state);
          return;
        case "message_delta":
          setEntries((current) => {
            const existing = current.find(
              (entry) => entry.id === event.itemId && entry.kind === "agentMessage",
            );

            if (!existing) {
              return [
                ...current,
                {
                  kind: "agentMessage",
                  id: event.itemId,
                  taskId: event.taskId,
                  timestamp: null,
                  text: event.delta,
                  parts: [{ kind: "text", text: event.delta }],
                  live: true,
                },
              ];
            }

            return current.map((entry) =>
              entry.id === event.itemId && entry.kind === "agentMessage"
                ? {
                    ...entry,
                    text: entry.text + event.delta,
                    parts: [...entry.parts, { kind: "text", text: event.delta }],
                    live: true,
                  }
                : entry,
            );
          });
          return;
        case "task_status":
          setLatestTaskId(event.taskId);
          setLatestState(event.state);
          setEntries((current) => [
            ...current,
            {
              kind: "taskStatus",
              id: `status:${event.taskId}:${event.state}:${event.timestamp ?? Date.now().toString()}`,
              taskId: event.taskId,
              state: event.state,
              message: event.message,
              timestamp: event.timestamp,
              final: event.final,
              live: !event.final,
            },
          ]);
          return;
        case "artifact_update":
          setEntries((current) => {
            const entryId = `artifact:${event.taskId}:${event.artifactId}`;
            const existing = current.find(
              (entry) => entry.id === entryId && entry.kind === "artifact",
            );
            const nextEntry: UiEntry = {
              kind: "artifact",
              id: entryId,
              taskId: event.taskId,
              artifactId: event.artifactId,
              name: event.name,
              description: event.description,
              parts:
                event.append && existing && existing.kind === "artifact"
                  ? [...existing.parts, ...event.parts]
                  : event.parts,
              append: event.append,
              lastChunk: event.lastChunk,
              live: !event.lastChunk,
            };

            if (!existing) {
              return [...current, nextEntry];
            }

            return current.map((entry) => (entry.id === entryId ? nextEntry : entry));
          });
          return;
        case "input_required":
        case "auth_required":
          setLatestTaskId(event.taskId);
          setLatestState(event.type === "input_required" ? "input-required" : "auth-required");
          setEntries((current) => {
            const entryId = `system:${event.taskId}:${event.type}`;
            const nextEntry: UiEntry = {
              kind: "system",
              id: entryId,
              taskId: event.taskId,
              code: event.type === "input_required" ? "input-required" : "auth-required",
              title: event.type === "input_required" ? "Input required" : "Authentication required",
              text:
                event.message ||
                (event.type === "input_required"
                  ? "The agent is waiting for more input."
                  : "The agent requires additional authentication."),
              timestamp: new Date().toISOString(),
              live: false,
            };

            if (!current.some((entry) => entry.id === entryId)) {
              return [...current, nextEntry];
            }

            return current.map((entry) => (entry.id === entryId ? nextEntry : entry));
          });
          return;
        case "task_completed":
          setBusy(false);
          setLatestState(event.state);
          setEntries((current) =>
            current.map((entry) =>
              "live" in entry && entry.live ? { ...entry, live: false } : entry,
            ),
          );
          if (selectedAgentId && event.contextId) {
            void refreshConversationsNow(selectedAgentId);
            void refreshConversationNow(selectedAgentId, event.contextId);
          }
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
    cleanupLegacyStorage();
    void loadAgents();
  }, []);

  useEffect(() => {
    if (!selectedAgentId) {
      setSelectedAgent(null);
      setConversations([]);
      setSelectedContextId(null);
      setEntries([]);
      return;
    }

    localStorage.setItem(SELECTED_AGENT_KEY, selectedAgentId);
    void loadAgentDetail(selectedAgentId);
    void loadConversations(selectedAgentId);
  }, [selectedAgentId]);

  useEffect(() => {
    if (!selectedAgentId || !selectedContextId) {
      setEntries([]);
      setLatestTaskId(null);
      setLatestState(null);
      return;
    }

    localStorage.setItem(selectedConversationKey(selectedAgentId), selectedContextId);
    void loadConversation(selectedAgentId, selectedContextId);
  }, [selectedAgentId, selectedContextId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function handleImport(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!importUrl.trim() || importing) {
      return;
    }

    setImporting(true);
    setError(null);
    setNotice(null);

    try {
      const agent = await readJson<ImportedAgentDetail>("/api/agents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: importUrl.trim(),
          label: importLabel.trim() || null,
        }),
      });

      setImportUrl("");
      setImportLabel("");
      setSelectedAgentId(agent.id);
      setNotice(`Imported ${agent.card.name}.`);
      await refreshAgentsNow(agent.id);
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Import failed.");
    } finally {
      setImporting(false);
    }
  }

  async function handleDeleteAgent() {
    if (!selectedAgentId) {
      return;
    }

    setError(null);
    setNotice(null);

    try {
      await readJson<{ ok: true }>(`/api/agents/${selectedAgentId}`, {
        method: "DELETE",
      });
      localStorage.removeItem(selectedConversationKey(selectedAgentId));
      if (localStorage.getItem(SELECTED_AGENT_KEY) === selectedAgentId) {
        localStorage.removeItem(SELECTED_AGENT_KEY);
      }
      setNotice("Agent removed.");
      await refreshAgentsNow(null);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Delete failed.");
    }
  }

  async function handleAuthenticate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!selectedAgent || !authSchemeId || authBusy) {
      return;
    }

    const payload: AgentAuthRequest = {
      schemeId: authSchemeId,
      requirementIndex: authRequirementIndex,
      credentials: null,
    };

    switch (selectedScheme?.type) {
      case "apiKey":
        payload.credentials = { value: apiKeyValue };
        break;
      case "http":
        payload.credentials =
          selectedScheme.scheme.toLowerCase() === "basic"
            ? { username: httpUsername, password: httpPassword }
            : { token: httpToken };
        break;
      case "oauth2":
        payload.credentials = {
          grantType: oauthFlow as OAuthCredentialInput["grantType"],
          clientId: oauthClientId,
          clientSecret: oauthClientSecret,
          scopes: oauthScopes
            .split(",")
            .map((scope) => scope.trim())
            .filter(Boolean),
          username: oauthUsername,
          password: oauthPassword,
        };
        break;
      case "openIdConnect":
        payload.credentials = {
          clientId: oauthClientId,
          clientSecret: oauthClientSecret,
          scopes: oauthScopes
            .split(",")
            .map((scope) => scope.trim())
            .filter(Boolean),
        };
        break;
      case "mutualTLS":
        payload.credentials = {
          cert: mtlsCert,
          key: mtlsKey,
          ca: mtlsCa || null,
          passphrase: mtlsPassphrase || null,
        };
        break;
    }

    setAuthBusy(true);
    setError(null);
    setNotice(null);

    try {
      const result = await readJson<AgentAuthResponse>(`/api/agents/${selectedAgent.id}/auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (result.kind === "redirect") {
        window.open(result.authUrl, "_blank", "noopener,noreferrer");
        setNotice(result.message);
        window.setTimeout(() => {
          void refreshAgentDetailNow(selectedAgent.id);
          void refreshAgentsNow(selectedAgent.id);
        }, 2500);
      } else {
        setSelectedAgent(result.agent);
        setNotice("Authentication updated.");
        await refreshAgentsNow(selectedAgent.id);
      }
    } catch (authError) {
      setError(authError instanceof Error ? authError.message : "Authentication failed.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSubmitMessage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedAgentId || !message.trim() || busy) {
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const contextId = selectedContextId || "new";
    const nextMessage = message.trim();
    const taskId =
      latestState === "input-required" ||
      latestState === "auth-required" ||
      latestState === "working" ||
      latestState === "submitted"
        ? latestTaskId
        : null;

    setBusy(true);
    setError(null);
    setNotice(null);
    setMessage("");
    setEntries((current) => [
      ...current,
      {
        kind: "userMessage",
        id: `local-user-${Date.now()}`,
        taskId,
        timestamp: new Date().toISOString(),
        text: nextMessage,
      },
    ]);

    try {
      const response = await fetch(`/api/conversations/${contextId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agentId: selectedAgentId,
          message: nextMessage,
          taskId,
        } satisfies ConversationMessageRequest),
        signal: controller.signal,
      });

      if (!response.ok) {
        const failed = (await response.json()) as { error?: string };
        throw new Error(failed.error || "Message request failed.");
      }

      await consumeJsonLines<ConversationStreamEvent>(response, applyStreamEvent);
    } catch (sendError) {
      if (!controller.signal.aborted) {
        setBusy(false);
        setError(sendError instanceof Error ? sendError.message : "Message failed.");
      }
    }
  }

  async function handleCancelTask() {
    if (!selectedAgentId || !latestTaskId) {
      return;
    }

    try {
      await readJson<{ ok: true }>(
        `/api/tasks/${latestTaskId}/cancel?agentId=${selectedAgentId}`,
        {
          method: "POST",
        },
      );
      setBusy(false);
      if (selectedContextId) {
        await refreshConversationNow(selectedAgentId, selectedContextId);
      }
    } catch (cancelError) {
      setError(cancelError instanceof Error ? cancelError.message : "Cancel failed.");
    }
  }

  const composerDisabled = !selectedAgentId || busy || !selectedAgent?.auth.authenticated && selectedAgent?.card.securityRequirements.length;
  const inputModeNote =
    selectedAgent &&
    !selectedAgent.card.defaultInputModes.includes("text/plain") &&
    selectedAgent.card.defaultInputModes.length > 0
      ? `This agent prefers ${selectedAgent.card.defaultInputModes.join(", ")}. The v1 composer only sends text/plain.`
      : null;

  return (
    <div className={styles.shell}>
      <aside className={styles.sidebar}>
        <section className={styles.heroCard}>
          <p className={styles.eyebrow}>A2A Console</p>
          <h1>Import agents by card, authenticate against their declared schemes, and work directly with tasks and artifacts.</h1>
          <p className={styles.heroBody}>
            The product now treats A2A agents as first-class. There is no provider picker, local CLI setup, or model switcher anymore.
          </p>
        </section>

        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <h2>Add Agent</h2>
            <span>{loadingAgents ? "Loading" : `${agents.length} imported`}</span>
          </div>
          <form className={styles.stack} onSubmit={handleImport}>
            <label className={styles.field}>
              <span>Agent URL or Agent Card URL</span>
              <input
                value={importUrl}
                onChange={(event) => setImportUrl(event.target.value)}
                placeholder="https://agent.example.com"
              />
            </label>
            <label className={styles.field}>
              <span>Custom label</span>
              <input
                value={importLabel}
                onChange={(event) => setImportLabel(event.target.value)}
                placeholder="Optional"
              />
            </label>
            <button type="submit" className={styles.primaryButton} disabled={importing}>
              {importing ? "Importing" : "Import agent"}
            </button>
          </form>
          <div className={styles.exampleBlock}>
            <p className={styles.exampleTitle}>Common examples</p>
            <div className={styles.exampleList}>
              {AGENT_IMPORT_EXAMPLES.map((example) => (
                <button
                  key={example.label}
                  type="button"
                  className={styles.exampleButton}
                  onClick={() => setImportUrl(example.url)}
                >
                  <strong>{example.label}</strong>
                  <code>{example.url}</code>
                  <span>{example.note}</span>
                </button>
              ))}
            </div>
            <p className={styles.hint}>
              Gemini does not have one public A2A URL to paste here. In practice you import the
              Agent Card for the Gemini-backed agent deployment you run or receive from a provider.
            </p>
          </div>
        </section>

        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <h2>Imported Agents</h2>
            <span>{agents.length > 0 ? "Select one" : "None yet"}</span>
          </div>
          <div className={styles.agentList}>
            {agents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                className={agent.id === selectedAgentId ? styles.agentCardActive : styles.agentCard}
                onClick={() => setSelectedAgentId(agent.id)}
              >
                <strong>{agent.label}</strong>
                <span>{agent.card.name}</span>
                <small>
                  {agent.transport} · {agent.auth.authenticated ? "Authenticated" : "Auth pending"}
                </small>
              </button>
            ))}
          </div>
        </section>

        {selectedAgent ? (
          <section className={styles.panel}>
            <div className={styles.panelHeader}>
              <h2>{selectedAgent.label}</h2>
              <div className={styles.inlineActions}>
                <span className={styles.statusPill}>
                  {selectedAgent.auth.authenticated ? "Ready" : "Auth required"}
                </span>
                <button type="button" className={styles.ghostButton} onClick={handleDeleteAgent}>
                  Remove
                </button>
              </div>
            </div>
            <div className={styles.agentMeta}>
              <p>{selectedAgent.card.description}</p>
              <div className={styles.metaGrid}>
                <div>
                  <span>Version</span>
                  <strong>{selectedAgent.card.version}</strong>
                </div>
                <div>
                  <span>Protocol</span>
                  <strong>{selectedAgent.card.protocolVersion}</strong>
                </div>
                <div>
                  <span>Transport</span>
                  <strong>{selectedAgent.transport}</strong>
                </div>
                <div>
                  <span>Extended card</span>
                  <strong>{selectedAgent.hasExtendedCard ? "Loaded" : selectedAgent.card.supportsAuthenticatedExtendedCard ? "Available" : "Not advertised"}</strong>
                </div>
              </div>
              <div className={styles.tags}>
                {selectedAgent.card.defaultInputModes.map((mode) => (
                  <span key={mode} className={styles.tag}>{mode}</span>
                ))}
                {selectedAgent.card.defaultOutputModes.map((mode) => (
                  <span key={mode} className={styles.tagMuted}>{mode}</span>
                ))}
              </div>
            </div>

            <div className={styles.subsection}>
              <div className={styles.subsectionHeader}>
                <h3>Security</h3>
                <span>{selectedAgent.card.securitySchemes.length} schemes</span>
              </div>
              {selectedAgent.card.securitySchemes.length === 0 ? (
                <p className={styles.hint}>This agent does not advertise any security requirements.</p>
              ) : (
                <form className={styles.stack} onSubmit={handleAuthenticate}>
                  {selectedAgent.card.securityRequirements.length > 0 ? (
                    <label className={styles.field}>
                      <span>Requirement set</span>
                      <select
                        value={authRequirementIndex}
                        onChange={(event) => {
                          const nextIndex = Number(event.target.value);
                          setAuthRequirementIndex(nextIndex);
                          setAuthSchemeId(
                            selectedAgent.card.securityRequirements[nextIndex]?.schemeIds[0] || "",
                          );
                        }}
                      >
                        {selectedAgent.card.securityRequirements.map((requirement, index) => (
                          <option key={`${requirement.schemeIds.join("-")}-${index}`} value={index}>
                            {requirement.schemeIds.join(" + ")}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}

                  <label className={styles.field}>
                    <span>Scheme</span>
                    <select value={authSchemeId} onChange={(event) => setAuthSchemeId(event.target.value)}>
                      {selectedAgent.card.securitySchemes.map((scheme) => (
                        <option key={scheme.id} value={scheme.id}>
                          {scheme.id} · {schemeLabel(scheme)}
                        </option>
                      ))}
                    </select>
                  </label>

                  {selectedScheme?.type === "apiKey" ? (
                    <label className={styles.field}>
                      <span>API key</span>
                      <input
                        value={apiKeyValue}
                        onChange={(event) => setApiKeyValue(event.target.value)}
                        placeholder={selectedScheme.name}
                      />
                    </label>
                  ) : null}

                  {selectedScheme?.type === "http" && selectedScheme.scheme.toLowerCase() === "basic" ? (
                    <>
                      <label className={styles.field}>
                        <span>Username</span>
                        <input value={httpUsername} onChange={(event) => setHttpUsername(event.target.value)} />
                      </label>
                      <label className={styles.field}>
                        <span>Password</span>
                        <input
                          type="password"
                          value={httpPassword}
                          onChange={(event) => setHttpPassword(event.target.value)}
                        />
                      </label>
                    </>
                  ) : null}

                  {selectedScheme?.type === "http" && selectedScheme.scheme.toLowerCase() !== "basic" ? (
                    <label className={styles.field}>
                      <span>{selectedScheme.scheme} token</span>
                      <input value={httpToken} onChange={(event) => setHttpToken(event.target.value)} />
                    </label>
                  ) : null}

                  {selectedScheme?.type === "oauth2" ? (
                    <>
                      <label className={styles.field}>
                        <span>Flow</span>
                        <select value={oauthFlow} onChange={(event) => setOauthFlow(event.target.value)}>
                          {selectedScheme.availableFlows.map((flow) => (
                            <option key={flow} value={flow}>{flow}</option>
                          ))}
                        </select>
                      </label>
                      <label className={styles.field}>
                        <span>Client ID</span>
                        <input value={oauthClientId} onChange={(event) => setOauthClientId(event.target.value)} />
                      </label>
                      <label className={styles.field}>
                        <span>Client secret</span>
                        <input
                          type="password"
                          value={oauthClientSecret}
                          onChange={(event) => setOauthClientSecret(event.target.value)}
                        />
                      </label>
                      <label className={styles.field}>
                        <span>Scopes</span>
                        <input
                          value={oauthScopes}
                          onChange={(event) => setOauthScopes(event.target.value)}
                          placeholder={selectedScheme.scopes.join(", ")}
                        />
                      </label>
                      {oauthFlow === "password" ? (
                        <>
                          <label className={styles.field}>
                            <span>Username</span>
                            <input value={oauthUsername} onChange={(event) => setOauthUsername(event.target.value)} />
                          </label>
                          <label className={styles.field}>
                            <span>Password</span>
                            <input
                              type="password"
                              value={oauthPassword}
                              onChange={(event) => setOauthPassword(event.target.value)}
                            />
                          </label>
                        </>
                      ) : null}
                    </>
                  ) : null}

                  {selectedScheme?.type === "openIdConnect" ? (
                    <>
                      <label className={styles.field}>
                        <span>Client ID</span>
                        <input value={oauthClientId} onChange={(event) => setOauthClientId(event.target.value)} />
                      </label>
                      <label className={styles.field}>
                        <span>Client secret</span>
                        <input
                          type="password"
                          value={oauthClientSecret}
                          onChange={(event) => setOauthClientSecret(event.target.value)}
                        />
                      </label>
                      <label className={styles.field}>
                        <span>Scopes</span>
                        <input
                          value={oauthScopes}
                          onChange={(event) => setOauthScopes(event.target.value)}
                          placeholder="openid, profile, email"
                        />
                      </label>
                    </>
                  ) : null}

                  {selectedScheme?.type === "mutualTLS" ? (
                    <>
                      <label className={styles.field}>
                        <span>Certificate PEM</span>
                        <textarea value={mtlsCert} onChange={(event) => setMtlsCert(event.target.value)} />
                      </label>
                      <label className={styles.field}>
                        <span>Private key PEM</span>
                        <textarea value={mtlsKey} onChange={(event) => setMtlsKey(event.target.value)} />
                      </label>
                      <label className={styles.field}>
                        <span>CA bundle PEM</span>
                        <textarea value={mtlsCa} onChange={(event) => setMtlsCa(event.target.value)} />
                      </label>
                      <label className={styles.field}>
                        <span>Passphrase</span>
                        <input
                          type="password"
                          value={mtlsPassphrase}
                          onChange={(event) => setMtlsPassphrase(event.target.value)}
                        />
                      </label>
                    </>
                  ) : null}

                  <button type="submit" className={styles.primaryButton} disabled={authBusy}>
                    {authBusy ? "Saving" : "Apply authentication"}
                  </button>
                </form>
              )}
            </div>

            <div className={styles.subsection}>
              <div className={styles.subsectionHeader}>
                <h3>Skills</h3>
                <span>{selectedAgent.card.skills.length}</span>
              </div>
              <div className={styles.skillList}>
                {selectedAgent.card.skills.map((skill) => (
                  <article key={skill.id} className={styles.skillCard}>
                    <strong>{skill.name}</strong>
                    <p>{skill.description}</p>
                    <small>{skill.tags.join(" · ")}</small>
                  </article>
                ))}
              </div>
            </div>
          </section>
        ) : null}
      </aside>

      <main className={styles.main}>
        <section className={styles.conversationRail}>
          <div className={styles.panelHeader}>
            <h2>Contexts</h2>
            <span>{conversations.length}</span>
          </div>
          <div className={styles.contextList}>
            <button
              type="button"
              className={!selectedContextId ? styles.contextCardActive : styles.contextCard}
              onClick={() => {
                setSelectedContextId(null);
                setEntries([]);
                setLatestTaskId(null);
                setLatestState(null);
              }}
            >
              <strong>New conversation</strong>
              <span>Start fresh with the selected agent.</span>
            </button>

            {conversations.map((conversation) => (
              <button
                key={conversation.contextId}
                type="button"
                className={
                  conversation.contextId === selectedContextId
                    ? styles.contextCardActive
                    : styles.contextCard
                }
                onClick={() => setSelectedContextId(conversation.contextId)}
              >
                <strong>{conversationTitle(conversation)}</strong>
                <span>{conversation.latestState || "idle"}</span>
                <small>{formatRelativeTime(conversation.updatedAt)}</small>
              </button>
            ))}
          </div>
        </section>

        <section className={styles.workspace}>
          <div className={styles.workspaceHeader}>
            <div>
              <p className={styles.eyebrow}>Conversation</p>
              <h2>{selectedAgent?.card.name || "Select an agent"}</h2>
              <p className={styles.workspaceMeta}>
                {selectedContextId ? `Context ${selectedContextId.slice(0, 12)}` : "New context"}
                {latestState ? ` · ${latestState}` : ""}
              </p>
            </div>
            <div className={styles.inlineActions}>
              {latestTaskId && busy ? (
                <button type="button" className={styles.secondaryButton} onClick={handleCancelTask}>
                  Cancel task
                </button>
              ) : null}
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => {
                  setSelectedContextId(null);
                  setEntries([]);
                  setLatestTaskId(null);
                  setLatestState(null);
                }}
              >
                New context
              </button>
            </div>
          </div>

          {notice ? <p className={styles.notice}>{notice}</p> : null}
          {error ? <p className={styles.error}>{error}</p> : null}
          {inputModeNote ? <p className={styles.hint}>{inputModeNote}</p> : null}

          <div className={styles.timeline}>
            {loadingConversation ? (
              <div className={styles.emptyState}>
                <p>Loading conversation…</p>
              </div>
            ) : entries.length === 0 ? (
              <div className={styles.emptyState}>
                <p className={styles.emptyTitle}>No messages yet.</p>
                <p className={styles.emptyBody}>
                  Import an agent, complete any required authentication, and start a context to see A2A task events and artifacts here.
                </p>
              </div>
            ) : (
              entries.map((entry) => {
                switch (entry.kind) {
                  case "userMessage":
                    return (
                      <article key={entry.id} className={styles.userBubble}>
                        <span className={styles.entryLabel}>User</span>
                        <p>{entry.text}</p>
                      </article>
                    );
                  case "agentMessage":
                    return (
                      <article key={entry.id} className={styles.agentBubble}>
                        <div className={styles.eventHeader}>
                          <span className={styles.entryLabel}>Agent</span>
                          <span className={styles.eventState}>{entry.live ? "streaming" : "message"}</span>
                        </div>
                        {entry.text ? <p>{entry.text}</p> : null}
                        {entry.parts
                          .filter((part) => part.kind !== "text")
                          .map((part, index) => (
                            <div key={`${entry.id}-${index}`} className={styles.partBlock}>
                              {part.kind === "data" ? (
                                <pre>{JSON.stringify(part.data, null, 2)}</pre>
                              ) : (
                                (() => {
                                  const href = fileHref(part);
                                  return href ? (
                                    <a
                                      href={href}
                                      target="_blank"
                                      rel="noreferrer"
                                      className={styles.fileLink}
                                    >
                                      {part.name || part.uri || "Open file"}
                                    </a>
                                  ) : (
                                    <span>{part.name || "Inline file payload"}</span>
                                  );
                                })()
                              )}
                            </div>
                          ))}
                      </article>
                    );
                  case "taskStatus":
                    return (
                      <article key={entry.id} className={styles.eventCard}>
                        <div className={styles.eventHeader}>
                          <span className={styles.entryLabel}>Task status</span>
                          <span className={styles.eventState}>{entry.state}</span>
                        </div>
                        {entry.message ? <p>{entry.message}</p> : null}
                        {entry.timestamp ? <small>{new Date(entry.timestamp).toLocaleString()}</small> : null}
                      </article>
                    );
                  case "artifact":
                    return (
                      <article key={entry.id} className={styles.eventCard}>
                        <div className={styles.eventHeader}>
                          <span className={styles.entryLabel}>Artifact</span>
                          <span className={styles.eventState}>{entry.artifactId}</span>
                        </div>
                        <p className={styles.workspaceMeta}>
                          {entry.name || "Untitled artifact"}
                          {entry.description ? ` · ${entry.description}` : ""}
                        </p>
                        <div className={styles.partStack}>
                          {entry.parts.map((part, index) => (
                            <div key={`${entry.id}-${index}`} className={styles.partBlock}>
                              {part.kind === "text" ? <pre>{part.text}</pre> : null}
                              {part.kind === "data" ? <pre>{JSON.stringify(part.data, null, 2)}</pre> : null}
                              {part.kind === "file" ? (
                                (() => {
                                  const href = fileHref(part);
                                  return href ? (
                                    <a
                                      href={href}
                                      target="_blank"
                                      rel="noreferrer"
                                      className={styles.fileLink}
                                    >
                                      {part.name || part.uri || "Open file"}
                                    </a>
                                  ) : (
                                    <span>{part.name || "Inline file payload"}</span>
                                  );
                                })()
                              ) : null}
                            </div>
                          ))}
                        </div>
                      </article>
                    );
                  case "system":
                    return (
                      <article key={entry.id} className={styles.systemCard}>
                        <div className={styles.eventHeader}>
                          <span className={styles.entryLabel}>{entry.title}</span>
                          <span className={styles.eventState}>{entry.code}</span>
                        </div>
                        <p>{entry.text}</p>
                      </article>
                    );
                }
              })
            )}
          </div>

          <form className={styles.composer} onSubmit={handleSubmitMessage}>
            <textarea
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={
                selectedAgent
                  ? "Send a text/plain message to the selected agent..."
                  : "Select an imported agent first."
              }
              disabled={!selectedAgentId || busy}
            />
            <div className={styles.composerFooter}>
              <p className={styles.hint}>
                v1 sends text only. Data and file outputs are rendered when the agent returns them.
              </p>
              <button type="submit" className={styles.primaryButton} disabled={Boolean(composerDisabled) || !message.trim()}>
                {busy ? "Streaming" : "Send"}
              </button>
            </div>
          </form>
        </section>
      </main>
    </div>
  );
}
