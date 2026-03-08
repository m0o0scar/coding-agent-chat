import { createHash, randomUUID } from "node:crypto";

import type { SecurityScheme } from "@a2a-js/sdk";
import type { AuthenticationHandler } from "@a2a-js/sdk/client";
import { createAuthenticatingFetchWithRetry } from "@a2a-js/sdk/client";

import type {
  AgentAuthRequest,
  AgentAuthResponse,
  OpenIdConnectCredentialInput,
  OAuthCredentialInput,
} from "@/lib/types";

import { resolveRequirementIndex } from "./agent-card";
import {
  consumePendingOAuthState,
  getStoredAgent,
  patchStoredAgent,
  savePendingOAuthState,
  storedAgentToDetail,
  type StoredAgent,
  type StoredCredential,
} from "./store";

type AuthorizationDetails = {
  provider: "oauth2" | "openIdConnect";
  flow: "authorizationCode" | "clientCredentials" | "implicit" | "password";
  authorizationUrl?: string | null;
  tokenUrl?: string | null;
  scopes: string[];
};

type OAuthTokenResult = {
  accessToken: string;
  refreshToken?: string | null;
  tokenType?: string | null;
  expiresAt?: string | null;
};

type OAuthMetadata = {
  authorization_endpoint?: string;
  token_endpoint?: string;
};

function base64UrlEncode(value: Buffer) {
  return value.toString("base64url");
}

function codeChallenge(verifier: string) {
  return base64UrlEncode(createHash("sha256").update(verifier).digest());
}

function activeRequirementSchemeIds(agent: StoredAgent) {
  const requirementIndex = resolveRequirementIndex(agent.card, agent.auth.selectedRequirementIndex);
  if (requirementIndex === null) {
    return Object.keys(agent.auth.configuredCredentials);
  }
  return Object.keys((agent.card.security ?? [])[requirementIndex] ?? {});
}

function lookupSecurityScheme(agent: StoredAgent, schemeId: string) {
  const scheme = agent.card.securitySchemes?.[schemeId];
  if (!scheme) {
    throw new Error(`Security scheme ${schemeId} was not found on this agent.`);
  }
  return scheme;
}

function setAuthError(agentId: string, message: string | null) {
  return patchStoredAgent(agentId, (agent) => ({
    ...agent,
    auth: {
      ...agent.auth,
      lastError: message,
    },
  }));
}

async function fetchOidcMetadata(openIdConnectUrl: string): Promise<OAuthMetadata> {
  const response = await fetch(openIdConnectUrl, {
    headers: {
      Accept: "application/json",
    },
  });

  if (!response.ok) {
    throw new Error("Failed to fetch OpenID Connect metadata.");
  }

  return (await response.json()) as OAuthMetadata;
}

function formUrlEncoded(body: Record<string, string>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    params.set(key, value);
  }
  return params;
}

async function exchangeOAuthToken(
  tokenUrl: string,
  body: URLSearchParams,
  clientId?: string | null,
  clientSecret?: string | null,
) {
  const headers = new Headers({
    Accept: "application/json",
    "Content-Type": "application/x-www-form-urlencoded",
  });

  if (clientId && clientSecret) {
    const credentials = Buffer.from(`${clientId}:${clientSecret}`, "utf8").toString("base64");
    headers.set("Authorization", `Basic ${credentials}`);
  }

  const response = await fetch(tokenUrl, {
    method: "POST",
    headers,
    body,
  });

  const payload = (await response.json().catch(() => null)) as
    | {
        access_token?: string;
        refresh_token?: string;
        token_type?: string;
        expires_in?: number;
        error?: string;
        error_description?: string;
      }
    | null;

  if (!response.ok || !payload?.access_token) {
    throw new Error(
      payload?.error_description || payload?.error || "Failed to exchange OAuth token.",
    );
  }

  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token ?? null,
    tokenType: payload.token_type ?? null,
    expiresAt:
      typeof payload.expires_in === "number"
        ? new Date(Date.now() + payload.expires_in * 1000).toISOString()
        : null,
  } satisfies OAuthTokenResult;
}

function normalizeScopes(value: string[] | null | undefined) {
  return (value ?? []).map((scope) => scope.trim()).filter(Boolean);
}

