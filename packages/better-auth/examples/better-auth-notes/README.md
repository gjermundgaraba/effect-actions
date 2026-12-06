# better-auth-notes

Notes each user keeps, signed in with Better Auth: a session cookie, a `bearer()` token or an API key, over JSON and MCP, with Better Auth's own sign-up and sign-in routes beside the actions.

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
│   ├── auth.ts        the Better Auth instance, as a service
│   ├── verifier.ts    the served descriptor and its provider
│   └── handlers.ts    whoAmI
├── notes/             the notes: contract, store, handlers
├── platform/notes.ts  the notes' store on the SqlClient Better Auth shares
├── Api.ts             the HTTP binding of a descriptor
├── routes.ts          the actions over JSON and MCP, and Better Auth's routes
└── server.ts          entrypoint
test/routes.test.ts    a signed-in user over HTTP and MCP
test/server.test.ts    sign-up through Better Auth's route, on a listening port
```

Better Auth and the notes keep their tables in one SQLite database, `better-auth-notes.db`, and the server runs Better Auth's migrations as it starts. The instance is a demo: its secret is written in the file, and it runs `testUtils()`, which `Testing.signedIn` needs: the plugin serves no route, but gives server code a way to mint any user's session. A deployment reads the secret from configuration.
