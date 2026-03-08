# A2A Notes

This project is now an A2A-native client.

## Runtime Model

- Imported agents are stored server-side in `~/.codex-chat/a2a/store.json`.
- The browser keeps only UI selection state, such as the current `agentId` and `contextId`.
- Conversation history is cached locally in the store and refreshed opportunistically from `tasks/get` for known task ids.

## Supported Transports

- `JSONRPC`
- `HTTP+JSON`

If an agent only advertises `GRPC`, the import fails with a validation error in v1.

## Supported Authentication

- `apiKey`
- `http`
- `oauth2`
- `openIdConnect`
- `mutualTLS`

Authentication material is not stored in browser local storage.

## Current Product Limits

- Composer input is `text/plain` only.
- Push notifications are not wired yet.
- There is no `listTasks` endpoint in the current A2A JS SDK, so the app tracks task ids per context in its local store.