function resolveOAuth2Details(
  scheme: Extract<SecurityScheme, { type: "oauth2" }>,
  credentials: OAuthCredentialInput | null | undefined,
): AuthorizationDetails {
  const requestedFlow = credentials?.grantType ?? null;
  const scopes = normalizeScopes(credentials?.scopes);
  const flows = scheme.flows;

  if (requestedFlow === "clientCredentials" && flows.clientCredentials) {
    return {
      provider: "oauth2",
      flow: "clientCredentials",
      scopes: scopes.length > 0 ? scopes : Object.keys(flows.clientCredentials.scopes),
      tokenUrl: flows.clientCredentials.tokenUrl,
      authorizationUrl: null,
    };
  }

  if (requestedFlow === "password" && flows.password) {
    return {
      provider: "oauth2",
      flow: "password",
      scopes: scopes.length > 0 ? scopes : Object.keys(flows.password.scopes),
      tokenUrl: flows.password.tokenUrl,
      authorizationUrl: null,
    };
  }

  if (requestedFlow === "implicit" && flows.implicit) {
    return {
      provider: "oauth2",
      flow: "implicit",
      scopes: scopes.length > 0 ? scopes : Object.keys(flows.implicit.scopes),
      authorizationUrl: flows.implicit.authorizationUrl,
      tokenUrl: null,
    };
  }

  if (flows.authorizationCode) {
    return {
      provider: "oauth2",
      flow: "authorizationCode",
      scopes: scopes.length > 0 ? scopes : Object.keys(flows.authorizationCode.scopes),
      tokenUrl: flows.authorizationCode.tokenUrl,
      authorizationUrl: flows.authorizationCode.authorizationUrl,
    };
  }

  if (flows.clientCredentials) {
    return {
      provider: "oauth2",
      flow: "clientCredentials",
      scopes: scopes.length > 0 ? scopes : Object.keys(flows.clientCredentials.scopes),
      tokenUrl: flows.clientCredentials.tokenUrl,
      authorizationUrl: null,
    };
  }

  if (flows.password) {
    return {
      provider: "oauth2",
      flow: "password",
      scopes: scopes.length > 0 ? scopes : Object.keys(flows.password.scopes),
      tokenUrl: flows.password.tokenUrl,
      authorizationUrl: null,
    };
  }

  if (flows.implicit) {
    return {
      provider: "oauth2",
      flow: "implicit",
      scopes: scopes.length > 0 ? scopes : Object.keys(flows.implicit.scopes),
      authorizationUrl: flows.implicit.authorizationUrl,
      tokenUrl: null,
    };
  }

  throw new Error("This OAuth2 security scheme does not advertise a supported flow.");
}

async function resolveOpenIdDetails(
  scheme: Extract<SecurityScheme, { type: "openIdConnect" }>,
  credentials: OpenIdConnectCredentialInput | null | undefined,
): Promise<
  AuthorizationDetails & {
    flow: "authorizationCode";
    authorizationUrl: string;
    tokenUrl: string;
  }
> {
  const metadata = await fetchOidcMetadata(scheme.openIdConnectUrl);

  if (!metadata.authorization_endpoint || !metadata.token_endpoint) {
    throw new Error("The OpenID Connect discovery document is missing required endpoints.");
  }

  return {
    provider: "openIdConnect",
    flow: "authorizationCode",
    authorizationUrl: metadata.authorization_endpoint,
    tokenUrl: metadata.token_endpoint,
    scopes:
      normalizeScopes(credentials?.scopes).length > 0
        ? normalizeScopes(credentials?.scopes)
        : ["openid", "profile", "email"],
  };
}

async function buildAuthorizationRedirect(
  agentId: string,
  schemeId: string,
  requirementIndex: number | null,
  details: AuthorizationDetails & {
    flow: "authorizationCode" | "implicit";
    authorizationUrl: string;
  },
  credentials: OAuthCredentialInput | OpenIdConnectCredentialInput | null | undefined,
  redirectUri: string,
) {
  const stateId = randomUUID();
  const authUrl = new URL(details.authorizationUrl!);
  const verifier =
    details.flow === "authorizationCode" ? base64UrlEncode(Buffer.from(randomUUID())) : null;

  authUrl.searchParams.set("client_id", credentials?.clientId?.trim() || "");
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", details.scopes.join(" "));
  authUrl.searchParams.set("state", stateId);

  if (details.flow === "authorizationCode") {
    authUrl.searchParams.set("response_type", "code");
    if (verifier) {
      authUrl.searchParams.set("code_challenge", codeChallenge(verifier));
      authUrl.searchParams.set("code_challenge_method", "S256");
    }
  } else {
    authUrl.searchParams.set("response_type", "token");
  }

  await savePendingOAuthState({
    agentId,
    schemeId,
    requirementIndex,
    provider: details.provider,
    flow: details.flow,
    clientId: credentials?.clientId?.trim() || "",
    clientSecret: credentials?.clientSecret?.trim() || null,
    tokenUrl: details.tokenUrl ?? null,
    scopes: details.scopes,
    codeVerifier: verifier,
    redirectUri,
  });

  return authUrl.toString();
}

