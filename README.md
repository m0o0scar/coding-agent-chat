# Agent Console

Next.js chat UI for local coding agents.

Current adapter:

- `codex`: implemented via `codex app-server`

Planned adapter slots:

- `claude`
- `gemini`

## What it does

- Detects whether the selected CLI is installed
- Auto-installs Codex CLI with streamed installer output when missing
- Detects login state
- Starts ChatGPT login for Codex when needed
- Streams reasoning, tool progress, command output, and final answers into the browser
- Persists the current thread id per provider in local storage

## Run

```bash
pnpm install
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000).

## Architecture

- `src/lib/server/agents/types.ts`
  Adapter contract shared by every provider
- `src/lib/server/agents/index.ts`
  Provider registry and metadata
- `src/lib/server/agents/codex.ts`
  Codex adapter wiring
- `src/lib/server/codex.ts`
  Codex app-server transport and event normalization
- `src/app/api/*`
  Provider-aware HTTP routes used by the UI

## Verification

```bash
pnpm lint
pnpm build
pnpm start
```
