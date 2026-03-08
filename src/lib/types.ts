export type SupportedTransport = "JSONRPC" | "HTTP+JSON";

export type TaskState =
  | "submitted"
  | "working"
  | "input-required"
  | "completed"
  | "canceled"
  | "failed"
  | "rejected"
  | "auth-required"
  | "unknown";

export type SecuritySchemeSnapshot =
  | {
      id: string;
      type: "apiKey";
      description: string | null;
      in: "cookie" | "header" | "query";
      name: string;
    }
  | {
      id: string;
      type: "http";
      description: string | null;
      scheme: string;
      bearerFormat: string | null;
    }
  | {
      id: string;
      type: "oauth2";
      description: string | null;
      availableFlows: Array<"authorizationCode" | "clientCredentials" | "implicit" | "password">;
      scopes: string[];
      metadataUrl: string | null;
    }
  | {
      id: string;
      type: "openIdConnect";
      description: string | null;
      openIdConnectUrl: string;
    }
  | {
      id: string;
      type: "mutualTLS";
      description: string | null;
    };

export type SecurityRequirementSnapshot = {
  schemeIds: string[];
};

export type AgentSkillSnapshot = {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples: string[];
  inputModes: string[];
  outputModes: string[];
  security: SecurityRequirementSnapshot[];
};

export type AgentCardSnapshot = {
  name: string;
  description: string;
  version: string;
  protocolVersion: string;
  url: string;
  documentationUrl: string | null;
  iconUrl: string | null;
  provider: {
    organization: string;
    url: string;
  } | null;
  defaultInputModes: string[];
  defaultOutputModes: string[];
  supportsAuthenticatedExtendedCard: boolean;
  capabilities: {
    streaming: boolean;
    pushNotifications: boolean;
    stateTransitionHistory: boolean;
    extensions: Array<{
      uri: string;
      description: string | null;
      required: boolean;
    }>;
  };
  preferredTransport: string | null;
  additionalInterfaces: Array<{
    transport: string;
    url: string;
  }>;
  securityRequirements: SecurityRequirementSnapshot[];
  securitySchemes: SecuritySchemeSnapshot[];
  skills: AgentSkillSnapshot[];
};

export type AgentAuthState = {
  authenticated: boolean;
  selectedRequirementSchemeIds: string[];
  configuredSchemeIds: string[];
  pendingOAuth: boolean;
  lastError: string | null;
  authenticatedAt: string | null;
};

export type ImportedAgentSummary = {
  id: string;
  label: string;
  baseUrl: string;
  agentCardUrl: string;
  transport: SupportedTransport;
  card: AgentCardSnapshot;
  auth: AgentAuthState;
  createdAt: string;
  updatedAt: string;
};

export type ImportedAgentDetail = ImportedAgentSummary & {
  hasExtendedCard: boolean;
};

export type AgentImportRequest = {
  url: string;
  label?: string | null;
};

export type ApiKeyCredentialInput = {
  value: string;
};

export type HttpCredentialInput = {
  token?: string | null;
  username?: string | null;
  password?: string | null;
};

export type OAuthCredentialInput = {
  grantType?: "authorizationCode" | "clientCredentials" | "implicit" | "password" | null;
  clientId?: string | null;
  clientSecret?: string | null;
  scopes?: string[] | null;
  username?: string | null;
  password?: string | null;
};

export type OpenIdConnectCredentialInput = {
  clientId?: string | null;
  clientSecret?: string | null;
  scopes?: string[] | null;
};

export type MutualTlsCredentialInput = {
  cert: string;
  key: string;
  ca?: string | null;
  passphrase?: string | null;
};

export type AgentAuthRequest = {
  schemeId: string;
  requirementIndex?: number | null;
  credentials?:
    | ApiKeyCredentialInput
    | HttpCredentialInput
    | OAuthCredentialInput
    | OpenIdConnectCredentialInput
    | MutualTlsCredentialInput
    | null;
};

export type AgentAuthResponse =
  | {
      kind: "saved";
      agent: ImportedAgentDetail;
    }
  | {
      kind: "redirect";
      agent: ImportedAgentDetail;
      authUrl: string;
      message: string;
    };

export type RenderedPart =
  | {
      kind: "text";
      text: string;
    }
  | {
      kind: "data";
      data: unknown;
    }
  | {
      kind: "file";
      name: string | null;
      mimeType: string | null;
      uri: string | null;
      bytes: string | null;
    };

export type ConversationEntry =
  | {
      kind: "userMessage";
      id: string;
      taskId: string | null;
      timestamp: string | null;
      text: string;
    }
  | {
      kind: "agentMessage";
      id: string;
      taskId: string | null;
      timestamp: string | null;
      text: string;
      parts: RenderedPart[];
    }
  | {
      kind: "taskStatus";
      id: string;
      taskId: string;
      state: TaskState;
      message: string | null;
      timestamp: string | null;
      final: boolean;
    }
  | {
      kind: "artifact";
      id: string;
      taskId: string;
      artifactId: string;
      name: string | null;
      description: string | null;
      parts: RenderedPart[];
      append: boolean;
      lastChunk: boolean;
    }
  | {
      kind: "system";
      id: string;
      taskId: string | null;
      code: "info" | "auth-required" | "input-required" | "error";
      title: string;
      text: string;
      timestamp: string | null;
    };

export type ConversationSummary = {
  agentId: string;
  contextId: string;
  title: string;
  latestTaskId: string | null;
  latestState: TaskState | null;
  updatedAt: string;
};

export type ConversationDetail = {
  agentId: string;
  contextId: string;
  latestTaskId: string | null;
  latestState: TaskState | null;
  updatedAt: string;
  entries: ConversationEntry[];
};

export type ConversationMessageRequest = {
  agentId: string;
  message: string;
  taskId?: string | null;
};

export type ConversationStreamEvent =
  | {
      type: "conversation_ready";
      contextId: string;
      agentId: string;
    }
  | {
      type: "task_started";
      contextId: string;
      taskId: string;
      state: TaskState;
    }
  | {
      type: "message_delta";
      contextId: string;
      taskId: string | null;
      itemId: string;
      delta: string;
    }
  | {
      type: "task_status";
      contextId: string;
      taskId: string;
      state: TaskState;
      message: string | null;
      timestamp: string | null;
      final: boolean;
    }
  | {
      type: "artifact_update";
      contextId: string;
      taskId: string;
      artifactId: string;
      name: string | null;
      description: string | null;
      parts: RenderedPart[];
      append: boolean;
      lastChunk: boolean;
    }
  | {
      type: "input_required";
      contextId: string;
      taskId: string;
      message: string | null;
    }
  | {
      type: "auth_required";
      contextId: string;
      taskId: string;
      message: string | null;
    }
  | {
      type: "task_completed";
      contextId: string;
      taskId: string | null;
      state: TaskState;
    }
  | {
      type: "error";
      message: string;
    };