function storeCredential(
  agentId: string,
  schemeId: string,
  requirementIndex: number | null,
  credential: StoredCredential,
) {
  return patchStoredAgent(agentId, (agent) => ({
    ...agent,
    auth: {
      ...agent.auth,
      selectedRequirementIndex: requirementIndex,
      configuredCredentials: {
        ...agent.auth.configuredCredentials,
        [schemeId]: credential,
      },
      pendingOAuth: false,
      lastError: null,
      authenticatedAt: new Date().toISOString(),
    },
  }));
}

function pruneCookieValue(existingValue: string | null, cookieName: string) {
  return (existingValue ?? "")
    .split(";")
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .filter((chunk) => !chunk.startsWith(`${cookieName}=`));
}

function applyStoredCredentialToHeaders(
  headers: Headers,
  query: URLSearchParams,
  scheme: SecurityScheme,
  credential: StoredCredential,
) {
  if (scheme.type === "apiKey" && credential.type === "apiKey") {
    if (scheme.in === "header") {
      headers.set(scheme.name, credential.value);
    } else if (scheme.in === "query") {
      query.set(scheme.name, credential.value);
    } else {
      const existingCookies = pruneCookieValue(headers.get("Cookie"), scheme.name);
      existingCookies.push(`${scheme.name}=${credential.value}`);
      headers.set("Cookie", existingCookies.join("; "));
    }
    return;
  }

  if (scheme.type === "http" && credential.type === "http") {
    const authScheme = scheme.scheme || "Bearer";
    if (authScheme.toLowerCase() === "basic") {
      const username = credential.username ?? "";
      const password = credential.password ?? "";
      headers.set(
        "Authorization",
        `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`,
      );
      return;
    }

    const token = credential.token?.trim();
    if (token) {
      headers.set("Authorization", `${authScheme} ${token}`);
    }
    return;
  }

  if (credential.type === "oauth") {
    const schemeName = credential.tokenType?.trim() || "Bearer";
    headers.set("Authorization", `${schemeName} ${credential.accessToken}`);
  }
}

async function refreshOAuthCredential(agentId: string, schemeId: string, credential: StoredCredential) {
  if (credential.type !== "oauth" || !credential.refreshToken) {
    return credential;
  }

  const nextToken = await exchangeOAuthToken(
    credential.tokenUrl,
    formUrlEncoded({
      grant_type: "refresh_token",
      refresh_token: credential.refreshToken,
      ...(credential.clientId ? { client_id: credential.clientId } : {}),
      ...(credential.clientSecret ? { client_secret: credential.clientSecret } : {}),
    }),
    credential.clientId,
    credential.clientSecret ?? null,
  );

  const nextCredential: StoredCredential = {
    ...credential,
    accessToken: nextToken.accessToken,
    refreshToken: nextToken.refreshToken ?? credential.refreshToken,
    tokenType: nextToken.tokenType ?? credential.tokenType ?? null,
    expiresAt: nextToken.expiresAt ?? null,
  };

  await storeCredential(
    agentId,
    schemeId,
    (await getStoredAgent(agentId))?.auth.selectedRequirementIndex ?? null,
    nextCredential,
  );
  return nextCredential;
}

function isCredentialExpired(credential: StoredCredential) {
  if (credential.type !== "oauth" || !credential.expiresAt) {
    return false;
  }

  return Date.parse(credential.expiresAt) - Date.now() <= 30_000;
}

