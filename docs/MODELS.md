# Model Management

This file documents how the app decides which models to show for each coding agent provider, and how to update that behavior.

## Current Behavior

The UI does not own any provider model list.

- The browser reads `status.models` and `status.defaultModel` from `/api/status`.
- Each provider adapter is responsible for producing those fields.
- The selected model is then sent back in `/api/chat` as `model`.

Relevant shared types:

- `src/lib/types.ts`
- `src/lib/server/agents/types.ts`

## Provider Rules

### Codex

Source:

- Curated list in `src/lib/server/codex.ts` as `CODEX_MODEL_OPTIONS`
- Local config awareness from `~/.codex/config.toml`

Behavior:

- We return the curated list by default.
- We also read `model = "..."` from `~/.codex/config.toml`.
- If the configured model is not already in the curated list, we prepend it so the UI can still show and preserve it.

Code:

- `src/lib/server/codex.ts`
  - `CODEX_MODEL_OPTIONS`
  - `readCodexConfiguredModel()`
  - `codexModelOptions()`
  - `getAppStatus()`

How to update:

- If OpenAI adds or removes recommended Codex-compatible models, update `CODEX_MODEL_OPTIONS`.
- Keep the local-config injection logic, because users may set a model that is newer than our curated list.

Notes:

- Codex model selection is applied by starting `codex app-server` with `-c model="..."`.

### Gemini

Source:

- Curated list in `src/lib/server/acp.ts` as `GEMINI_MODEL_CATALOG`

Behavior:

- We currently do not discover models dynamically from Gemini CLI.
- The app returns the curated Gemini list directly.

Code:

- `src/lib/server/acp.ts`
  - `GEMINI_MODEL_CATALOG`
  - `providerConfigs.gemini`
  - `getModelCatalog()`

How to update:

- If Gemini CLI changes its supported model names or routing aliases, update `GEMINI_MODEL_CATALOG`.
- Prefer keeping both routed aliases and explicit model ids when the CLI supports them.
- If Gemini later adds a stable machine-readable model listing command or ACP model enumeration that works reliably here, replace the curated catalog with dynamic discovery.

Notes:

- Gemini model selection is applied by starting ACP as `gemini --model <id> --experimental-acp`.

### Cursor

Source:

- Dynamic discovery from `agent --list-models` or `cursor-agent --list-models`
- Fallback curated list in `src/lib/server/acp.ts` as `CURSOR_FALLBACK_MODEL_CATALOG`

Behavior:

- On status fetch, we try to read the live model list from Cursor CLI.
- We parse the CLI output into `models` plus `defaultModel`.
- If discovery fails or returns nothing usable, we fall back to a small curated list so the UI still works.

Code:

- `src/lib/server/acp.ts`
  - `CURSOR_FALLBACK_MODEL_CATALOG`
  - `parseCursorModelCatalog()`
  - `providerConfigs.cursor.listModels`
  - `getModelCatalog()`

How to update:

- If Cursor changes the text format of `--list-models`, update `parseCursorModelCatalog()`.
- Keep the fallback catalog minimal but useful, so the UI still has sane options if CLI discovery breaks.

Notes:

- Cursor model selection is applied by starting ACP as `agent --model <id> acp` or equivalent.

## Where The UI Reads Models

Client code:

- `src/app/page.tsx`

Server route:

- `src/app/api/status/route.ts`

Behavior:

- Provider switch loads that provider's `status.models` and `status.defaultModel`.
- The selected model is persisted in local storage per provider.
- Changing model starts a new conversation to avoid resuming an old thread with mixed model settings.

## Recommended Maintenance Policy

Use this order of preference:

1. Dynamic provider-native discovery, if the provider exposes a stable supported model list.
2. Curated list plus local-config awareness, if the provider supports arbitrary model ids but does not expose a reliable list.
3. Curated fallback only, if no better option exists.

## Future Improvements

- Add `modelSource` to provider status, for example `dynamic`, `curated`, or `curated+config`.
- Add a small verification command per provider so we can periodically validate that curated ids still launch.
- If Codex or Gemini later expose a stable model-list endpoint or ACP session model enumeration, switch them away from hardcoded catalogs.
