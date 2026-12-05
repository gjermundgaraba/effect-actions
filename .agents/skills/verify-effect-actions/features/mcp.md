# MCP tools

`ActionMcp` serves each action as an MCP tool, over Streamable HTTP or stdio. notes-service serves its notes at `/mcp` and from `src/stdio.ts`.

## Sub-features

- `mcp-http` calls a tool over HTTP as a signed-in user.
- `mcp-refuse` refuses a call with no token, with a `WWW-Authenticate` challenge naming the scope.
- `mcp-stdio` calls a tool on the stdio server.

## How to get to it (user POV)

An agent host adds the server (`claude mcp add --transport http notes $B/mcp --header "Authorization: Bearer ada"`) and its model calls the tools. Drive the same requests with `curl`, as MCP 2026-07-28 sends them.

## Driving it with curl and stdio

Preconditions: notes-service is launched on `$B`, and a note exists for `ada` (see [http.md](http.md)).

- **Call a tool.** With `call='{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"listNotes","arguments":{},"_meta":{"io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}'`, run `curl -s -X POST $B/mcp -H 'authorization: Bearer ada' -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H 'mcp-protocol-version: 2026-07-28' -H 'mcp-method: tools/call' -H 'mcp-name: listNotes' -d "$call"`. The result has `"isError":false`, the note in `structuredContent`, the same JSON as a text block, and `serverInfo` `notes-service` in `_meta`.
- **No token.** The same request without `authorization`, with `-D -`, answers `401` and `www-authenticate: Bearer scope="notes:read", resource_metadata=…/.well-known/oauth-protected-resource/mcp`.
- **stdio.** `echo` a `tools/call` of `getStatus` (the same `call` with `"name":"getStatus"`) into `node --import tsx examples/notes-service/src/stdio.ts`. It prints one result whose `structuredContent` is `{"service":"notes-service","notes":0}`: the stdio server has its own store.

## Gotchas

- Without the `mcp-protocol-version` header the server answers `-32020 MCP-Protocol-Version header is required`, and the `mcp-method` and `mcp-name` headers must match the body.
- The challenge's `resource_metadata` says `localhost:3000` unless `PUBLIC_URL` is set; the port isn't read from `PORT`.