function buildAuthenticationHandler(agentId: string): AuthenticationHandler {
  return {
    headers: async () => {
      const agent = await getStoredAgent(agentId);
      if (!agent) {
        return {};
      }

      const headers = new Headers();
      for (const schemeId of activeRequirementSchemeIds(agent)) {
        let credential = agent.auth.configuredCredentials[schemeId];
        if (!credential) {
          continue;
        }

        if (isCredentialExpired(credential)) {
          credential = await refreshOAuthCredential(agent.id, schemeId, credential);
        }

        const scheme = lookupSecurityScheme(agent, schemeId);
        if (scheme.type === "apiKey" && scheme.in !== "header") {
          continue;
        }
        applyStoredCredentialToHeaders(headers, new URLSearchParams(), scheme, credential);
      }
      return Object.fromEntries(headers.entries());
    },
    shouldRetryWithHeaders: async () => {
      const agent = await getStoredAgent(agentId);
      if (!agent) {
        return undefined;
      }

      for (const schemeId of activeRequirementSchemeIds(agent)) {
        const credential = agent.auth.configuredCredentials[schemeId];
        if (credential?.type === "oauth" && credential.refreshToken) {
          const refreshed = await refreshOAuthCredential(agent.id, schemeId, credential);
          const headers = new Headers();
          applyStoredCredentialToHeaders(
            headers,
            new URLSearchParams(),
            lookupSecurityScheme(agent, schemeId),
            refreshed,
          );
          return Object.fromEntries(headers.entries());
        }
      }

      return undefined;
    },
  };
}

function withRequestDefaults(input: RequestInfo | URL, init?: RequestInit) {
  if (input instanceof Request) {
    return {
      url: input.url,
      init: {
        method: input.method,
        headers: input.headers,
        body: init?.body ?? input.body,
        signal: init?.signal ?? input.signal,
      } satisfies RequestInit,
    };
  }

  return {
    url: input.toString(),
    init: init ?? {},
  };
}

export async function createAgentFetch(agent: StoredAgent): Promise<typeof fetch> {
  const authFetch = createAuthenticatingFetchWithRetry(fetch, buildAuthenticationHandler(agent.id));

  return async (input, init) => {
    const agentSnapshot = await getStoredAgent(agent.id);
    if (!agentSnapshot) {
      throw new Error(`Agent ${agent.id} no longer exists.`);
    }

    const { url, init: baseInit } = withRequestDefaults(input, init);
    const nextUrl = new URL(url);
    const headers = new Headers(baseInit.headers ?? {});
    const requestInit: RequestInit & { dispatcher?: unknown } = {
      ...baseInit,
      headers,
    };

    for (const schemeId of activeRequirementSchemeIds(agentSnapshot)) {
      const credential = agentSnapshot.auth.configuredCredentials[schemeId];
      if (!credential) {
        continue;
      }

      const scheme = lookupSecurityScheme(agentSnapshot, schemeId);
      applyStoredCredentialToHeaders(headers, nextUrl.searchParams, scheme, credential);

      if (scheme.type === "mutualTLS" && credential.type === "mutualTLS") {
        const { Agent } = await import("undici");
        requestInit.dispatcher = new Agent({
          connect: {
            cert: credential.cert,
            key: credential.key,
            ca: credential.ca ?? undefined,
            passphrase: credential.passphrase ?? undefined,
          },
        });
      }
    }

    return await authFetch(nextUrl, requestInit);
  };
}

