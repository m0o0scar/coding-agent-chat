import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { AgentCard } from "@a2a-js/sdk";

import type {
  ConversationDetail,
  ConversationEntry,
  ConversationSummary,
  ImportedAgentDetail,
  SupportedTransport,
  TaskState,
} from "@/lib/types";

import { snapshotAgentCard, summarizeAuthState } from "./agent-card";

type ApiKeyCredential = {
  type: "apiKey";
  value: string;
};

type HttpCredential = {
  type: "http";
  token?: string | null;
  username?: string | null;
  password?: string | null;
};

type OAuthCredential = {
  type: "oauth";
  provider: "oauth2" | "openIdConnect";
  flow:
    | "authorizationCode"
    | "clientCredentials"
    | "implicit"
    | "password";
  clientId: string;
  clientSecret?: string | null;
  scopes: string[];
  tokenUrl: string;
  authorizationUrl?: string | null;
  accessToken: string;
  refreshToken?: string | null;
  tokenType?: string | null;
  expiresAt?: string | null;
};

type MutualTlsCredential = {
  type: "mutualTLS";
  cert: string;
  key: string;
  ca?: string | null;
  passphrase?: string | null;
};

export type StoredCredential =
  | ApiKeyCredential
  | HttpCredential
  | OAuthCredential
  | MutualTlsCredential;

type StoredAgent = {
  id: string;
  label: string;
  baseUrl: string;
  agentCardUrl: string;
  transport: SupportedTransport;
  card: AgentCard;
  hasExtendedCard: boolean;
  auth: {
    selectedRequirementIndex: number | null;
    configuredCredentials: Record<string, StoredCredential>;
    pendingOAuth: boolean;
    lastError: string | null;
    authenticatedAt: string | null;
  };
  createdAt: string;
  updatedAt: string;
};

type StoredConversation = {
  agentId: string;
  contextId: string;
  title: string;
  latestTaskId: string | null;
  latestState: TaskState | null;
  updatedAt: string;
  taskIds: string[];
  entries: ConversationEntry[];
};

type PendingOAuthState = {
  id: string;
  agentId: string;
  schemeId: string;
  requirementIndex: number | null;
  provider: "oauth2" | "openIdConnect";
  flow: "authorizationCode" | "implicit";
  clientId: string;
  clientSecret?: string | null;
  tokenUrl?: string | null;
  scopes: string[];
  codeVerifier?: string | null;
  redirectUri: string;
  createdAt: string;
};

type StoreData = {
  version: 1;
  agents: StoredAgent[];
  conversations: StoredConversation[];
  pendingOAuth: PendingOAuthState[];
};

const STORE_DIR = path.join(os.homedir(), ".codex-chat", "a2a");
const STORE_FILE = path.join(STORE_DIR, "store.json");
const DEFAULT_STORE: StoreData = {
  version: 1,
  agents: [],
  conversations: [],
  pendingOAuth: [],
};

let mutationChain: Promise<void> = Promise.resolve();

function cloneStore(store: StoreData): StoreData {
  return structuredClone(store);
}

