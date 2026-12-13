# better-auth-notes

Notes each user keeps, signed in with Better Auth: a session cookie, an API key or an OAuth access token, through one descriptor over JSON and MCP alike, with Better Auth's own sign-up and sign-in routes beside the actions. A new user's first note is written by a Better Auth hook, as an Effect.

## Run it

From the repository root, after `vp install`:

```sh
node --import tsx packages/better-auth/examples/better-auth-notes/src/server.ts   # 127.0.0.1:3000
vp test packages/better-auth/examples/better-auth-notes
```

The example accepts API keys but leaves key creation disabled. To try it with a fresh database, add `createApiKey: true` to `Auth.routesFor` in [src/routes.ts](src/routes.ts) and restart the server. Once signed in, send `POST /api/auth/api-key/create` with the session cookie, `Origin: http://localhost:3000` and the JSON body `{"name":"notes"}`. Pass the returned `key` in the `x-api-key` header on action requests.

## Layout

```text
src/
├── identity/
│   ├── Identity.ts    the contract: the user, the descriptor clients declare, whoAmI
│   └── handlers.ts    whoAmI
├── notes/             the notes: contract, store, handlers
├── platform/
│   ├── better-auth.ts the Better Auth instance, as a service, and its hook
│   ├── login.ts       the descriptor's provider, with a lookup per scheme
│   └── notes.ts       the notes' store on the SqlClient Better Auth shares
├── Api.ts             the HTTP binding of a descriptor
├── routes.ts          the actions over JSON and MCP, and Better Auth's routes
└── server.ts          entrypoint
test/routes.test.ts    a signed-in user's cookie over HTTP
test/mcp.test.ts       a signed-in user's access token over MCP, from discovery
test/server.test.ts    sign-up through Better Auth's route, on a listening port
```

Better Auth, the notes and `Stored`'s kept answers, which let a `createNote` sent again with its `requestId` create one note, keep their tables in one SQLite database, `better-auth-notes.db`, and the server runs Better Auth's migrations as it starts. The instance is a demo: its secret is written in the file. A deployment reads the secret from configuration. The example serves no `loginPage` or `consentPage`, which an MCP client's sign-in sends its user to, and registers no client itself: a deployment serves both pages. To allow dynamic client registration, enable it on the provider and include `registerOAuthClient` in `Auth.routesFor`.
