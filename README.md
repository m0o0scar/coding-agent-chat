# A2A Console

Next.js workspace UI for importing and chatting with Agent2Agent-compatible agents.

## What It Does

- Imports agents from a base URL or Agent Card URL
- Stores agent credentials and OAuth state server-side under `~/.codex-chat/a2a/`
- Supports API key, HTTP auth, OAuth 2.0, OpenID Connect, and mTLS configuration
- Streams A2A task updates, agent messages, and artifacts into the browser
- Persists conversation contexts per imported agent in local storage

## Run

```bash
pnpm install
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000).

## Architecture

- `src/lib/server/a2a/agent-card.ts`
  Agent Card import, validation, transport choice, and card snapshots
- `src/lib/server/a2a/store.ts`
  File-backed persistence for imported agents, auth state, OAuth handshakes, and conversations
- `src/lib/server/a2a/auth.ts`
  Scheme-aware credential handling and authenticated fetch creation
- `src/lib/server/a2a/client.ts`
  A2A SDK client factory and authenticated extended-card refresh
- `src/lib/server/a2a/conversations.ts`
  Conversation entry normalization and task replay helpers
- `src/lib/server/a2a/stream.ts`
  Live message/task/artifact streaming into the app event model
- `src/app/api/*`
  Agent, auth, conversation, and task routes used by the UI

## Verification

```bash
pnpm lint
pnpm build
pnpm start
```
