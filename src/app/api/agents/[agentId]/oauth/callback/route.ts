import { completeAuthorizationCode, failPendingOAuth } from "@/lib/server/a2a/auth";
import { refreshStoredAgentCard } from "@/lib/server/a2a/client";

export const runtime = "nodejs";

type Params = {
  params: Promise<{
    agentId: string;
  }>;
};

function page(title: string, body: string, closeWindow = false) {
  return new Response(
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; background: #f4efe6; color: #171717; padding: 40px; }
      main { max-width: 560px; margin: 0 auto; background: white; border: 1px solid #d9cfbf; border-radius: 20px; padding: 24px; }
      h1 { margin: 0 0 12px; font-size: 1.5rem; }
      p { line-height: 1.6; margin: 0; }
    </style>
  </head>
  <body>
    <main>
      <h1>${title}</h1>
      <p>${body}</p>
    </main>
    ${
      closeWindow
        ? `<script>setTimeout(() => window.close(), 800);</script>`
        : `<script>
          const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
          const params = new URLSearchParams(hash);
          if (params.get("access_token") && params.get("state")) {
            fetch(window.location.pathname.replace("/callback", "/fragment"), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                state: params.get("state"),
                access_token: params.get("access_token"),
                token_type: params.get("token_type"),
                expires_in: params.get("expires_in"),
                error: params.get("error"),
                error_description: params.get("error_description"),
              }),
            }).then(async (response) => {
              const body = await response.json().catch(() => ({}));
              document.body.innerHTML = '<main><h1>' + (response.ok ? 'Authentication complete' : 'Authentication failed') + '</h1><p>' + (body.message || body.error || 'You can close this window and return to the app.') + '</p></main>';
              setTimeout(() => window.close(), 800);
            });
          }
        </script>`
    }
  </body>
</html>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
      },
    },
  );
}

export async function GET(request: Request, context: Params) {
  const { agentId } = await context.params;
  const url = new URL(request.url);
  const error = url.searchParams.get("error");
  const errorDescription = url.searchParams.get("error_description");
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");

  if (error) {
    await failPendingOAuth(agentId, errorDescription || error);
    return page("Authentication failed", errorDescription || error, true);
  }

  if (state && code) {
    try {
      await completeAuthorizationCode(agentId, state, code);
      await refreshStoredAgentCard(agentId).catch(() => {});
      return page("Authentication complete", "You can close this window and return to the app.", true);
    } catch (callbackError) {
      return page(
        "Authentication failed",
        callbackError instanceof Error ? callbackError.message : "OAuth callback failed.",
        true,
      );
    }
  }

  return page(
    "Completing authentication",
    "If this flow returned an access token in the URL fragment, it will be captured automatically.",
  );
}
