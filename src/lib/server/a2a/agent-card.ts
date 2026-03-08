import type { AgentCard, SecurityScheme } from "@a2a-js/sdk";
import { DefaultAgentCardResolver } from "@a2a-js/sdk/client";

import type {
  AgentAuthState,
  AgentCardSnapshot,
  SecurityRequirementSnapshot,
  SecuritySchemeSnapshot,
  SupportedTransport,
} from "@/lib/types";

import type { StoredAgent } from "./store";

type StoredAuth = StoredAgent["auth"];

export function normalizeImportTarget(input: string) {
  const url = new URL(input.trim());
  const looksLikeCardPath =
    url.pathname.endsWith(".json") ||
    url.pathname.endsWith("/agent-card") ||
    url.pathname.endsWith("/agent-card.json");

  if (looksLikeCardPath && url.pathname !== "/") {
    return {
      baseUrl: url.origin,
      agentCardUrl: url.toString(),
      cardPath: `${url.pathname}${url.search}`,
    };
  }

  return {
    baseUrl: url.origin,
    agentCardUrl: new URL(".well-known/agent-card.json", `${url.origin}/`).toString(),
    cardPath: undefined,
  };
}

export async function fetchAgentCardFromInput(input: string) {
  const target = normalizeImportTarget(input);
  const resolver = new DefaultAgentCardResolver();
  const card = await resolver.resolve(target.baseUrl, target.cardPath);
  return {
    ...target,
    card,
  };
}

function normalizeTransportName(value: string | undefined | null): string {
  return (value ?? "JSONRPC").trim().toUpperCase();
}

export function chooseTransport(card: AgentCard): { transport: SupportedTransport; url: string } {
  const supported = new Set<SupportedTransport>(["JSONRPC", "HTTP+JSON"]);
  const declaredInterfaces = [
    {
      transport: normalizeTransportName(card.preferredTransport),
      url: card.url,
    },
    ...(card.additionalInterfaces ?? []).map((entry) => ({
      transport: normalizeTransportName(entry.transport),
      url: entry.url,
    })),
  ];

  for (const candidate of declaredInterfaces) {
    if (supported.has(candidate.transport as SupportedTransport)) {
      return {
        transport: candidate.transport as SupportedTransport,
        url: candidate.url,
      };
    }
  }

  throw new Error("This agent only advertises unsupported transports. v1 supports JSON-RPC and HTTP+JSON.");
}

function snapshotSecurityScheme(id: string, scheme: SecurityScheme): SecuritySchemeSnapshot {
  switch (scheme.type) {
    case "apiKey":
      return {
        id,
        type: "apiKey",
        description: scheme.description ?? null,
        in: scheme.in,
        name: scheme.name,
      };
    case "http":
      return {
        id,
        type: "http",
        description: scheme.description ?? null,
        scheme: scheme.scheme,
        bearerFormat: scheme.bearerFormat ?? null,
      };
    case "oauth2": {
      const scopes = new Set<string>();
      const flows: Array<"authorizationCode" | "clientCredentials" | "implicit" | "password"> = [];

      if (scheme.flows.authorizationCode) {
        flows.push("authorizationCode");
        for (const scope of Object.keys(scheme.flows.authorizationCode.scopes)) {
          scopes.add(scope);
        }
      }
      if (scheme.flows.clientCredentials) {
        flows.push("clientCredentials");
        for (const scope of Object.keys(scheme.flows.clientCredentials.scopes)) {
          scopes.add(scope);
        }
      }
      if (scheme.flows.implicit) {
        flows.push("implicit");
        for (const scope of Object.keys(scheme.flows.implicit.scopes)) {
          scopes.add(scope);
        }
      }
      if (scheme.flows.password) {
        flows.push("password");
        for (const scope of Object.keys(scheme.flows.password.scopes)) {
          scopes.add(scope);
        }
      }

      return {
        id,
        type: "oauth2",
        description: scheme.description ?? null,
        availableFlows: flows,
        scopes: [...scopes],
        metadataUrl: scheme.oauth2MetadataUrl ?? null,
      };
    }
    case "openIdConnect":
      return {
        id,
        type: "openIdConnect",
        description: scheme.description ?? null,
        openIdConnectUrl: scheme.openIdConnectUrl,
      };
    case "mutualTLS":
      return {
        id,
        type: "mutualTLS",
        description: scheme.description ?? null,
      };
  }
}

function snapshotRequirements(security: AgentCard["security"]): SecurityRequirementSnapshot[] {
  return (security ?? []).map((entry) => ({
    schemeIds: Object.keys(entry),
  }));
}

export function snapshotAgentCard(card: AgentCard): AgentCardSnapshot {
  return {
    name: card.name,
    description: card.description,
    version: card.version,
    protocolVersion: card.protocolVersion,
    url: card.url,
    documentationUrl: card.documentationUrl ?? null,
    iconUrl: card.iconUrl ?? null,
    provider: card.provider
      ? {
          organization: card.provider.organization,
          url: card.provider.url,
        }
      : null,
    defaultInputModes: card.defaultInputModes ?? [],
    defaultOutputModes: card.defaultOutputModes ?? [],
    supportsAuthenticatedExtendedCard: Boolean(card.supportsAuthenticatedExtendedCard),
    capabilities: {
      streaming: Boolean(card.capabilities.streaming),
      pushNotifications: Boolean(card.capabilities.pushNotifications),
      stateTransitionHistory: Boolean(card.capabilities.stateTransitionHistory),
      extensions: (card.capabilities.extensions ?? []).map((entry) => ({
        uri: entry.uri,
        description: entry.description ?? null,
        required: Boolean(entry.required),
      })),
    },
    preferredTransport: card.preferredTransport ?? null,
    additionalInterfaces: (card.additionalInterfaces ?? []).map((entry) => ({
      transport: entry.transport,
      url: entry.url,
    })),
    securityRequirements: snapshotRequirements(card.security),
    securitySchemes: Object.entries(card.securitySchemes ?? {}).map(([id, scheme]) =>
      snapshotSecurityScheme(id, scheme),
    ),
    skills: (card.skills ?? []).map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      tags: skill.tags ?? [],
      examples: skill.examples ?? [],
      inputModes: skill.inputModes ?? [],
      outputModes: skill.outputModes ?? [],
      security: snapshotRequirements(skill.security),
    })),
  };
}

export function resolveRequirementIndex(card: AgentCard, requestedIndex: number | null | undefined) {
  const security = card.security ?? [];

  if (security.length === 0) {
    return null;
  }

  if (
    typeof requestedIndex === "number" &&
    requestedIndex >= 0 &&
    requestedIndex < security.length
  ) {
    return requestedIndex;
  }

  return 0;
}

export function summarizeAuthState(card: AgentCard, auth: StoredAuth): AgentAuthState {
  const selectedRequirementIndex = resolveRequirementIndex(card, auth.selectedRequirementIndex);
  const selectedRequirement =
    selectedRequirementIndex === null ? null : (card.security ?? [])[selectedRequirementIndex] ?? null;
  const selectedRequirementSchemeIds = selectedRequirement ? Object.keys(selectedRequirement) : [];
  const configuredSchemeIds = Object.keys(auth.configuredCredentials);
  const authenticated =
    selectedRequirementSchemeIds.length === 0
      ? true
      : selectedRequirementSchemeIds.every((schemeId) => schemeId in auth.configuredCredentials);

  return {
    authenticated,
    selectedRequirementSchemeIds,
    configuredSchemeIds,
    pendingOAuth: auth.pendingOAuth,
    lastError: auth.lastError,
    authenticatedAt: auth.authenticatedAt,
  };
}