export async function submitAgentAuth(
  agentId: string,
  request: AgentAuthRequest,
  origin: string,
): Promise<AgentAuthResponse> {
  const agent = await getStoredAgent(agentId);
  if (!agent) {
    throw new Error(`Agent ${agentId} was not found.`);
  }

  const scheme = lookupSecurityScheme(agent, request.schemeId);
  const requirementIndex = resolveRequirementIndex(agent.card, request.requirementIndex);

  if (scheme.type === "apiKey") {
    const credentials = request.credentials as { value?: string | null } | null;
    const value = credentials?.value?.trim() ?? "";
    if (!value) {
      throw new Error("API key value is required.");
    }

    const updated = await storeCredential(agent.id, request.schemeId, requirementIndex, {
      type: "apiKey",
      value,
    });
    return {
      kind: "saved",
      agent: storedAgentToDetail(updated),
    };
  }

  if (scheme.type === "http") {
    const credentials = request.credentials as
      | {
          token?: string | null;
          username?: string | null;
          password?: string | null;
        }
      | null;
    const usesBasic = scheme.scheme.toLowerCase() === "basic";

    if (usesBasic) {
      const username = credentials?.username?.trim() ?? "";
      const password = credentials?.password ?? "";
      if (!username) {
        throw new Error("HTTP Basic authentication requires a username.");
      }

      const updated = await storeCredential(agent.id, request.schemeId, requirementIndex, {
        type: "http",
        username,
        password,
      });
      return {
        kind: "saved",
        agent: storedAgentToDetail(updated),
      };
    }

    const token = credentials?.token?.trim() ?? "";
    if (!token) {
      throw new Error("HTTP authentication requires a token.");
    }

    const updated = await storeCredential(agent.id, request.schemeId, requirementIndex, {
      type: "http",
      token,
    });
    return {
      kind: "saved",
      agent: storedAgentToDetail(updated),
    };
  }

  if (scheme.type === "mutualTLS") {
    const credentials =
      request.credentials && "cert" in request.credentials ? request.credentials : null;
    if (!credentials?.cert.trim() || !credentials?.key.trim()) {
      throw new Error("mTLS requires both a certificate and a private key.");
    }

    const updated = await storeCredential(agent.id, request.schemeId, requirementIndex, {
      type: "mutualTLS",
      cert: credentials.cert.trim(),
      key: credentials.key.trim(),
      ca: credentials.ca?.trim() || null,
      passphrase: credentials.passphrase?.trim() || null,
    });
    return {
      kind: "saved",
      agent: storedAgentToDetail(updated),
    };
  }

  if (scheme.type === "oauth2") {
    const credentials = request.credentials as OAuthCredentialInput | null;
    const details = resolveOAuth2Details(scheme, credentials);

    if (!credentials?.clientId?.trim()) {
      throw new Error("OAuth requires a client ID.");
    }

    if (details.flow === "clientCredentials") {
      const token = await exchangeOAuthToken(
        details.tokenUrl!,
        formUrlEncoded({
          grant_type: "client_credentials",
          scope: details.scopes.join(" "),
        }),
        credentials.clientId,
        credentials.clientSecret?.trim() || null,
      );

      const updated = await storeCredential(agent.id, request.schemeId, requirementIndex, {
        type: "oauth",
        provider: "oauth2",
        flow: details.flow,
        clientId: credentials.clientId.trim(),
        clientSecret: credentials.clientSecret?.trim() || null,
        scopes: details.scopes,
        tokenUrl: details.tokenUrl!,
        authorizationUrl: null,
        accessToken: token.accessToken,
        refreshToken: token.refreshToken ?? null,
        tokenType: token.tokenType ?? null,
        expiresAt: token.expiresAt ?? null,
      });

      return {
        kind: "saved",
        agent: storedAgentToDetail(updated),
      };
    }

    if (details.flow === "password") {
      if (!credentials.username?.trim() || !credentials.password) {
        throw new Error("OAuth password flow requires a username and password.");
      }

      const token = await exchangeOAuthToken(
        details.tokenUrl!,
        formUrlEncoded({
          grant_type: "password",
          username: credentials.username.trim(),
          password: credentials.password,
          scope: details.scopes.join(" "),
        }),
        credentials.clientId,
        credentials.clientSecret?.trim() || null,
      );

      const updated = await storeCredential(agent.id, request.schemeId, requirementIndex, {
        type: "oauth",
        provider: "oauth2",
        flow: details.flow,
        clientId: credentials.clientId.trim(),
        clientSecret: credentials.clientSecret?.trim() || null,
        scopes: details.scopes,
        tokenUrl: details.tokenUrl!,
        authorizationUrl: null,
        accessToken: token.accessToken,
        refreshToken: token.refreshToken ?? null,
        tokenType: token.tokenType ?? null,
        expiresAt: token.expiresAt ?? null,
      });

      return {
        kind: "saved",
        agent: storedAgentToDetail(updated),
      };
    }

    if (details.flow !== "authorizationCode" && details.flow !== "implicit") {
      throw new Error("This OAuth flow requires a browser redirect.");
    }

    const redirectDetails: AuthorizationDetails & {
      flow: "authorizationCode" | "implicit";
      authorizationUrl: string;
    } = details as AuthorizationDetails & {
      flow: "authorizationCode" | "implicit";
      authorizationUrl: string;
    };
    const redirectUri = new URL(`/api/agents/${agent.id}/oauth/callback`, origin).toString();
    const authUrl = await buildAuthorizationRedirect(
      agent.id,
      request.schemeId,
      requirementIndex,
      redirectDetails,
      credentials,
      redirectUri,
    );

    const updated = await patchStoredAgent(agent.id, (current) => ({
      ...current,
      auth: {
        ...current.auth,
        selectedRequirementIndex: requirementIndex,
        pendingOAuth: true,
        lastError: null,
      },
    }));

    return {
      kind: "redirect",
      agent: storedAgentToDetail(updated),
      authUrl,
      message: "Finish the browser authentication flow, then return to the app.",
    };
  }

  const credentials = request.credentials as OpenIdConnectCredentialInput | null;
  if (!credentials?.clientId?.trim()) {
    throw new Error("OpenID Connect requires a client ID.");
  }

  const details = await resolveOpenIdDetails(scheme, credentials);
  const redirectUri = new URL(`/api/agents/${agent.id}/oauth/callback`, origin).toString();
  const authUrl = await buildAuthorizationRedirect(
    agent.id,
    request.schemeId,
    requirementIndex,
    details,
    credentials,
    redirectUri,
  );

  const updated = await patchStoredAgent(agent.id, (current) => ({
    ...current,
    auth: {
      ...current.auth,
      selectedRequirementIndex: requirementIndex,
      pendingOAuth: true,
      lastError: null,
    },
  }));

  return {
    kind: "redirect",
    agent: storedAgentToDetail(updated),
    authUrl,
    message: "Finish the OpenID Connect flow in the browser, then return here.",
  };
}

