# better-auth-notes

Notes each user keeps, signed in with Better Auth: a session cookie, a `bearer()` token or an API key over JSON, an OAuth access token over MCP, with Better Auth's own sign-up and sign-in routes beside the actions. A new user's first note is written by a Better Auth hook, as an Effect.

## Run it

From the repository root, after `vp install`:

```sh
node --import tsx packages/better-auth/examples/better-auth-notes/src/server.ts   # 127.0.0.1:3000
vp test packages/better-auth/examples/better-auth-notes
```

## Layout

```text
src/
├── identity/
│   ├── Identity.ts    the contract: the user, the descriptor clients declare, whoAmI
│   ├── auth.ts        the Better Auth instance, as a service, and its hook
│   ├── verifier.ts    the served descriptor and its provider
│   ├── mcp.ts         the MCP endpoint's provider, from OAuth access tokens, and its discovery
│   └── handlers.ts    whoAmI
├── notes/             the notes: contract, store, handlers
├── platform/notes.ts  the notes' store on the SqlClient Better Auth shares
├── Api.ts             the HTTP binding of a descriptor
├── routes.ts          the actions over JSON and MCP, and Better Auth's routes
└── server.ts          entrypoint
test/routes.test.ts    a signed-in user's cookie and token over HTTP
test/mcp.test.ts       a signed-in user's access token over MCP, and discovery
test/server.test.ts    sign-up through Better Auth's route, on a listening port
```

Better Auth, the notes and `Stored`'s kept answers, which let a `createNote` sent again with its `requestId` create one note, keep their tables in one SQLite database, `better-auth-notes.db`, and the server runs Better Auth's migrations as it starts. The instance is a demo: its secret is written in the file, and it runs `testUtils()`, which `Testing.signedIn` needs: the plugin serves no route, but gives server code a way to mint any user's session. A deployment reads the secret from configuration. The example serves no `loginPage` or `consentPage`, which an MCP client's sign-in sends its user to, and registers no client itself: a deployment serves both pages and enables oauth-provider's client registration for the MCP clients it accepts.
