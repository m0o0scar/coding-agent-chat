import { randomUUID } from "node:crypto";

import type {
  Message,
  MessageSendParams,
  Task,
  TaskArtifactUpdateEvent,
  TaskStatusUpdateEvent,
} from "@a2a-js/sdk";

import type {
  ConversationEntry,
  ConversationStreamEvent,
} from "@/lib/types";

import { createA2AClient } from "./client";
import {
  agentMessageEntry,
  isTerminalState,
  renderParts,
  taskSnapshotEntries,
  textFromParts,
  upsertArtifactUpdateEntry,
  upsertTaskStatusEntry,
  userMessageEntry,
} from "./conversations";
import {
  appendConversationEntries,
  ensureConversation,
  getStoredAgent,
  recordConversationTask,
  upsertConversationEntries,
} from "./store";

function systemEntry(
  taskId: string,
  code: "auth-required" | "input-required" | "error",
  title: string,
  text: string,
): Extract<ConversationEntry, { kind: "system" }> {
  return {
    kind: "system",
    id: `system:${taskId}:${code}`,
    taskId,
    code,
    title,
    text,
    timestamp: new Date().toISOString(),
  };
}

function sendTextDeltas(
  contextId: string,
  taskId: string | null,
  message: Message,
  onEvent: (event: ConversationStreamEvent) => void,
) {
  const itemId = `message:${message.messageId}`;
  const text = textFromParts(message.parts);
  if (!text) {
    return;
  }

  onEvent({
    type: "message_delta",
    contextId,
    taskId,
    itemId,
    delta: text,
  });
}

function acceptedOutputModes(defaults: string[]) {
  const modes = new Set<string>(["text/plain", "application/json", ...defaults]);
  return [...modes];
}

type A2AStreamEventData = Message | Task | TaskStatusUpdateEvent | TaskArtifactUpdateEvent;

function isTaskEvent(event: A2AStreamEventData): event is Task {
  return event.kind === "task";
}

function isMessageEvent(event: A2AStreamEventData): event is Message {
  return event.kind === "message";
}

function isStatusEvent(event: A2AStreamEventData): event is TaskStatusUpdateEvent {
  return event.kind === "status-update";
}

function isArtifactEvent(event: A2AStreamEventData): event is TaskArtifactUpdateEvent {
  return event.kind === "artifact-update";
}