async function readStore(): Promise<StoreData> {
  try {
    const raw = await readFile(STORE_FILE, "utf8");
    const parsed = JSON.parse(raw) as StoreData;
    return {
      version: 1,
      agents: parsed.agents ?? [],
      conversations: parsed.conversations ?? [],
      pendingOAuth: parsed.pendingOAuth ?? [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return cloneStore(DEFAULT_STORE);
    }
    throw error;
  }
}

async function writeStore(store: StoreData) {
  await mkdir(STORE_DIR, { recursive: true });
  const tempFile = path.join(STORE_DIR, `${randomUUID()}.tmp`);
  await writeFile(tempFile, JSON.stringify(store, null, 2), "utf8");
  await rename(tempFile, STORE_FILE);
}

async function mutateStore<T>(mutator: (store: StoreData) => Promise<T> | T): Promise<T> {
  const run = mutationChain.then(async () => {
    const store = await readStore();
    const result = await mutator(store);
    await writeStore(store);
    return result;
  });

  mutationChain = run.then(
    () => undefined,
    () => undefined,
  );

  return await run;
}

export async function listStoredAgents() {
  const store = await readStore();
  return store.agents;
}

export async function getStoredAgent(agentId: string) {
  const store = await readStore();
  return store.agents.find((agent) => agent.id === agentId) ?? null;
}

export async function saveStoredAgent(
  agent: Omit<StoredAgent, "id" | "createdAt" | "updatedAt"> & {
    id?: string;
    createdAt?: string;
  },
) {
  const now = new Date().toISOString();

  return await mutateStore(async (store) => {
    const existingIndex = agent.id
      ? store.agents.findIndex((entry) => entry.id === agent.id)
      : -1;
    const nextAgent: StoredAgent = {
      id: agent.id ?? randomUUID(),
      label: agent.label,
      baseUrl: agent.baseUrl,
      agentCardUrl: agent.agentCardUrl,
      transport: agent.transport,
      card: agent.card,
      hasExtendedCard: agent.hasExtendedCard,
      auth: agent.auth,
      createdAt:
        existingIndex >= 0
          ? store.agents[existingIndex]!.createdAt
          : (agent.createdAt ?? now),
      updatedAt: now,
    };

    if (existingIndex >= 0) {
      store.agents[existingIndex] = nextAgent;
    } else {
      store.agents.push(nextAgent);
    }

    return nextAgent;
  });
}

export async function patchStoredAgent(
  agentId: string,
  patcher: (agent: StoredAgent) => StoredAgent | Promise<StoredAgent>,
) {
  return await mutateStore(async (store) => {
    const index = store.agents.findIndex((agent) => agent.id === agentId);
    if (index === -1) {
      throw new Error(`Agent ${agentId} was not found.`);
    }

    const current = store.agents[index]!;
    const patched = await patcher(current);
    const next: StoredAgent = {
      ...patched,
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    };
    store.agents[index] = next;
    return next;
  });
}

export async function deleteStoredAgent(agentId: string) {
  await mutateStore(async (store) => {
    store.agents = store.agents.filter((agent) => agent.id !== agentId);
    store.conversations = store.conversations.filter((entry) => entry.agentId !== agentId);
    store.pendingOAuth = store.pendingOAuth.filter((entry) => entry.agentId !== agentId);
  });
}

export async function savePendingOAuthState(
  state: Omit<PendingOAuthState, "id" | "createdAt">,
) {
  const nextState: PendingOAuthState = {
    ...state,
    id: randomUUID(),
    createdAt: new Date().toISOString(),
  };

  return await mutateStore(async (store) => {
    store.pendingOAuth.push(nextState);
    return nextState;
  });
}

export async function consumePendingOAuthState(stateId: string) {
  return await mutateStore(async (store) => {
    const index = store.pendingOAuth.findIndex((entry) => entry.id === stateId);
    if (index === -1) {
      return null;
    }

    const [state] = store.pendingOAuth.splice(index, 1);
    return state ?? null;
  });
}

export async function listConversationSummaries(agentId: string): Promise<ConversationSummary[]> {
  const store = await readStore();
  return store.conversations
    .filter((entry) => entry.agentId === agentId)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .map((entry) => ({
      agentId: entry.agentId,
      contextId: entry.contextId,
      title: entry.title,
      latestTaskId: entry.latestTaskId,
      latestState: entry.latestState,
      updatedAt: entry.updatedAt,
    }));
}

export async function getConversationDetail(
  agentId: string,
  contextId: string,
): Promise<ConversationDetail | null> {
  const store = await readStore();
  const entry =
    store.conversations.find(
      (conversation) => conversation.agentId === agentId && conversation.contextId === contextId,
    ) ?? null;

  if (!entry) {
    return null;
  }

  return {
    agentId: entry.agentId,
    contextId: entry.contextId,
    latestTaskId: entry.latestTaskId,
    latestState: entry.latestState,
    updatedAt: entry.updatedAt,
    entries: entry.entries,
  };
}

export async function ensureConversation(
  agentId: string,
  contextId: string,
  title?: string | null,
) {
  return await mutateStore(async (store) => {
    const existing = store.conversations.find(
      (entry) => entry.agentId === agentId && entry.contextId === contextId,
    );

    if (existing) {
      if (title && !existing.title) {
        existing.title = title;
      }
      existing.updatedAt = new Date().toISOString();
      return existing;
    }

    const next: StoredConversation = {
      agentId,
      contextId,
      title: title?.trim() || "Untitled conversation",
      latestTaskId: null,
      latestState: null,
      updatedAt: new Date().toISOString(),
      taskIds: [],
      entries: [],
    };
    store.conversations.push(next);
    return next;
  });
}

export async function appendConversationEntries(
  agentId: string,
  contextId: string,
  entries: ConversationEntry[],
  options: {
    latestTaskId?: string | null;
    latestState?: TaskState | null;
    title?: string | null;
  } = {},
) {
  return await mutateStore(async (store) => {
    let conversation = store.conversations.find(
      (entry) => entry.agentId === agentId && entry.contextId === contextId,
    );

    if (!conversation) {
      conversation = {
        agentId,
        contextId,
        title: options.title?.trim() || "Untitled conversation",
        latestTaskId: options.latestTaskId ?? null,
        latestState: options.latestState ?? null,
        updatedAt: new Date().toISOString(),
        taskIds: [],
        entries: [],
      };
      store.conversations.push(conversation);
    }

    conversation.entries.push(...entries);
    if (options.latestTaskId !== undefined) {
      conversation.latestTaskId = options.latestTaskId;
    }
    if (options.latestState !== undefined) {
      conversation.latestState = options.latestState;
    }
    if (options.title && !conversation.title) {
      conversation.title = options.title;
    }
    conversation.updatedAt = new Date().toISOString();
    return conversation;
  });
}

export async function upsertConversationEntries(
  agentId: string,
  contextId: string,
  entries: ConversationEntry[],
  options: {
    latestTaskId?: string | null;
    latestState?: TaskState | null;
    title?: string | null;
  } = {},
) {
  return await mutateStore(async (store) => {
    let conversation = store.conversations.find(
      (entry) => entry.agentId === agentId && entry.contextId === contextId,
    );

    if (!conversation) {
      conversation = {
        agentId,
        contextId,
        title: options.title?.trim() || "Untitled conversation",
        latestTaskId: options.latestTaskId ?? null,
        latestState: options.latestState ?? null,
        updatedAt: new Date().toISOString(),
        taskIds: [],
        entries: [],
      };
      store.conversations.push(conversation);
    }

    for (const entry of entries) {
      const index = conversation.entries.findIndex((current) => current.id === entry.id);
      if (index >= 0) {
        conversation.entries[index] = entry;
      } else {
        conversation.entries.push(entry);
      }
    }

    if (options.latestTaskId !== undefined) {
      conversation.latestTaskId = options.latestTaskId;
    }
    if (options.latestState !== undefined) {
      conversation.latestState = options.latestState;
    }
    if (options.title && !conversation.title) {
      conversation.title = options.title;
    }
    conversation.updatedAt = new Date().toISOString();
    return conversation;
  });
}

export async function replaceConversationEntries(
  agentId: string,
  contextId: string,
  entries: ConversationEntry[],
  latestTaskId: string | null,
  latestState: TaskState | null,
) {
  return await mutateStore(async (store) => {
    const conversation = store.conversations.find(
      (entry) => entry.agentId === agentId && entry.contextId === contextId,
    );

    if (!conversation) {
      store.conversations.push({
        agentId,
        contextId,
        title: "Untitled conversation",
        latestTaskId,
        latestState,
        updatedAt: new Date().toISOString(),
        taskIds: latestTaskId ? [latestTaskId] : [],
        entries,
      });
      return;
    }

    conversation.entries = entries;
    conversation.latestTaskId = latestTaskId;
    conversation.latestState = latestState;
    conversation.updatedAt = new Date().toISOString();
  });
}

export async function recordConversationTask(
  agentId: string,
  contextId: string,
  taskId: string,
  state?: TaskState | null,
) {
  return await mutateStore(async (store) => {
    let conversation = store.conversations.find(
      (entry) => entry.agentId === agentId && entry.contextId === contextId,
    );

    if (!conversation) {
      conversation = {
        agentId,
        contextId,
        title: "Untitled conversation",
        latestTaskId: taskId,
        latestState: state ?? null,
        updatedAt: new Date().toISOString(),
        taskIds: [taskId],
        entries: [],
      };
      store.conversations.push(conversation);
      return;
    }

    if (!conversation.taskIds.includes(taskId)) {
      conversation.taskIds.push(taskId);
    }
    conversation.latestTaskId = taskId;
    if (state !== undefined) {
      conversation.latestState = state;
    }
    conversation.updatedAt = new Date().toISOString();
  });
}

export async function getConversationTaskIds(agentId: string, contextId: string) {
  const store = await readStore();
  const conversation = store.conversations.find(
    (entry) => entry.agentId === agentId && entry.contextId === contextId,
  );
  return conversation?.taskIds ?? [];
}

export async function findConversationByTaskId(agentId: string, taskId: string) {
  const store = await readStore();
  const conversation =
    store.conversations.find(
      (entry) => entry.agentId === agentId && entry.taskIds.includes(taskId),
    ) ?? null;

  if (!conversation) {
    return null;
  }

  return {
    agentId: conversation.agentId,
    contextId: conversation.contextId,
    latestTaskId: conversation.latestTaskId,
    latestState: conversation.latestState,
    updatedAt: conversation.updatedAt,
    entries: conversation.entries,
  } satisfies ConversationDetail;
}

export function storedAgentToDetail(agent: StoredAgent): ImportedAgentDetail {
  return {
    id: agent.id,
    label: agent.label,
    baseUrl: agent.baseUrl,
    agentCardUrl: agent.agentCardUrl,
    transport: agent.transport,
    card: snapshotAgentCard(agent.card),
    auth: summarizeAuthState(agent.card, agent.auth),
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    hasExtendedCard: agent.hasExtendedCard,
  };
}

export function storedAgentsToDetails(agents: StoredAgent[]) {
  return agents.map(storedAgentToDetail).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export type {
  PendingOAuthState,
  StoredAgent,
  StoredConversation,
};
