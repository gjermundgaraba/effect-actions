# Feature map

One file per surface a consumer's caller reaches. Each says how a caller gets to it, the commands that drive it, and the answer that proves it works.

| Feature | Example | What it covers |
| --- | --- | --- |
| [http.md](http.md) | notes-service | JSON routes: calls, declared errors, authentication and scopes, idempotency, the OpenAPI document |
| [mcp.md](mcp.md) | notes-service | MCP tools over HTTP and stdio |
| [cli.md](cli.md) | notes-service | `ActionCli.remote` commands calling the server |
| [rpc.md](rpc.md) | live-rpc | Effect RPC over a WebSocket, with a watch of a room |
| [events.md](events.md) | build-events | Events watched from the CLI as they happen |
| [toolkit.md](toolkit.md) | assistant | Actions given to a model as a native Toolkit, with approval |

Not mapped yet: `ActionEntity` (shopping-carts), webhook delivery to a receiver (build-events' notifier, which needs a public URL), and kitchen-sink. Their tests cover them: `vp test examples/<example>`.