export async function streamConversationMessage(
  input: {
    agentId: string;
    contextId: string;
    message: string;
    taskId?: string | null;
  },
  onEvent: (event: ConversationStreamEvent) => void,
  signal?: AbortSignal,
) {
  const agent = await getStoredAgent(input.agentId);
  if (!agent) {
    throw new Error(`Agent ${input.agentId} was not found.`);
  }

  await ensureConversation(input.agentId, input.contextId, input.message);

  const outgoingMessageId = randomUUID();
  await appendConversationEntries(
    input.agentId,
    input.contextId,
    [userMessageEntry(outgoingMessageId, input.message, input.taskId ?? null)],
    {
      title: input.message,
    },
  );

  onEvent({
    type: "conversation_ready",
    contextId: input.contextId,
    agentId: input.agentId,
  });

  const client = await createA2AClient(agent);
  const params: MessageSendParams = {
    message: {
      kind: "message",
      role: "user",
      messageId: outgoingMessageId,
      contextId: input.contextId,
      taskId: input.taskId ?? undefined,
      parts: [
        {
          kind: "text",
          text: input.message,
        },
      ],
    },
    configuration: {
      blocking: true,
      historyLength: 50,
      acceptedOutputModes: acceptedOutputModes(agent.card.defaultOutputModes ?? []),
    },
  };

  let sawTask = false;
  let latestTaskId: string | null = input.taskId ?? null;
  let latestState: Task["status"]["state"] | null = null;

  for await (const event of client.sendMessageStream(params, { signal })) {
    if (isTaskEvent(event)) {
      sawTask = true;
      latestTaskId = event.id;
      latestState = event.status.state;

      await recordConversationTask(input.agentId, input.contextId, event.id, event.status.state);
      await upsertConversationEntries(
        input.agentId,
        input.contextId,
        taskSnapshotEntries(event),
        {
          latestTaskId: event.id,
          latestState: event.status.state,
        },
      );

      onEvent({
        type: "task_started",
        contextId: event.contextId || input.contextId,
        taskId: event.id,
        state: event.status.state,
      });

      onEvent({
        type: "task_status",
        contextId: event.contextId || input.contextId,
        taskId: event.id,
        state: event.status.state,
        message: event.status.message ? textFromParts(event.status.message.parts) || null : null,
        timestamp: event.status.timestamp ?? null,
        final: isTerminalState(event.status.state),
      });

      if (isTerminalState(event.status.state)) {
        onEvent({
          type: "task_completed",
          contextId: event.contextId || input.contextId,
          taskId: event.id,
          state: event.status.state,
        });
      }

      continue;
    }

    if (isMessageEvent(event)) {
      await upsertConversationEntries(
        input.agentId,
        input.contextId,
        [agentMessageEntry(event)],
        {
          latestTaskId,
          latestState,
        },
      );

      sendTextDeltas(input.contextId, event.taskId ?? latestTaskId, event, onEvent);
      continue;
    }

    if (isStatusEvent(event)) {
      latestTaskId = event.taskId;
      latestState = event.status.state;
      await recordConversationTask(input.agentId, input.contextId, event.taskId, event.status.state);
      await upsertTaskStatusEntry(
        input.agentId,
        input.contextId,
        event.taskId,
        event.status,
        Boolean(event.final),
      );

      onEvent({
        type: "task_status",
        contextId: event.contextId || input.contextId,
        taskId: event.taskId,
        state: event.status.state,
        message: event.status.message ? textFromParts(event.status.message.parts) || null : null,
        timestamp: event.status.timestamp ?? null,
        final: Boolean(event.final),
      });

      if (event.status.state === "input-required") {
        const entry = systemEntry(
          event.taskId,
          "input-required",
          "Input required",
          event.status.message ? textFromParts(event.status.message.parts) || "The agent needs more input." : "The agent needs more input.",
        );
        await upsertConversationEntries(input.agentId, input.contextId, [entry], {
          latestTaskId: event.taskId,
          latestState: event.status.state,
        });
        onEvent({
          type: "input_required",
          contextId: event.contextId || input.contextId,
          taskId: event.taskId,
          message: entry.text,
        });
      }

      if (event.status.state === "auth-required") {
        const entry = systemEntry(
          event.taskId,
          "auth-required",
          "Authentication required",
          event.status.message
            ? textFromParts(event.status.message.parts) || "The agent requires additional authentication."
            : "The agent requires additional authentication.",
        );
        await upsertConversationEntries(input.agentId, input.contextId, [entry], {
          latestTaskId: event.taskId,
          latestState: event.status.state,
        });
        onEvent({
          type: "auth_required",
          contextId: event.contextId || input.contextId,
          taskId: event.taskId,
          message: entry.text,
        });
      }

      if (event.final || isTerminalState(event.status.state)) {
        onEvent({
          type: "task_completed",
          contextId: event.contextId || input.contextId,
          taskId: event.taskId,
          state: event.status.state,
        });
      }

      continue;
    }

    if (isArtifactEvent(event)) {
      latestTaskId = event.taskId;
      await recordConversationTask(input.agentId, input.contextId, event.taskId, latestState);
      await upsertArtifactUpdateEntry(input.agentId, input.contextId, event);

      onEvent({
        type: "artifact_update",
        contextId: event.contextId || input.contextId,
        taskId: event.taskId,
        artifactId: event.artifact.artifactId,
        name: event.artifact.name ?? null,
        description: event.artifact.description ?? null,
        parts: renderParts(event.artifact.parts),
        append: Boolean(event.append),
        lastChunk: Boolean(event.lastChunk),
      });
    }
  }

  if (!sawTask) {
    onEvent({
      type: "task_completed",
      contextId: input.contextId,
      taskId: latestTaskId,
      state: "completed",
    });
  }
}
