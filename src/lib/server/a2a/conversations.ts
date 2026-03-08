import type {
  Artifact,
  Message,
  Part,
  Task,
  TaskArtifactUpdateEvent,
  TaskStatus,
  TaskStatusUpdateEvent,
} from "@a2a-js/sdk";

import type {
  ConversationDetail,
  ConversationEntry,
  RenderedPart,
  TaskState,
} from "@/lib/types";

import { createA2AClient } from "./client";
import {
  getConversationDetail,
  getConversationTaskIds,
  getStoredAgent,
  replaceConversationEntries,
  upsertConversationEntries,
} from "./store";

export function renderPart(part: Part): RenderedPart {
  switch (part.kind) {
    case "text":
      return {
        kind: "text",
        text: part.text,
      };
    case "data":
      return {
        kind: "data",
        data: part.data,
      };
    case "file":
      return {
        kind: "file",
        name: part.file.name ?? null,
        mimeType: part.file.mimeType ?? null,
        uri: "uri" in part.file ? part.file.uri : null,
        bytes: "bytes" in part.file ? part.file.bytes : null,
      };
  }
}

export function renderParts(parts: Part[]) {
  return parts.map(renderPart);
}

export function textFromParts(parts: Part[]) {
  return parts
    .filter((part): part is Extract<Part, { kind: "text" }> => part.kind === "text")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

export function userMessageEntry(messageId: string, text: string, taskId?: string | null): ConversationEntry {
  return {
    kind: "userMessage",
    id: `message:${messageId}`,
    taskId: taskId ?? null,
    timestamp: new Date().toISOString(),
    text,
  };
}

export function agentMessageEntry(message: Message): ConversationEntry {
  return {
    kind: "agentMessage",
    id: `message:${message.messageId}`,
    taskId: message.taskId ?? null,
    timestamp: null,
    text: textFromParts(message.parts),
    parts: renderParts(message.parts),
  };
}

export function statusEntry(
  taskId: string,
  status: TaskStatus,
  final: boolean,
): ConversationEntry {
  return {
    kind: "taskStatus",
    id: `status:${taskId}:${status.state}:${status.timestamp ?? "latest"}`,
    taskId,
    state: status.state,
    message: status.message ? textFromParts(status.message.parts) || null : null,
    timestamp: status.timestamp ?? null,
    final,
  };
}

export function artifactEntry(
  taskId: string,
  artifact: Artifact,
  append: boolean,
  lastChunk: boolean,
): ConversationEntry {
  return {
    kind: "artifact",
    id: `artifact:${taskId}:${artifact.artifactId}`,
    taskId,
    artifactId: artifact.artifactId,
    name: artifact.name ?? null,
    description: artifact.description ?? null,
    parts: renderParts(artifact.parts),
    append,
    lastChunk,
  };
}

export function mergeArtifactEntries(
  previous: ConversationEntry | null,
  next: ConversationEntry,
): ConversationEntry {
  if (!previous || previous.kind !== "artifact" || next.kind !== "artifact") {
    return next;
  }

  if (!next.append) {
    return next;
  }

  return {
    ...next,
    parts: [...previous.parts, ...next.parts],
  };
}

export function taskSnapshotEntries(task: Task) {
  const entries: ConversationEntry[] = [];

  for (const message of task.history ?? []) {
    entries.push(
      message.role === "user"
        ? {
            kind: "userMessage",
            id: `message:${message.messageId}`,
            taskId: message.taskId ?? task.id,
            timestamp: null,
            text: textFromParts(message.parts),
          }
        : {
            kind: "agentMessage",
            id: `message:${message.messageId}`,
            taskId: message.taskId ?? task.id,
            timestamp: null,
            text: textFromParts(message.parts),
            parts: renderParts(message.parts),
          },
    );
  }

  entries.push(statusEntry(task.id, task.status, isTerminalState(task.status.state)));

  for (const artifact of task.artifacts ?? []) {
    entries.push(artifactEntry(task.id, artifact, false, true));
  }

  return entries;
}

export function isTerminalState(state: TaskState) {
  return (
    state === "completed" ||
    state === "failed" ||
    state === "canceled" ||
    state === "rejected"
  );
}

export async function syncConversation(agentId: string, contextId: string): Promise<ConversationDetail | null> {
  const stored = await getConversationDetail(agentId, contextId);
  if (!stored) {
    return null;
  }

  const agent = await getStoredAgent(agentId);
  if (!agent) {
    return stored;
  }

  const taskIds = await getConversationTaskIds(agentId, contextId);
  if (taskIds.length === 0) {
    return stored;
  }

  const client = await createA2AClient(agent);
  const entries = [...stored.entries];
  let latestTaskId = stored.latestTaskId;
  let latestState = stored.latestState;

  for (const taskId of taskIds) {
    try {
      const task = await client.getTask({
        id: taskId,
        historyLength: 50,
      });

      for (const entry of taskSnapshotEntries(task)) {
        const index = entries.findIndex((current) => current.id === entry.id);
        if (entry.kind === "artifact" && index >= 0) {
          entries[index] = mergeArtifactEntries(entries[index] ?? null, entry);
        } else if (index >= 0) {
          entries[index] = entry;
        } else {
          entries.push(entry);
        }
      }

      latestTaskId = task.id;
      latestState = task.status.state;
    } catch {
      // Keep the local transcript when the agent cannot replay task state.
    }
  }

  await replaceConversationEntries(agentId, contextId, entries, latestTaskId, latestState);
  return await getConversationDetail(agentId, contextId);
}

export async function upsertTaskStatusEntry(
  agentId: string,
  contextId: string,
  taskId: string,
  status: TaskStatus | TaskStatusUpdateEvent["status"],
  final: boolean,
) {
  await upsertConversationEntries(
    agentId,
    contextId,
    [statusEntry(taskId, status, final)],
    {
      latestTaskId: taskId,
      latestState: status.state,
    },
  );
}

export async function upsertArtifactUpdateEntry(
  agentId: string,
  contextId: string,
  event: TaskArtifactUpdateEvent,
) {
  const detail = await getConversationDetail(agentId, contextId);
  const nextEntry = artifactEntry(event.taskId, event.artifact, Boolean(event.append), Boolean(event.lastChunk));
  const merged = mergeArtifactEntries(
    detail?.entries.find((entry) => entry.id === nextEntry.id) ?? null,
    nextEntry,
  );

  await upsertConversationEntries(agentId, contextId, [merged], {
    latestTaskId: event.taskId,
  });
}