export async function completeAuthorizationCode(agentId: string, stateId: string, code: string) {
  const pending = await consumePendingOAuthState(stateId);
  if (!pending || pending.agentId !== agentId) {
    throw new Error("OAuth state is missing or expired.");
  }

  if (!pending.tokenUrl) {
    throw new Error("OAuth token endpoint is missing.");
  }

  const token = await exchangeOAuthToken(
    pending.tokenUrl,
    formUrlEncoded({
      grant_type: "authorization_code",
      code,
      redirect_uri: pending.redirectUri,
      ...(pending.codeVerifier ? { code_verifier: pending.codeVerifier } : {}),
    }),
    pending.clientId,
    pending.clientSecret ?? null,
  );

  const updated = await storeCredential(agentId, pending.schemeId, pending.requirementIndex, {
    type: "oauth",
    provider: pending.provider,
    flow: pending.flow,
    clientId: pending.clientId,
    clientSecret: pending.clientSecret ?? null,
    scopes: pending.scopes,
    tokenUrl: pending.tokenUrl,
    accessToken: token.accessToken,
    refreshToken: token.refreshToken ?? null,
    tokenType: token.tokenType ?? null,
    expiresAt: token.expiresAt ?? null,
    authorizationUrl: null,
  });

  return updated;
}

export async function completeImplicitFlow(
  agentId: string,
  stateId: string,
  payload: {
    accessToken: string;
    tokenType?: string | null;
    expiresIn?: string | null;
  },
) {
  const pending = await consumePendingOAuthState(stateId);
  if (!pending || pending.agentId !== agentId) {
    throw new Error("OAuth state is missing or expired.");
  }

  const updated = await storeCredential(agentId, pending.schemeId, pending.requirementIndex, {
    type: "oauth",
    provider: pending.provider,
    flow: pending.flow,
    clientId: pending.clientId,
    clientSecret: pending.clientSecret ?? null,
    scopes: pending.scopes,
    tokenUrl: pending.tokenUrl ?? "",
    accessToken: payload.accessToken,
    refreshToken: null,
    tokenType: payload.tokenType ?? null,
    expiresAt:
      payload.expiresIn && Number.isFinite(Number(payload.expiresIn))
        ? new Date(Date.now() + Number(payload.expiresIn) * 1000).toISOString()
        : null,
    authorizationUrl: null,
  });

  return updated;
}

export async function failPendingOAuth(agentId: string, message: string) {
  await setAuthError(agentId, message);
  await patchStoredAgent(agentId, (agent) => ({
    ...agent,
    auth: {
      ...agent.auth,
      pendingOAuth: false,
    },
  }));
}
