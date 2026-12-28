# Changelog

## 0.49.2

A maintenance release: the code of both packages is 0.49.1's. `effect-actions-better-auth` takes `effect-actions` `^0.49.2` as its peer, so upgrade both together, and is now tested on Better Auth 1.7.32, which its `~1.7.29` peers already accept.

## 0.49.1

Built and tested on Effect 4.2.2; the `effect` peer stays `~4.2.0`, and this package's API is unchanged. Move `effect` and every `@effect/*` package together. Under Effect 4.2.2:

- An MCP server answers a request whose `id` is a fraction or an unsafe integer, such as `1.5`, with `-32600` and `id: null`, where it ran the call. Over stdio it also refuses one with `id: null` or without `jsonrpc: "2.0"`, as HTTP already did. `ActionMcp.client` sends none of these.
- An MCP `tools/call` span of a result with `isError` ends as failed, with the declared error's `_tag` in `error.type`, or `_OTHER`, where it succeeded with `tool_error`. Check alerts that count failed spans.
- `ActionMcp.runStdio` ends, logging the error to stderr, once writing to stdout fails, where it kept running until the host closed stdin. It succeeds, so the process exits 0.
- An `ActionCli` command reads a separately written value that starts with `-` and holds a space, such as `--note "- check"`, as that value, where it read a flag.
- A native rpc of an `ActionEntity` annotated both `ClusterSchema.Persisted` and `ClusterSchema.WithTransaction` runs again after a retryable `SqlError` defect, such as a deadlock, where the defect was its reply. Make its effects outside the transaction safe to repeat. Actions and events are not affected.

## 0.49.0

### Breaking changes

**`Webhook.layer` sends with its own fetch client and ignores your `HttpClient`.** Before, a client that follows redirects, such as one with `HttpClient.followRedirects`, could take a delivery to an address the layer had not checked. Old code still compiles, so check these by hand:

- Delete the `HttpClient` you provided only for webhooks: its proxy and middleware no longer apply.
- Provide fetch options, such as a proxy's `dispatcher`, to `Webhook.layer` as `FetchHttpClient.RequestInit`, or a whole `fetch` as `FetchHttpClient.Fetch`. A `fetch` you provide must honour `redirect: "manual"`: one that follows redirects brings the problem back.
- One provided at the server's root reaches `Webhook.layer` too, so keep credentials out of its headers: every subscriber's callback receives them. One provided only to the routes no longer reaches a delivery.
- A test that answered deliveries with an `HttpClient` now POSTs to the real network. Provide a `Fetch`, as [build-events' tests](examples/build-events/test/support/memory.ts) do for a handler and [its notifier's test](examples/build-events/test/notifier.test.ts) for routes.

**IPv6 callbacks must be global unicast.** `Webhook.layer` refuses every IPv6 address outside `2000::/3`, such as the deprecated site-local `fec0::/10`, which it used to accept. List a receiver at such an address in `allowedCallbacks`.

### Other changes

`ActionHttp.layer` encodes each element and final answer of an action's event stream once instead of twice, so large ones cost the server less. The events sent are the same.

A `progress` value that matches its schema's type but does not encode, such as a function in a `Schema.Unknown` field, now ends an HTTP stream with `Internal server error`, or answers an empty 500 before the first event, and is logged and reported. It used to send the encoding error to the caller and report nothing.

A `subscription` hook that dies, such as on a failed upstream join, runs again at a later poll. Its failure was kept for as long as the subscriber polled more often than `lease`, 5 minutes by default, failing every poll until then. A hook that keeps dying now runs at every poll.

`Webhook.layerReceiver` answers 413 to a delivery over the host's `MaxBodySize`, where it answered 401. The server now skips that occurrence and sends a gap, instead of retrying it while later occurrences wait. Any other body it cannot read is a 400.

An `Event.Events` `publish` or `notify` interrupted while its write commits, such as by a caller disconnecting, now wakes subscribers. Before, the write was kept but streams and webhooks waited for the next announcement or, for a `check` source without `notified`, its next timed read. One that fails or is interrupted without keeping its write may now wake them too, which costs an extra read. It may also call `Stored.ChangeListener` with nothing changed: read `Stored.changeSignal` to learn whether anything did.

## 0.48.0

`ActionRpc.layer` sends ready action values together on acknowledged JSON protocols such as WebSocket, so a burst no longer needs a round trip per value. Handlers can run further ahead of slow readers. Clients still receive individual values. Check custom frame limits against `ActionRpc.layer`.

## 0.47.0

`client.watch(event, input, { synchronize: true })` brackets replay with `CatchingUp` and `CaughtUp`, including when nothing changed. A `Gap` ends this watch so a client can replace its snapshot. Ordinary watches keep delivering occurrences and gaps as before. See [the room view](examples/live-rpc/src/live.ts).

Upgrade HTTP and RPC servers before enabling synchronized streams. A 0.46.0 server rejects the new field as invalid input, even in automatic mode. Explicit `mode: "poll"` needs no new request field. Synchronized MCP watches use polling and require explicit page flags. Webhook delivery and forced MCP streams support ordinary watches only.

## 0.46.0

`client.watch(event, input, { onWatch })` reports retries, progress (including quiet checkpoints) and retry exhaustion without adding items to the stream.

## 0.45.0

**Choose which Better Auth endpoints to serve.** `Auth.routesFor({ signInSocial: true, callbackOAuth: true, error: true, signOut: true })` mounts those endpoints with Better Auth’s paths and methods. Plugin endpoints are selectable too. Selecting `oauth2Authorize` includes OAuth discovery. Keep `Auth.routes` to serve every endpoint.

## 0.44.0

`ActionMcp.decodeResult(action, result)` decodes a tool result received by another MCP client without calling the tool again. A stream action returns its collected elements as an array.

## 0.43.0

### Breaking changes

**Protected retries belong to the caller on every surface.** This reverses the shared key space for protected actions on `Action.client`, the Toolkit, MCP over stdio and local CLI commands. Move `principal: user => user.id` from each `Authentication.make` options object to `static principal(user: User) { return user.id }` on the identity service. Replace `Login.principal(user)` with `Login.identity.principal(user)`. Use `Authentication.make("app.Login", CurrentUser)` for the default Bearer scheme and `Authentication.Options` in place of `Authentication.Options<User>`. Protected actions with an `idempotencyKey` require the same function even in local-only apps. Keep the same principal values to reuse remote answers and webhook subscriptions. Public keys stay shared. A previous local answer has no owner, so reconcile outstanding retries before upgrading a persistent store to avoid repeating writes.

**Better Auth trial integrations now use `api` for adapter calls.** Replace `Effect.promise(() => context.internalAdapter.deleteUserSessions(id))` with `api((_, context) => context.internalAdapter.deleteUserSessions(id))`. The service no longer exposes `context`. Existing endpoint callbacks still work. `Testing.signedIn` joins the caller's transaction and can fail with `BetterAuthError`.

**Resolve the Better Auth handler when building selected routes.** In trial integrations, replace `Auth.handler` with `const { handler } = yield* Auth` inside the route builder and pass `handler` to `HttpRouter.add`. The routes can now use the same `Auth.layer` as the rest of the app without providing `Auth` to each request. Keep `Auth.routes` to mount every endpoint.

**Mount Better Auth's HTTP routes outside transactions on the same client.** The trial promised that HTTP after hooks waited for an outer commit. Better Auth starts its own hook queue, so a welcome email could go out for a rolled-back user. `Auth.routes` and the service’s `handler` now fail before dispatch in that configuration. Move transaction middleware off the auth routes and use `api` for work that must commit together.

**One Better Auth instance type works for sessions and OAuth.** `BetterAuth.Instance` now requires a string `baseURL` on the resolved `$context`. Pass the result of `betterAuth(...)` directly. If a wrapper declared `$context` as `Promise<unknown>`, let TypeScript infer its type or use `BetterAuth.Instance["$context"]`.

**The Effect building a verifier returns the provider's parts.** `Authentication.layer` takes `verify`, or an Effect building `Authentication.Built`, `{ verify, protectedResource?, keys? }`, and its options take plain values: a `protectedResource` or `keys` read from configuration or a service is returned beside `verify` by the one Effect that builds it, where each option took an Effect of its own, built apart from the verifier. A `protectedResource` option under a descriptor without Bearer stays a type error, and one the Effect returns there is refused when the layer builds. Migrate: return `{ verify }` from an Effect that returned the verifier, and move an Effect-built `protectedResource` into it, as `examples/notes-service/src/identity/verifier.ts` does. `BetterAuth.layer` returns the instance's cookie name this way.

**A descriptor's `security` is a record of named schemes.** `Authentication.Options.security` is always a non-empty record of named native schemes, `{ bearer: HttpApiSecurity.bearer }` when left out, such as `{ session: HttpApiSecurity.apiKey({ in: "cookie", key: "session" }), bearer: HttpApiSecurity.bearer }`, and every verifier receives `{ scheme, credential }`, the chosen scheme's name and the credential it decodes. A host accepting several credentials for one identity names each in one descriptor, with one `Authentication.layer` whose verifier switches on `scheme`. The first scheme in declaration order whose credential a request presents is the one verified, on every surface alike, and its refusal is final: no other scheme is tried. None presented is refused as before, with Bearer's challenge where Bearer is among the schemes, which names `invalid_token` only when Bearer was the scheme chosen. OpenAPI keys every scheme `<name>.<scheme>`, so adding a scheme keeps the existing ones' keys, `ActionHttp` redacts API keys on its endpoints and client spans, and `ActionRpc.make` refuses a record holding an API key in the query. This reverses three recorded guarantees: "one scheme per descriptor, with no fallback", and 0.10.0's scheme keyed by the descriptor's name as it is, `example.Login`, and verifier receiving the credential Effect's native scheme decodes. Migrate: a lone `security: X` becomes `security: { <name>: X }`, and a record naming Bearer `token` names it `bearer` to keep the default's key; a verifier `(token) =>` becomes `({ credential: token }) =>`, and one called by hand is called with `{ scheme, credential }`; a type naming a descriptor's scheme, such as `Descriptor<I, A, HttpApiSecurity.Http>` or `Verify<A, HttpApiSecurity.Http, R>`, names `{ readonly bearer: HttpApiSecurity.Http }`; a client encoding a credential itself passes `Auth.security.<name>` to `HttpApiClient.securityEncode`, and generated OpenAPI clients use `<name>.<scheme>`; merge descriptors for one identity only where surfaces accept the same credentials in the same order. Keep separate descriptors when, for example, only the browser may send a cookie.

**`Authentication.admit` admits a caller the router never routes, by any scheme.** A Node `upgrade` handler, or any caller holding a request the router never saw, runs `Authentication.admit(Login, request, run?)`: it takes `{ url?, headers }`, which an `IncomingMessage` and a web `Request` are as they are, decodes the credential of whichever scheme the descriptor declares, a cookie, a query or header API key, Basic or Bearer, runs the provider's own verifier, then `run` as the caller, the identity when left out, and fails with the response a protected route sends for a refusal, of the verifier or of `run`: status, JSON, `no-store` and challenge. It requires the descriptor's provider, the one the routes are served with. `Authentication.bearerTokenOf` is gone, and `Authentication.refusalResponse` takes only a refusal or `Action.Unavailable` and `{ protectedResource }`: its `authentication` option, its declared errors and the `authorization` option are gone, since a caller holding a descriptor admits with `admit`. Migrate: a handler reading `bearerTokenOf(request.headers.authorization)`, calling its verifier and answering a failure with `refusalResponse(error, { authentication, protectedResource, authorization })` becomes `Authentication.admit(Login, request, scopeCheck)`, provided the descriptor's provider, writing `HttpServerResponse.toWeb` of its failure; clankerauth's SDK `Resource.admit` and `watch`, built on the old path, move to it when clankerauth upgrades, and an application calling them, such as clankerdesk's upgrade handler, provides the resource's `provider` where the handler runs. A refusal no provider verified, such as a forward-auth challenge, keeps `refusalResponse(error, { protectedResource })`.

**One implementation type serves actions and event types.** `Action.implement` and `Event.implement` both return an `Action.Implementation`, whose `contracts` lists the actions or event types it answers, in place of an action implementation's `actions` and an event implementation's `events`; `Event.Implementation`, `Event.AnyImplementation` and `Event.Authorize` are gone, `Action.Authorize` taking an event type too, and `ActionEntity.reaching` returns one implementation of the entity's actions and event types, where it returned a list of one of each. `Action.AnyImplementation<C>` is an implementation of the contracts `C`, its default still the actions alone, so `ActionToolkit.make` and `ActionCli.command` keep refusing event implementations. The build types `Action.BuildError` and `Action.BuildServices` read an implementation of either, and `Action.Client<Apps, Listed>` and `Action.Watch<App, Listed>` take one list of the contracts offered, where `Client` took the actions and the event types apart. A value no `implement` made, such as a spread copy, is refused with `Not an implementation made by Action.implement or Event.implement`. The in-process `Action.client` now reports a failure its action's schemas reject as the failure's defect first and the schema error second, as every server does. Migrate: read `app.contracts` where you read `app.actions` or `app.events`; write `Action.Implementation` and `Action.AnyImplementation<Event.Any>` for `Event.Implementation` and `Event.AnyImplementation`, and `Action.Authorize` for `Event.Authorize`; spread `ActionEntity.reaching(entity)` no longer, as in `[app, ...ActionEntity.reaching(Room)]`, but list it, `[app, ActionEntity.reaching(Room)]`; write `Action.Client<Apps, A | E>` for `Action.Client<Apps, A, E>`; a test reading the client's first defect for a rejected failure reads the second.

**One `allowAll` authorizes actions and event types.** `Action.allowAll` is typed for any contract, and `Event.implement` takes it as `Action.implement` does; `Event.allowAll` is gone, and the messages for a protected implementation without `authorize` name `Action.allowAll` for either kind. Migrate: replace `Event.allowAll` with `Action.allowAll`, importing `Action` where the file has only `Event`.

**Surfaces select with `contracts`.** The option listing what a surface serves or a client calls, which takes actions and event types alike, is `contracts`, as an implementation's own list is: `ActionHttp.layer`, `ActionRpc.layer`, `ActionMcp.layerHttp` and `runStdio`, `ActionToolkit.make`, `ActionCli.make` and `remote`, and `Action.client`. A binding's `actions` and `events` keep their names. A listed contract no implementation or binding holds throws `Listed in contracts, but …`, where it said `Listed in actions`. Migrate: rename the option, `{ actions: [GetUser, UserRenamed] }` to `{ contracts: [GetUser, UserRenamed] }`.

**`ActionCli.remote` and `remoteCommand` take the client's options as `connection`.** A remote command builds `ActionHttp.client` of the binding it was given from `connection`: the options `ActionHttp.client` takes, `{ baseUrl, transformClient }`, or an Effect of them, run each time a command runs. The `client` option, which took an Effect of a client built from the binding a second time, is gone, and with it a client holding some methods only or another binding's. `ActionCli.Calling` is `ActionCli.Connecting`. Migrate: `client: ActionHttp.client(Http, options)` becomes `connection: options`, and an Effect returning `yield* ActionHttp.client(Http, options)` returns `options`; a command of your own that yielded that Effect builds the client from it, `ActionHttp.client(Http, yield* connection)`, as `examples/notes-service/src/commands.ts` does; options held in a variable whose `transformClient` adds an error or a service are annotated `ActionHttp.ClientOptions<E, R>`. clankerauth and clankerbot move their remote commands when they take this release; clankercreds and clankerfiles pass no client and change nothing.

**`ActionCli.command` and `make` run a command through `Action.client`.** A local command builds its implementation into the layer graph it runs in, as `Action.client` does: under a layer the host provides around the program that built it, every run shares that build, and with none, each run builds its own and releases it after the call as before. This reverses the guarantee that each run builds the implementation "even where the host already built them". Its input and answer pass through their JSON codecs as an in-process client's do, so an input's decoding runs twice; a declared error that does not encode is the command's defect, as on every other surface, where it printed its tag and message; and a missing or twice-implemented action is refused with `Action.client`'s messages, `Listed in contracts, but no implementation holds it` and `Duplicate action`. Migrate: a host that wants a build per run provides the layer building the implementation only to what else needs it, not around the command.

**`Binding.group` is gone.** An `ActionRpc` binding no longer carries `group`, the typed native group of its rpcs: the server never served it, it lacked every `<event>/poll`, and a client of it failed under any serialization other than JSON. Migrate: call actions and watch events through `ActionRpc.client`; a binding's own native rpcs stay on `rpcs`, whose methods the client has too.

**`ActionToolkit.openApprovals` and `ActionToolkit.Approval` are gone.** Listing a conversation's open approval requests is the application's: the kitchen-sink example keeps the function in [approvals.ts](examples/kitchen-sink/src/assistant/approvals.ts). Copy that file to keep using it.

**Event wakes wait for the commit.** `Event.layerMemory` and `Stored.layerEvents` wake subscribers through Effect's `Reactivity`, which each now also provides, so a `notify` or `publish` inside `sql.withTransaction` in handlers they are provided to wakes subscribers once the outermost transaction commits, and none if it rolls back, where it woke them at once, before the write could be read. `Stored.ChangeListener` is woken the same way, so it is called once the change commits and never for a change rolled back. This reverses the recorded "called inside the transaction that wrote the change, before that commits". `Event` now imports `effect/reactivity/Reactivity` too. Under `Event.layerMemory` a `publish` rolled back stays in the log, reaching subscribers with the next wake, and a `notify` or `publish` from a fiber forked inside a transaction that runs after it ends dies. Migrate: a `notify` placed after a transaction only to wait for its commit may move inside it; fork such a fiber with `Context.omit(sql.transactionService)`; a page loading Effect from an import map maps `effect/reactivity/Reactivity`.

**`Event.Events` can only be built by `Event.layerMemory` or `Stored.layerEvents`.** It holds the library's own attachments under a private key, so an `Events` neither built, such as `Event.Events.of({ notify, publish })`, is a type error where an implementation built over it died. Migrate: a test faking `Events` provides `Event.layerMemory` instead.

**`Event.Listed` is gone**, a type nothing used.

**`Console` under `ActionMcp.runStdio` and a CLI command writes its arguments to stderr as given.** Every writing method, `count`, `group`, `table`, `timeEnd` and `trace` among them, passes its arguments to `Console.error` without Node's formatting, so `Console.count("x")` writes `x` where it wrote `x: 1`, `timeEnd` and `timeLog` write their label without the elapsed time, and `trace` writes no stack, while `time`, `countReset`, `groupEnd` and `clear` write nothing. Still nothing reaches stdout. Migrate: format such output yourself, such as ``Console.error(`${label}: ${count}`)``.

**`Action.withErrors` takes the action as one type parameter**, `<A extends Action.Any, More>`, where it took the action's eight. Migrate: nothing, unless you passed its type arguments yourself; pass `<typeof action, More>`.

**Run-time checks of what the types already require are gone.** `Authentication.make` no longer throws for a missing `principal` or a `security` that is no native scheme, `Authentication.layer` no longer dies without a verifier, `Event.make` no longer throws without a `payload`, and an `ActionEntity` key answering no string is no longer refused with `Forbidden`. A caller the compiler checks cannot reach any of them. Migrate: nothing, for typed code.

**`ActionRpc.client`'s `mode: "stream"` watch of an event the server does not serve fails `Unsupported` for push.** The server answers the stream rpc of an event it does not serve `Unknown request tag`, as it answers one it serves by poll alone, such as an `ActionEntity` or a socket host, so a forced stream now fails with `Event.SubscriptionError`, reason `Unsupported` for `deliveryMode` `push`, where it failed `NotServed`. A watch with no `mode`, or `mode: "poll"`, still fails `NotServed`. Migrate: a caller telling an unserved event apart by `NotServed` watches without forcing `mode: "stream"`.

**A surface no longer refuses implementations holding none of its binding's contracts.** `ActionHttp.layer`, `ActionRpc.layer` and `ActionEntity.layer` given only implementations of contracts their binding lacks serve nothing from them, where they threw `No action of these implementations is in this … binding`. Migrate: nothing; a test asserting that message drops it.

**`RequestPolicy` checks `/healthz` like any other path.** It no longer lets `/healthz`, with any query or fragment, through without a Host and Origin check: a probe's path is the application's convention, and the policy already covers only the route layers its `middleware.layer` is provided to. This reverses the guarantee it kept from the clankerauth SDK's policy, "`/healthz` unchecked". Migrate: merge the probe route beside the layers given the middleware, not under them, and before calling `allows` on a raw request, answer the probe's path yourself. clankercreds (whose e2e test asserts the probe answers an untrusted Host and Origin), clankerdesk through `@gjermundgaraba/clankerauth-sdk`, clankerfiles, clankerpedia and wtf move their probe when they take this release.

**An in-process watch is authorized and hooked once, as it starts.** `Action.client`'s `watch` runs the event type's authorizer and sets up its subscription hook when the watch starts, and tears the hook down when it ends, where a watch by poll ran the authorizer before every poll and a stream given `reconnect` ran it, and set the hook up again, at each reconnect. A stream over HTTP, RPC or MCP likewise holds its hook from when it opens until it ends, where it set the hook up again each time it read again after a failure; webhook delivery reopens the hook after a failed read or a refresh. Migrate: nothing, unless an authorizer relied on running at each poll or reconnect; start a new watch to authorize again.

**Webhook subscriptions kept by an earlier release are not restored.** `Webhook.layer`'s store keeps a subscription's delivery health as its own record, where it kept the SEP-3415 status a subscriber reads, under `status`, and parsed it back as it restored; what a subscriber is sent is unchanged. A record an earlier release wrote fails to decode, with `Missing key` at `health`, and is reported as the layer builds, never restored. Migrate: nothing for a live subscriber, whose next refresh subscribes it afresh from the cursor it sends, replacing the old record under the same id; it receives no deliveries until then. Delete the key, under `effect-actions/webhook/` or `effect-actions/entity-webhook/`, of a subscriber that will never refresh: its record is never dropped at expiry, and reported at every build.

**A kept webhook subscription is restored under the key it was stored under.** `Webhook.layer` no longer works out a restored subscription's id again from its subscriber's principal, URL, event and input, and moves its record to that id when they differ. Migrate: nothing; where an application changed how it derives a principal, a subscriber's next refresh subscribes it afresh under the new id, and the old subscription lapses at its grant.

**`Event.WebhookDelivery` is a type, no longer a class.** `Webhook.delivery({ baseUrl, ttl })` is the one way to make a watch's webhook mode. Migrate: replace `new Event.WebhookDelivery(options)` with `Webhook.delivery(options)`.

### Features

- **A log subscriber wakes only for its key.** A log source's subscribers wait on the keyed wakes a check source's do, so an append given a `key` wakes only that key's subscribers and those of no key, where it woke every subscriber of the event, each reading the log again.
- **[Better Auth integration](packages/better-auth/README.md).** The new `@gjermundgaraba/effect-actions-better-auth` package works with an existing Better Auth instance. Keep the descriptor in a browser-safe contracts package that depends only on the core.
  - Mount `Auth.routes` for all Better Auth endpoints. For selected routes, resolve `const { handler } = yield* Auth` when building the routes and pass `handler` to `HttpRouter.add`. Use `api((endpoints) => endpoints.signUpEmail({ … }))` to call typed endpoints in the caller's Effect context. Write hooks with `BetterAuth.callback` and refuse a request with `HookRefusal` (403).
  - `BetterAuth.layer` resolves the first credential presented in descriptor order and maps `{ scheme, found }` to the caller. Each scheme uses `getSession` unless it has a custom `lookup`. Cookie names come from the instance, including the HTTPS `__Secure-` prefix. HTTP responses can carry renewed cookies. RPC messages cannot.
  - For API keys, configure `apiKey()` with `customAPIKeyGetter: BetterAuth.apiKeyGetter` and `enableSessionForAPIKeys: true` to confine key-based sessions to action lookups. Query keys are rejected. The plugin's default limit is 10 requests per key per day. A changed limit applies to newly created keys, while `rateLimit: { enabled: false }` disables it for all keys.
  - Lookup outages and rate limits produce `Action.Unavailable` (503). If an endpoint rejects with a 429 `APIError`, the service's `api` fails with a `BetterAuthError` whose reason is `Unavailable`. A returned 429 `Response` passes through intact.
  - `OAuth.accessToken({ resource, scopesSupported })` verifies tokens issued for the resource and publishes discovery metadata. Use `Testing.signedIn` and `Testing.accessToken` to exercise sessions and OAuth without installing a test plugin.
  - Install `better-auth` and `@better-auth/core` at `~1.7.29`. Importing `OAuth` also requires `@better-auth/oauth-provider@~1.7.29`.
- **`BetterAuth.database`** shares the application's SQLite or Postgres `SqlClient`. `api`, `migrate`, `pending` and credential lookups join the caller's transaction. After hooks wait for commit. Mount `Auth.routes` and the service's `handler` outside transactions on that client. A separate client keeps its own transaction. On Postgres, use `database: { ...(yield* BetterAuth.database), schemaName: "auth" }` for a dedicated schema. Review the SQL with `Service.pending` and apply it with `Service.migrate`. Unsafe changes fail with `SchemaDrift` before any migration runs. [better-auth-notes](packages/better-auth/examples/better-auth-notes/) keeps sessions, notes and idempotency records in one SQLite database.
- **The provider names the key it reads for any API key scheme.** `Authentication.LayerOptions.keys`, or the `keys` the Effect building the verifier returns, gives by scheme name the cookie or header a provider reads each of the descriptor's API key schemes under, so one descriptor serves the server and its clients when the name is a deployment fact, such as a cookie a framework prefixes with `__Secure-` over HTTPS; the descriptor, and so the OpenAPI document, keeps the names declared. `BetterAuth.layer` fills the cookie schemes' from the instance, and an API key header stays the descriptor's.
- **`ActionMcp.allowedHeaders` and `ActionMcp.exposedHeaders`** list the headers a browser MCP client sends and reads, its credential and sign-in challenge included, for `HttpRouter.cors`, so a host no longer copies MCP's header names: `HttpRouter.cors({ allowedOrigins, allowedHeaders: ActionMcp.allowedHeaders, exposedHeaders: ActionMcp.exposedHeaders })`.
- **A verifier may fail with the built-in `Action.Unavailable`** without its descriptor declaring it, as any action may: a sign-in check whose provider or database it cannot reach answers 503 with `Retry-After: 1` on an action route, the MCP endpoint, a `protect`ed route and in `refusalResponse`, and every client decodes it as a typed failure, where it had to declare an error of its own in `Authentication.Options.error`. A declared `Action.Unavailable` is answered with `Retry-After: 1` too, where it was a 503 without it.

### Fixes

- `Authentication.admit` preserves a web request's URL, including its scheme, host and port. Better Auth can resolve a dynamic `baseURL` without a separate `Host` header.

- A Better Auth `api` callback returning an HTTP error response rolls back its savepoint and discards its hooks, preserving the response. Return the response directly so the service sees the failure.
- `Auth.routes` uses the path Better Auth resolved from `baseURL`, including a configured path such as `/login`.
- When a `BetterAuth.layer` lookup or its map is optional, `found` includes the fallback session. Narrow the result before using fields specific to a custom lookup.

- A refusal an HTTP route's `authorize`, handler or layer `middleware` fails with never reaches an `ErrorReporter`, as `ActionHttp.layer` promises: on a protected route the descriptor's provider answers it under every scheme, as `protect` answers its routes, and on a public route it is answered with its status and JSON. It was reported as `Info` on every public route, and on a protected one under an API key, cookie, Basic or other non-Bearer scheme, or under Bearer for a `Forbidden` naming no `scopes`. Its status, JSON and challenge are unchanged. Migrate: an `ErrorReporter` counting refusals counts them in the application's `authorize` or handlers.
- A response header or cookie appended with `HttpEffect.appendPreResponseHandler` while an `ActionRpc` message is authenticated or its action runs ends with the message, as on an entity call: an HTTP batch's answer no longer carries it, and a socket no longer holds one for every renewing message on its upgrade request for the socket's life.
- An inner schema sharing an MCP tool's root identifier is listed under `$defs` by that identifier, as Effect's own `McpServer.toolkit` lists it, where it was suffixed `_1`. This reverses 0.20.0's "a named root schema's definition only where something refers to it" for two shapes, which now list the root's definition under `$defs` beside the inlined object, with nothing referring to it: an identified alias of an identified schema, such as `Schema.suspend(() => One).annotate({ identifier: "Params" })`, as Effect's toolkit does, and an identified root carrying a key context, such as `One.pipe(Schema.withConstructorDefault(…))`. Migrate: nothing.
- A log's epoch, the first part of its cursors, is a random UUID from `crypto.randomUUID()`, as the in-process hub's and the SQL event tables' already were, where `Math.random` gave about 50 bits that are not cryptographic. A log keeps the epoch it already stored, so its cursors stay valid; a new log's cursors are longer.
- An event implementation typed `Action.AnyImplementation<Event.Any>` counts as serving whatever event types are listed, as one typed `Action.AnyImplementation` serves every listed action, since the erased type cannot say which it holds. `Action.client` given one beside a `contracts` list naming an event type now has `watch`, where it had none, and a surface given one owes `unknown`.

### Examples

- **`shopping-carts` uses `Event.appended`.** Shoppers can watch items added to their cart, paged by the table's row ids.
- **`notes-service` keeps retries with `idempotencyKey`.** `CreateNote` names `requestId` as its `idempotencyKey`, and every entrypoint provides `Action.layerIdempotency` beside its store, in place of the example's own deduplication: a key reused with changed content fails with the built-in `InvalidInput` (400) where it failed with `RequestConflict` (409), which is gone, and an answer is kept 24 hours before it becomes eligible for eviction from memory. No library API changes.
- **`shopping-carts` and `better-auth-notes` create their tables with migrations.** Their SQL stores read rows with `SqlSchema.findAll` and `findOne` and create their tables with a `Migrator.fromRecord` migration run as the store builds and recorded in the store's own migrations table, so a copied application adds a numbered migration to change its schema, and two copied stores on one database each run theirs. A database the earlier `CREATE TABLE IF NOT EXISTS` created fails that first migration at every start: delete it, or give the copied migration `IF NOT EXISTS`.

## 0.42.0

### Breaking changes

**An action span no longer fails on a declared error.** A handler's declared error, `Action.Unauthenticated` and `Action.Forbidden` end the action's span without failing, with the error's `_tag` in `error.type` (`_OTHER` for an error without one) so a backend can still find declared answers; the caller still receives the error. This reverses the recorded guarantee that the action span ends with the call's exit, which made every expected answer an error in a tracing backend. A defect, an undeclared failure (answered as a defect) and an interruption still fail it. Spans around the action keep their own rules: an `ActionHttp` server span fails only on a 5xx, and an `ActionRpc` server span, which `RpcServer` ends with the call's exit, still fails on a declared error. Migrate: a query or alert that counted failed action spans to find declared errors reads `error.type` on them instead.

## 0.41.1

### Changes

- A toolkit tool whose success is a union of `Action.Image` and another member sends the model that member's JSON when it answers it, where a member that encodes to no string sent nothing, and an empty array of images as no parts, where it threw.

## 0.41.0

### Changes

- A success may be a union of `Action.Image`, or an array of it, and members that encode only to a string, such as `Schema.Union([Schema.String, Action.Image])`. An MCP tool answers a string as its raw text block alone and an image as its image block alone, `ActionMcp.client` decodes either back, and a toolkit tool sends a model the text or the image as a file part. `ActionMcp` refused media in a union before; it still refuses a union of media and a member that encodes to anything else, naming the action.

## 0.40.0

### Breaking changes

**The `effect` peer is `~4.2.0`, where it was `~4.1.4`.** `ActionMcp` uses `McpSchema.ToolErrorInfo`, which Effect 4.2.0 adds, and its tests pin 4.2's MCP and HTTP behaviour. Migrate: move `effect` and every `@effect/*` package to 4.2.0 together, following Effect's 4.2.0 release notes.

### Changes

- `ActionMcp` classifies its error results as Effect 4.2's `McpServer` does, in `_meta["website.effect/toolError"]`, decoded by `McpSchema.ToolErrorInfo`: a declared error carries `{ kind: "failure" }`, with `tag` its `_tag` where it has one, beside its JSON in `_meta["io.github.gjermundgaraba.effect-actions/error"]`, and a defect or an undeclared failure `{ kind: "internal" }`. Arguments that do not decode already carried `{ kind: "invalidInput" }` from Effect. Text and statuses are unchanged.
- Effect 4.2's `HttpApiClient`, under `ActionHttp.client`, names its client spans `POST /<path>` with `url.template`, where they were `POST`.
- `ActionMcp.layerHttp` takes Effect 4.2's `maxSessions`: past it, the least recently used idle 2025 session ends and its id is answered 404, where sessions lasted until a DELETE or the process stopped. Pass `maxSessions: "unbounded"` for the old behaviour.
- `ActionMcp.runStdio` takes Effect 4.2's `onStdinEnd: "interrupt"`, which ends it when the host closes stdin, interrupting calls in flight, where it waits for them by default. It answers a line that is not JSON `-32700` with `id: null`, as over HTTP, where it left it unanswered, and a line of JSON that is no JSON-RPC message, such as `5` or `{}`, `-32600`, where it dropped or decoded it, skips a line of only spaces or tabs, and no longer answers calls in flight with a JSON-RPC `Internal error` when it is stopped. Its options are the new `RunStdioOptions`; `layerHttp` takes only the native options both servers share beside its own, so it refuses `onStdinEnd`.

### Other changes

- Built and tested on Effect 4.2.0.

## 0.39.1

### Changes

- Effect 4.1.7's `McpServer` answers an MCP endpoint's transport rejections with a JSON-RPC error body, code `-32600` and a message saying what to fix, where they were empty: a `Content-Type` missing or not JSON (415), an `Accept` not listing both `application/json` and `text/event-stream` (406), a disallowed `Origin` (403), an unknown `MCP-Session-Id` (404) and a batch (400). Statuses are unchanged; `ActionMcp.client`'s `StatusError` carries the body in `body`, and its `McpCallError`'s `message` quotes it.
- `Testing.layer` no longer logs a `SchemaError` or `NoSuchElementError` a route fails with on the process console, as Effect 4.1.7's server answers them 400 or 404 and no longer reports them to `ErrorReporter`s.

### Other changes

- Built and tested on Effect 4.1.7; the `effect` peer stays `~4.1.4`.

## 0.39.0

### Breaking changes

**The `@gjermundgaraba/effect-actions-cloudflare` package is removed from this repository and gets no new versions; 0.38.0 is its last.** `ActionEntity` still runs on `@effect/platform-cloudflare`'s cluster, and `Stored`, `ActionRpc`'s poll exports, `watchMode`, `ActionEntity.bindingRpcs`, `isClusterFailure` and `forwardedHeaders` stay, for a socket host an application writes itself.

- Migrate: `ActionCluster.layer` becomes `@effect/platform-cloudflare`'s `CloudflareCluster.layer`, whose entity clients send `authorization`, `cookie`, `set-cookie` and `x-api-key` as `<redacted>`, so an entity whose binding authenticates from them refuses every protected call with `Unauthenticated`: serve such an entity's contracts as `Action.Anyone`, authorizing in the Worker and passing what the entity needs in the payload, or keep 0.38.0's `ActionCluster.layer`, whose clients send a volatile call's headers intact, as your own layer. `ActionCluster.Sql` becomes `CloudflareCluster.DurableObjectSqlClient`, the same key. `ActionCluster.layerObject` becomes `Stored.layerEvents` over `Layer.effect(SqlClient.SqlClient)(CloudflareCluster.DurableObjectSqlClient.orDie)`. `failureResponse`, `ObjectState` and `ActionWorker` have no replacement: copy them from 0.38.0's source if you need them.

### Additions

- A watch's `reconnect` option, a `Schedule` such as `Schedule.recurs(5)`, ends the watch with its last failure once the schedule ends, so an application can tell its reader the watch stopped. Left out, a watch reconnects without end, as before.
- `Event.memoryCursors()` is a `CursorStore` in memory that a watch's `resume` takes without a `key`: `resume: { store: Event.memoryCursors() }` lets a retry of the watch's stream go on where the failed run stopped, where an application wrote that store by hand. A store watches may share still takes a `key`.
- A `check` or `current` source, and `appended`'s `newest` and `after`, may fail with `Action.Unavailable`, which the server already handled: a watch reads on after it as after any failure no refusal explains, and an HTTP poll is answered 503 with `Retry-After`, where MCP's `events/poll` still answers it `-32603`. A source with a typed storage error had only a refusal to fail with, which ends the watch, or a defect.

### Fixes

- An `ActionRpc.client` watch polling an `ActionRpc.layer` server (`mode: "poll"`) reads on after a defect reading the event, in its source, authorizer or subscription hook, as over HTTP, MCP and in process: the server reports the defect once and answers the poll `Action.Unavailable`, where it answered `Internal server error` and the watch ended. `ActionEntity.layer` answers its polls with the same handler.

### Other changes

- Built and tested on Effect 4.1.6; the `effect` peer stays `~4.1.4`.

## 0.38.0

### Breaking changes

**`ActionMcp` sends a success whose schema encodes only to a string, such as `Schema.String`, as its raw text alone, and a declared error as its `message`.** **Reversed: a string success went out as `structuredContent` beside a JSON-quoted text block to a 2026-07-28 client, and as unquoted text alone to a 2025 one; a declared error went out as its whole JSON as text.** A model copying file contents or command output from a tool, such as into an edit's `old_string`, got `\\"` and `\\t` and missed. Claude Code, which speaks 2026-07-28, shows a model serialized `structuredContent` in place of every text block, so only leaving it out reaches the model raw. Such a success, a string literal or `Schema.DateTimeUtc` among them, is now one text block holding the string as it is, with no `structuredContent` and no `outputSchema` listed, on every revision. A union holding a string, such as `Schema.NullOr(Schema.String)`, is sent as any other success, its string still JSON-quoted beside `structuredContent` on 2026-07-28. A declared error, a refusal included, is `isError: true` with one text block holding its `message`, the error itself when it is a string, or its JSON when it has no `message` or an empty one, and its JSON in `_meta["io.github.gjermundgaraba.effect-actions/error"]`. `ActionMcp.client` reads a string success from the text block and a declared error from that `_meta` alone. Against an endpoint of 0.37.0 or earlier it fails a string success, which arrives beside its `structuredContent`, with `McpCallError` reason `UnexpectedContent`, rather than return the quoted string, and a declared error, which arrives with no `_meta`, with reason `UndeclaredError`. An older client against a new endpoint fails a string success with `NoStructuredContent` and a declared error with `UndeclaredError`. `McpCallError`'s `NoStructuredContent` reason is `UnexpectedContent`, which also names a string success with no text block or with `structuredContent`.

- Migrate: upgrade `ActionMcp.client` users and endpoints together. Return text a model reads or copies as a success whose schema is a string, not a field of an object or a `NullOr` of one, which still reach a model JSON-escaped; return `""` for nothing, and put the facts around the text, such as an exit code or a next offset, in labelled lines of the string. Write each declared error's `message` for the model, naming what it needs from the other fields, since a model now reads the `message` alone; `Action.Forbidden`'s default names no `scopes`. A raw-wire reader takes a string success from `content[0].text` where it read `structuredContent`, and a declared error's fields from `_meta["io.github.gjermundgaraba.effect-actions/error"]` where it parsed the text. Match `reason._tag === "UnexpectedContent"` where code matched `NoStructuredContent`.

**`ActionMcp`'s `_meta` keys take a reverse-DNS prefix, `io.github.gjermundgaraba.effect-actions/`, as the MCP specification says a prefix should.** A media block's field is `_meta["io.github.gjermundgaraba.effect-actions/field"]`, where it was `"effect-actions/field"`; a progress notification's value `_meta["io.github.gjermundgaraba.effect-actions/progress"]`, where it was `"effect-actions/progress"`; and a declared error's JSON `_meta["io.github.gjermundgaraba.effect-actions/error"]`.

- Migrate: upgrade `ActionMcp.client` users and endpoints together; a raw-wire reader reads the new keys.

## 0.37.0

### Breaking changes

- `engines.node` is `>=26.13.1`, where it accepted Node 26.13.0, which the November 2026 Node security release (16 CVEs, 7 High, in TLS and HTTP/2) fixes. Migrate: run on Node 26.13.1 or a later release.
- Protected native RPCs now declare and return the verifier's `Forbidden` as a typed error, preserving any `scopes`. Previously the middleware declared only `Unauthenticated` and custom verifier errors, so `Forbidden` could not encode. Update exhaustive client error handlers to distinguish `Forbidden` from `Unauthenticated`, and upgrade clients before servers that may send the new variant.

### Fixes

- HTTP progress and watch routes honor an explicit `text/event-stream` Accept range only at a nonzero quality. The action client also checks the response media type before reading the decoded result as SSE.
- `ActionWorker` names a missing or invalid default namespace binding before using it. A resumed socket poll reuses a fresh answer only if its tag, request body apart from the cursor, and effective headers match in their serialized order. Other polls go through the entity again. An interrupt batched with the resumed poll cancels it before it can park.

### Other changes

- Built and tested on Effect 4.1.5; the `effect` peer stays `~4.1.4`, which both satisfy. Under `@effect/platform-node` 4.1.5, a Node server answers a request it gets while serving no routes, such as before `HttpRouter.serve` attaches them, with a text 503 and `Retry-After: 1`, where 4.1.4 left it unanswered; `ActionHttp.client` fails with it as an undeclared answer, not `Action.Unavailable`. A call in flight as the server stops is answered as under 4.1.4.
- Under TypeScript 7.1, `Action.implement` and `Event.implement` infer what an `authorize` built by an Effect reads per request when it is declared apart from the call, as 7.0 does; 7.1 inferred nothing through the generic alias the parameter was typed with ([microsoft/TypeScript#64757](https://github.com/microsoft/TypeScript/issues/64757)), so a shared authorizer failed to compile. Options built at runtime, such as `commands: Object.fromEntries(...)` given to `ActionCli`, compile under 7.1 as under 7.0, their keys checked when the command is made.

## 0.36.0

### Breaking changes

**`ActionEntity.make(type, contracts, { key, authentication?, rpcs? })` takes the entity's actions and event types themselves, and builds its RPC binding, `entity.binding`.** **Reversed: an entity was made from an `ActionRpc` binding, a third declaration beside its contracts and its HTTP binding, which existed only to make the entity.** The binding is `ActionRpc.make`'s of the same contracts and `authentication`, so its rules hold as before: a contract listed twice, a protected one without `authentication` and an API key read from the query throw or fail to compile, and a native rpc is refused as before. An entity declares no `error`, as it runs no middleware to fail with one. Made of the same contracts, its rpcs and their tags are unchanged, so the wire and persisted messages are the same. A call another part of the application makes into the entity, such as a Worker's settings reading an agent's model, is an action the entity lists and no surface's binding does, typed and answering `Action.Unavailable` through `ActionEntity.client`, where it was a native rpc declaring `Action.Unavailable` by hand; native rpcs remain for tells, such as a persisted one, and `nativeClient` calls them. `ActionEntity.reaching` implements an internal action as it does every other, so a surface given its implementations names what it serves: `ActionMcp.layerHttp`'s `actions`, and an HTTP or RPC binding of the public contracts, never `entity.binding`; MCP without `actions` serves every one. Moving a native rpc to an action changes that rpc's payload, which now names the entity's key, and its errors: a caller and an entity of different releases refuse each other's calls of it until both are deployed, so move only a volatile rpc whose callers tolerate that, and keep a persisted one's tag and payload.

- Migrate: pass the binding's contracts and `authentication` to `make` in place of the binding, `ActionEntity.make("Room", [...Messages, MessagePosted], { authentication: Login, key })`, and delete the binding where nothing else used it; a socket page that called every contract calls `Room.binding`, and one that only watches declares `ActionRpc.make(Events, { authentication })` and gives the socket its contracts, `actions: RoomSocket.events`. Move an internal native rpc to an action the entity lists, and its handler to an `Action.implement`, where it needs no persistence.

**`ActionWorker.make` in `@gjermundgaraba/effect-actions-cloudflare` makes the whole Worker, and replaces `ActionClusterEntity`, `ActionCluster.handler` and `ActionCluster.initializer`.** **Reversed: an application built the cluster layer itself, registered its initializer with `ActionClusterEntity.register`, made its `ClusterEntity` class with `ActionClusterEntity.make` and its `fetch` with `ActionCluster.handler`, naming each entity with sockets three times and the `ClusterEntity` namespace twice.** `make({ entities, routes, policy, fallback, cluster? })` names each entity once, `{ entity, layer, socket? }`, builds the entity layers and the routes over `ActionCluster.layer` in one runtime per isolate, reads the four namespaces from `env`'s `CLUSTER_ENTITY`, `CLUSTER_WORKFLOW`, `CLUSTER_QUEUE` and `CLUSTER_SINGLETON` unless `cluster` names them, and returns `fetch`, `context` and the four classes to export. Its `fetch` judges every request by `policy`, a `RequestPolicy`, before any socket, route or the runtime's build, a refusal answered 403; hands a WebSocket upgrade a socket's `path` and `id` match to the entity's object; and answers a request no route matches, and that is no upgrade, with `fallback`'s own `Response`, headers such as two `Set-Cookie`s as sent, a route's own 404 staying the route's and a HEAD answered by a GET route it matches. `policy` is built from each request's `env`, so a deploy changing only a binding such as the public URL refuses the old value at once; the cluster keeps the namespaces of the env it was built from for the isolate's life. An entity named twice, or a socket `path` that is no `URLPattern`, throws as `make` runs, before it registers the isolate's initializer. The `ActionClusterEntity` module and its docs are gone; its pages are `docs/ActionWorker.md` and `docs/ActionWorker-sockets.md`.

- Migrate: replace the application function, `ActionClusterEntity.register`, `ActionClusterEntity.make` and `ActionCluster.handler` with one `ActionWorker.make`, each entity's `ActionEntity.layer` as its `layer`, its socket route and `make`'s `protocol` as its `socket`, the Worker's routes as `routes`; export `worker.ClusterEntity` (or a subclass of it), `ClusterWorkflow`, `ClusterDurableQueue` and `ClusterSingleton` from it, and `{ fetch: worker.fetch }` as the default; a Worker wrapping `fetch` with a Host/Origin check or a page fallback passes them as `policy` and `fallback`; `initialize(env)` becomes `worker.context(env)`; an application exporting Effect's own or `ActionClusterEntity.ClusterEntity` exports `worker.ClusterEntity`, as chat-rooms' `src/worker.ts` does.

**A socket serves the contracts its `actions` lists, which it requires, and each socket has its own `protocol`.** **Reversed: every socket served all of its entity's binding, and one `protocol` held for every entity of a class.** `ActionWorker.Socket`'s `actions` lists the actions and event types a page's socket serves, such as an events-only page's event types, and a socket without it throws as `make` runs, so an action an entity lists for the application's own calls reaches no page unless a socket names it; a call of another is answered `Unknown request tag`, as is a poll the runtime kept parked across a deploy that dropped its event type from the list, without running it, and a contract the binding lacks, or a streaming action, throws as `make` runs. chat-rooms' socket serves `MessagePosted` alone, its `protocolVersion` moving to `"2"`.

- Migrate: give each socket the contracts its page calls as `actions`, such as its event types where it only watches, or the page's own binding's, `RoomSocket.events`, and change its `protocol.version` with the list, so a page built against the old one reloads.

**`RequestPolicy`'s `allows` takes a web `Request`**, the Host header or else its URL's host, and its `Origin`, where it took `{ target, host, origin }`; `RequestPolicy.Request` is gone.

- Migrate: pass the request itself, `policy.allows(request)`, and drop the adapter building the three fields; a Node `upgrade` handler builds a `Request` from its `IncomingMessage`'s URL and headers.

**`ActionEntity.Entity`'s `annotate`, `annotateMerge`, `annotateRpcs` and `annotateRpcsMerge` return an `ActionEntity.Entity`, keeping its binding and key, and `annotateRpcs` and `annotateRpcsMerge` annotate its native rpcs alone.** **Reversed: they were Effect's own and returned a plain `Entity`, which `layer` and `client` did not take, and `annotateRpcs` annotated every rpc of the entity.** The rpcs of the binding's actions, event types and webhook subscriptions now keep their own annotations, so `annotateRpcs(ClusterSchema.Persisted, true)` persists the natives and never a caller's credential-bearing envelope; `annotate` and `annotateMerge`, such as a `ClusterSchema.ShardGroup`, annotate the whole entity as before, a later value winning over one `make`'s `rpcs` group held.

- Migrate: annotate an action's rpc nowhere: its persistence is the library's. Annotate a native rpc on `make`'s `rpcs` or with `annotateRpcs`, as before.

**An `Event.Current` source sends nothing for a notify that leaves its value as the subscriber saw it.** **Reversed: each notify reaching a subscriber sent the value again, under a new id, whether it changed or not.** Its cursor and each occurrence's id are now `<digest>.<revision>`, the SHA-256 of the subscription's input, its key and the value as sent, at the revision, where they were the revision alone: a read at a revision the cursor already holds still reads nothing, and a read at a new one reads the value and sends it only where its digest differs. The value is round-tripped through the payload's JSON codec once, and that copy is both hashed and sent, so a value changed while it is sent never leaves a digest for another. So a source notified on every write, such as a live state notified at each step of a run, sends only the states a subscriber has not seen, with no hash of its own in a `check`. A value that does not encode is reported and answered as a gap, once, until it encodes.

- Migrate: nothing in code. A subscriber resuming from a cursor minted before is sent the value once, as one resuming from another key's cursor is; a subscriber that counted repeated equal values as heartbeats receives none.

**`ActionCluster.ObjectState` in `@gjermundgaraba/effect-actions-cloudflare` holds `database`**, the object's SQLite storage for a library written with Promises, such as pi's: `{ sql, transaction }`, `storage.sql` and a Promise transaction behind the gate the runtime's mailbox writes wait on, one object for each read in a build of the entity's handlers, where an application ran `Sql`'s `withTransaction` through `Effect.runPromiseWith` itself, a raw `storage.transaction` lost another call's reply to its rollback, and two `{ sql, transaction }` literals split a library's per-object queue, a statement of one landing in the other's rollback.

- Migrate: pass `state.database` where a library takes the storage, and drop the application's own bridge; a test providing `ObjectState` itself adds a `database`, such as `{ sql: storage.sql, transaction: (closure) => storage.transaction(closure) }` where nothing else writes.

**`ActionRpc` imports `effect/socket`**, for `socketClient`, beside `effect`, `effect/http`, `effect/http-api` and `effect/rpc`, so a page loading Effect from an import map serves it even where it builds no socket client.

- Migrate: add `effect/socket` to the page's import map.

**`ActionClusterEntity.make`'s `protocol` holds for a socket the runtime kept across a deploy** in `@gjermundgaraba/effect-actions-cloudflare`: the version a socket's upgrade named is in its attachment, and one naming another than the deployed version is closed with `protocol.code` at its next message, or as the object next settles, its parked polls unanswered. **Reversed: only an upgrade was judged, so a page open across a deploy changing the rpcs went on calling the new server.**

- Migrate: nothing in code. A socket accepted before, whose attachment holds no version, is judged as one whose upgrade named none: with `protocol` it is closed with `protocol.code` at its next message or as the object next settles, and its page's upgrade is then judged as any other; without `protocol` it is served as before.

**`ActionRpc.ReconnectReason` is gone**: `reconnectUntil`'s schedule reads Effect's own `Socket.SocketError`, which `RpcClient.layerProtocolSocket`'s `retryPolicy` is given.

- Migrate: name `Socket.SocketError` where you named `ActionRpc.ReconnectReason`.

### Other changes

- `Event.Current` takes `nextPoll`, how long a polling client waits before it asks again, where a current source's pages always said 5 seconds: `{ current: () => liveNow, nextPoll: "1 second" }`. Its streams and webhook deliveries still read it when notified alone.
- A poll page's `nextPoll`, a check's or a current's, is answered within 1 second to 5 minutes, as `Event.Page` says, where a page asking under a second advertised it as given, `nextPollMs: 10`, and only the server's own loop waited a second.
- New `Event.appended(event, { newest, after, id, notified?, nextPoll? })`, a check source for a store appending entries under increasing integer ids, such as a table's `INTEGER PRIMARY KEY`: the cursor is the id of the last entry read, each occurrence's `eventId` its entry's id, a new subscriber starts after `newest`, and a cursor that is not an id up to `newest` spelled as the check spells one, digits without sign, exponent or leading zero, is answered `truncated` with the newest id, and one at `newest` reads nothing more; `after` answers `{ items, through?, hasMore? }`, `through` the last id read where entries read were skipped, never read as before the last item's, and `hasMore` ignored on a read that moved the cursor nowhere. `newest`, `after`, `key` and `subscription` each require their own services, the check all of them. chat-rooms' `MessagePosted` is one.
- `ActionEntity.layer`'s `rpcs` types its handlers from `make`'s `rpcs`, whether an object or an Effect building one, `rpcs: Effect.gen(function* () { … return { expire: ({ payload }) => … } })`, so an Effect needs no `Entity.HandlersFrom<RpcGroup.Rpcs<…>>` annotation, where its handlers' payloads were implicit `any`. An entity's `of` takes its native rpcs' handlers alone, `Room.of({ expire: … })`, as Effect's `Entity.of`, where its library rpcs' `string` tags made every handler a type error.
- Where a binding has no event types, `ActionHttp.layer` and `ActionRpc.layer` ignore the implementations' event types, and the same for actions, so `ActionHttp.layer(AgentHttp, ActionEntity.reaching(Agent))` serves an HTTP binding of the entity's actions alone without `{ actions }`, where it threw `No event of these implementations is in this HTTP binding`. Implementations holding none of the binding's actions, or none of its event types where it has some, and implementations sharing no contract with the binding are still refused.
- New `ActionCluster.layerObject` in `@gjermundgaraba/effect-actions-cloudflare`, an entity object's database for its `services`: `ActionCluster.Sql` as `SqlClient` and `Stored.layerEvents` over it, `Layer.provideMerge(ActionCluster.layerObject)`, where each application wrote `Layer.effect(SqlClient.SqlClient)(ActionCluster.Sql.orDie)` and provided `Stored.layerEvents` over it. chat-rooms' `object-sql.ts` is gone.
- New `ActionEntity.Activation`, what an entity's activation provides to `layer`'s `services`, its builders and the Effect building its native handlers: `Entity.CurrentAddress`, `Entity.CurrentRunnerAddress`, the activation's `Scope` and the entity's wake, for a `services` layer an application types apart, `Layer.Layer<Store, never, ActionEntity.Activation | SqlClient>`.
- New `ActionEntity.wakeAt(at)` and `ActionEntity.layer`'s `onWake`: an entity wakes itself later through its persisted wake, `wakeAt` succeeding once the runtime stored it, and `onWake(at)` running when it is due, in whichever activation is current, through eviction, a restart and a deploy. It replaces an application's own persisted rpc with a `DeliverAt` payload sent to itself: call `wakeAt` where it sent that tell, and move its handler to `onWake`, a check that does what is due and asks for the next time. A persisted tell ran inside the entity's `concurrency`, one at a time by default; `onWake` runs beside its calls and beside another delivery of itself, so a handler that read, changed and wrote state relying on that takes its own lock or transaction. The rules are on `wakeAt` and `onWake`.
- New `ActionRpc.socketClient(binding, { url })`, `client` over one WebSocket it holds for its `Scope`, JSON-serialized, reconnecting after a drop and stopping at a close with an application code, 4000 to 4999, such as a server's refusal: it replaces an application's `RpcClient.layerProtocolSocket`, `Socket.layerWebSocket`, `RpcSerialization.layerJson`, `ConnectionHooks` and `Layer.build` under `ActionRpc.client`. It takes `webSocket`, a constructor, or `socket`, one made elsewhere, `hooks` and `serialization`. chat-rooms' and kitchen-sink's pages use it. The rules are on `socketClient` and `SocketClientOptions`.
- `ActionRpc.client`'s `watchMode`, the `mode` of a watch that gives none: `watchMode: "poll"` polls from the first, as the Cloudflare package's socket host needs, without the round trip a watch otherwise spends finding out.

## 0.35.0

### Breaking changes

**`ActionEntity.client(entity, options?)` answers an entity it could not reach, and a call past its deadline, with `Action.Unavailable`, as `ActionEntity.reaching` does.** **Reversed: its methods failed with the cluster's own errors and had no deadline.** What `Entity.client` fails with, `MailboxFull`, `PersistenceError`, `AlreadyProcessingMessage` or `EntityNotAssignedToRunner`, was a call's typed failure, in `ActionEntity.MethodError` and `WatchError`, and a call to an entity no runner is assigned waited without end; now each fails with `Action.Unavailable`, as does a call or a poll unanswered within `options.timeout`, 20 seconds by default, its message naming the rpc and the entity and saying the outcome is unknown. `MethodError` and `WatchError` no longer hold the four. The deadline bounds each call and each poll alone, never a watch, and a streaming action has none. A watch now asks the entity again after any of the four, where it ended on `AlreadyProcessingMessage` and `EntityNotAssignedToRunner`.

- Migrate: drop a wrapper mapping `ActionEntity.isClusterFailure` or a timeout to an error of your own around calls through `ActionEntity.client`, and match `Unavailable` where you matched the four; give `client(entity, { timeout })` where a call legitimately runs longer than 20 seconds. Effect's own `Entity.client` is unchanged.

**`ActionEntity.ReachingOptions` is renamed `ActionEntity.EntityCallOptions`**, as `client` and `nativeClient` take it too, beside `reaching`; its one field, `timeout`, is unchanged.

- Migrate: replace `ActionEntity.ReachingOptions` with `ActionEntity.EntityCallOptions`.

### Other changes

- New `Action.isUnavailable`, whether a value is the built-in `Action.Unavailable`, for a caller that answers it apart, `Effect.catchIf(call, Action.isUnavailable, retryLater)`, in place of `Schema.is(Action.Unavailable)`.
- New `ActionEntity.nativeClient(entity, options?)`, the client of an entity's native rpcs, `make`'s `rpcs`, for an entity id: Effect's own client, `(yield* ActionEntity.nativeClient(Room))("lobby").expire()`, each call answering as `client`'s, `Action.Unavailable` in place of the cluster's errors and past `options.timeout`, a stream rpc's call without a deadline, its stream and its `asQueue` queue ending with `Unavailable` where the entity could not be reached. `ActionEntity.NativeClient` is its type.
- `ActionCluster.failureResponse` in `@gjermundgaraba/effect-actions-cloudflare` answers `Action.Unavailable` with a 503 and `Retry-After: 1`, as it answers a cluster failure, where it was a 500, so a Worker route calling `ActionEntity.client` or `nativeClient` itself answers an unreached entity as before. A cause that also holds a defect, such as a finalizer that died, is now a logged 500, where a cluster failure beside it made it an unlogged 503.
- An `Action.Unavailable` that `ActionEntity.reaching` answers for a poll names the poll's rpc, `<event>/poll`, and a webhook subscribe's or unsubscribe's `<event>/subscribe` or `<event>/unsubscribe`, where it named the event, and `reaching`'s deadline bounds the wait for the entity's answer alone, no longer encoding the input or decoding the answer in the caller's process.

## 0.34.0

### Breaking changes

**`Action.Unavailable` is a built-in error, declared by every action and event type on every surface, beside `InvalidInput`, `Unauthenticated` and `Forbidden`.** Its tag is `Unavailable`, its one field a `message` with a default, its status 503: over HTTP its JSON with `Retry-After: 1`, over MCP an `isError: true` tool result, over RPC the typed failure, and every client decodes it as a typed failure. `Action.BuiltIn` and each surface's error types now include it, so an exhaustive match on a call's errors handles it too. A watch on every client takes it as transient, asking again a second later and doubling to 30 seconds, where every other declared error ended it, and `Action.Idempotency` keeps no answer of it, as for any 5xx. An action, binding or authentication declaring an error tagged `Unavailable` of its own now throws as it is made, with the library's `error _tag "Unavailable" names two error schemas` message.

- Migrate: delete your own `Unavailable` error and fail with `Action.Unavailable`, `new Action.Unavailable({ message })`, which has the same tag, status and `message` field as the common hand-written one, `Schema.TaggedError(...)("Unavailable", { message: Schema.String }, { httpApiStatus: 503 })`; drop it from each action's `error`. An error of that tag with other fields, such as a `retryAfter`, takes another tag. Code matching `"Unavailable"` keeps working.

**`ActionEntity.reaching(entity, options?)` answers an entity it could not reach, and a call past its deadline, with `Action.Unavailable`.** **Reversed: a cluster failure was the call's defect, and a call had no deadline.** What `Entity.client` fails with, `MailboxFull`, `PersistenceError`, `AlreadyProcessingMessage` or `EntityNotAssignedToRunner`, was the call's defect, a 500 over HTTP, and a call to an entity no runner is assigned waited without end, as Effect retries it every 100 milliseconds; now each fails with `Action.Unavailable`, as does a call, a poll or a webhook subscribe or unsubscribe unanswered within `options.timeout`, 20 seconds by default, its message naming the entity and saying the outcome is unknown, as the entity may still run the call. The deadline bounds each call and each poll alone, never a stream's or a watch's life, and a streaming action, one declaring `progress` or answering `Action.Stream`, has none. A stream following an event through `reaching` now asks the entity again after any of the four failures, where it ended on `AlreadyProcessingMessage` and `EntityNotAssignedToRunner`. An interrupt stays an interrupt.

- Migrate: drop a wrapper mapping `ActionEntity.isClusterFailure` or a timeout to an error of your own around calls through `reaching`, and its `Unavailable`; give `reaching(entity, { timeout })` where a call legitimately runs longer than 20 seconds. `ActionEntity.client` is unchanged: its methods still fail with the cluster's own errors and have no deadline.

### Other changes

- New `ActionEntity.ReachingOptions`, `reaching`'s options, holding `timeout`.
- New `ActionCluster.Sql` in `@gjermundgaraba/effect-actions-cloudflare`, the entity object's own SQL client, a service class of the package's own under the key of `@effect/platform-cloudflare`'s `CloudflareCluster.DurableObjectSqlClient`, so the same service at run time, which an application reads, `ActionCluster.Sql.orDie`, or provides in a test, `Layer.succeed(ActionCluster.Sql, client)`, without a lint exception for Effect's experimental API. Guide: `docs/ActionCluster.md` in the package; chat-rooms' `src/platform/object-sql.ts` reads it.
- New `ActionClusterEntity.register(application)` in `@gjermundgaraba/effect-actions-cloudflare`: `CloudflareDurableObjects.setInitializer(ActionCluster.initializer(application))`, returning what `setInitializer` returns, the `initialize` that `ActionCluster.handler` and `ActionClusterEntity.make` take, so an application registers its initializer without a lint exception for Effect's experimental API; it is `ActionClusterEntity`'s and not `ActionCluster`'s, since `setInitializer`'s module imports `cloudflare:workers` and `ActionCluster` loads in Node too. Migrate: replace `CloudflareDurableObjects.setInitializer(ActionCluster.initializer(application))` with `ActionClusterEntity.register(application)`, as chat-rooms' `src/application.ts` does.
- New `ActionCluster.failureResponse(cause)` in `@gjermundgaraba/effect-actions-cloudflare`, for a Worker route that calls an entity's client itself, outside `ActionEntity.reaching`: an Effect answering a failed call's cause with a web `Response`, a 503 with `Retry-After: 1` where `ActionEntity.isClusterFailure` matches the squashed error, a 499 where the cause holds only interrupts, and otherwise a 500, after logging the cause with `Effect.logError`.

## 0.33.0

### Breaking changes

**`ActionCluster.layer` gives each entity's build a `Stored.ChangeListener`, and `ActionClusterEntity.make`'s class asks its parked polls again as its events change.** **Reversed: a parked poll was asked again only as a handler ended.** A socket's parked polls were asked again once `Stored.changeSignal` moved, read only as each handler the object ran ended, so work a handler forked into the entity's scope, which appended or `notify`d after the call answered, woke none until the page sent its poll again, 4 minutes later; now the host also asks them again as `Stored.layerEvents` makes each change in the object, by a handler or by work outliving it, and still as each handler ends. **Cost:** a post whose changes are spread across awaits may ask a parked poll that found nothing before its last change once more, one more stub call; work that outlives its call costs P calls as it changes, where it cost none.

- Migrate: nothing changes for an application on `ActionCluster.layer` and `ActionClusterEntity.make`'s class; drop any tell an entity sent itself after a `notify` only to wake parked polls. A test building `Stored.layerEvents` with its own `Stored.ChangeListener` provides it as a layer of `Stored.ChangeListener`.

### Other changes

- New `ActionCluster.ObjectState` in `@gjermundgaraba/effect-actions-cloudflare`, the Durable Object state of the entity object running the effect that reads it: its `id`, `storage`, `waitUntil` and `abort`, read with `ActionCluster.ObjectState.orDie` in an entity's build, its `services`, a handler or a fiber either forks, where `CloudflareCluster.DurableObjectSqlClient` gave the object's database alone. It needs the object's class to record its state: `ActionClusterEntity.make`'s class does, and the new `ActionClusterEntity.ClusterEntity`, Effect's class recording it, is the one a Worker serving no sockets exports as `ClusterEntity`, in place of Effect's own, on which `orDie` dies naming the class to export. A transaction opened on `storage` directly skips the gate the runtime's mailbox writes wait on, so another call's reply written meanwhile is lost to its rollback: open one through `DurableObjectSqlClient`'s `withTransaction`. The runtime still owns the object's alarm, so `storage.setAlarm` replaces what it scheduled. Guide: `docs/ActionCluster.md` in the package.
- New `Stored.ChangeListener`, a `Context.Reference` `Stored.layerEvents` reads as it builds and calls in the writer's fiber at each change its change signal counts, each append and each `notify`, inside the transaction that wrote it: a host serving the database's events from outside learns of a change as it is made. By default it does nothing.

## 0.32.0

The `effect` peer is now `~4.1.4`.

### Breaking changes

**The `effect` peer requires Effect 4.1.4 or a later 4.1.x patch**: `ActionHttp` names an API key's query parameter or header in 4.1.4's `HttpApi.RedactedNames`, which 4.1.3 lacks.

- Migrate: install `effect` and every `@effect/*` package at `~4.1.4`.

**`Authentication.make` requires `principal`, the stable id of an identity**, so its options are no longer optional. **Reversed: `principal` was optional.** Without one, a surface could not tell a protected event's callers apart: `ActionRpc.layer` and an entity, `ActionEntity.reaching`'s included, gave every caller polling without a `watch` the subscription hook the first set up, run in that caller's context, where `ActionHttp.layer` and `ActionMcp.layerHttp` refused to start; every caller of a surface shared one idempotency key space, so one caller's kept answer was replayed to another sending the key with the same input; and no surface offered a protected event by webhook. A surface now keys all three by its descriptor's principal, and the refusal naming `needs principal to tell poll subscribers apart` is gone. A descriptor that had none now offers webhook delivery: an `ActionHttp` binding binds each of its protected event types at `POST <prefix>/events/<name>/subscribe` and `/unsubscribe`, which OpenAPI lists, an MCP endpoint lists `webhook` for them where a `Webhook.layer` is provided, and a `Webhook.layer` with `persist` refuses to serve them without the descriptor's `schema`. In plain JavaScript, a descriptor without one throws `Authentication "<name>" has no principal`.

- Migrate: give each descriptor its identity's stable id, `Authentication.make("app.Login", CurrentUser, { principal: (user) => user.id })`, or the identity itself where it is one, `(id) => id`; never a tenant's id alone, which merges its users. Give it a `schema` too where its surface provides `Webhook.layer` with `persist`.

**`ActionRpc.make` throws for an authentication reading an API key `in: "query"`**, naming the key: an rpc carries headers alone, on every protocol, so such a binding's protected calls were refused `Unauthenticated` however they were sent.

- Migrate: read the key from a header on the RPC binding, `HttpApiSecurity.apiKey({ in: "header", key })`; an `ActionHttp` binding may still read it from the query.

**`@gjermundgaraba/effect-actions-cloudflare` runs entities on Effect Cluster's Cloudflare runtime.** `ActionDurableObject` and `DurableObjectClient` are removed, with every symbol they exported: `ActionDurableObject`'s `make`, `handlers`, `Options`, `Handlers`, `Instance`, `State`, `name`, `Alarm`, `Tasks`, `StubRequest`, `layerWebSocket`, `refuseUpgrade`, `LayerWebSocketOptions`, `Sockets`, `layerWebhooks`, `LayerWebhooksOptions`, `Waits`, `placed`, `reaching`, `AnyPlacement`, `Placement` and `PlacementKeys`, and `DurableObjectClient`'s `make`, `Client`, `Stub`, `layerStubClient`, `layerHttpClient`, `refused`, `runtimeError`, `isRetryable`, `isOverloaded` and `isReset`, and the package's modules are `ActionCluster` and `ActionClusterEntity`, whose entry is below: `ActionCluster.layer(options)` is `@effect/platform-cloudflare`'s `CloudflareCluster.layer`, whose entity clients send a volatile call's headers as the caller set them, where `CloudflareCluster.layer`'s send `authorization`, `cookie`, `set-cookie` and `x-api-key` as `<redacted>`, and send a call of an rpc annotated `ClusterSchema.Persisted`, whose envelope `cluster_messages` keeps, redacted as `CloudflareCluster.layer` does. An application declares its objects as `ActionEntity` entities, each entity id one Durable Object of the runtime's `ClusterEntity` class; the Worker serves them through `ActionEntity.reaching` and boots the application in the one `CloudflareDurableObjects.setInitializer` it registers, `ActionCluster.initializer(application)`, its default export `ActionCluster.handler`. The package now requires `@effect/platform-cloudflare` at `~4.1.4`. Data in deployed objects is not migrated. The example's `wrangler.jsonc` now has one migration, `cluster-v1`, creating the runtime's four classes, for a fresh deployment; its earlier `v1` and `v2`, which created `ChatRoom` and `ChatLobby`, are gone. A deployment of the earlier example keeps them: put `v1` and `v2` back at the head of `migrations`, then add `{ "tag": "chat-objects-deleted", "deleted_classes": ["ChatRoom", "ChatLobby"] }` before `cluster-v1`. That step deletes every `ChatRoom` and `ChatLobby` object and all of its stored data, as Cloudflare's legacy migrations reference says, so copy out what you keep first. Wrangler 4.159.0 uploads the steps after the deployed tag, here the delete and `cluster-v1` on a deployment at `v2` (read in its `getMigrationsToUpload`, not checked against Cloudflare's API).

- Migrate, for each removed symbol: an object class from `ActionDurableObject.make` or `handlers` becomes an `ActionEntity.make(type, binding, { key })` entity served by `ActionEntity.layer`, its services built per entity id in `layer`'s `services`; `State`'s storage becomes `CloudflareCluster.DurableObjectSqlClient` read in `services`; `name` becomes `Entity.CurrentAddress`'s `entityId`; `Alarm` and `tasks` become a persisted native rpc, `make`'s `rpcs`, sent as a tell with `DeliverAt`; `placed` and `reaching` become `ActionEntity.reaching(entity)`; `DurableObjectClient.make`, `Client`, `Stub` and `layerStubClient` become `Entity.client` or `ActionEntity.client`; `layerHttpClient`, `StubRequest` and the error readers have no replacement, since every call goes through the cluster client; `layerWebSocket`, `refuseUpgrade` and `Sockets` become `ActionClusterEntity.make`'s `sockets` and `protocol`, a page watching through `ActionRpc.client(binding)` with `mode: "poll"`, and `refuseUpgrade`'s other judges, such as a foreign `Origin`, move to the Worker, before it hands the upgrade to the object, such as an `ActionCluster.handler` socket route's `id`; `layerWebhooks` and `Waits` become the core's `Webhook.layer` with `persist` in the entity's `services`, as chat-rooms' `src/routes.ts` does. Export `ClusterEntity`, `ActionClusterEntity.make`'s class or, serving no sockets, Effect's own, `ClusterWorkflow`, `ClusterDurableQueue` and `ClusterSingleton` from the Worker's module, bind the four in `wrangler.jsonc` with one SQLite migration, provide `ActionCluster.layer` beneath the application, register `ActionCluster.initializer(application)` with `setInitializer` and export `ActionCluster.handler(initialize, { sockets })` as the module's default, as `packages/cloudflare/examples/chat-rooms` does. An application of its own keeps its deployed migrations and appends one deleting its old classes, after copying out any data it keeps, and creating the four: its old objects' storage is deleted with them.
- **Reversed: a socket streamed a watch.** `ActionDurableObject.layerWebSocket` answered a watch as a stream rpc on the socket; `ActionClusterEntity` answers it as polls, each kept in the socket's attachment while nothing changed and asked again through the entity once its events change, so a page watches with `mode: "poll"`, and a streaming action on a socket fails with a defect. **Cost:** a post a socket watches, by a handler that sends no calls or tells, is 1 + P Durable Object stub calls, the post and one for each of the P polls parked on that object; on chat-rooms with two pages watching, 3 a post. A page's next poll is parked with no stub call only within 30 seconds of its last one, so a source whose `nextPoll` is 30 seconds or more costs a stub call a page each `nextPoll`, which also renews its subscription hook's lease. A page watching a source with a subscription hook keeps its object awake until the hook's `lease` lapses, on the lease's timer, where `layerWebSocket`'s stream held the hook in its own scope, on no timer.
- **Reversed: a socket whose attachment the object could not read was served.** `layerWebSocket` answered each message on such a socket under that message's own headers alone; `ActionClusterEntity` closes it with 1012, as after a deploy that changed the attachment, and the page's client connects again and polls from its cursor.
- **Reversed: a task ran until it succeeded.** `tasks` retried a failed run on the object's alarm until it succeeded; a cluster tell is processed once its handler ends, a failure included, and replayed only after the object crashed mid-run, at least once and in no set order, so a handler whose work may fail retries it itself or leaves it to a later tell.
- **Cost: every persisted tell leaves its row.** A processed tell stays in its object's `cluster_messages`, which Effect does not prune.
- **Reversed: an object read its raw state.** `State` gave a handler the object's `DurableObjectState`, its `storage`, KV and alarm API included, and its `waitUntil`; an entity reaches its object's database through `CloudflareCluster.DurableObjectSqlClient`.
- **Reversed: an object owned its alarm.** `ActionDurableObject.Alarm` let an application set its object's alarm; the runtime now owns every entity object's alarm, for scheduled tells, replays and `Entity.keepAlive`, and an application sets none.
- **Reversed: an object's own API took structured clones.** A call between entities, as `DurableObjectClient.make`'s over a stub was, now travels as JSON through its rpc's schemas: a value no schema encodes, such as a `Map` held as is, no longer crosses.
- **Reversed: an object served MCP itself, streaming its events.** The Worker serves MCP for every entity, and an event is followed there with `events/poll`, or a protected one by webhook, held by its entity.
- **Reversed: an object asked its check sources again only when notified.** `layerWebhooks` ended each wait of 10 seconds or more on the object's alarm and asked a check source again only when notified, so an object holding webhook subscriptions hibernated between deliveries; an entity refuses a webhook subscription to a check source not marked `notified`, with `Event.SubscriptionError`, reason `Unsupported`, and a warning saying why, its polls still served, as that source's reads on a timer would keep its object awake and Effect's reaper cuts them. A subscription to a source marked `notified`, as chat-rooms' `MessagePosted` is, or to a current or log source, sets no timer, so a subscribed room hibernates while idle and is built again for its next post or due retry: every retry wait of a delivery, however short, is a persisted tell the entity sends itself, which builds an evicted object again to deliver, and a subscription past its expiry ends at its next delivery, its record at the next activation. **Cost:** each retry wait is a row of `cluster_messages`, kept once processed, as every persisted tell's is, about 20 for each hour a subscription's callback fails, a failing subscription holding one pending however often it is refreshed; on Effect's SQL runners a retry wait ends up to `entityMessagePollInterval`, 10 seconds by default, after it is due.

**`Event.makeEvents`, `Event.MakeEventsOptions`, `Event.LogStorage`, `Event.RevisionStorage`, `Idempotency.Kept`, `Idempotency.keptFor`, `ActionRpc.unaryProtocol`, `ActionRpc.subscriptionKeeper`, `ActionRpc.SubscriptionKeeper`, `ActionRpc.KeptSubscription`, `ActionHttp.placed`, `ActionHttp.Placed` and `Action.InputCheck` are removed**, with the Cloudflare package's `ActionDurableObject`, their one caller.

- Migrate: keep events in a database with `Stored.layerEvents` and answers with `Stored.layerIdempotency`, in place of `makeEvents`' external store and a custom `Idempotency`; serve what another server holds with `ActionEntity.reaching`, in place of `placed`, whose entity refuses an input naming another entity, in place of `InputCheck`. `unaryProtocol` and a protocol keeping its subscriptions across restarts of its server, `subscriptionKeeper`'s, have no replacement: a watch over a protocol whose server restarts reconnects from its cursor.

**A refresh of a failing webhook subscription keeps its retry wait.** **Reversed: a refresh sent a delivery waiting to retry at once.** `Webhook.layer` restarted a refreshed subscription's reading and POSTed its failing delivery at once, so a subscriber refreshing often drew a POST per refresh past the backoff. A refresh still restarts reading under the refreshed subscriber, but a delivery waiting to retry is sent at its retry's time, signed with the refreshed secret; a suspended subscription's refresh delivers at once, as before. **Reversed: a restored failing subscription POSTed at once.** `Webhook.layer` with `persist` keeps a failing delivery's retry time in the subscription's record, and a restored subscription waits for it, where a restart, which Effect's entity reaper makes of every idle entity, POSTed at once; a record kept before this has none and is retried at once, as before. A restart before the retry is due still writes one more wake for the same time, which ends the same wait.

- Migrate: nothing changes in code; a failing delivery is retried on its schedule, at most 5 minutes apart, whatever its subscriber's refreshes.

### Other changes

- New module `ActionEntity` serves an `ActionRpc` binding as an Effect Cluster entity, on any cluster runtime: `ActionEntity.make(type, binding, { key })` keys each call and subscription by its input, with one function every input reads, `key: ({ room }) => room`, `ActionEntity.layer(entity, implementations)` registers it, and `ActionEntity.client(entity)` calls it through `Entity.client` with typed methods, each call and watch sent to the entity its input's key names, `rooms.postMessage({ room, text })`, an input naming none failing with `Forbidden`, sending nothing. Each entity id builds its own implementations, sharing no build with `Action.layer` above it, authenticates each call from the headers its client sent, and refuses with `Forbidden` an input whose key names another entity or none, before the implementation's authorizer: the input of each call and subscription the entity is sent, a webhook subscribe and unsubscribe included, and not of a call its handlers make in process, through `Action.client` or `ActionEntity.reaching`. An entity provides nothing per call but the caller and its `services`' output, which a handler reads per call as a native handler does, under the call's own context, so a handler, an authorizer or an event source reading another service per call is a type error at `ActionEntity.layer`: yield it in the builder, or build it in `services`. Each event type is a unary rpc, `<event>/poll`, answering a page past a cursor, which the client's `watch` polls, its `mode` typed `"poll"` alone, its polls holding the subscription hook of the caller's principal until its source's `lease` lapses after the last. The rpcs of its actions and event types are volatile, so no caller's headers are stored for them. `make`'s `rpcs` adds the entity's own native rpcs beside its actions, unauthenticated, for tells it and other entities send with `Entity.client`, such as a persisted one delivered later with `DeliverAt`; `layer`'s `rpcs` takes their handlers as Effect's `Entity.toLayer` does, an `Entity.HandlersFrom` of those rpcs or an Effect building one per entity id, each handler receiving Effect's own `Entity.Request` and free to answer through `Rpc.fork`; leaving it out where `make` has `rpcs` is a type error. `layer` takes `Entity.toLayer`'s options but `disableFatalDefects`, which it always sets, and `defectRetryPolicy`, so a call that died ends as `Internal server error` and is never run again, though the Cloudflare runtime builds the entity's handlers again after it. `layer`'s `services` is a layer each entity id builds for itself as it activates, before its builders and its native handlers, which read it: a store over the entity's own database, its `Event.Events`. A binding with native rpcs, or one whose authentication reads an API key from the query, which no entity call carries, is refused. Guide: `docs/ActionEntity.md`.
- A cluster entity refuses a log source's `emit` stream, its activation dying as it builds with a message naming `Events.publish`: Effect's entity reaper stops an entity while its stream runs, and what the stream sends meanwhile would be lost.
- `ActionEntity.reaching(entity)` returns implementations of an entity's actions and event types that `ActionHttp.layer`, `ActionRpc.layer` and `ActionMcp.layerHttp` serve, each call sent through `Entity.client` to the entity its input's key names, with the caller's headers `ActionEntity.forwardedHeaders` keeps, all but its connection's, body's, `Accept`, a proxy's, a WebSocket upgrade's and MCP routing, and its answer, declared errors and progress passed back. The surface authenticates a protected call as its own, refusing one without a credential before any entity is reached, and the entity authenticates again. An event is followed through the entity's poll rpc: a poll, MCP's `events/poll` included, is one call of it, and a stream polls it from the surface, holding no entity open, and asks again after a transient cluster failure; a protected one's webhook subscription is held and delivered by that entity, as the entry below says. A cluster failure, such as `PersistenceError`, is the call's defect, carrying that error alone. Guide: `docs/ActionEntity.md`.
- `ActionEntity.reaching` offers webhook delivery for a protected event: a subscribe or unsubscribe, over HTTP or MCP, is sent with the caller's headers to the entity its input's key names, over the entity's volatile rpcs `<event>/subscribe` and `<event>/unsubscribe`, and that entity delivers it from the `Webhook.layer` in its `services`, the serving surface's own holding none; an entity without one refuses it with `Event.SubscriptionError`, reason `Unsupported`, a 409 over HTTP, before any callback is sent. Each retry wait of a delivery there is a persisted tell the entity sends itself, `effect-actions/wake`, so a wait cut by the runtime stopping the entity builds it again to deliver, and the entity refuses a webhook subscription to a check source not marked `notified` with `Unsupported`. With `persist`, `Webhook.layer` in an entity's `services` keeps its subscriptions under `effect-actions/entity-webhook/<type>/<id>/`, beside a root layer's `effect-actions/webhook/`, so the root layer and each entity id restore their own from a shared store, each activation listing the whole store. `ActionEntity.make` refuses a native rpc named `effect-actions/wake` or after an event's subscribe or unsubscribe. Guide: `docs/ActionEntity.md`; example: chat-rooms, whose rooms deliver `MessagePosted` by webhook.
- A webhook subscription `Webhook.layer` with `persist` restores runs its deliveries in the context the surface serving it was built in, as a subscribe's run in its request's, so its source reads what that surface provides, an entity's `services` included, where it read `Webhook.layer`'s own build context alone and failed with `Service not found` on anything else.
- New module `ActionClusterEntity` in `@gjermundgaraba/effect-actions-cloudflare`: `ActionClusterEntity.make({ initialize, sockets, protocol })` is a subclass of Effect's `ClusterEntity`, which also serves Effect RPC over WebSockets the runtime holds while the object hibernates, for the entities named in `sockets`, each call forwarded into the object's own entity with the upgrade's headers `ActionEntity.forwardedHeaders` keeps, the same a call through `ActionEntity.reaching` carries, under the message's; an upgrade naming another `protocol.version` is closed with `protocol.code`, which `ActionRpc.reconnectUntil` stops at, and a socket whose call an eviction cut off is closed with 1012. A call under way is interrupted, through Effect's own interrupt to the entity, when the page interrupts it or the socket closes or fails, and a frame the host cannot read is answered with Effect's `Defect`, as `layerWebSocket` did; it fails the page's calls under way on that socket, though each runs on in the entity to its end. Only a poll whose page is `notified` is parked, so a check source not `notified` has each poll answered at once and its page polls it at `nextPoll`, as `layerWebSocket`'s stream did not, which read the source at no `nextPoll`; a change a `notified` check source reads from an upstream reaches a parked poll when a handler `notify`s the source, and also when the page sends the poll again, 4 minutes after it sent it. `ActionClusterEntity.Host` is the type of the class `make` returns, exported as a type alone, to name that class in a Worker's declarations.
- New example `examples/shopping-carts`: carts as `ActionEntity` entities on Effect's `SingleRunner` over one SQLite file, reached from JSON routes through `ActionEntity.reaching`, each cart's own shopper alone allowed; `docs/ActionEntity.md` now shows its files.
- `ActionCluster.initializer(application)` in `@gjermundgaraba/effect-actions-cloudflare` is the callback `CloudflareDurableObjects.setInitializer` takes: it builds `application(env)` over `HttpRouter.layer` in a `ManagedRuntime` per call, keeps the first runtime to finish for the isolate, disposes a failed one, leaves a later one alive, as it may hold the isolate's entity registrations, and answers the kept runtime to a call whose own build failed. `ActionCluster.handler(initialize, { sockets })` is the Worker's default export: a request whose URL a socket route's `path` matches, a `URLPattern` pathname such as `/rooms/:id/rpc`, with an `id`, percent-decoded as `ActionEntity.reaching` keys a call, that the route admits, goes to that entity's object in `sockets.entityNamespace`, without waiting on the initializer, and every other request to the application's `HttpRouter`. Guide: `packages/cloudflare/docs/ActionCluster.md`.
- `ActionEntity.Any` is the type every entity `ActionEntity.make` returns satisfies, for a function taking any entity, as `ActionEntity.bindingRpcs` does.
- `ActionEntity.bindingRpcs(entity)` is the group of an entity's binding rpcs, one per action and per event type its `<event>/poll`, without its native rpcs: what a server outside the cluster forwards to the entity, as the Cloudflare package's socket host does.
- `ActionRpc.client`'s watch with `mode: "poll"` follows an event through its unary `<event>/poll`, as `ActionRpc.layer` and an entity serve it, instead of its stream rpc, where it failed with `Unsupported`; a watch with no `mode` streams, and polls instead, for that watch, where the server answers the stream rpc with `Unknown request tag`, as an entity and the Cloudflare package's socket host do, so one client watches every server; `mode: "stream"` never polls, and fails with `NotServed` there. **Reversed: `mode: "poll"` on `ActionRpc.client` failed with `Unsupported`**, since its rpcs served no poll; `ActionRpc.layer` serves one now, so the watch polls. A poll unanswered for `ActionRpc.pollResentAfter`, 4 minutes, is sent again from the same cursor, so a server that holds a poll until something changes reads it again at least that often.
- `ActionRpc.layer` serves each event's `<event>/poll` beside its stream rpc, so a client under either `mode` watches it, the poll's subscription hook held for the caller's principal, whatever `watch` the poll names. `ActionRpc.make` refuses a native rpc named after an event's poll, as it refuses one named after the event.
- `ActionRpc` exports the poll's wire: `Poll` and `Page`, the schemas of a poll's payload past its `input` and of a poll's answer, whose `notified`, which an HTTP poll's page does not carry, says whether the server learns of each change to the source as it is made, so a host may hold a poll that found nothing until one, `pollTag`, the rpc's tag, and `pollResentAfter`. `ActionEntity.isClusterFailure` tells the failures Effect's entity client fails with when an entity could not be reached. The Cloudflare package's socket host reads these.
- `Stored.layerEvents`, in the new `Stored` module, which no browser-safe module imports, keeps an `Event.Events`' logs, their cursors and its check and current sources' revisions in tables through the `SqlClient` it is built with, such as a cluster entity's own SQLite: a watch resumed from a cursor after a restart on the same database receives every occurrence past it within the log's bounds, `maxAge` (10 minutes by default) and `maxEvents`; a log restarted with a lower `maxEvents` deletes its rows past it at its next append. Each append and read of a log is a transaction, joining the caller's, so a handler may publish inside its own `sql.withTransaction`, and an occurrence it rolls back is not kept; on a Durable Object, `CloudflareCluster.DurableObjectSqlClient` is `@effect/sql-sqlite-do`'s `SqliteClient` built with `storage`, and one built with `db` alone fails every append and read. A reader of the database alone can tell what changed: a log source's occurrences are rows of `effect_actions_event_log`, each `notify` moves a counter in `effect_actions_event_revision`, and the sum of those counts and of `effect_actions_event_position`'s `last` column, its change signal, which the query `Stored.changeSignal` reads, moves at each `notify` and each append, published or emitted, and at no read.
- `Stored.layerIdempotency` keeps `Action.Idempotency`'s answers in a table of the `SqlClient` it is built with, `effect_persistence_effect_actions_idempotency`, through Effect's `Persistence.layerBackingSqlMultiTable`, so a repeat after a restart on the same database is answered as the first call was; an answer 24 hours old or more is not read back, and expired answers are deleted as the layer builds.
- The chat-rooms example is one entity, `Room`, its messages read and posted over JSON and MCP, followed over a page's socket, and delivered by webhook. It no longer shows the lobby object, each room's tells to it over its stub and the previews a page followed, a message's daily expiry on the room's alarm, a `WorkerEntrypoint` reaching the rooms from another Worker, or deleting a message. Effect's own cluster documentation teaches the persisted tells that take the place of a room's alarm.
- chat-rooms posts a message once per author and `request` through a unique key on its `messages` table, a resend answered with the message the first post wrote and notifying nothing, in place of `PostMessage`'s `idempotencyKey`: an answer `Action.Idempotency` keeps is kept only after the handler returns, so a room failing between its write and that answer posted a resend again. **Reversed:** a resend with the same `request` and another text is answered with the first message, where `idempotencyKey` refused it with `InvalidInput`.
- `Event.Events.notify` moves the revision of a check source too, where it moved only a current source's, so a reader of the revisions alone sees every source kind change. `Event.layerMemory` keeps a counter for each event and key a notify names, never removed while it lasts, a check source's now too: a server notifying many distinct keys holds one counter for each.
- An `ActionHttp` binding whose `Authentication` takes an API key in the query, such as `HttpApiSecurity.apiKey({ in: "query", key: "api_key" })`, records it as `REDACTED` in the URL of its endpoints' server spans, public ones and a layer serving only those included, and of `ActionHttp.client`'s request spans, where the key was recorded as sent; a key in a header is redacted the same way where the host records request headers with `HttpMiddleware.TracerHeaderFilter`. Any other route, `ActionMcp` and `Authentication.protect`ed routes included, still records such a key as sent, as `Authentication.Options.security` says.
- `Event.Check`'s new `notified: true` says every change its `check` reads is announced by an `Events.notify` the serving server receives, as a store only its handlers write is: its streams and webhook deliveries then ask `check` again only when notified, on no timer, so an idle Cloudflare Durable Object holding a webhook subscription to it hibernates, as a chat-rooms room now does. Polling clients still poll at `nextPoll`; a source without it is asked at each `nextPoll` as before.
- An `Event.Current` source's streams and webhook deliveries read it again only when notified, on no timer, where they read its revision every 5 seconds, so an idle Cloudflare Durable Object holding a webhook subscription to one hibernates. Only a `notify` moves its revision, and the same notify wakes them, so the timer found a change only where servers shared one revision store, as `Event.makeEvents`' `RevisionStorage` let them: a stream no longer receives another server's notifies within 5 seconds. Polling clients still poll every 5 seconds.

## 0.31.0

The `effect` peer is now `~4.1.3`.

### Breaking changes

**The `effect` peer requires Effect 4.1.3 or a later 4.1.x patch**: `ActionHttp`'s action streams keep a silent response open with 4.1.3's `HttpApiSchema.StreamSse` `keepAlive`, which 4.1.2 lacks.

- Migrate: install `effect` and every `@effect/*` package at `~4.1.3`.

**`ActionDurableObject.Sockets`' `message`, `close` and `error` succeed with `void`.** They answered whether a protocol held the socket, which the handlers dropped, so the event of a socket no protocol accepted reaches nothing, as their JSDoc now says, where it said the caller answered it.

- Migrate: drop any use of the boolean. Answer a socket the object accepts itself in the class's own `webSocketMessage`, `webSocketClose` and `webSocketError`, by the tag it was accepted with, and hand the others to `handlers`.

### Other changes

- An action's SSE stream over `ActionHttp`, of progress or of a stream's elements, writes a `: keepalive` comment every 15 seconds from its first event until it ends, which SSE clients, `ActionHttp.client` included, skip, so a proxy closing a silent response no longer ends a call through a slow step. An event's stream is unchanged: it sends a `Checked` every 30 seconds.
- `ActionDurableObject.layerWebSocket` lets a message's own header replace the upgrade's of that name, its token included, under effect 4.1.3 as before it: that release's `RpcServer` joins a repeated header's values, so a message with its own token on a socket upgraded with another was refused as unauthenticated.
- An event subscription over `ActionRpc` whose input and cursor both fail to decode answers `InvalidInput` naming every issue, each by its path in the subscription (`["input", "log"]`, `["cursor"]`), as `ActionHttp` does; RPC named only the cursor's, and an input issue's path lacked its `input` prefix.
- An event subscription over `ActionRpc` kept by its protocol, as `layerWebSocket` keeps one, resumes from its input encoded again from the decoded value, where it kept the input as sent. An input whose schema does not encode it again fails that subscription alone as it is admitted, reported as a defect.

## 0.30.0

### Breaking changes

**Calling an object moves to `@gjermundgaraba/effect-actions-cloudflare/DurableObjectClient`.** `client`, `layerStubClient`, `layerHttpClient`, `Stub`, `Client`, `isRetryable`, `isOverloaded` and `isReset` leave `ActionDurableObject` for it, unchanged otherwise, `client` named `make` there, as Effect's `RpcClient.make`, and `stubFailure` `runtimeError`. `ActionDurableObject` imports `cloudflare:workers`, which only workerd provides, so code that only called objects, such as a Worker's retry policy, could not load in Node, nor be tested there; `DurableObjectClient` imports no workerd module. It adds `refused(runtimeError)`, the error a call the runtime refuses fails with, for a test to stand for one, where a test built that error by hand from the library's message. `ActionDurableObject` keeps what runs in an object.

- Migrate: import `* as DurableObjectClient from "@gjermundgaraba/effect-actions-cloudflare/DurableObjectClient"`, then replace `ActionDurableObject.layerStubClient`, `layerHttpClient`, `Stub`, `Client`, `isRetryable`, `isOverloaded` and `isReset` with `DurableObjectClient`'s, `ActionDurableObject.client` with `DurableObjectClient.make`, and `ActionDurableObject.stubFailure` with `DurableObjectClient.runtimeError`.

### Other changes

- `Webhook.layer` logs a warning, naming the subscription, when a `terminated` notice is never accepted after its four tries; it dropped the failure silently. A callback answering `410` or `413` gives the notice up at once, unlogged. A watch's failed unsubscribe stays unreported, now documented on `Webhook.delivery`: the subscription lapses at its grant.

## 0.29.0

### Breaking changes

**Node 26.13 or later.** `engines.node` is `>=26.13.0`, where it accepted Node 26.12.

- Migrate: run on Node 26.13 or a later release.

### Other changes

- MCP serves an action whose input is an identified alias of another identified schema, such as `Schema.suspend(() => One).annotate({ identifier: "Params" })` with `One` an identified struct, as a tool with an object input schema; `ActionMcp` refused it as not one object with keys. Its tool schemas follow such a chain of `$ref`s to the object, as Effect 4.1.2's own MCP tool schemas do.

## 0.28.0

- `ActionDurableObject.stubFailure(error)` returns the runtime's error a stub call failed with, from the `RpcClientError` a call over `client` or `layerStubClient` fails with, and `Option.none()` for anything else. `isRetryable`, `isOverloaded` and `isReset` read its flags: `isRetryable` holds for a `retryable` error that is not `overloaded`, as Cloudflare's guide says, and gives `Effect.retry` its `while`. They replace reading `error.reason.cause.retryable` by hand, which `client`'s gotcha described. The chat-rooms Worker retries the lobby's previews with it ([ActionDurableObject-stub.md](packages/cloudflare/docs/ActionDurableObject-stub.md)).

## 0.27.0

- Add `@gjermundgaraba/effect-actions/RequestPolicy`: `make({ publicUrl, allowedOrigins? })` returns a pure `allows({ target, host, origin })` decision and native router `middleware`. It preserves the clankerauth SDK policy: exact Host and Origin checks, absent Origin accepted, `/healthz` unchecked, refusals answered with 403. Existing SDK users can replace the import with the new subpath without changing their policy configuration or wiring.

## 0.26.1

Development tooling and test dependencies were updated. There are no consumer-facing runtime changes.

## 0.26.0

### Breaking changes

**`Event.RevisionStorage`'s `epoch` is an `Effect`**: `Event.makeEvents` runs it each time it builds a revision, so a storage keeping its epoch writes it then, before the first revision is handed out, and a host handing out none writes none.

- Migrate: give `epoch: Effect.succeed(epoch)` where you gave `epoch`, or an Effect that keeps the epoch before it succeeds.

### Changes

- `ActionDurableObject` writes its current sources' revision epoch, `effect-actions/revisions/epoch`, as a watch of a current source first reads a revision, where each instance wrote it as it built, so an object no such watch reads, such as one answering only requests for a resource that does not exist, or one notified with no watch, keeps no epoch. Each `notify` that moves a revision still writes its counts. A watch resumes after an eviction at the revision it reached, as before. After a `storage.deleteAll`, the instance never writes its epoch back, so the revisions' ids repeat ones its watches have seen until the object is evicted, as before, and the next instance writes a new epoch as a watch reads.
- `ActionDurableObject.handlers`' gotchas said that the events arriving while a build runs, such as the one building again after a failure, run once it ends, one after another, so a slow one held those after it. This corrects the documented ordering, and the behavior is unchanged: every build, as the instance is constructed and again after a failure, runs under `blockConcurrencyWhile`, and the runtime delivers the events it held as to a built instance, so a long-poll sent during a build holds no append sent after it.
- `ActionDurableObject.handlers`' gotchas name `enable_request_signal`: without it in the Worker's `compatibility_flags`, an aborted request's fiber, such as a long-poll's, runs on until its own timeout.

## 0.25.1

### Changes

- `Action.Implementation`'s second type parameter, each action's request-time requirements, has no constraint, and `Action.AnyImplementation` passes `unknown` for it. Both spelled it `{ readonly [name: string]: unknown }`, which a declaration printing an erased implementation now prints as `unknown`. What an erased implementation owes is unchanged.

## 0.25.0

The `effect` peer is now `~4.1.1`.

### Breaking changes

**The `effect` peer requires Effect 4.1.1 or a later 4.1.x patch**: `ActionHttp`'s event streams rely on 4.1.1's `HttpApiSchema.StreamSse`, which encodes each event's data through its JSON codec. On 4.1.0, `ActionHttp.client`'s `watch` fails to decode a streamed occurrence's `timestamp`.

- Migrate: install `effect` and every `@effect/*` package at `~4.1.1`.

### Changes

- A declared error answers over HTTP with its `httpApiStatus` as Effect's HTTP layer reads it, where it answered 422: set before a check, as in `.annotate({ httpApiStatus: 404 }).check(…)` or a class error declared as `Gone.check(…)`, or set by `HttpApiSchema.status`. A client built from the same contract agrees; another client that matched 422 sees the declared status.
- `Webhook.layer` with `persist` reports the subscriptions whose writes are still pending 5 seconds into its close, as `UnfinishedWrites` naming their ids, where it dropped them silently. The next build restores each as last written.
- `Webhook.layer` with `persist` finds kept subscriptions with the store's `keys`, and keeps no index beside them: each change is one write, of its record. The build lists every key of the backing store, a `SELECT id` over a SQL table or a read of the file store's directory, and fails where that fails, as the file store's does on a file name that is not percent-encoding, such as `100%.txt`. The index 0.24 kept at `effect-actions/webhook` is ignored and left in place: a server rolled back to 0.24 restores only the ids that index lists, and a subscription made since returns at its subscriber's next refresh.
- An MCP endpoint reads a 2026-07-28 request's `Mcp-Name` as Effect's runtime does, with `McpServer.decodeNameHeader`. A base64 spelling of a public tool's name other than the canonical one, such as one with its unused bits set, is admitted signed out, where it was answered 401, and one of an event's name is served, where `events/poll` and `events/stream` answered `-32020`. A malformed one is still refused.
- `McpServer.middleware` and `McpServer.visibility` provided around `ActionMcp.layerHttp` or `runStdio` apply to the actions' tools, as to native features, where they were ignored without an error. This changes behavior: middleware already provided around an endpoint starts running for every action tool's call, and a visibility starts hiding them. One merged into `features` reaches the actions' tools too, but not the features beside it.
- `ActionMcp.LayerHttpOptions`'s `authentication` says how a mixed endpoint lists its protected tools only to a request sending a credential: a `McpServer.visibility` provided around the endpoint, which runs after a credential sent is verified. A client shown no protected tool never gets the 401 that starts its sign-in.
- `ActionToolkit` sends an `Action.Image` to the model as a file part, after one text part holding the JSON of the success's other fields, where the model read the whole success as JSON with the bytes in base64: 1,024 bytes were 1,368 characters of text. This reverses 0.11.0's advice to leave such an action out of a toolkit's `actions`: list it. The parts are the result's `modelOutput`, which the next turn's prompt carries; `result` and `encodedResult` are unchanged, so a `Chat`'s history holds each image twice. A provider that takes only text tool results reads a placeholder for each image, and `setSuccess` on a generated tool drops the parts ([ActionToolkit.md](docs/ActionToolkit.md#give-a-model-tools)).

## 0.24.0

Built and tested against `effect` and `@effect/platform-node` `4.1.1`. The `effect` peer is now `~4.1.0`.

### Breaking changes

**The `effect` peer requires Effect 4.1.0 or a later 4.1.x patch**: `ActionMcp` hands its tools and features to Effect's `McpServer` through `registrations`, which 4.1.0 added, and the Cloudflare package's webhook store provides the `keys` 4.1.0 requires.

- Migrate: install `effect` and every `@effect/*` package at `~4.1.0`. Effect's own changelog lists its breaking changes; those that reach this package's consumers follow.

**A service a native feature's handler reads is a request's**, as Effect 4.1.0 types it. `ActionMcp.layerHttp` asks for `Request<"Requires", X>` where it asked for `X`, and `Layer.provide` no longer satisfies it. `runStdio` still asks for `X`, provided around it. This reverses the guarantee that `features` never receive a request's services: a feature's handler now reads what router middleware provides. The caller `authentication` verifies still reaches protected tools alone, so content that depends on it stays an action.

- Migrate: provide a request service with router middleware. Read a service known at startup in a `Layer.unwrap` around the feature, and close over it:

  ```ts
  // Before
  const features = McpServer.resource({
    uri,
    name,
    content: Effect.service(Docs),
  });

  // After
  const features = Layer.unwrap(
    Effect.map(Effect.service(Docs), (readme) =>
      McpServer.resource({ uri, name, content: Effect.succeed(readme) })
    )
  );
  ```

**A native feature merged beside an endpoint is a type error**, and with the types bypassed fails as the layer builds with `Service not found: effect/ai/McpServer`, where it registered on another registry and was never served, without an error.

- Migrate: pass it as `features`.

**`HttpServerRequest.MaxBodySize` holds under `HttpRouter.toWebHandler`**, answering an empty 413, where it was ignored, as `ActionHttp.layer`'s and `ActionDurableObject`'s gotchas said. This reverses both.

- Migrate: a limit around routes served this way now applies, so raise it where larger bodies are expected. `HttpRouter.provideRequest` limits `ActionHttp` routes and MCP endpoints; `Layer.provide` limits the former alone.

**A single-valued `ActionCli` flag given twice is refused**, with the command's help, where the first value won.

- Migrate: pass the flag once.

### Changes

- `ActionMcp` registers its features and tools before the server reads a request, where a stdio host asking while `features` built was answered `tools/list` with no tools.
- `ActionMcp.Options` takes Effect's `cacheHints`, which set how long a 2026-07-28 client may treat a discovery or list result as fresh. It takes no `registrations`, which `features` stands for.
- An undeclared status prints `Decode: undeclared status code (<status> …)`, where it printed `Decode error (<status> …)`. Its `reason._tag` is still `DecodeError`.
- An rpc called with `discard: true` completes when the server acknowledges it, where it completed when the request was written. Peers on Effect's `SchemaBinary` serialization upgrade together, its envelope having changed.

## 0.23.0

Built and tested against `effect` and `@effect/platform-node` `4.0.6`. The `effect` peer stays `~4.0.5`.

### Breaking changes

**`ActionDurableObject.layerStubClient` takes only a function returning the stub**, called as each call is sent, where it also took a stub, which it held: an exception that broke a held stub failed every later call through it.

- Migrate: `layerStubClient(() => env.ROOM.getByName(name))` where you passed `layerStubClient(env.ROOM.getByName(name))`.

**A SEP-3415 `-32023` error is `Event.SubscriptionError`, reason `NotServed`, only when its `data` is `{ "kind": "event" }`**, as this library sends it, where any `data` but `{ "kind": "subscription" }` was. Over MCP another is an `ActionMcp.McpCallError` whose reason is `ProtocolError`, and a webhook delivery's `terminated` carrying one fails as `Action.Forbidden`.

- Migrate: a server of your own answering an unserved event sends `data: { "kind": "event" }`.

### Changes

- `ActionHttp.make(contracts, { prefix })` type-checks where `contracts` is a generic list of public actions and event types: binding them under a prefix takes no options type of its own.
- `ActionRpc.ReconnectReason` names what `reconnectUntil`'s schedule reads of each failure to connect.

## 0.22.0

Built and tested against `effect` and `@effect/platform-node` `4.0.6`. The `effect` peer stays `~4.0.5`.

### Breaking changes

**`ActionDurableObject.Alarm.set` keeps the earliest time it is given**, so the object's `alarm` runs no later than each time set, where `set` replaced the time set before. A failed run's retry stays unless it was cleared as it ran with no time set afterwards, or a time set as it ran is earlier: a time set as a failing run ran replaced its retry. A time 0.21.0 kept for a run cut off is read as that run's retry.

- Migrate: postpone a time with `clear`, then `set`; a `set` alone leaves an earlier time in place, and the `alarm` runs then.

## 0.21.0

Built and tested against `effect` and `@effect/platform-node` `4.0.6`. The `effect` peer is now `~4.0.5`.

### Breaking changes

**The `effect` peer requires Effect 4.0.5 or a later 4.0.x patch**: `ActionMcp`'s events are served through the internals of Effect's MCP server as 4.0.5 and 4.0.6 have them.

- Migrate: install `effect` and every `@effect/*` package at `~4.0.5`.

**Node 26.12 or later.** `engines.node` is `>=26.12.0`, where it accepted any Node 26.

- Migrate: run on Node 26.12 or a later release.

**`watch` is not an action name.** `Action.make` refuses it as it refuses `then`, since every client watches events through a method of that name, beside one per action: `Invalid action name: <name> (use [A-Za-z0-9_-]{1,128}, other than "then", which would make a client a thenable, awaited as a promise, and "watch", every client's method for events)`.

- Migrate: rename an action called `watch`, and update code matching the old message.

**`ActionHttp.make` and `ActionRpc.make` refuse a name listed twice with `Duplicate action or event: <name> (list it once, or rename one)`**, an action's as an event type's, since an action and an event type share a client's methods by name; an action listed twice threw `Duplicate action: <name>`.

- Migrate: update code matching the old message.

**A verifier or a handler reading `HttpServerRequest` over `ActionRpc` reads one holding the message's headers**, a socket's upgrade headers before its own, at `/`, with no query or body, on every protocol, and `ActionRpc.layer` no longer owes it. A protocol that gives a call no request, a socket server or a protocol passing values, made such a verifier or handler die with `Service not found`, answered `Internal server error`, so an application kept a second provider for those surfaces; over `RpcServer.layerProtocolHttp` and Effect's WebSocket it read the router's request instead.

- Migrate: judge a request's path or query, or a credential in its query, in router middleware, which runs with the real request, not in the verifier or the handler.

**`ActionMcp.McpCallError` has a reason `FrameTooLarge`**: an endpoint's event stream holding more than the 10 MiB a client keeps with no frame ending fails the call with it, where it failed with `NoReply`.

- Migrate: a match over `reason` that names every member names `FrameTooLarge` too.

**`ActionMcp.McpCallError` names its request as `method` and `target`, not `tool`**, since a watch's `events/poll` and `events/stream` fail with it too: `method` is `tools/call` or the `events/*` request, `target` the tool or event it named. The field is not called `name`, which would replace the error's own: a printed one would read `getUser: MCP tools/call …`, not `McpCallError: …`. Its `message` is unchanged for a call.

- Migrate: read `error.target` where code read `error.tool`, and check `error.method` where it must tell a call from a watch.

**The library's tagged errors are branded**: `Action.InvalidInput`, `Action.Unauthenticated`, `Action.Forbidden`, `Event.SubscriptionError` and its reasons, and `ActionMcp.McpCallError` and the reasons it carries each have a type-level brand, as Effect's `schema-class-missing-brand` diagnostic asks of a schema class. A value of the same shape that its class did not make, such as an object literal `{ _tag: "Forbidden", ... }` or a class of your own with the same fields, no longer type-checks as one. What is sent, the JSON Schema and the runtime checks are unchanged.

- Migrate: make each with its class (`new Action.Forbidden({ ... })`), or decode it with the class as a schema, where code built a lookalike.

### Additions

**Events (experimental).** A new module, `Event`, defines event types: something that happens, which subscribers receive as it happens. `Event.make` declares what a subscription takes (`input`), what each occurrence carries (`payload`) and who may subscribe (`caller`), as an action's contract does. `Event.implement` binds it to its source, behind an authorizer: a `check`, asked what happened since a cursor, for a store that keeps the occurrences, or a `log`, which the library keeps for occurrences nothing else does, appended by `Event.Events.publish` and by `log.emit`, a stream consumed from startup whose occurrences may each carry a `key`, with a `match` and `transform` per subscriber; a logged occurrence without an `eventId` or `timestamp` takes its cursor and the time it was appended, the same on every replay. The authorizer `Event.allowAll` admits every subscriber the event's `caller` lets in. `Event.Events` announces occurrences as they happen: `notify` wakes a check source's subscribers to read now, rather than at their next poll every 5 seconds, and `publish` appends to a log source, delivering at once; a source's `key`, such as the room a subscriber follows, lets an announcement given that key reach its subscribers alone. `notify` of a log source and `publish` to a check source die naming the other. A page's `nextPoll` over 5 minutes, `Duration.infinity` included, is read as 5 minutes, so a check source is read again at least that often where its host polls. `Event.layerMemory` keeps it in a process's memory, each log source's log included, beyond the builds attached to it: every surface serving events, and `Action.client` watching them, need one, provided once around the handlers that announce and the surfaces that serve. `Event.makeEvents({ log, polls?, emits? })` builds one over log storage of a host's own, `Event.LogStorage` (its `position`, `put`, `list` from a sequence number, answering `Event.Listed` entries, and `delete`), the core keeping each log's cursors, bounds and expiry over it, and reads check sources when notified, and 5 seconds after a read fails, where `polls` is `false`, and refuses a log source fed by `emit` where `emits` is `false`. An occurrence whose data breaks its payload is reported and a gap sent in its place, and a read failing with no refusal is reported once and read again, in process as on every surface. A `subscription` hook sets something up upstream for as long as a subscription lasts, a poll's under a lease. A list of event types takes a record of sources by name, each reading services of its own, which a surface owes only for the event types it serves. Event implementations go in the same list as action implementations, and the `actions` option of every surface serving events lists event types beside actions: a surface given it serves exactly what it lists, its event types included, and one without it every one, so two layers of one binding given one list each serve their own. `Action.client` given them has `watch(event, input, options)`, typed `Action.Watch`, a `Stream` of occurrences and gaps that polls or streams, drops duplicates by `eventId` among its last 1,000, and keeps its cursor in an `Event.CursorStore` under `resume`, across retries and restarts; `Event.isEvent` tells an event type from an action. Guide: `docs/Event.md`; example: `examples/build-events`, whose builds notify a check source and whose deploy requests are published to a log. The surfaces' projections follow, MCP's tracking the draft SEP-3415.

**A current source for events whose occurrence is the whole value.** `Event.implement` takes `current`, beside `check` and `log`: the value as it is, for the subscription's input, such as a status or a list small enough to send whole. A subscriber is sent it first, then again after each `Event.Events.notify` reaching its key, never each change it missed one by one. The library keeps the revision that is the cursor and each occurrence's id, `<epoch>:<count>`, then `:<key>` for a subscriber of one key, so one resuming from another key's cursor is sent the value; the store keeps none: `makeEvents` takes `revisions`, where a host keeps them, and `Event.layerMemory` keeps them in memory, a new epoch with each build. Every `notify` moves its event's revision, a current source attached or not, so a request-scoped server answers a change announced between requests, except once its event has attached as a check source, whose subscribers never read it. build-events' `pipeline.status` is one.

**Contracts served where another server serves them.** `ActionHttp.placed(binding, client)` returns implementations of the binding's actions and event types that send each call and subscription on, over the binding, to the server `client` reaches for its decoded input and its contract, one of the binding's, with the caller's headers but those of its request's connection, body, `Accept` and MCP routing, and pass back its answer, its declared errors, its occurrences and, where its caller reads them, its progress values; a header `client` sets is sent in place of the caller's of that name, and one it removes is not sent. A call with no HTTP request, as in process or over MCP stdio, sends no header on. `ActionHttp.layer`, `ActionMcp.layerHttp` and `ActionRpc.layer` serve them beside their own implementations: the surface authenticates a protected one as its own, and the server reached authenticates and authorizes again. A server reached that does not serve one is a defect naming it. Guide: `docs/ActionHttp.md`.

**`Action.InputCheck`**, a check every call and subscription runs on its decoded input, on every surface, once the surface has verified its caller and before its authorizer: what a host provides, as a `Layer.succeed`, to refuse an input it does not serve. Defaults to none.

**Idempotency keys.** `Action.make`'s `idempotencyKey` names a string field of the input as the call's key: a call repeated with the key and the same input is answered as the first was, its answer or its declared failure, its handler run once, on every surface; a repeat with another input fails with `InvalidInput`, and a repeat while the first runs waits for it, in an `Idempotency.wait` span. A key is its caller's own where the surface's authentication gives a `principal`, and shared otherwise; a record's keys in another order are the same input. A defect, an interruption or a declared failure whose status a recovering server sends (408, 429, 500, 502, 503 or 504) is not kept, so a retry runs again. An implementation of such an action requires `Action.Idempotency`, the store of kept answers, at startup: `Action.layerIdempotency` keeps them in memory for 24 hours, and a Durable Object's `make` and `handlers` provide one over the object's storage, each deleted past its day as later answers are kept; a store of your own keeps `Action.Idempotency.Kept` for `Action.Idempotency.keptFor`. An action answering a stream takes no key. Guide: `docs/Action.md`.

**A Durable Object's tasks.** `make`'s and `handlers`' `tasks` names Effects an object does at least once, such as telling another object of a change. `ActionDurableObject.Tasks`, a startup service, runs one by name after a change, on the object's alarm until it succeeds: `runAfter(name, change)` marks the task due now before the change and again as it ends, however it ended, and the alarm runs it after the call has answered. The rules are on `Tasks`.

**Durable Objects reached by a key of the input.** `ActionDurableObject.placed(binding, keys)` says which object serves each call and subscription of an HTTP binding: the one its contract's key in `keys` names for its input, a key for each contract, by its name, typed by its own input (`PlacementKeys`). A Worker serves `ActionDurableObject.reaching(placement, () => env.ROOM)` on any surface, each call sent on with `ActionHttp.placed`; each object is given the placement as `make`'s or `handlers`' `placed`, and refuses `Forbidden`, on every surface, sockets and the stub included, an input whose key names another object.

**MCP events (experimental).** `ActionMcp.layerHttp` and `runStdio` serve the event implementations among those they are given as SEP-3415 events, a draft pinned to its PR head 2ec39b9c49c583411b73cb460dea5f52b5c541a6: 2026-07-28 discovery advertises the extension, `events/list` lists each event type with its schemas and delivery, `events/poll` answers a page from a cursor, each occurrence with its own, at most `maxEvents` of a log source's, and `events/stream` pushes occurrences with a heartbeat every 30 seconds, reporting an upstream's failure as `notifications/events/error` and resuming, and ending with `notifications/events/terminated` when the source refuses the subscriber. A refusal is SEP-3415's `Forbidden`, or the endpoint's 401 or 403. `ActionMcp.client` given event types has `watch`, streaming, or polling with `mode: "poll"`, and reconnecting with a backoff after a transient failure, a silent stream or a request unanswered for 60 seconds; `Event.WatchOptions`' `mode`, left out, streams where the surface can and polls where it serves events by poll alone, which a watch learns from `Event.SubscriptionError`'s reason `Unsupported` (`feature`, `value`). The client reads SEP-3415's codes: `-32602` as `InvalidInput`, `-32023` as the reason `NotServed`, or `NotSubscribed` where it names a subscription, `-32026` as `Unsupported`, or `McpCallError`'s `ProtocolError` where its `data` does not say what it names, and `-32024` as the refusal its `data` carries, `Action.Forbidden` where it carries none, which a subscriber whose access is revoked also gets, with no reason of its own. A `requestScoped` endpoint serves events by poll alone; on a host with no lasting process, serve check sources alone, as `layerHttp` says. `allowSubscriptions` now defaults to `true` where event implementations are given, as `events/stream` needs it; `false` serves events by poll alone. An event type named starting with `mcp.`, a prefix MCP keeps for its own events, is refused as the endpoint is made, with `MCP event name starts with "mcp."`, `Event.make` accepting it for the other surfaces. Guide: `docs/ActionMcp.md#serve-events`; example: `examples/build-events`.

**HTTP events (experimental).** `ActionHttp.make` binds event types beside actions, and `ActionHttp.layer` serves their implementations, each at `POST <prefix>/events/<name>`: its body `{ input, cursor }`, a `cursor` omitted or `null` reading from now, it answers a page of JSON, `{ events, cursor, truncated, hasMore, nextPollMs }`, or, to a request accepting `text/event-stream`, an SSE stream of the occurrences, a `Checked` with the position reached every 30 seconds, and a `Failed` where a source's failure is reported and reading resumes. A refusal is the route's 401 or 403 before the stream starts, and ends it later; a layer's `middleware` runs inside that authentication, so one reading the identity owes nothing on a layer serving protected actions and event types alone. The stream sends no `id:` and reads no `Last-Event-ID`: a cursor in the body resumes. The OpenAPI document lists both answers. `ActionHttp.client` and `fetchClient` of a binding listing event types have `watch`, streaming or polling and reconnecting as `ActionMcp.client`'s, and the new `ActionHttp.WatchError` types its failures. HTTP has no `requestScoped`: on a host with no lasting process, serve check sources alone, as `ActionHttp.layer` says. Guide: `docs/ActionHttp.md#serve-and-watch-events`; example: `examples/build-events`.

**RPC events (experimental).** `ActionRpc.make` binds event types beside actions, each a stream rpc named after it, taking `{ input, cursor }` and streaming the occurrences, a `Checked` every 30 seconds and a `Failed` where a source's failure is reported and reading resumes; a refusal, when it starts or later, is its typed failure. Over `RpcServer.layerProtocolHttp` a watch needs `RpcSerialization.layerNdjson`: under `layerJson` a response is sent once its streams end. `ActionRpc.client` of such a binding has `watch`, streaming alone, a poll failing with `Event.SubscriptionError`'s `Unsupported` and a watch of an event type the server does not serve with its `NotServed`, as over HTTP, and reconnecting after the protocol's transport fails or a response ends before its stream, as a server's restart ends it, or, over Effect's HTTP protocol, after 60 seconds without an element, a socket's own pings telling a dead one, and ending on a socket's close with an application's code, 4000 to 4999. A protocol keeping subscriptions across restarts of its server, as the Cloudflare package's `layerWebSocket` does, offers an `ActionRpc.SubscriptionKeeper` under `ActionRpc.subscriptionKeeper`: `layer` hands it each subscription once admitted (`KeptSubscription`: its request, headers and `resumeFrom`, the payload resuming it after a chunk sent) and sends every position the subscription reaches, with no heartbeat. The new `ActionRpc.WatchError` types its failures; headers set around its stream, with `Stream.updateService(RpcClient.CurrentHeaders, …)`, go with every request it sends again. Guide: `docs/ActionRpc-events.md`; examples: `examples/build-events`, `examples/live-rpc`.

**Native rpcs beside actions.** `ActionRpc.make` takes `rpcs`, a native `RpcGroup` served beside the actions and event types on the same protocol, with its own schemas, such as one that streams. Under the binding's `authentication`, each of their messages authenticates as a protected action's does, a refusal failing the call with `Unauthenticated`; the binding's `rpcs` holds them behind that middleware, and the host implements them with `Rpc.rpcs.toLayer(handlers)`, which `ActionRpc.layer` requires. Native middleware in the group given runs inside the authentication, and added to the binding's `rpcs` after `make`, outside it; `layer` refuses a protected binding holding a native rpc without it, such as one added with `rpcs.add` after `make`. `ActionRpc.client` has their methods beside the actions'. A native rpc named after an action, an event type, `then` or `watch` is refused as the binding is made. Guide: `docs/ActionRpc.md#serve-the-rpcs`.

**`ActionRpc` serves and calls actions and event types under every serialization**, schema-binary's included, and over a protocol passing values, such as a Durable Object stub's: `layer` and `client` hand the protocol an action's input, answer and declared failure, and a subscription's input, what it sends and its declared failure, as their JSON, encoding and decoding them by the contract's schemas, so native `rpcs` keep the protocol's own codec whatever schemas they share with actions. `layer` refused every codec but a JSON serialization's, with `ActionRpc serves a protocol speaking JSON: …`. `client` calls the binding's `actions` without reading its `group`, so it no longer dies with `No client method for …` for a binding whose group lacks one; the native client of the group, `RpcClient.make(Rpc.group)`, decodes an action's answer and an event's occurrence by their own schemas, so it calls actions and watches events under a JSON serialization alone.

**`ActionRpc.unaryProtocol`** is the key a protocol answering each call once sets to `true` on its `RpcServer.Protocol` service, as the Cloudflare package's stub protocol does: `layer` then fails its build serving a streaming action, an event type or a native stream rpc, where one would be answered with a defect at its first element, or wait for good.

**`ActionRpc.reconnectUntil(...codes)`**, a socket client's `retryPolicy` that stops connecting again once the server closes the socket with one of `codes`, and is otherwise Effect's own default. Guide: `docs/ActionRpc.md#call-the-rpcs`.

**CLI watch (experimental).** `ActionCli.make` takes event implementations beside action implementations, and `ActionCli.remote` a binding listing event types: each adds `watch <event>`, a flag per input field and `--cursor`, printing each occurrence as one line of JSON until it is stopped. Guide: `docs/ActionCli.md#watch-events`; example: `examples/build-events/src/commands.ts`.

**Webhook delivery (experimental).** A new module, `Webhook`: `Webhook.layer`, provided to an MCP endpoint or HTTP routes serving events, delivers a protected event whose descriptor has `principal` by SEP-3415's webhooks. A subscriber names a callback URL and a `whsec_` secret, over MCP's new `events/subscribe` and `events/unsubscribe`, or HTTP's new `POST <prefix>/events/<name>/subscribe` and `/unsubscribe`; the server checks the callback echoes a challenge, unless `allowedCallbacks` trusts it or the subscriber verified it for another subscription still granted, then POSTs each occurrence the subscriber may see, signed as Standard Webhooks signs, one at a time, running its authorizer before each, and retrying a failed POST, each wait as long as the subscription has been failing, from 1 second to 5 minutes, for `retryFor` from its first failure, after which the subscription suspends until the next refresh, which delivers it again with a fresh `retryFor`; an occurrence given up, its body over 256 KiB or by a `410` or `413`, is a `gap`, and one whose admission fails with no refusal is reported and read again from before it. A subscription lasts the TTL it is granted, at most `maxTtl`, and subscribing again refreshes it, shortening or lengthening it, rotating its secret, signing with both secrets for 5 minutes, answering its `deliveryStatus`, and reading on as the refreshed subscriber; a refusal, of a delivery or of a refresh, ends it with a `terminated` envelope, and any other failure is reported and read on from. A callback resolving to an address not globally reachable is never POSTed to, unless `allowedCallbacks` trusts it, no redirect is followed by fetch's client, and no trace header is sent. One layer holds the subscriptions of every surface it is provided to. A subscribe or unsubscribe fails with `Event.SubscriptionError`'s reasons `CallbackFailed` (`category`) and `NotSubscribed`, a 409 over HTTP. Over MCP, every `events/*` request answers an `Event.SubscriptionError` with its reason's SEP-3415 code and data and the error's own message, an unknown event's `-32023` and an endpoint's refused push `-32026` included, whose messages were `Unknown event: <name>` and `This endpoint serves events by poll alone`. The layer needs an `HttpClient` and `Dns`, unless `resolveCallbacks: false` checks a literal callback address alone and leaves a name to the platform's egress, for a host with no resolver such as Cloudflare Workers. Subscriptions live in memory, unless `persist: true` writes each, its secret, watermark, status and subscriber's identity included, to the application's `KeyValueStore`, which the layer then needs: each surface restores the ones of the events it serves as it builds, delivering on from their watermark with the retry budget their failures reached, a write that failed tried again with the next. A subscribe asking `ttlMs: null` is granted `maxTtl`, so one whose subscriber is gone ends there; `maxTtl` is finite, a layer given `Duration.infinity` throwing as it is made. A delivery's answer is not read, and a verification's only as far as 4 KiB. The identity is kept by `schema`, a new option of `Authentication.make` beside `principal`; a surface offering a protected event by webhook from such a layer refuses to start without it. Callback verification is not kept. Departures from the draft: `retryFor` defaults to 1 hour where it suggests 10 to 15 minutes, verification POSTs have no per-host rate limit, `tls_error` is never reported apart from `connection_refused`, HTTP names a subscription's arguments `input`, and `maxAgeMs` is not honored. Guide: `docs/Webhook.md`; example: `examples/build-events`, which keeps its subscriptions with `persist`.

**Watching by webhook (experimental).** `ActionHttp.client` and `ActionMcp.client` watch with `mode: Webhook.delivery({ baseUrl, ttl })`, such a watch requiring `Webhook.layerReceiver({ path })` in its type: it keeps a place at the receiver, subscribes the receiver's `path` under `baseUrl`, the https URL the server reaches the process at, with that place's `watch` query parameter and secret, over the binding's `/subscribe` route or `events/subscribe`, failing with a `SchemaError` before it takes a place where `baseUrl` is not an absolute https URL, reads what the server POSTs there, keeps each grant's position in order behind what came before it, refreshes the subscription when half its grant is left and through a reconnect, fails with what a `terminated` envelope's code names, as an MCP watch does, `NotServed`, `Unsupported` or the refusal it carries, and unsubscribes when it ends, waiting at most 5 seconds. The receiver verifies each POST's Standard Webhooks signature and timestamp against its watch's secret, echoes a verification's challenge, drops a `webhook-id` repeated among its watch's last 1,000, answers 503 while its watch has 16 unread and 410 for a watch it does not have; it is served by the watching process, there being no mode forwarding deliveries to another. `Action.client` and `ActionRpc.client` fail such a watch with `Event.SubscriptionError`, reason `Unsupported`. Guide: `docs/Webhook.md#watch-by-webhook`; example: `examples/build-events`, whose notifier, a second service, watches failed builds by webhook.

**Progress.** `Action.make` takes `progress`, a schema or struct fields: the handler reports values through its second argument, `{ progress }`, without waiting for the caller, and a client's call takes `{ onProgress }` after its input. Progress is lossy: a caller falling behind loses the oldest values, never the answer; an `onProgress` that fails is logged, and the call answers. In process the values reach `onProgress` directly; over HTTP a request accepting `text/event-stream` is answered with an SSE stream of `progress` events, then a `final` one holding the answer, which `ActionHttp.client` always asks for, dropping the values where the call gives no `onProgress`; over RPC such an action is a stream rpc of `Progress` elements, then a `Final`; over MCP each value is `notifications/progress` on the call's `progressToken`, which `ActionMcp.client` sends when the call gives `onProgress`; a toolkit streams each as a preliminary result, `{ _tag: "Progress", value }`, its tool's success that or `success`; a command prints each value as a line of JSON on stderr. Guide: `docs/Action-streams.md#report-progress`; example: build-events' `startBuild`.

- An action declaring `progress` and no `success` answers an HTTP request without the stream with an empty 204, where one without `progress` answers an empty 200: `HttpApi` cannot stream at the status of an empty answer.

**Streamed answers.** `Action.Stream(element)`, a schema or struct fields, whose type is `Action.StreamOf`, as an action's `success` makes its handler return a `Stream` of elements, which may fail with the action's errors, and every client's call return one; with `progress`, its values reach `onProgress` beside the elements. In process the stream runs in a scope of its own, closed when the caller stops reading; over HTTP the route answers an SSE stream of `element` events, and `progress` ones where declared, a failure before the first event answering its status; over RPC such an action is a stream rpc of `Element` elements, and `Progress` ones; a command prints each element as a line of JSON on stdout, or `render`'s text of it. A tool answers one result, so `ActionMcp.layerHttp`, `runStdio` and `ActionToolkit.make` answer the elements collected into one array once the stream ends, a stream that never ends never answering, and `ActionMcp.client`'s method streams that array again, so every client's call of such an action returns a `Stream`. Guide: `docs/Action-streams.md#answer-a-stream`; example: kitchen-sink's `exportIssues`.

**`principal` on `Authentication.make`** says which subscriber an identity is, as a string, for what a surface holds between one subscriber's requests: MCP and HTTP key a poll's `subscription` hook by it, and refuse to serve a protected event with such a hook without it.

**`@gjermundgaraba/effect-actions-cloudflare` serves actions from Cloudflare Durable Objects**, released with this package at the same version and requiring it at `~` that version. Its module `ActionDurableObject` makes a Durable Object class, `make`, or the handlers a class of your own delegates to, `handlers`, building the object's startup `services`, its `routes` on `fetch`, its `calls` over the stub and its `alarm` once per instance. `layerWebSocket` serves `ActionRpc.layer` and Effect rpcs over hibernating WebSockets, keeping each `ActionRpc` event subscription in the object's storage and resuming it when the object next wakes; `handlers` and `make` provide the object's own `Event.Events`, its logs kept in its storage, and `layerWebhooks` is the core's `Webhook.layer` in an object, its subscriptions kept in its storage and its long waits ended by the object's alarm, through the instance's `Waits`, which `handlers` and `make` provide to the routes. `layerStubClient` and `client` call an object's rpcs over its stub, `layerHttpClient` calls its routes, and `State`, `name` and `Alarm` are what the object is and when its `alarm` runs. Each option's and declaration's rules are in its JSDoc. Guide: `packages/cloudflare/docs/README.md`; example: chat-rooms, one object per room, served by one Worker on one `/api` and one `/mcp` through `ActionDurableObject.placed`, its messages in the object's SQLite database and expired by its alarm, a page following a room through `MessagePosted` across hibernation and a lobby object told each room's latest activity by its `lobby` task. The core's `docs/README.md` and `docs/ActionRpc.md` route to it.

**`Action.withErrors` adds declared errors to a contract written elsewhere** (a minor release: a new API, nothing existing changes). `Action.withErrors(action, more)`, or `pipe(action, Action.withErrors(more))`, returns the action with the errors `more` after its own, its `error` typed as the exact tuple `readonly [...own, ...more]`, so its handler may fail with them and every surface answers and every client decodes them, for a module that adds its own failures to every action it serves, such as a proxy or a store. A `_tag` it shares with the action's errors or a built-in one throws, as `Action.make` throws for one `error` list. It returns a new contract: implement, bind and list that one. Guide: `docs/Action.md#fail-with-declared-and-built-in-errors`.

### Other changes

- **`ActionMcp` no longer records a tool call's arguments on its span**, only the tool's name, as HTTP records no body: a credential or a `Schema.Redacted` value among them reached every trace exported. `ActionToolkit` still records them, as Effect's toolkit does.
- **`ActionHttp.client` sends `Accept: application/json, text/event-stream` with every request**, so the route of an action declaring `progress` answers it the event stream; every other route answers as before.
- **An `ActionMcp.McpCallError`'s `body` from an event stream holds the data of its frames**, one per line, without their `data:` framing and without its `notifications/progress` frames.
- **`Authentication.ProtectedResource.resource` may be the endpoint's origin**, as MCP allows: one resource for every endpoint it serves. 0.20.0 documented only the endpoint's URL.
- live-rpc follows a room through an event: `MessagePosted`, read from the message store and keyed by the room a watch's header names, notified by `postMessage`; the page's `messages` watches it from the last id the page read, and `page.ts` gains `watch`. Its tests serialize with NDJSON, as a watch over HTTP needs.
- kitchen-sink uses `Event` and `Webhook`: `issue.changed`, a log source fed by the issue store's changes, each keyed by its workspace and reaching that workspace's subscribers alone, shaped by `transform`, served over HTTP, MCP, RPC and the CLI and by webhook (`Login` gains a `principal`, and `server.ts` gives delivery `FetchHttpClient` and `NodeDns`); and `exportIssues`, an action answering a stream of issues with progress, under an export limit.

## 0.20.0

Built and tested against `effect` and `@effect/platform-node` `4.0.6`. The `effect` peer stays `~4.0.4`: what changed below holds on every 4.0 patch from 4.0.4, and where Effect 4.0.6 answers differently from earlier patches, each entry says so.

### Breaking changes

**Node 26 or later.** `engines.node` is `>=26`, where it accepted Node 22.12 and 24 as well. The package is built, typed and tested against Node 26 alone.

### Other changes

- An MCP endpoint answers a body over `HttpServerRequest.MaxBodySize` as an action route does: on Node from Effect 4.0.6, an empty 413, where the endpoint read it as a body that is not JSON and answered a JSON-RPC `-32700` in a 200. Under Effect 4.0.4 and 4.0.5, Node still closes such a request's connection unanswered, as before; `ActionHttp.layer`'s JSDoc says both.
- `runStdio` answers the requests after a line of stdin that is not JSON, as it says, under Effect 4.0.6 too: there Effect's stdio transport fails on such a line, and its retry drops the rest of what it had read, so the next request went unanswered. Such a line, or a blank one, no longer reaches the transport.
- An MCP tool's `inputSchema` and `outputSchema` list a named root schema's definition under `$defs` only where something refers to it, such as a recursive root, and leave out an empty `$defs`, as Effect's own `McpServer.toolkit` does from 4.0.6.
- From Effect 4.0.6 a failure beside a defect, a dying finalizer's or a concurrent sibling's, is a defect too, so a handler failing with a declared error while its finalizer dies answers as a defect on every surface, an empty 500 over HTTP. The library keeps a cause that holds both, built so, whole, as before.
- The request policy of `docs/Authentication-advanced.md` and `kitchen-sink` says why it lists the public URL's origin by name: behind a proxy ending TLS, a request's own origin, from its `originalUrl`, is an `http:` one from Effect 4.0.6, which takes the connection's scheme whatever `X-Forwarded-Proto` says. A policy accepting only the request's own origin refuses its site's pages there; `kitchen-sink` tests the proxied case.
- `ActionCli.command`'s JSDoc says Effect CLI styles what it prints, a failure's JSON included, on a terminal and, from Effect 4.0.6, wherever `FORCE_COLOR` forces colour, and how to get plain text there.

## 0.19.0

### Breaking changes

**A `_tag` names one error schema in a call, a built-in error's included.** `Action.make`, `Authentication.make`, `ActionHttp.make` and `ActionRpc.make` check what each call can fail with, the built-in errors, the action's, the binding's `error` and a protected action's authentication's, and throw `… error _tag "<tag>" names two error schemas, which a client cannot tell apart (…)` where two different schemas share one. One schema is each union member, compared by identity, unless the union has its own `httpApiStatus`, checks or a transformation, which make it one schema: one reached twice, listed again, through a `Schema.Union` or a `Schema.suspend`, is one; two declared alike are two. This reverses 0.10.0, which accepted errors sharing a `_tag` and told them apart by their other fields: a client decodes a failure as the first schema that accepts it, so where one accepted the other's values the client received the wrong error, its other fields dropped, and Effect's `catchTag` never told them apart. Errors without a `_tag` are still accepted.

The message replaces `… error _tag "<tag>" is built in, and declared on every surface`, which an error reusing a built-in error's `_tag` threw; a binding's message now names the action, `ActionHttp binding of "<name>"` or `ActionRpc binding of "<name>"`.

- Migrate: reuse one schema value where two declare one error; merge variants into one schema whose fields tell them apart, such as `Schema.TaggedStruct("Validation", { field: Schema.Literals(["email", "name"]) })` or one with a tagged `reason`; or rename one of the tags. Update code matching the old message.

**A message the library throws says its fix.** Every message a consumer can trigger names its fix, most in parentheses after what failed. Changed: an invalid action name or `readOnly`, an `authorize` that is not a function or given to a public-only target, missing or unknown handlers, a duplicate action, flag, command, positional argument or middleware, an action listed but not held, an implementation none of whose actions is bound, an implementation that is a copy, a protected action without its descriptor, an MCP tool whose input is not one object, whose image is misplaced or whose name a native feature claims, a CLI without `Stdio`, a client method for an action a hand-spread binding's group lacks, and `Authentication.layer`'s and `refusalResponse`'s refusals of a resource, a scope, a fragment or an error. Some messages changed before the fix: `Missing authorize: not a function (…)` replaces `Missing authorize: pass an authorization function, or Action.allowAll`, and the copied implementation's no longer asks `is effect-actions installed twice?`.

- Migrate: update code matching an old message. A one-character alias in a duplicate-flag message is now shown as `-n`; every other message keeps its start.

### Additions

**A remote command's `client` needs only the methods of the actions it derives.** With `actions`, `ActionCli.remote`'s `client` holds those actions' methods, and `remoteCommand`'s its one action's, where both held every action of the binding. A CLI splitting one binding into groups of commands no longer needs a binding per group for a client of its own. Without `actions`, `client` still holds every action; methods beyond the needed ones are allowed, as before.

**A derived command takes a `description`** in the options of `command`, `remoteCommand`, and `make`'s and `remote`'s `commands`, shown in `--help` instead of the action's description, which HTTP, MCP and RPC keep.

### Other changes

- `ActionToolkit.Options.needsApproval` may return an Effect that fails, and a call whose policy fails asks for approval, where Effect's own default ran it unapproved; a defect ends the turn, as Effect's own does.
- `ActionCli.Calling`, the `client` option `remote` and `remoteCommand` take, is exported.
- A `protectedResource.resource` that is not an absolute URL, such as `/mcp`, is refused at `Authentication.layer` and `refusalResponse` with the library's own message naming the fix, where the platform's `TypeError: Invalid URL` was thrown. The message for a descriptor given where its provider was built from another now reads `Authentication "<name>": the descriptor named here is not the one its provider was built from (build both from one descriptor)`, holding for an MCP endpoint and `protect` too.
- The docs follow one model, that of `docs/Action.md`: a page is the concept, the one way to do each task, whole example files as its snippets and links; the rule of each option is in its JSDoc, and what a call answers on each surface is in the JSDoc of the declaration that answers it, as `**Gotchas**`: `ActionHttp.layer`, `ActionMcp.layerHttp` and `runStdio`, `ActionRpc.layer`, `ActionToolkit.make`, `ActionCli.command`, each typed client, and `Action.Unauthenticated` and `Action.Forbidden` for a refusal. All of it ships in `dist/`: grep the symbol. `docs/Action-in-process.md` is folded into `docs/Action.md`; `docs/guarantees.md` and `docs/CONTEXT.md` are gone, each term defined where it is first used. The option tables are gone, and the `*-failures.md` pages hold only messages the library does not own, compiler diagnostics and Effect's among them, one line each. `docs/setup.md`'s `tsconfig.json` adds `"types": ["node"]`, and its install table `@types/node`, which the examples need.
- `Action.make` takes a helper's type parameter standing for `caller` or `error`: a `Context.Reference` is refused by `caller`'s own type, not by a rule over the options. One standing for `mcp` is still refused, since the hint check cannot see through it.
- A built-in error listed in an action's `error`, a binding's or an authentication's is accepted, in the types and at each `make`, where it was refused: every surface declares it anyway.
- An endpoint's OpenAPI responses name an error schema once, however often the call reaches it.

## 0.18.2

Corrects documentation and comments the code had outgrown. The API and its behavior are unchanged.

### Other changes

- An `Action.client` call that dies with a `SchemaError` holds the failure before it when the action's errors reject the failure, undeclared or breaking a check, and after it when they accept one that does not encode; `Action-failures.md` gave one order for both.
- `docs/guarantees.md` says only HTTP, MCP and RPC log a defect, and that a `requestScoped` MCP endpoint serves only 2026-07-28, and only `POST`. `ActionMcp.md` says the library, not the native server, refuses an argument the schema refuses, a JSON-RPC error to a 2025-06-18 client; `Action.md`, that `Schema.Struct({})` refuses `undefined` as well as `null`.
- `docs/setup.md` asks for `vitest@^5` where it named a patch release.
- `ActionHttp.client`'s JSDoc names the binding's errors and a protected action's verifier errors among a call's failures; `Authentication`'s, that an API key's 401 names no scheme; `ActionCli.make`'s points to `assistant`'s commands, which call it.
- The examples' `stdio.ts` comments give the full-path `claude mcp add` line `mcp-tools`' README explains. The `kitchen-sink` README shows `remote`'s `client` and names `openApprovals`, and it and `notes-service`'s count two commands written by hand.

## 0.18.1

Built and tested against `effect` and `@effect/platform-node` `4.0.5`. The `effect` peer stays `~4.0.4`: a later Effect patch raises it only when the package needs that patch.

## 0.18.0

### Breaking changes

**`ActionCli.remote` and `remoteCommand` take the client their commands call**, as `client`: an Effect of the binding's client, such as `ActionHttp.client(Http, { baseUrl })`, run each time a command runs. A command of your own calls through the same value, `yield* api`, where it rebuilt the client before. What the Effect fails with, a `ConfigError` reading the connection for one, is each command's failure, printed as `Tag: message`, or a `CliError.UserError` as its `userMessage` alone, as in a command of your own; what the client's methods fail with and require is each command's too. `RemoteOptions` and `RemoteCommandOptions` are removed: the options are `Options` and `CommandOptions`, beside `client`. This replaces providing a configured `HttpClient` with `Command.provideEffect(HttpClient.HttpClient, …)`, which still works but types no failure of a request beyond an `HttpClientError`.

- Migrate: `client: { baseUrl, transformClient }` is `client: ActionHttp.client(Http, { baseUrl, transformClient })`. A connection read from `Config` is `client: Effect.gen(function* () { …; return yield* ActionHttp.client(Http, …) })`, as `notes-service/src/commands.ts` does; give a command of your own the same Effect. Options annotated `RemoteOptions<A>` are `Options<A>`, and take `client` beside them in the call.

**A command `ActionCli.make` or `command` derives passes an Effect CLI error through**, as one of your own does through `toUserError`: a builder failing with `CliError.UserError` prints its `userMessage` alone, and the command fails with that error as it is, not with a `UserError` whose `reason` it is.

- Migrate: match such a failure as Effect CLI's `UserError` itself, where code read `reason`.

**A helper typed `Parameters<typeof ActionHttp.client>[1]` sees `Options<unknown, unknown>`**, the options of the new overload below, and no plain transform fits it.

- Migrate: type it `ActionHttp.ClientOptions`, or `ActionHttp.ClientOptions<E, R>`.

### Additions

**A client's `transformClient` may fail and require services of its own**, as Effect's `HttpApiClient.makeWith` takes a client: `ActionHttp.client`, `ActionHttp.fetchClient` and `ActionMcp.client`. A credential read or refreshed per request, `(client) => HttpClient.mapRequestEffect(client, authorize)`, then fails each call with `authorize`'s own errors, as they are, and each call requires its services, provided on the call for a `fetchClient`'s. A plain transform keeps the types it had.

- Migrate: a transform that wrapped such a failure in an `HttpClientError` to fit the old type fails with the error itself.

## 0.17.0

### Breaking changes

**Action spans measure shared dispatch, including authorization and cleanup.** This reverses the handler-only boundary: authorizer spans are now children of the action span, and their logs carry the action attributes. Refusals, validated failures and cleanup defects appear in the action span's final exit. Span names and attributes stay the same.

- Migrate: adjust dashboards that treated action duration as handler time. Add a named span inside the handler when that measurement is needed separately. No consumer API changes.

**`ActionMcp.McpCallError` says why in a tagged `reason`, not only in its message.** It holds the `tool` called and one of `StatusError` (`status`, `body`), `ProtocolError` (`code`, `message`), `NoReply` (`body`), `UndeclaredError` (`text`) or `NoStructuredContent` (`body`), as Effect's `HttpClientError` holds its reason. Its `message` keeps the sentence it had, now a declared field built from `tool` and `reason`.

- Migrate: branch on `error.reason._tag`, or recover one reason with `Effect.catchReason("McpCallError", "StatusError", ({ status }) => ...)`, where code matched the message text.

### Examples

- **Customize generated tools with native Effect APIs.** The assistant uses `Tool.Title` and `Toolkit.merge` to label approval requests, reusing the original handler layer. The recipe in `ActionToolkit.md` covers customization and adding other native tools. No library API changes.
- **Adapters live in `platform/`.** A Layer that reaches a technology is no longer a static of its domain's service: mcp-tools' `PrintFarm.layer` is `printFarm` in `src/platform/print-farm.ts`, beside the fake farm, and assistant's `TaskStore.layerFile` is `tasksFile` in `src/platform/tasks-file.ts`, built with `TaskStore.make`. The domain keeps the service, its constructor and its in-memory Layer. No library API changes.
- **`notes-service` demonstrates optional write deduplication.** Pass `requestId` to `createNote` (CLI: `--request-id`) and reuse it with the same content to replay the original result; changed content fails with `RequestConflict`. Calls without a key create a new note each time. `importNotes` shares a content schema instead of `CreateNote.input`, replacing 0.15.0's schema reuse so imports exclude request metadata. No library API changes.

## 0.16.0

### Breaking changes

**An MCP endpoint over HTTP serving actions alone has no 2026-07-28 subscriptions**: `ActionMcp.layerHttp`'s `allowSubscriptions` defaults to whether `features` are given, where it was Effect's `true`. Discovery advertises `listChanged: false` and `subscriptions/listen` answers Method not found, where a subscriber held a stream open for changes such an endpoint makes only where a handler changes the server: it registers its actions' tools once, before any client connects, and serves no resource. An endpoint with `features` keeps Effect's subscriptions, resource updates included. A 2025 revision's session is unchanged, as Effect applies the option to 2026-07-28 alone, and so is `runStdio`, as `McpServer.layerStdio` has no such option.

- Migrate: drop `allowSubscriptions: false` from an endpoint without `features`, where it is now the default; keep it on one with `features` to keep subscriptions off. Pass `true` where a handler changes the server through `McpServer.McpServer`.

## 0.15.0

### Breaking changes

**The MCP client and request builder move from `Testing` to `ActionMcp`**, beside the server they call, as `ActionHttp.client` sits beside `ActionHttp.layer`. `Testing` keeps `layer`, the in-memory `HttpClient` both clients run on. Nothing else changes: the same arguments, options, decoding and failures.

- Migrate: import `@gjermundgaraba/effect-actions/ActionMcp` and rename.

| Before | After |
| --- | --- |
| `Testing.mcpClient(actions, options?)` | `ActionMcp.client(actions, options?)` |
| `Testing.mcpRequest(method, params?, opts?)` | `ActionMcp.request(method, params?, opts?)` |
| `Testing.McpCallError` | `ActionMcp.McpCallError` |
| `Testing.McpClient<Actions>` | `ActionMcp.Client<Actions>` |
| `Testing.McpClientOptions` | `ActionMcp.ClientOptions` |
| `Testing.McpRequestOptions` | `ActionMcp.RequestOptions` |
| `Testing.McpParams` | `ActionMcp.Params` |

**A failure an action's errors reject is its call's defect on every surface**: one it does not declare, which a cast or plain JavaScript lets through, or one breaking a check of its schema, which the types let through, such as `Infinity` in a struct error's `Schema.Finite` field. The defect carries the failure, with its trace, and the `SchemaError` saying why. A class error's checks are not rerun, so one built with `disableChecks` still fails to encode, as before. HTTP, MCP and RPC answer it as before, and their logs and error reporters now name the failure, where HTTP's and MCP's named only the error encoding it. A Toolkit call dies with it, where it failed with an `AiError`, `Failed to encode result for tool …`, and a command dies with it, where it failed with a `UserError` printed as its tag and message.

- Migrate: declare the error on the action, or fix the value. A host matching the `AiError` or the `UserError` for such a failure matches the defect instead.

### Additions

- **`ActionMcp.layerHttp(..., { requestScoped: true })` serves MCP on a host that runs nothing between requests, such as Cloudflare Workers.** It uses Effect 4.0.4's `McpServer.layerHttpRequestScoped`: each request runs on a server of its own, which ends with its response, where the endpoint ran one server for every request, which such a host cannot keep. The endpoint speaks MCP 2026-07-28 alone and keeps no session, so a client that opens with `initialize`, such as Codex, is refused there: serve it from a long-lived host, as before. Authentication, the mixed endpoint's gate, progress notifications and `ActionMcp.client` work as on a long-lived endpoint, and native `features` but for list-change notifications and `McpServer.elicit`; `allowSubscriptions` is ignored there. `notes-service` adds `src/worker.ts`, its routes as a `fetch` handler ([ActionMcp.md](docs/ActionMcp.md#serve-tools-over-http)).

### Other changes

- **`ActionMcp.client` takes the endpoint's `authentication`**, as `layerHttp` does: an error its verifier declares, the endpoint's HTTP answer for a protected tool, is then its decoded value and in the method's type, as over `ActionHttp.client`, where it was an `McpCallError`.
- **A mixed MCP endpoint lets a client that base64-encodes a public tool's `Mcp-Name`** (`=?base64?…?=`) call it signed out, as Effect routes that name. This reverses 0.10.0's "a Base64-encoded tool name names no public tool, and authenticates", which answered such a call 401.
- An MCP tool whose handler fails with an undeclared `AiError`, such as one a model call leaks, is answered with the internal error text and reported, as every other undeclared failure is; it was sent as the tool's error result.
- An `ErrorReporter` gets an MCP tool's result or declared error that does not encode as a defect, its `SchemaError`, where it was an `AiError` of module `Toolkit`.
- **A command's `InvalidInput` names every field that does not decode**, as HTTP, RPC, MCP and `Action.client` do; it named only the first.
- A Toolkit tool carries all four MCP hint annotations, MCP's default where the action's `mcp` leaves one out, the values MCP's listing gives. This reverses 0.10.0's annotating only a given hint: the listing no longer reads the Toolkit's annotations, so both now take the hints from one place.
- `destructiveHint`'s JSDoc says an update of a stored flag, such as "read", stays destructive.
- The docs say a hand-written command's client already checks a file's input, so a decode of its own only repeats that check; that undecodable tool arguments are an `AiError`, not `InvalidInput`; how to name an assistant's files against TS1149; that an MCP request that must authenticate, or sends a token, gets 401 without a valid one before `allowedOrigins` is checked; and which errors protecting an action raises in its existing tests. `Testing-failures.md` says which line of a missing service's error to search under `exactOptionalPropertyTypes`.
- The docs' advice for decoding input of your own reports every issue, as the surfaces do; it reported only the first. What a refusal answers on each surface is stated once, in `docs/guarantees.md`, which `Forbidden`'s JSDoc now points to.
- `notes-service`'s `importNotes` takes `CreateNote.input` as each note's schema; `live-rpc` routes to serving the same actions as JSON and names another choice to decide when copying.

## 0.14.0

Built and tested against `effect` and `@effect/platform-node` `4.0.4`. The `effect` peer is now `~4.0.4`.

### Breaking changes

**The `effect` peer requires Effect 4.0.4 or a later 4.0.x patch**, the release the package is now tested against.

- Migrate: install `effect` and every `@effect/*` package at `~4.0.4`.

## 0.13.0

Built and tested against `effect` and `@effect/platform-node` `4.0.3`. The `effect` peer is now `~4.0.3`.

### Breaking changes

**The `effect` peer requires Effect 4.0.3 or a later 4.0.x patch**, the release the package is now tested against.

- Migrate: install `effect` and every `@effect/*` package at `~4.0.3`.

### Additions

- `ActionMcp.layerHttp` takes Effect 4.0.3's `allowSubscriptions`: `false` turns off MCP 2026-07-28 subscriptions ([ActionMcp.md](docs/ActionMcp.md#api)).
- **`ActionToolkit.openApprovals(history)`** lists the approval requests a conversation's history still holds open, each an `Approval` with the call an answer would run (`approvalId`, `toolCallId`, `name`, `params`): those with neither an answer nor a result, the call found as Effect finds it. An answer recorded without a result, as a `streamText` turn that failed while its call ran leaves it, is not open: the next turn acts on it, and another answer would run the call twice. It replaces the function the kitchen-sink assistant defined, which applications copied, and which listed such a request again ([ActionToolkit.md](docs/ActionToolkit.md)).

### Other changes

- **`Testing.layer` logs the cause of a failed request on the process console, under `it.effect` too.** `it.effect` provides a `TestConsole`, which kept the log out of the test's output, so a test saw only `Decode error (500 …)`. A `Logger` provided around the layer still receives it; a `Console` provided around it, `it.effect`'s included, no longer does: collect the log with a `Logger`.
- `destructiveHint`'s JSDoc and [ActionMcp.md](docs/ActionMcp.md#describe-tools-to-a-model) use MCP's words: a non-destructive tool performs only additive updates. The examples' hints follow it: `mcp-tools`' `start_print` and `set_paused` are now destructive.
- The docs say how to read a page whose output was cut, show the `claude mcp add` and `codex mcp add` lines for a protected endpoint, say how to type an MCP request's `arguments` in a test helper, and gain failure entries for an optional `userMessage`, a module name that differs only in case (TS1149) and an error `toBeInstanceOf` does not narrow.
- `notes-service` adds `importNotes`, a bulk import as one action, and a `notes import` command that reads a file `notes export` wrote and calls it once; `export` escapes a body line that starts as a title would, so every note reads back as it was, up to the action's 100; a title is one line. The example servers read `HOST`; `live-rpc`'s `NotAuthor` no longer names the message's author; `mcp-tools` links [ActionMcp.md](docs/ActionMcp.md) for tools that need a token.

## 0.12.0

Built and tested against `effect` and `@effect/platform-node` `4.0.2`, on TypeScript 7.

### Breaking changes

**`ActionMcp.layerHttp` no longer takes Effect's `allowSessionTermination`.** It is always on: a client may end the session it opened.

- Migrate: remove the option.

**An MCP endpoint over HTTP also speaks MCP 2025-11-25 and 2025-06-18, as stdio does.** A client that opens with `initialize`, such as Codex, now connects, where it was refused with JSON-RPC error `-32020`. This reverses "HTTP serves 2026-07-28 only", decided because Effect's HTTP runtime expires no session: a hosted endpoint was out of such a host's reach, and a session holds no identity. Each request still authenticates as its own caller; a session lasts until its client ends it with a `DELETE` or the process stops; and on an endpoint serving a protected tool only a signed-in caller opens one, so a client of a 2025 revision signs in for every request there, a public tool's call included. On such an endpoint a signed-out 2026-07-28 request whose `Mcp-Method` header names another method than its body is answered 401, where it was 400 ([ActionMcp.md](docs/ActionMcp.md#serve-tools-over-http)).

- Migrate: nothing. Limit request bodies, which bounds what a session holds ([ActionHttp.md](docs/ActionHttp.md#serve-the-routes)).

**A builder that yields the caller no longer type-checks where a server serves it, even with the identity provided at startup.** Among the startup requirements of `ActionHttp.layer`, `ActionRpc.layer` and `ActionMcp.layerHttp`, the identity a builder or an Effect building the authorizer yields is replaced by a type whose one property is named by the sentence `"A builder yields the caller, which a server has per request: yield it in a handler or an authorizer"`, which is what the compiler now prints last wherever the routes are launched or run, in place of `Type 'CurrentUser' is not assignable to type 'never'`. The property's type names the caller and the actions whose builder yields it, `{ caller: CurrentUser; builderOf: "createNote" | ... }`: the error is reported where the routes are served and run, not where the builder is. `runStdio`, `ActionToolkit`, `ActionCli` and `Action.client`, whose host names one caller, are unchanged.

- Migrate: move the `yield*` of the identity into the handler or the authorizer.

**`Testing.mcpClient` fails an input that does not encode with `InvalidInput`, as every other client does, instead of `SchemaError`.** Nothing is sent, as before.

- Migrate: match `InvalidInput` where a test caught that `SchemaError`.

**`ActionMcp.layerHttp` and `Authentication.protect` refuse a descriptor that is not their provider's, as `ActionHttp.layer` and `ActionRpc.layer` do.** Given a descriptor built apart from the one `Authentication.layer` took, under the same name, they die when their layer builds, with `Authentication "<name>": the binding's descriptor is not its provider's`. They followed the provider's scheme silently, so an endpoint declaring one cookie accepted another ([Authentication-failures.md](docs/Authentication-failures.md)).

- Migrate: build the endpoint, the protected route and the provider from one descriptor value.

### Additions

- `ActionCli.make` and `remote` take `subcommands`, commands of your own beside the derived ones, as Effect's `Command.withSubcommands` takes them: `ActionCli.remote(Http, { name: "notes", subcommands: [exportNotes] })`. Piping `Command.withSubcommands` onto the result replaces the derived commands, so every action had to be listed again as a `remoteCommand` beside one command written by hand. A name a derived command has throws `Duplicate command`; written in the call, or in options held with `satisfies`, the list adds its commands' failures and services to the aggregate's type, and in annotated options it adds none ([ActionCli.md](docs/ActionCli.md#add-a-command-of-your-own)).
- `ActionCli.toUserError` makes a command of your own fail as a derived command does. Given the binding, HTTP or RPC, or the actions the command calls and piped onto its whole Effect, a declared error, the binding's and its authentication's included, is printed as its JSON and a transport failure named with its causes, where a hand-written `CliError.UserError` printed prose and a call left unmapped crashed with a stack trace. An Effect CLI error passes through as it is ([ActionCli.md](docs/ActionCli.md#add-a-command-of-your-own)).
- A derived command's `--help` says what a flag's name and kind do not, after the field's own description: `Repeat for each value.` on a repeated flag, `--no-<flag> sends false.` on an optional boolean's switch, `Left out, it sends false.` on a required one, and `A JSON array.` or `A JSON object.` on a value that is one, an array of objects with its fields, `A JSON array of {id, approved?}.`
- A flag's help shows the field's description wherever it is annotated. One annotated before a check, or on the field's key with `annotateKey`, where an MCP tool's listing reads it, was missing from `--help`. A repeated flag with no description of its own shows its element's.
- The compiler says what is missing where a protected action is implemented without `authorize`: the message ends `is not assignable to type '"A protected action takes { authorize }: your rule, or Action.allowAll"'`, where it ended `'typeof CurrentUser' is not assignable to type 'unique symbol'`. The constraint named `ProtectedActionsTakeAuthorize`, which the error showed for one action and not for a list, is gone.
- An error at `Action.implement` no longer starts `No overload matches this call. The last overload gave the following error.`: its two signatures take three arguments and two, so a call is checked against one, and the cause is two lines nearer the top. This replaces the third overload, which repeated the first because TypeScript reports against the last. A public target still takes `{}`, `undefined` or forwarded options as its third argument. `typeof Action.implement` reads as the two-argument signature, so `Parameters<typeof Action.implement>[2]` no longer compiles.
- The compiler names an undeclared error where a handler fails with one: the message ends `Property '"~declared in the action's error, or built in"' is missing in type 'NoteTooLong'`, where it ended `Property '"~builtIn"' is missing`.
- `ActionCli.command` and `remoteCommand` take `stdin`, a required field of the input read from standard input instead of a flag, such as a secret a flag would leave in the process list and the shell's history: `ActionCli.remoteCommand(Http, PutSecret, { stdin: "value" })` reads `op read op://vault/token | cli put-secret --name gh`. Its text is all of stdin without the line endings that end it: a string's value as it is, any other field's JSON it accepts, such as `["a","b"]` for an array, or else the text, which the action's schema decodes; a terminal is refused as `InvalidInput`. The field has no flag, and help says it is read from stdin. `make`'s and `remote`'s `commands` take it too ([ActionCli.md](docs/ActionCli.md)).
- `ActionRpc`, a new module, serves actions as Effect RPC on Effect's own `RpcServer`. A browser-safe binding, `ActionRpc.make(actions, { authentication, error })`, holds a native `RpcGroup`, `Rpc.group`, one rpc per action; `ActionRpc.layer(Rpc, implementations, { middleware })` serves it over the protocol speaking JSON the host provides; and `ActionRpc.client(Rpc)` has the methods of `ActionHttp.client` and `Action.client`. A protected rpc authenticates each message with the descriptor's provider, so one WebSocket carries several callers, then runs the layer's native `RpcMiddleware`, decodes its input, a typed `InvalidInput` when it does not, and runs the authorizer. Refusals are the typed `Unauthenticated` and `Forbidden`, with no challenge or step-up. A defect, a middleware that throws included, is logged and answered as that request's `Internal server error` alone, reported once with its cause to the call's `ErrorReporter`s; a declared failure is not reported. Request services come from the layer's `middleware` or router middleware, never startup. Public and protected actions are served over any protocol, a socket server and stdio included; `layer` refuses to build under a protocol that does not speak JSON, such as schema-binary's. This changes the package's stated scope, which said HTTP "is not Effect RPC" ([ActionRpc.md](docs/ActionRpc.md)).

  ```ts
  export const Rpc = ActionRpc.make([Status, GetUser], {
    authentication: Login,
  });

  const rpc = ActionRpc.layer(Rpc, [status, userActions]).pipe(
    Layer.provide(RpcServer.layerProtocolWebsocket({ path: "/rpc" })),
    Layer.provide(RpcSerialization.layerJson),
    Layer.provide(authenticate)
  );
  ```

### Other changes

- `Testing.layer` logs, as an error, the cause of a defect, of a result that does not encode, or of a failure a route of your own leaves unhandled, and nothing for any other request. An empty 500 in a test showed its cause nowhere: a server's request logger writes it, and a test runs none ([Testing-failures.md](docs/Testing-failures.md)).
- A command derived over HTTP (`ActionCli.remote`, `remoteCommand`) prints an error the binding's authentication declares as its JSON, as it prints every other declared error. It printed the error's name alone.
- A command reading a field from stdin is listed by its action's description alone in its parent's `--help`; the "Reads <field> from stdin" line stays in the command's own help ([ActionCli.md](docs/ActionCli.md)).
- `Authentication.layer` requires the `HttpRouter` only when it publishes a `protectedResource`, so the provider serves an RPC server over a socket or stdio too ([Authentication.md](docs/Authentication.md)).
- A timer of the stderr console that `runStdio` and a CLI command give their program, started again while it runs, keeps its first start, as Node's does; it restarted ([ActionMcp.md](docs/ActionMcp.md)).
- [ActionHttp.md](docs/ActionHttp.md#serve-the-routes) says that an `ErrorReporter` is given a declared failure over HTTP, which Effect's `HttpApi` reports, and not over MCP or RPC, and how to mark an error class as unreported.
- The package ships `examples/`: six complete applications, each with its own tests, laid out by domain, from `quickstart` to `kitchen-sink`, which indexes every export and option to a file. They replace the single-file examples, which were fragments of one demo application ([examples/README.md](examples/README.md)).
- The docs are organized by task and link to example files instead of embedding them: a page per module with its API table, its failure modes beside it on `<Module>-failures.md`, and no page over 16 KB, which a coding agent's tool reads whole. `docs/guarantees.md` is the wire behavior of every surface in one table, and the library's scope; its lifetime and authorization rules moved to [Action.md](docs/Action.md) and [Authentication.md](docs/Authentication.md). Section anchors changed ([docs/README.md](docs/README.md)). [setup.md](docs/setup.md#install) has a `tsconfig.json` to copy.
- Each module's main export names its page and an example in its JSDoc, for a reader who opens a declaration before the README.
- The agent skill also installs as a Claude Code plugin and a Codex plugin, from this repository's marketplace, `effect-actions@effect-actions-marketplace`; it follows the main branch, as `npx skills add` does ([README.md](README.md#for-agents)). Its links to examples are paths in a project that installs the package, which an agent reads without a network.
- `package.json` names `docs` and `examples` under `directories`.

## 0.11.0

Built and tested against `effect` and `@effect/platform-node` `4.0.2`. The `effect` peer is now `~4.0.2`.

### Breaking changes

**The `effect` peer requires Effect 4.0.2 or a later 4.0.x patch.** The peer now always starts at the release the package is tested against.

- Migrate: install `effect` and every `@effect/*` package at `~4.0.2`.

**`ActionMcp.runStdio` answers the calls in flight when the host closes stdin, instead of interrupting them.** This reverses 0.10.0's rule that closing stdin interrupts every call in flight: Effect 4.0.1's native stdio server (Effect #8714) drains them, and the surfaces build on Effect's servers rather than adding protocol machinery of their own. `runStdio` succeeds once every answer is written, so a script piping requests may close stdin as soon as it has written them.

- Migrate: a call that never completes now keeps the subprocess running until a signal interrupts it. MCP hosts send `SIGTERM` when a server does not exit in time; bound long handlers with a timeout if the process must end on stdin alone.

**A result that does not encode over HTTP is Effect's own schema failure, not a defect.** It is still an empty 500, and `ErrorReporter`s now receive the `HttpApiSchemaError`, with the schema's message as its cause, once.

### Additions

- `Action.Image`, a media field, `{ data: Uint8Array, mimeType: string }`, lets an action return an image a model reads: a top-level field of a struct success, optional or an array, or the whole success or an array of it. An MCP tool lifts each into an `image` block after its one text block, in field order, tagged with its field in `_meta` (`"effect-actions/field"`), and sends the rest as any success, its `structuredContent`, `outputSchema` and JSON text; a success whose every field is media sends its blocks alone. A tool without media answers as before. An image an MCP tool cannot lift, nested, in a union or a record, in an optional array field, in a class or an encoded struct, given an encoding of its own, in the input or in an error, is refused when `layerHttp` or `runStdio` is called, naming the actions: `MCP media must be the success or an array of it, or a top-level field of a struct success, one, optional or a required array: <name>, ...`. Every other surface sends it as JSON, the bytes in base64, which OpenAPI lists as `format: byte`; a Toolkit gives a model that text, so leave such an action out of its `actions`. `Testing.mcpClient` reassembles the success from the structured content and the blocks. A tool returning an image was a native feature, with no contract, authorizer, other surface or `Testing.mcpClient` method; it is now an action ([ActionMcp.md](docs/ActionMcp.md#media)).

  ```ts
  const GetScreenImage = Action.make("get_screen_image", {
    description: "Fetch the rendered image for a listed screen.",
    input: { screen_id: Schema.Int },
    success: { screen: Screen, image: Action.Image },
    readOnly: true,
    caller: Action.Anyone,
  });
  ```

### Other changes

- Effect 4.0.2's HTTP tracing follows OpenTelemetry conventions: the server span is named for the method (`POST`, was `http.server POST`), a 4xx response no longer fails it, and headers are recorded only through `HttpMiddleware.TracerHeaderFilter`. Update dashboards and alerts that match the old names or statuses.

## 0.10.0

One contract, one implementation, one rule for who may call. `ActionGroup` is gone: a contract states who may call it, `caller: Action.Anyone` or the identity a caller must have, and every surface enforces it; `Action.implement` binds handlers to actions, behind the `authorize` an implementation of protected actions states, on every surface. Authentication is a named, browser-safe descriptor the binding names and a server-only verifier, enforced and documented as native endpoint security, before any body is read. HTTP binds a flat list of actions, and one layer serves the public and the protected ones; one MCP endpoint serves signed-out and signed-in callers. Every client calls an action with its input, and `Action.client` calls implementations in process, which is how their behavior is tested. Every endpoint and tool declares the built-in `InvalidInput` (400), `Unauthenticated` (401) and `Forbidden` (403). A builder runs once per layer graph, each call has a scope of its own, and a request's own values win over startup ones. CLI flags come from each action's input, and a command runs on Effect's own `NodeRuntime.runMain`, printing a failure on stderr as the JSON HTTP sends. The client modules merge into `ActionHttp` and `ActionCli`, clients and `Testing` are Effect-only, and `ActionCatalog` and `TestingClient` are removed. `access` becomes `readOnly`, `mcp` takes MCP's own hint names, and stdio also serves 2025-11-25 and 2025-06-18, so Claude Code and Codex connect. The docs say where builders and your own services are built.

Built and tested against `effect` and `@effect/platform-node` `4.0.0`. The `effect` peer narrows to `~4.0.0`, Effect's 4.0.x patches: the modules every surface builds on are unstable in Effect, so a minor release may change them, and a later minor is admitted once the package is tested against it: install `effect` and every `@effect/*` package at 4.0.x. TypeScript 7 or newer is supported; earlier versions are not. 0.9.0 kept 0.8.0's API and behavior, so these notes compare with 0.8.0.

### Breaking changes

```ts
// 0.8.0
const Users = ActionGroup.make({ name: "users" }, GetUser, RenameUser);
const users = Users.implement(build);
const Http = ActionHttp.make({ apiPath: "/api", errors }, Users);
Http.layer([users], { before: authorize });
const ReadPage = Action.make("readPage", { ..., mcp: { name: "read_page", text: "markdown" } });
const pages = ActionGroup.make({ name: "pages" }, ReadPage).implement({ readPage: read });
ActionMcp.layerHttp([users, pages], { name, version, path: "/mcp", errors, before: authorize });

// 0.10.0
const GetUser = Action.make("getUser", { ..., readOnly: true, caller: CurrentActor });
const users = Action.implement([GetUser, RenameUser], build, { authorize });
const Login = Authentication.make("app.Login", CurrentActor);
const Http = ActionHttp.make([GetUser, RenameUser], { authentication: Login });
const authenticate = Authentication.layer(Login, verify, { protectedResource });
ActionHttp.layer(Http, users).pipe(Layer.provide(authenticate));
const ReadPage = Action.make("readPage", { ..., caller: CurrentActor });
const pages = Action.implement(ReadPage, read, { authorize });
ActionMcp.layerHttp([users, pages], { name, version, authentication: Login }).pipe(
  Layer.provide(authenticate),
);
```

Each area below lists what is renamed or removed, then what changes without a rename.

#### Contracts

| 0.8.0 | 0.10.0 |
| --- | --- |
| `access: "read"`, `access: "write"`, `action.access`, `Action.Access` | `readOnly: true`, `readOnly: false`, `action.readOnly`, a boolean kept as its literal; the span and log attribute `action.access` becomes `action.read_only`, a boolean |
| `mcp.destructive`, `mcp.idempotent`, `mcp.openWorld` | `mcp.destructiveHint`, `mcp.idempotentHint`, `mcp.openWorldHint`: MCP's own names, each left out MCP's default, but a read-only action's `destructiveHint`, which is `false` |
| `action.mcp`, `Action.McpOptions` | `action.mcp`, the options as given, without defaults, `Action.Mcp` |
| `mcp.name` | The action's name, which is the tool's: `get_user` becomes the tool `getUser`, so update hosts' allowed tools and prompts. To keep a tool's name, give it to the action, which also names its route, client method and command |
| `mcp.readOnly` | The contract's `readOnly`: a tool is read-only exactly when its action is |
| `mcp: { text: "markdown" }` | Removed: the tool sends the whole success as structured content, plus its JSON as text |
| `mcp: false` | Leave the action out of the `actions` option of `ActionMcp.layerHttp`, `runStdio` and `ActionToolkit.make`: list the actions that are tools beside the contracts, `actions: Tools`, and an action added later is no tool until it is listed ([Action.md](docs/Action.md#contracts)) |
| `errors: [UserNotFound]`, `action.errors` | `error: UserNotFound` or `error: [UserNotFound, Conflict]`, as `HttpApiEndpoint` takes it; `action.error`, always a list |
| `Action.Codec` | `Action.Any["input"]` |
| `Action.Action`'s `Mcp` type parameter, `Action.Options`' type parameters | `Action.Action<Name, Input, Success, Errors, ReadOnly, Caller>`; `Action.Options` has none |

- Every contract states who may call it, `caller`: `Action.Anyone`, or the identity service a caller must have, such as `caller: CurrentActor`. Without it `make` does not compile, and from plain JavaScript throws `Missing caller: declare Action.Anyone or an identity service key`. 0.8.0 left this to whichever layers the host wrapped in authentication. Every surface now enforces it, whatever the handler reads: remotely through the binding's or endpoint's authentication descriptor, locally by owing the identity per call. Give `caller: Action.Anyone` to an action 0.8.0 served without authentication or a hook, and the identity its hook or handler read to every other. The module declaring the identity, a `Context.Service`, stays free of server code: contracts import it.
- `Action.make` throws `Invalid action name: <name>` for a name over 128 characters, which 0.8.0 refused only as a tool name: shorten it. Its types refuse an unknown `mcp` key, such as a misspelling or `readOnlyHint`, and options typed by a helper's type parameter: type that parameter `Action.Mcp`. A `readOnly` that is not a boolean throws `Invalid readOnly: <value>`.

#### Implementations and authorization

| 0.8.0 | 0.10.0 |
| --- | --- |
| `ActionGroup.make(...)`, `Group.implement(build)` | `Action.implement(actions, build, { authorize })`, `{ authorize }` only for protected actions |
| `ActionGroup.Implementation`; `Group`, `Any` and `Options` | `Action.Implementation`, inferred: a helper takes implementations as a type parameter ([Action.md](docs/Action.md#rules)), and a package's own interface writes one out; a group is a list of actions |
| `ActionGroup.contracts(...groups)`, `Contracts` | `Action.byName(actions)`, the list keyed by name, each its exact contract; the list itself is the actions, or a binding's `Http.actions` |
| `app.group` | `app.actions`, its exact contracts |
| `app.build` | `Action.client(app)`, then `client.<action>(input)`: its handlers behind its authorization, in process, the methods `ActionHttp.client` has; a surface's own behavior under `Testing.layer` |
| A group's `errors` | One array spread into each action's `error`; `ActionHttp.make(actions, { error })` for router middleware's; authentication's refusals are built in |
| A group's `schemaError`, `SchemaErrorPolicy`, `SchemaErrorAnswer` | Nothing: input that does not decode is the built-in `Action.InvalidInput`, and a success that does not encode is a defect, an empty 500 |
| `before` of `Http.layer`, `ActionMcp`, `ActionToolkit.make`, `ActionCli.command` and `group` | `Action.implement(actions, handlers, { authorize })`, for an implementation of protected actions |
| A hook failing with the surface's `errors`; `errors` of `ActionMcp` and `ActionToolkit` | An authorizer failing with an `Action.Refusal` only; a limit is the handler's, failing with an error its action declares |
| `before`'s `action`, an `Action.Any` | `authorize`'s `action`, typed as the implementation's own actions, in a built authorizer too |
| Span `<group>.<action>`, attribute and log annotation `action.group` | Span `<action>` |

- An implementation of protected actions states who of the authenticated callers may call: `{ authorize }` is required, and `Action.allowAll` lets every authenticated caller call. An implementation of public actions alone takes none. In 0.8.0 `before` was an option of `Http.layer`, `ActionMcp.layerHttp` and `layerStdio`, `ActionToolkit.make`, `ActionCli.command` and `ActionCli.group`, and leaving it out meant no authorization. Pass it to `implement` instead; where 0.8.0 passed none, make the contract public, or pass `{ authorize: Action.allowAll }`. Where it guarded one surface and not another, decide per action: the contract is public, or the caller of the unguarded surface is a trusted identity the host supplies there, which the same `authorize` admits ([ActionCli.md](docs/ActionCli.md#trusted-callers)). Without `authorize`, `implement` of a protected action does not compile, naming `ProtectedActionsTakeAuthorize`, and from plain JavaScript it throws `Protected actions require authorize, or Action.allowAll`. `undefined` is not an authorizer: `before: enabled ? authorize : undefined` becomes `{ authorize: enabled ? authorize : Action.allowAll }`.
- `authorize` runs only for protected actions, after authentication and input decoding, and fails only with a refusal. A limit is the handler's: the action declares its error in `error`, so every surface declares it and every client decodes it, the builder yields the limiter, a startup service every surface of the layer graph shares, and the handler fails with the error before its work ([Action.md](docs/Action.md#implementations)). 0.8.0's hook failed with its surface's `errors`, which that surface alone declared, and a CLI's with any error: move a limit into the handlers of the actions it applies to, declaring its error on each, or keep a limit applied before decoding in HTTP middleware, router middleware or the layer's own, with `ActionHttp.make`'s `error`.
- One action takes its handler, and a builder for it returns the handler, not a record: a one-action group's `.implement({ greet: handler })` becomes `Action.implement(Greet, handler)`, with `{ authorize }` for a protected action. A list takes a record keyed by action name, as a group did.
- A record has exactly one handler per action: an extra key is a compile error, which 0.8.0 ignored. `implement` throws `Missing handlers: <names>` or `Unknown handlers: <keys>`; a builder's record is checked when its layer builds.
- Within one layer graph a builder runs once, however many surfaces serve its implementation. This reverses 0.8.0's "An implementation served by two adapters is built twice", once per adapter layer: a builder is a memoized layer, so what it acquires, such as a connection pool, serves every surface of the graph, as a layer's services do. `HttpRouter.serve` and `Testing.layer` build their routes in a graph of their own, which reuses what the graph around them has built, so one rule places builders and your own services alike: with one server, put everything the process runs, a job or an agent beside the routes included, in the layer it serves; otherwise provide `Action.layer(implementations)` and the services they share above the server and its siblings. `HttpRouter.provideRequest` also builds the layer it provides in a graph of its own, so a model loop in a route takes its toolkit from its implementation's builder ([ActionToolkit.md](docs/ActionToolkit.md#rules)). To give an HTTP or MCP surface a build and startup services of its own, as 0.8.0's adapter layers had, wrap it in `Layer.fresh`, and provide what the surfaces share, authentication included, outside it. `ActionCli` still builds per invocation ([dependency lifetimes](docs/guarantees.md#dependency-lifetimes)).
- A builder's startup services are one union, `A | B` as written, so providing them in two `Layer.provide` calls, one per service, discharges both. 0.8.0 typed them `NoInfer<A | B>`, which stayed owed after both calls and showed in every hover.
- Each call has a scope of its own, on every surface: what an authorizer or a handler acquires is released when the call ends, the handler's first, and a fiber it forks with `Effect.forkScoped` is interrupted. In 0.8.0 a Toolkit call made with `tools.handle`, or approved through `LanguageModel`, held it until its caller's scope closed, so with a pooled connection per call, a third call on a pool of two waited forever. Over HTTP, a handler's finalizers now run before the route middleware around it resumes, and before the success is encoded, rather than when the request's scope closes. A resource that must outlive a call belongs to the builder, or to a service the host provides around its calls. `Scope` is never a request-time requirement: `runStdio`, a Toolkit tool, `tools.handle` and `LanguageModel.generateText` need no `Effect.scoped` for a handler that acquires; drop one added only for the types.
- `make` refuses an `error` entry encoding with a built-in `_tag`, behind `Schema.suspend` or among a union of `_tag` literals or an enum's values too. So does `ActionHttp.make` for such an entry in a binding's `error`, the built-in itself included: it throws `ActionHttp binding: error _tag "Unauthenticated" is built in, and declared on every surface` though `make`'s types accept it. Drop the `Unauthenticated` and `Forbidden` 0.8.0 declared in `ActionHttp.make`'s `error` for the authentication's 401 and the authorizer's 403: every endpoint declares the built-in ones. Replace an `Unauthenticated` or `Forbidden` of your own with the built-in one, in authorizers and handlers too, and Effect's `HttpApiError.Forbidden` as well: one with the built-in's `_tag` and fields no longer compiles there, since only the built-in classes are built-in errors, and their codecs encode no other. 0.8.0's example's `permission` goes in the message. Use ``new Action.Forbidden({ message: `Requires ${permission}.` })``, adding `scopes` only for OAuth scopes.
- `Action.make` refuses an error in `error` that encodes with a built-in error's `_tag`, and `ActionHttp.make` one in the binding's: checked where the contract or binding is made, so a client of a contract no server of this package serves cannot decode a look-alike as a built-in error either. Errors of your own may share a `_tag`, told apart by their other fields as the members of any union are. A top-level `Schema.suspend` in `error` is resolved then: one whose thunk reads a `const` declared later throws a `ReferenceError` at `make`.
- A helper passing implementations it is given beside its own takes them as one type parameter, `<const Apps extends ReadonlyArray<Action.AnyImplementation>>(apps: Apps)`, and spreads it, `[...apps, double]`, or takes one, `<App extends Action.AnyImplementation>(app: App)`, and lists it, `[app, double]`, as 0.8.0's `Http.layer([app, double])` took it. A value typed `Action.AnyImplementation` owes `unknown`, on every surface's layer.
- An implementation is served and called only by the installed copy of the package whose `Action.implement` made it. Another copy's surfaces, `Action.client` and `Action.layer` throw `Not an implementation made by this Action.implement: is effect-actions installed twice?`, a local CLI command when it runs, where 0.8.0 served it. Install one copy. Contracts and bindings still cross copies.

#### HTTP

| 0.8.0 | 0.10.0 |
| --- | --- |
| `ActionHttp.make({ apiPath, errors }, ...groups)` | `ActionHttp.make(actions, { prefix?, error?, authentication? })`: `prefix: "/api/users"` keeps `/api/users/getUser`; `authentication` is required for a protected action |
| The `ActionHttp.Http` type, `Http.groups` | `ActionHttp.Binding`, `Http.actions` |
| `ActionHttp.Api`, `ActionHttp.LayerOptions` | `typeof Http.api`; `ActionHttp.LayerOptions` is now `layer`'s `middleware` |
| `Http.layer(implementations, { before })` | `ActionHttp.layer(Http, implementations, { middleware? })`, with the binding's authentication provider: `.pipe(Layer.provide(authenticate))` |
| A group left out of `ActionHttp.make`, implemented apart, to keep its actions off HTTP | The actions left out of `ActionHttp.make`, implemented with the others |
| `Http.openApi()` | `HttpRouter.add("GET", path, HttpServerResponse.jsonUnsafe(OpenApi.fromApi(Http.api)))`, the route 0.6.0's `openApi` replaced: `Http.api` is native |
| `ActionCatalog` | `OpenApi.fromApi(ActionHttp.make(actions).api)` of the actions to describe, offline. A binding no layer serves may hold actions HTTP leaves out, such as a tool for agents, which `Http.api` omits. Or use an MCP endpoint's `tools/list`. Hints are each action's `mcp` |
| `HttpApiClient.make(Http.api)`'s `client.users.getUser({ payload })` | `ActionHttp.client(Http)`'s `client.getUser(input)`; natively `client.getUser({ payload })` |
| `ActionHttpClient.promise(Http, options)` | `ActionHttp.fetchClient(Http, options)`, built once, each call `Effect.runPromise`d ([ActionHttp.md](docs/ActionHttp.md#promise-callers)), the wrapper 0.6.0's `promise` replaced: clients are Effect-only |
| `ActionHttpClient.Client`, `Method`, `Options` | `ActionHttp.Client`, `ActionHttp.ClientOptions`; `fetch` is `fetchClient`'s option, or `FetchHttpClient.Fetch` around `client` |

- Routes are `POST <prefix>/<action>`, `/api` by default, with operation ID `<action>`, so action names are unique per binding; 0.8.0's were `POST <apiPath>/<group>/<action>`, with operation ID `<group>.<action>`. The OpenAPI tag is the mount path, such as `api/users`, or `/` at the root, rather than the group's name.
- `ActionHttp.layer` serves the binding's actions among the implementations it is given. An implementation's other actions, such as a tool for agents, get no route, and their names are not checked. This reverses 0.7.0's way to keep an action off HTTP, a group of its own that the binding left out, since `Http.layer` refused an implementation of any other group (`Implementation of group "x" is not served by this adapter`): such an action took an implementation of its own, its builder and hook repeated. An implementation holding none of the actions served is left out and not built, so one list serves each area's binding; implementations holding none of the binding's actions at all are refused, as the wrong ones, when `layer` is called: `No action of these implementations is in this HTTP binding: x`. Two implementations of one served action throw `Duplicate served action: <name>`, where 0.8.0 threw `Duplicate implementation group: <group>`; actions the binding leaves out may repeat. A layer owes per request its implementations' authorizers and the handlers of the actions it serves.
- One layer serves a binding's public and protected actions, from one implementation or several: a protected route is authenticated by the binding's descriptor, through the provider the layer requires, before anything reads its body, so it answers 401 before a 415 or a 400; a public route ignores credentials. 0.8.0 authenticated whatever layer the host wrapped, public and protected actions in separate layers: merge them into one ([ActionHttp.md](docs/ActionHttp.md#rules)). A test or a raw request asserting a 415 or a 400 on a protected route sends a token.
- The OpenAPI document states each protected operation's security requirement, from the descriptor's native security middleware, the one that enforces it, and a public one's `security: []`; 0.8.0 stated none. Its scheme is keyed by the descriptor's name as it is, `example.Login`, so distinct descriptors never share a key in one combined document. A name is an OpenAPI component key, letters, digits, `_`, `.` and `-`: `make` throws `Invalid authentication name` for any other, such as `example/Login`.
- Every endpoint declares its action's errors, its binding's, and the three built-in ones, and every tool its action's and the three. Any handler may fail with the built-in ones unlisted. Input that does not decode, malformed JSON included, is a 400 `InvalidInput` carrying the schema's message and its `issues`, each a `path` into the input and a `message`, which a handler refusing input that decodes may name too. `issues` is always sent, `[]` when an `InvalidInput` names none, and decoders and the OpenAPI document require it. An application's own error for bad input, kept for its structured issues, is deleted. A result that does not encode is an empty 500. 0.8.0 answered both with an empty 400, or with its group's `schemaError` answers. Nothing replaces `schemaError`: input needs no error of your own, since every surface declares `InvalidInput`, and a success that does not encode means the handler broke its contract after it ran, so any write it made has already happened, which a declared error would misreport. Defects, crashes and proxies send a 5xx without a declared body anyway. Delete the policy, and its `internal` error unless a handler fails with it.
- A declared error without an `httpApiStatus` is sent as 422, not 500; a union without one sends each member at its own. Annotate `{ httpApiStatus: 500 }` to keep the old status.
- `ActionHttp` answers a request without a content type with 415, as an MCP endpoint does; 0.8.0 read it as JSON. A page on any origin can send such a body, with the caller's cookies, without a CORS preflight. The library's clients send `Content-Type: application/json`; a raw caller adds it. A route's payload is JSON whatever encoding its input is annotated with, such as `HttpApiSchema.asFormUrlEncoded()`, which `HttpApi` would accept as a form body, sent without a preflight too, and no other surface reads; the binding's client sends JSON.
- On `ActionHttp` and `ActionMcp`, a value a request gets from authentication, `HttpRouter.provideRequest` or other router middleware wins over one the routes were built with under the same tag, as on native routes and in a Toolkit call; a startup value only fills in one the request lacks. 0.8.0 let the startup value win: an identity provided at a server's root replaced the authenticated caller, and routes built inside a span parented their action spans to it. A protected action's identity is no longer such a value: only its authentication provider gives it, and nothing provided at startup or per request satisfies a layer serving it. A value provided around `HttpRouter.serve` or the program is the request's too, so it also wins over one provided to a single surface's layer, which 0.8.0 let override it there; scope such a value with `HttpRouter.provideRequest`. Still never provide an identity at startup: a public handler or a route of the host's own reading it would serve every caller as it.
- A typed client drops an undeclared input field when it encodes, nested ones too, instead of failing with `SchemaError` before sending: `ActionHttp.client`, the native `HttpApiClient` on `Http.api`, and `Testing.mcpClient`. This reverses 0.8.0's "Typed HTTP clients fail with `SchemaError` on an undeclared field": TypeScript lets a wider value through, so a call the compiler accepted failed. The server still refuses the field from a raw caller: HTTP with a 400 `InvalidInput` naming its path, MCP as invalid arguments. No call needs changing; to assert the refusal, send a raw request.
- A typed HTTP client fails input that does not encode with `InvalidInput` and its `issues`, as every surface answers it, and sends nothing, in place of the native `SchemaError`, which a caller could not tell from a success that does not decode. `SchemaError` now means only the latter. Match bad input as `InvalidInput`, whichever client sent it.
- A client's argument may be omitted exactly when `{}` is a valid encoded input, and then sends the input `{}` decodes to, so an input class whose fields are all optional, or have decoding defaults, may be left out; an input that decodes from fields `{}` lacks needs its argument. A given argument is sent as given; 0.8.0's Promise client sent `{}` for `undefined` or `null`.

#### Authentication

| 0.8.0 | 0.10.0 |
| --- | --- |
| `Authentication.middleware(tag, authenticate).layer` | The descriptor `Authentication.make("app.Login", tag)`, named by the binding and every MCP endpoint serving protected actions, and its provider `Authentication.layer(Login, verify, { protectedResource })`, provided to their layers, where `verify` takes the credential Effect's native scheme decodes and may fail with a refusal or an error the descriptor declares in `error`; a session cookie, an API key or Basic is the descriptor's one scheme, `{ security: HttpApiSecurity.apiKey({ in: "cookie", key: "session" }) }` |
| `Authentication.ProtectedResourceOptions`, `BearerChallengeOptions` | `Authentication.ProtectedResource`, `layer`'s `protectedResource` |
| `Authentication.protectedResource`: its `layer`, `metadataUrl` and `challenge()` | `layer`'s `protectedResource`, which publishes discovery and names its URL in every challenge; outside the router, `Authentication.refusalResponse` |
| A 401 challenge naming a scope | `scopesRequired` in the protected resource |
| An insufficient-scope error of your own and a hand-built challenge | `new Action.Forbidden({ message, scopes: [scope] })` |
| Middleware provided around a layer to authenticate it | The contracts' `caller` decides, and the layer requires the provider: a protected action is authenticated on every layer serving it, a public one on none |
| Middleware reading the identity, after authentication | `ActionHttp.layer(Http, apps, { middleware: [LogCaller] })`, native `HttpApiMiddleware`; over HTTP only |

- A descriptor covers action endpoints alone: an `HttpRouter.add` route that sat under 0.8.0's middleware takes `Authentication.protect(Login)`, router middleware authenticating it with the same provider, `route.pipe(Layer.provide(Authentication.protect(Login).layer))` ([Authentication.md](docs/Authentication.md#a-route-of-your-own)).
- `make` is a browser-safe declaration: its name literal identifies the one provider that satisfies it, so a provider of another descriptor of the same identity does not. It names one native `HttpApiSecurity` scheme, Bearer unless `security` gives another, such as a session cookie, `HttpApiSecurity.apiKey({ in: "cookie", key: "session" })`, or `HttpApiSecurity.basic`; a record of schemes, or anything else, throws `Authentication takes one native HttpApiSecurity scheme`, and the types refuse it, as they do a misspelled option; its options type is `Authentication.Options`, and options that may leave `security` out type the credential as that scheme's or Bearer's. OAuth is Bearer's: only a Bearer descriptor's provider takes a `protectedResource` (another scheme's throws `A protected resource is published only for a Bearer scheme`), and only under one does a protected action's refusal step up; over HTTP it answers the refusal as it leaves a layer's `middleware`, which may recover from it or turn it into an error the binding declares, and a public route's or public tool's never steps up, signed in or not. Another scheme's 401 carries the challenge it has, an `Http` scheme naming itself, Basic `Basic realm="<descriptor name>"`, an API key none; its other refusals are their JSON and status over HTTP, and an `isError` tool result over MCP.
- A verifier receives the credential Effect's native scheme decodes: a `Redacted` token or key, or Basic's credentials, presented when its user-id or its password is non-empty, so a token sent as the password reaches it. An empty one, as the native decoder gives for one absent or malformed, never reaches it; its 401 says `A bearer token is required.`, or `A credential is required.` for another scheme. Its type is `Authentication.Verify`.
- A verifier fails with a refusal, or with an error its descriptor declares, `Authentication.make("app.Login", CurrentPrincipal, { error: ProviderUnavailable })`, one schema or a list, such as an issuer it cannot reach. Every protected endpoint of a binding naming the descriptor declares it, at its `httpApiStatus` or 422, so `ActionHttp.client` and a remote CLI command decode it as a typed failure, and a route, an MCP endpoint, `protect` and `refusalResponse` send it alike, `no-store`. A verifier no longer fails with an `HttpServerResponse`, which every consumer used for exactly this: the clankerauth SDK encoded its own 503 by hand, and every binding then declared `error: ProviderUnavailable` so clients decoded it, which nothing checked; and Authentication.md's "map a verifier's failure to a refusal" sent an outage as a 401, signing the caller out. Migrate:

  ```ts
  // before
  const Login = Authentication.make("app.Login", CurrentPrincipal);
  const Http = ActionHttp.make(actions, {
    authentication: Login,
    error: ProviderUnavailable,
  });
  const verify = (token) =>
    Effect.mapError(check(token), (e) =>
      e instanceof ProviderUnavailable
        ? HttpServerResponse.jsonUnsafe(encode(e), { status: 503 })
        : e
    );

  // after
  const Login = Authentication.make("app.Login", CurrentPrincipal, {
    error: ProviderUnavailable,
  });
  const Http = ActionHttp.make(actions, { authentication: Login });
  const verify = check;
  ```

- On a protected route, or any route of an MCP endpoint naming a Bearer descriptor, `Unauthenticated`, or a `Forbidden` naming `scopes`, from authentication, an authorizer or a handler, is answered with its HTTP status, challenge and JSON, on MCP too instead of a tool result, as MCP authorization defines. If an MCP handler's notification has already started the response, a later refusal remains a tool error in that stream. Elsewhere, such a refusal is a declared error. A defect or an interruption after such a refusal, such as a finalizer dying, is the route's own, answered as one, not hidden behind the refusal's answer.
- Every 401 a Bearer descriptor covers without a challenge gets a `Bearer` one, naming `scopesRequired` and the metadata URL of a protected resource, and `invalid_token` when the request presented a bearer token, a malformed one such as `Bearer a b` included (RFC 6750 §3.1). 0.8.0 left each 401 as the host rendered it.
- `layer`'s second argument is the verifier, or a builder of it, as `implement`'s may be: what a builder yields is a startup requirement of the provider's layer, built once per layer graph (`Authentication.layer(Login, build).pipe(Layer.provide(Verifier.layer))`), and it returns the verifier. What a verifier yields beyond the request is a request requirement, which native router middleware provided after the authentication supplies, in a `Layer.provide` of its own: `routes.pipe(Layer.provide(authenticate), Layer.provide(resolveTenant.layer))`. One array, `Layer.provide([authenticate, resolveTenant.layer])`, leaves it owed. 0.8.0's `authenticate` had no startup phase: every service it yielded was a request requirement.
- Nothing but the provider supplies a protected action's identity to a remote surface: an identity provided at startup, per request with `HttpRouter.provideRequest`, or around `Testing.layer`, no longer satisfies a layer serving one. A test serves its routes behind the real provider, or a test verifier of the same descriptor, and gives each client its token ([Testing.md](docs/Testing.md#signed-in-callers)).
- A protected resource's discovery is published by the provider's layer, once per layer graph, however many layers it is provided to, where 0.8.0's `discovery.layer` was merged beside the routes. It carries `Access-Control-Allow-Origin: *` and answers its own CORS preflight (204, allowing `GET`, `HEAD` and `OPTIONS` and the requested headers), so a browser MCP client reads it after a 401. Where the host's CORS middleware runs first, its policy answers discovery's preflight and adds its headers to discovery's reads, which keep the `*` where it sets no origin.
- Authentication keeps a route's own `Cache-Control`, which 0.8.0's `middleware` replaced with `no-store`; every other response to a request it authenticates, and a failure enclosing middleware serializes, is still `no-store`. An MCP endpoint's answer to an anonymous request, discovery, its listing or a public tool's call, gets none, as a public HTTP route's does. A route stating its own says `private` unless its answer is the same for every caller: a credential a proxy forwards is invisible to a cache in front of that proxy.

#### MCP

| 0.8.0 | 0.10.0 |
| --- | --- |
| `ActionMcp.Options<Errors, R>` of `layerHttp`, `ActionMcp.StdioOptions<Errors, R>` | `ActionMcp.LayerHttpOptions<E, R>`; `ActionMcp.Options<E, R>` is the server's, which `layerHttp` and `runStdio` both take; `E` and `R` are its `features`' |
| `Layer.launch(ActionMcp.layerStdio(implementations, options))` | `ActionMcp.runStdio(implementations, options)`, which succeeds when the host closes stdin |

- An endpoint serving a protected action names its descriptor, `authentication: Login`, and requires its provider. One endpoint serves public and protected tools on one URL: discovery, `server/discover` and `tools/list`, and a public tool's call pass without a credential, or with one the scheme decodes as empty, a credential they present is verified, and refused with 401 if it does not verify, as MCP authorization requires, and every other request authenticates before the endpoint reads its body, a protected tool's call and every native feature's request, listings, completions and subscriptions included. An endpoint of protected tools alone authenticates every request. 0.8.0 authenticated whatever endpoint the host wrapped, and kept public tools on an endpoint of their own: merge them, or keep two endpoints to leave the protected tools unlisted to signed-out callers ([ActionMcp.md](docs/ActionMcp.md#rules)). The routing headers decide as they are: a Base64-encoded tool name names no public tool, and authenticates. A protected tool's call without a credential is a 401 before its arguments are decoded, malformed ones included, on a mixed endpoint too. A public tool never gets an identity, and a public prompt or resource beside protected tools takes an endpoint of its own.
- `runStdio` takes no `authentication`: the host provides the identity of its protected tools around it.
- `runStdio` gives its program a `Console` whose every method writes to stderr, so console loggers such as `Logger.consoleJson`, `Console.log`, and the counters, timers and group labels Node's console prints on stdout never corrupt the protocol from its builders, authorizers and handlers. A counter or a timer prints its label and its count or the milliseconds since it started, a group prints its label without indenting what follows, and `clear` does nothing. Layers provided around it run outside its program: apply `ActionCli.logToStderr` last, before `runMain`, in place of 0.8.0's `Logger.LogToStderr` outermost, `disableErrorReporting` and `tapCause` block. It moves their default logger to stderr, and reports there what `runMain` would report on stdout, but does not move their `Console` output or `Logger.consoleJson`: log JSON there with `Logger.withConsoleError(Logger.formatJson)`.
- `ActionMcp.layerHttp` and `runStdio` throw for an action whose input is not one object with keys, such as a union, an array, a scalar, or an object without keys such as a given `Schema.Struct({})`, naming the actions: `MCP tool input must be one object with keys, such as a struct: <name>`. Such input compiled, and the layer build died with `McpServer cannot register tool '<name>'`.
- `mcp.text` is removed, and every tool's result is Effect's own, as each revision sends it: on 2026-07-28 the whole encoded success as `structuredContent`, and its JSON as one text block, with the success's `outputSchema` listed ([ActionMcp.md](docs/ActionMcp.md#rules)). 0.8.0 sent the field raw as the first text block, then the rest, leaving it out of `structuredContent` and `outputSchema`; the field is now in both, and JSON-escaped in the text. A program reading the rest from `structuredContent` finds the field there too, and `Testing.mcpClient` decodes every success from it.

#### Toolkit

| 0.8.0 | 0.10.0 |
| --- | --- |
| `ActionToolkit.Binding<Tools, E, R>`, `ActionToolkit.Options<Errors, R>` | `ActionToolkit.Tools<T, E, R>`, the same `{ toolkit, layer }`, each type argument required; `ActionToolkit.Options<A>`, over every action of the implementations, holds `actions` and `needsApproval` |

- A Toolkit tool takes and gives JSON, as MCP's does: `tools.handle` takes JSON arguments, and a tool's schemas are `Schema.toCodecJson` of the action's. 0.8.0 decoded a model's JSON with the action's schemas, refusing an ISO string for a `Schema.Date`. Pass `tools.handle` the JSON a model sends, such as that ISO string.
- A Toolkit tool belongs to its implementation. Two implementations with tools of one name, such as two of one action behind different authorizers, never run each other's handlers, their layers provided together in either order; 0.8.0 found a tool's handler by its name alone, so one layer answered every toolkit's tool of that name, behind that layer's own `before`. The `layer` of any `make` call serves the tools of its implementations in any `toolkit`, an agent's fewer tools included, so toolkits made per agent or per approval policy run with one handler layer, built once. Two layers of one implementation, built apart with different services and provided together, serve its tools from one of them: use separate implementations for separate services. `toolkit` is still a native `Toolkit`, which `Toolkit.merge` combines with other tools.

#### CLI

| 0.8.0 | 0.10.0 |
| --- | --- |
| `ActionCliClient.command(Http, "users", "getUser", { connection })`, `ActionCliClient.group(...)` | `ActionCli.remoteCommand(Http, GetUser, { client: { baseUrl } })`, `ActionCli.remote(Http, { name, client })`: `client` takes `ActionHttp.client`'s options, on the host's `HttpClient` |
| `ActionCli.command(app, "name")`, `ActionCli.group(app)` | `ActionCli.command(implementations, Action)`, `ActionCli.make(implementations, { name })` |
| `ActionCli.Options` of `command`, `GroupOptions`; `ActionCliClient.Options`, `GroupOptions`, `Connection` | `ActionCli.CommandOptions` of `command`, `RemoteCommandOptions` of `remoteCommand`; `ActionCli.Options` of `make`, `RemoteOptions` of `remote`; `CommandOptions<typeof Action>` takes the action, where 0.8.0's `Options<Output, …>` took its success |
| A command failing with the action's failure itself: `Effect.catchTag("UserNotFound", ...)` after `Command.run` | `ActionCli.UserError<E>`, Effect CLI's `CliError.UserError` whose `cause` and `reason` are the failure: `Effect.catchReason("UserError", "UserNotFound", ...)`, Effect's own |
| `Effect.tapCause(...)`, `Logger.LogToStderr` and `NodeRuntime.runMain({ disableErrorReporting: true })` around `Command.runWith` | `Command.run(cli, { version })` on `NodeRuntime.runMain`, after `ActionCli.logToStderr` where stdout feeds scripts (below) |
| `--input '<json>'`, `--input-file`, `parameters` and its `input` mapper | Flags from the input: `--tenant-id acme`; `--input "$(cat x.json)"` for an input that is not a struct; a syntax `name`, `positional` and `render` cannot express, such as a flag alias, a flag named apart from its field, or nested input built from several flags, is a native `Command.make` calling `Action.client`, or `ActionHttp.client` over HTTP, whose failures it maps to `CliError.UserError` ([ActionCli.md](docs/ActionCli.md#rules)) |

- Commands and flags are kebab case: `get-user`, `--tenant-id`. A required boolean is a switch; any other required field's flag, left out, is refused by the parser before the implementation is built, `Missing required flag: --<flag>` on stderr after the command's help on stdout. Colliding names throw `Duplicate command` or `Duplicate flag` when the command is built. `remoteCommand` and `remote` take their connection as `client`, the options `ActionHttp.client` takes, `baseUrl` and `transformClient`, which reach their own requests alone: 0.8.0's `connection` without `transformResponse`. A URL or token read when a command runs, as from `Config`, configures the `HttpClient` provided on the command, `Command.provideEffect(HttpClient.HttpClient, ...)`.
- A field holding an array of strings or numbers, choices included, takes a repeated flag, one element per occurrence: `--provider exa --provider hn`. Given none, a required field is `[]` and an optional one is left out; a `Schema.NonEmptyArray` field's flag is required once. An occurrence of `[]` adds no element, so `--tags '[]'` alone sends `[]`, clearing an optional field. An array field listed last in `positional` takes the same values as repeated arguments, `rm a b`; listed before another, it throws `Repeated positional argument before another one: <field>`. Any other array takes JSON.
- A command whose action fails prints the failure on stderr as the JSON HTTP sends for it, such as `{"_tag":"UserNotFound","id":"9"}`, through Effect's CLI formatter, and exits 1, or with the failure's `Runtime.errorExitCode`. It fails with Effect CLI's `UserError`, whose `cause` is the action's failure, which `Command.run` prints and marks reported, so `runMain` does not print it again. 0.8.0 failed the command with the action's failure itself, which `runMain` printed on stdout with a stack and without its fields, and the documented program printed the raw `Cause` on stderr instead; delete that block. A failure no schema encodes, a builder's or the transport's, prints as its tag, or an error's name, and its message, and each cause's, up to one already printed, never its other fields. `Command.run` prints a command's failure before a host's `Effect.catchReason("UserError", ...)` runs, so a host that recovered silently or printed its own text provides a `formatError` through `CliOutput.layer`, or runs with `renderErrors: false`.
- A command refuses input that does not decode with `Action.InvalidInput`, as HTTP does, printed as the body of HTTP's 400, an undeclared field in `--input` or a flag's JSON included, which 0.8.0 dropped. 0.8.0's parser refused an `--input` or `--input-file` value that did not decode and showed the command's help (`ShowHelp` containing `InvalidValue`); an omitted input that did not decode, or the input a `parameters` mapping made, failed with a `SchemaError`.
- A success that does not encode is a defect, as it is HTTP's empty 500, and nothing prints it as a result; 0.8.0 failed the command with a `SchemaError`.
- What a command runs, the builder, authorizer and handler, or a remote command's client call, and the codecs of its input, success and failures, writes its Effect logs and `Console` output to stderr, whatever logger prints them, and the command writes only its result to stdout. 0.8.0 wrote them to stdout unless the program provided `Logger.LogToStderr`, which moves only the default logger. The global `console.log` and other direct writes bypass Effect and still reach stdout: keep them off stdout. Layers the host provides, on the command or around the run, log outside the command, and `runMain` reports a defect, and a failure of such a layer, on stdout: a CLI whose stdout feeds scripts applies `ActionCli.logToStderr` last, before `runMain`, which moves those layers' default logger to stderr and reports there what `runMain` would, with its exit code, but does not move their `Console` output or `Logger.consoleJson` ([ActionCli.md](docs/ActionCli.md#rules)).
- A local command's `UserError` includes `Action.BuiltIn`, whatever its implementation's authorizer.
- A protected action's command, a Toolkit tool and an `Action.client` method owe its identity per call, whether or not the handler reads it; one call without it anyway fails with `Unauthenticated` before `authorize` runs.

#### Testing

| 0.8.0 | 0.10.0 |
| --- | --- |
| `Testing.httpClient(api, handler)`, `Testing.Handler` | `Testing.layer(handler)`: the native `HttpClient`, answered by the web handler, on which `ActionHttp.client(Http)` and every other client call it; `Testing.layer(routes)` builds the routes itself |
| `Testing.mcpCall(handler, { url, name, arguments, headers })`, resolving `{ isError: false, value, text? }` or `{ isError: true, error }` | `Testing.mcpClient(actions, { url?, transformClient? })`, then `mcp.<action>(input)`: the decoded success, or a typed failure |
| `Testing.mcpRequest({ url, method, params, headers })`, a `Request` | `Testing.mcpRequest(method, params?, { url?, headers? })`, the native request: send it with `HttpClient.execute`, or as a web `Request`, `HttpClientRequest.toWebResult` |
| `Testing.McpCallOptions`, `McpCallResult`, `McpRequestParams`, `McpRequestValue` | None: `mcpClient` types each call, and `params` are JSON |
| `TestingClient.withMcpClient`, `McpClientOptions`, the optional `@modelcontextprotocol/client` peer | Depend on the official client, `new Client(info, { versionNegotiation: { mode: { pin: "2026-07-28" } } })`. Give its transport `fetch: (input, init) => web.handler(new Request(input, init))`, with `web = HttpRouter.toWebHandler(routes.pipe(Layer.provide(HttpServer.layerServices)))` as 0.8.0's tests built it; or use `Testing.mcpClient` |

### Additions

- `Authentication.make` refuses, in its types, a `security` that is no native scheme, such as a record of them, before the run time throws; `layer` refuses a `protectedResource` for a scheme other than Bearer the same way.
- `Action.make` refuses a `Context.Reference` as `caller`, in its types and at run time (`Invalid caller: an identity is a Context.Service, not a Context.Reference`): a reference is never missing, so its default would stand in for every caller who supplies none.
- `Action.implement` throws `A public-only target takes no authorize` when plain JavaScript gives `authorize` to public actions alone, which would never run, as its types already refuse.
- `ActionHttp.fetchClient(Http, { baseUrl, transformClient, fetch })` is `client` built once over `fetch`, outside an Effect: its methods are the same Effects and require nothing, so a browser app or a script runs each call with `Effect.runPromise`. A call sends with the `fetch` option, or with the global `fetch` as the call finds it, so a test's stub installed later is used. It replaces the three lines every Promise caller repeated around `client`: `FetchHttpClient.layer`, `FetchHttpClient.Fetch` and `Effect.runSync`.
- `Action.InvalidInput.fromSchemaError(error)` is the `InvalidInput` every surface answers a `Schema.SchemaError` with, its message and its `issues`, for code that decodes input of its own, such as a header or a route parameter, and answers as the surfaces do.
- `input` and `success` take plain fields: `input: { id: Schema.String }`. `input: {}`, or no `input`, is an action without input: a strict empty object, the root MCP needs. A given schema, `Schema.Struct({})` included, is kept as it is.
- `success` is optional: omitted, it is `Schema.Void`, and a CLI command prints nothing by default or with `--json`; a custom `render` may print text.
- An `undefined` option takes its default, as an omitted one does, and one that may be either is typed as either: `success: enabled ? Schema.String : undefined` gives `string | void`.
- `authorize` may be an Effect that builds it, as a builder builds handlers. What the Effect yields, such as a permission store, is a startup requirement, provided once beside the builders' services; what the authorizer it returns yields, such as the caller, stays per request. It is built once per layer graph for its implementation, and per invocation of a local command. A 0.8.0 hook that read a store owed it per request, supplied with `HttpRouter.provideRequest` on each surface: yield the store in the Effect instead, and provide its layer at startup. A 0.8.0 hook built in `Layer.unwrap` around a surface becomes that Effect, which `implement` builds once per implementation in each layer graph: build what several implementations or the surfaces share outside it. A service whose value is the authorizer, `{ authorize: Guard }`, is built once for every implementation it guards.
- `ActionHttp.layer(Http, implementations, { middleware })` runs native `HttpApiMiddleware` around every route it serves, inside authentication and outside decoding, the first listed innermost. It may require the identity where every action the layer serves is protected, and fails only with the binding's `error` or a built-in error, such as an address allowlist's `Action.Forbidden`, so a limit keyed by the caller runs before decoding; one after decoding, on every surface, is the handler's. It may fail with a binding error only where the binding surely declares it, in a slot of its own of a list of fixed length.
- `Action.client(implementations)` calls implementations in process: one method per action, taking its input directly, as `ActionHttp.client`'s methods do, so moving between an in-process and a remote caller changes the line acquiring it. A call runs as a remote one does, through the dispatch every surface shares: its input passes through its JSON codec, encoded to JSON text then decoded, the authorizer and the handler run in a scope of their own, and the success or the failure passes through its codec too. It fails with the action's errors and the built-in ones, as a remote caller decodes them: input that does not pass is `InvalidInput`, before the authorizer, and a success or a failure that does not, an error the action does not declare included, is a defect, as it is an empty 500 over HTTP: its `SchemaError`, then the failure itself. Each call owes what the authorizer and the handler read, the caller's identity included, provided around the call, never around the acquisition. Acquiring it builds the implementations into the layer graph around it, as a layer does, sharing each builder's run with the surfaces of that graph: acquire it in a builder, a layer or a scoped program, never per request. It is how an implementation's own behavior is tested, several callers in one test, an action no binding holds included; `Testing.layer` tests what a surface adds. `actions` lists fewer of their actions. `Action.Client<Apps>` is its type.

  ```ts
  const asAlice = Effect.provideService(CurrentActor, alice);

  Effect.gen(function* () {
    const users = yield* Action.client(userActions);
    return yield* users.renameUser({ id: "1", name: "Bea" }).pipe(asAlice);
  });
  ```

- A binding states where it mounts, `Http.prefix`: `/api` by default, `/` at the root, without a trailing slash.
- The package declares `"sideEffects": false`, so a bundler may drop what a browser client does not use. Keep contracts and bindings in modules that import no server code ([setup.md](docs/setup.md#browser)).
- `scopesRequired` names the scopes every 401 of a protected resource asks for, so a first login requests the least rather than every scope supported. `layer` and `refusalResponse` refuse a `scopesSupported` or `scopesRequired` entry that is no OAuth scope token, as `Forbidden` refuses one, so an application checks no scope of its own. `Invalid scope in scopesSupported: "<scope>"` names it.
- `Action.Forbidden` may name the OAuth scopes a call lacks, `scopes: ["users:write"]`. On an authenticated route it is a 403 with an `insufficient_scope` challenge, on which an MCP client re-authorizes and retries.
- `Authentication.protect(descriptor)` is native router middleware for a route of the host's own, such as an export, a page frame or a WebSocket upgrade: the descriptor's provider verifies the credential its scheme decodes and gives the route the identity, and the route is answered as an action's, its refusals and challenges, a `Forbidden` it fails with stepping up under Bearer, and `no-store` on every response to a request it authenticates.
- `Authentication.refusalResponse(error, { authentication, protectedResource, authorization })` is the response authentication answers a refusal with: its status, JSON, `Cache-Control: no-store` and challenge. A caller the router never routes, such as a Node `upgrade` handler admitting a socket, refuses with it rather than building a challenge of its own ([Authentication.md](docs/Authentication.md#outside-the-router)). Given `authentication`, a descriptor of another scheme, it answers as that descriptor's routes do: its 401 names that scheme, and nothing steps up.
- `Authentication.bearerTokenOf(authorization)` reads an `Authorization` header value, an `Option` of the `Redacted` token, for that same caller, which holds the header and no request. It and `refusalResponse`'s `authorization` take the header as the web `Headers.get` returns it, `null` when absent, with no `?? undefined`. It reads it as Effect's `HttpApiSecurity.bearer` does, the reading a Bearer descriptor's verifier receives: the whitespace around the value stripped, as HTTP parsers do, then the rest of the header after the scheme and its spaces, `a b` for `Bearer a b`.
- `Authentication.layer`'s `protectedResource` may be an Effect that builds it, as a builder builds the verifier: for a resource known only at startup, such as one read from a service. It runs once per layer graph.
- `ActionMcp.runStdio` serves MCP 2025-11-25 and 2025-06-18, beside 2026-07-28, as the host negotiates, so hosts that open with `initialize`, such as Claude Code and Codex, connect; a host asking for an earlier revision is offered 2025-11-25. This reverses 0.6.0's "Stdio hosts must speak 2026-07-28", which 0.7.0 kept on purpose for uniformity with HTTP, and which made 0.8.0's `layerStdio` refuse them. HTTP still serves 2026-07-28 only: Codex, which opens HTTP with `initialize` as well, connects over stdio ([ActionMcp.md](docs/ActionMcp.md#failure-modes)). MCP successes stay bare on every transport and revision, as in 0.8.0: on 2026-07-28 `structuredContent` is the encoded success and the text content is its JSON. On the revisions 0.8.0 refused, Effect's adapters decide what is structured: 2025-11-25 and 2025-06-18 carry only an object success as `structuredContent` and list only an object-rooted `outputSchema`. A success they do not structure is text alone, its JSON or, for a string success, the string itself, so a host on those revisions reads a non-object success from the text.
- `ActionHttp.layer`, `ActionMcp.layerHttp`, `runStdio`, `ActionToolkit.make` and `ActionCli.make` take `actions`, the actions they serve among the implementations', `ActionHttp.layer` among its binding's, so a mixed implementation's protected actions take identity middleware in a layer of their own without being split: each keeps its implementation's authorizer and its builder's one run, an implementation holding none is not built, and only the listed actions' inputs and names are checked for the surface. The types take only actions of the implementations, and owe only what the listed actions, and the builders holding them, need. A listed action none of them holds throws `Listed in actions, but no implementation holds it: <names>`. Omitted, every action is served, as before. `ActionCli.remote` takes it from a binding too. Options whose `actions` may be absent, an optional property or a union with options lacking it, serve every action, so they owe what every action owes; `Action.client` gives such options methods, and `ActionToolkit.make` tools, only for the actions they may list. `needsApproval`'s `call` is typed by every action of the implementations, which a check of `call.name` narrows, so a reusable `ActionToolkit.Options` value is typed by all of them. An explicit type argument names the options' type, not the actions, and requires the options argument: `ActionMcp.layerHttp<typeof app, { readonly actions: readonly [typeof Status] }>(...)`. `ActionHttp.layer`, which takes options or none, reads `middleware` that may be absent the same way: such options owe what any of the middleware requires and provide nothing; a reusable value names its tuple, `ActionHttp.LayerOptions<readonly [typeof Audit]>`. `ActionHttp.make` reads `error` so: options that may leave them out declare them or none, as the binding has at run time, so clients decode them and no layer middleware may fail with them, and explicit type arguments naming `error` require the options argument; a layer middleware fails only with an error a fixed tuple slot of its own declares, never one of an array of unknown length or a slot of several. `make` takes public-only actions alone, or any actions with options: a helper forwarding options that may be absent passes `options ?? {}`. A misspelled option is a type error beside `actions` and `middleware` too, on every surface, each CLI command's options included.

  ```ts
  export const Tools = [GetUser, RenameUser] as const; // beside the contracts
  ActionMcp.layerHttp([users, pages], {
    name,
    version,
    authentication: Login,
    actions: Tools,
  });
  ActionToolkit.make(users, { actions: Tools });
  ```

- `ActionCli.logToStderr`, applied last before `runMain`, keeps stdout to a program's results: the default logger of every layer within writes to stderr, and what `runMain` would report on stdout, a defect or a failure of a layer the host provides, is reported on stderr once, with the exit code `runMain` gives, the defect standing for it carrying the original `Cause` as its `cause`. A command's failure `Command.run` printed is not reported again. An MCP subprocess applies it after `runStdio`.
- A command's `UserError` has a `reason`, its `cause`, so Effect's own `Effect.catchReason("UserError", "UserNotFound", f)` and `catchReasons` match an action's failure by its tag.
- `ActionMcp.layerHttp`'s `path` defaults to `/mcp`, where 0.8.0 required it.
- `ActionMcp.layerHttp` and `runStdio` take `features`, a layer of Effect's own `McpServer.resource`, `McpServer.prompt` and `McpServer.toolkit`, served beside the actions' tools on the same endpoint. Merged beside the endpoint instead, they register on another registry and are not served. A native tool of an action's name is refused when the endpoint builds, `Duplicate MCP tool: <name>, claimed by an action and a native feature`.
- `ActionToolkit.make(implementations, { needsApproval })` has `LanguageModel` ask for approval of a model's call before it runs, through Effect's native `Tool.needsApproval`: one rule over every call, `(call, context) =>` a boolean or an `Effect` of one, where `call` holds the action's `name`, the `action` and the decoded `input`. Checking `call.name` narrows `call.input`, across implementations too. The check requires nothing and runs in the caller's context, so it reads the caller with `Effect.serviceOption`, and one toolkit serves callers with different policies. A check that fails means no approval is needed, as `LanguageModel` decides natively. `tools.handle` ignores approval.

  ```ts
  ActionToolkit.make([users, documents], {
    needsApproval: (call) => call.name === "erase" && call.input.id !== "draft",
  });
  ```

- A CLI flag's help text is its field's schema description, and a positional argument's label is its flag's, `value` for one taking JSON or text.
- `ActionCli.command` and `ActionCli.make`'s `commands` take `aliases`, a flag's short name by field, `{ aliases: { limit: "n" } }`, through native `Param.withAlias`.
- `mcp` takes `title` and `_meta`, an MCP tool's display title and its `_meta`, through native `Tool.Title` and `Tool.Meta`.
- `ActionMcp.layerHttp` and `runStdio` take the options' type as their second type argument, `<Apps, O, E, R, D>`, as `ActionToolkit.make` and `Action.client` do, and native `features` owe no `McpServer`, which the endpoint provides them.
- `Authentication.refusalResponse` refuses what `layer` refuses, and both refuse a protected resource with a fragment, which discovery could never answer: `A protected resource has no fragment`.
- A suspended error keeps its `httpApiStatus` over HTTP. Layer middleware chosen by a condition within one slot provides nothing, so what one choice would provide stays owed.
- `Testing.mcpClient` reads tool results with the native `McpSchema.CallToolResult`.
- `Action` exports `BuildServices` and `BuildError`, and `ActionHttp` `MethodError`, the types a surface's layer and a client's method are written in, so a package emitting declarations may export them.
- `ActionCli` exports `RemoteOptions` and `RemoteCommandOptions`, what `remote` and `remoteCommand` take, `client` included, and `ActionToolkit` `ToolCall`, the call `needsApproval` receives, so options and an approval rule written apart from their call are typed.
- `Action.Handlers<typeof actions>` types a builder's record written apart from `implement`, as another authorizer of the same handlers takes, so each handler is typed from its contract.
- `Authentication` exports `Descriptor`, `Provider` and `Protection`, the types `make`, `layer` and `protect` return, so a package emitting declarations may export a descriptor, a binding naming one, a provider and router middleware, `Authentication.Protection<Principal, Name>`, rather than writing out `HttpRouter.Middleware<{ ... }>`. `Descriptor<I, A, S, Name, E>` carries the errors its verifier declares, `E`, as a list, which `Action.Errors` constrains, `<E extends Action.Errors>`: the list type every `error` option holds.
- A descriptor whose scheme the deployment decides, such as a cookie name a framework prefixes over HTTPS, is built at startup under the name and identity of the browser's static one. `ActionHttp.layer` refuses, as a defect when it builds, a binding whose descriptor is not the very value its provider was built from, since the routes would decode one credential and declare one descriptor's errors, and MCP and `protect` another's.
- `Action.Refusal` and `Action.BuiltIn` are schemas as well as types, so code outside Effect tells a failure apart without listing the classes:

  ```ts
  // before
  const isRefusal = Schema.is(
    Schema.Union([Action.Unauthenticated, Action.Forbidden])
  );
  // after
  const isRefusal = Schema.is(Action.Refusal);
  const isExpected = Schema.is(
    Schema.Union([...Action.BuiltIn.members, NotFound])
  );
  ```

- `Action.Issue` is one of `InvalidInput`'s `issues`, a `path` and a `message`, so code mapping them names their type rather than declaring its own.
- `Action.Implementation<Actions, RequestServices, EX, RX, RA, EAX, RAX>` may be written out: the actions, each action's per-request services by name, its builder's failures and services, then its authorizer's per-request services and its authorizer builder's, each `never` when left out. This reverses "inferred, never spelled out": a package whose interface holds an implementation built from its own generic, as the clankerauth SDK's `session` is, can name it in no other way, and its declarations printed the authorizer's requirements under a private `~authorize` key of the record by action name, which binds them to this package's internals. The authorizer's requirements are their own parameter now, and nothing internal is printed.
- `ActionCli.make(implementations, { name, commands })`, and `remote(binding, ...)`, give a subcommand the options `command` takes, by action name: `commands: { readFile: { positional: ["path"], render } }`. Each takes any action of its target, so one record serves aggregates of several `actions`: a command of an action left out is unused, and a key naming no action of the target throws `Unknown commands: <keys>`.
- `ActionCli.command(implementations, Action, { positional: ["path"] })` takes the listed fields of a struct input as positional arguments, as `remoteCommand` does over HTTP. A suspended input or field, as a recursive schema is written, takes the flags and arguments of the schema it stands for, and its description.
- `Testing.layer(routes)` answers any `HttpClient` user in memory: `ActionHttp.client`, the native `HttpApiClient`, a remote `ActionCli` command and `Testing.mcpClient`, which calls tools as `ActionHttp.client` calls routes. Requests run in the context it is built in, as under `HttpRouter.serve`, and what the routes still require, such as their builders' services, is provided around it. It never requires the platform services `FileSystem`, `Path`, `HttpPlatform` and `Etag.Generator`: one provided around it is the routes' own, and `HttpServer.layerServices`' defaults stand in for the rest, whose `FileSystem` is a no-op. Its client is its own: the program's other HTTP clients get none of its requests, and it none of theirs.

### Other changes

- `Action` and `ActionHttp`, and every module they import, import Effect only through `effect`, `effect/http` and `effect/http-api`, so a page that loads Effect from an import map serving them bundles no second copy; setup.md says what such a map serves. A Vite+ bundle is unchanged; an esbuild bundle of a page calling `ActionHttp.client` grows by about 5.6 kB gzipped.
- The docs add failure modes for a builder that runs twice, a job or an agent beside `HttpRouter.serve` reading other state than the routes, and surfaces all answering with one surface's startup services. A model loop in a route yields its toolkit in its implementation's builder, and the route's layer takes the toolkit's `layer` with `Layer.provide`: one build, shared with every surface of the routes' graph serving its implementations. `Effect.provide` in the handler builds it for every call unless a surface of the graph serves the same implementations, and `HttpRouter.provideRequest` in a graph of its own, a second time beside such a surface that has not built them first ([ActionToolkit.md](docs/ActionToolkit.md#rules)).
- The failure modes of a forgotten authentication show what TypeScript reports, `Provider<CurrentActor, "example.Login">` among a layer's requirements, and `Type 'Provider<...>' is not assignable to type 'never'` where the server is launched, and why no identity provided at startup or per request stands in for it ([Authentication.md](docs/Authentication.md#failure-modes)).
- Authentication.md adds a rule: the verifier checks a token's audience, that it was issued for this `resource`, as MCP authorization requires (RFC 8707). `Authentication.layer` reads no token; one issued for another resource fails with `Unauthenticated`, as any token that does not verify.
- Authentication.md adds a rule: router middleware provided around routes runs before their authentication, and a check that must also cover discovery and unrouted requests, such as a Host or Origin policy, is global middleware, `HttpRouter.middleware(check, { global: true })`, merged beside the routes, as the example app's request policy now is.
- guarantees.md adds a rule: a handler maps another service's refusals before failing with them. An `Unauthenticated` or `Forbidden` that a client such as `ActionHttp.client` decodes is, passed on as it is, this server's own: on an authenticated route it sends a caller whose token is valid to sign in again, its 401 naming `invalid_token`, or to re-authorize for the other service's scopes ([authorization](docs/guarantees.md#authorization)).
- guarantees.md states that every MCP tool call, over HTTP and over stdio, and every Toolkit call runs through Effect's `Toolkit.handle`, which records the call's arguments as sent on the current span, as `parameters`, a `Schema.Redacted` field's value included, as in 0.8.0; HTTP records no request body. Where a tracer exports spans, keep an action that takes a secret off tools ([observability](docs/guarantees.md#observability)).
- guarantees.md's wire table gives MCP's answers to a body that is not JSON, a JSON-RPC `Parse error` (`-32700`) with 200 over HTTP and none over stdio, to a missing or non-JSON content type, an empty 415, to another HTTP method on the endpoint, an empty 405 with `Allow: POST`, and to an unknown tool, a JSON-RPC `-32602` error, with 200 over HTTP.
- ActionMcp.md adds a rule: closing stdin interrupts every call in flight, and `runStdio` succeeds once they have stopped, after any uninterruptible region has completed. An interrupted call gets no result: no answer, or a JSON-RPC error. MCP hosts close stdin to shut a server down; a script piping requests keeps stdin open until it has read every answer.
- The docs and examples provide a command's services and caller on the command, `Command.provide(Users.layer)` and `Command.provideSync(CurrentActor, actor)`, built or read when the command runs, before its input is decoded, so input the action's schema refuses is refused after they are built; `--help` and the parser's errors, such as a missing or unknown flag, never build them. Provided around the run, as 0.8.0 showed, they are built before the arguments are parsed. A remote command's connection is configured on the command too, with `client` or, for settings read when it runs, `Command.provideEffect(HttpClient.HttpClient, ...)`, so no other request of the program takes its URL or credentials. `make`'s aggregate run alone still builds its provisions before showing its help, and fails instead if one fails.
- The docs state what a message for input that does not decode says on every surface: what the schema expects and, where Effect's decoder reports one, each issue's path, never a value sent; a path names the keys it passes through, a record's included ([guarantees.md](docs/guarantees.md#wire-behavior)).
- The skill, read from the repository whatever version a project installs, sends an agent in a project that installs the package to that version's own pages in node_modules, and shows the module its snippets import for the identity and `authorize`. The routing table says when to read each page, CONTEXT.md included, and CONTEXT.md defines a layer graph, a public and a protected action, an authorizer, an authentication descriptor and its provider, and startup services.
- The examples implement the agent-only `listChanges` beside the other user actions, which HTTP's binding leaves out, serve public and protected actions from one HTTP layer and one MCP endpoint, and give an operator's CLI a trusted identity beside remote callers (`examples/cli-admin.ts`).

## 0.9.0

Built and tested against `effect` and `@effect/platform-node` `4.0.0`, the first stable release of Effect 4. The `effect` peer is now `^4.0.0`.

### Breaking changes

**The `effect` peer requires Effect 4.0.0 or a later 4.x release.** Release candidates no longer satisfy it. Nothing in this package's API or behaviour changed.

- Migrate: install `effect` and `@effect/platform-node` `4.0.0` or later. Effect's own 4.0.0 release notes list its changes since rc.118; this package needed none of them.

## 0.8.0

Built and tested against `effect` and `@effect/platform-node` `4.0.0-rc.118`. The `effect` peer now starts at rc.118 (`>=4.0.0-rc.118 <4.0.0`).

### Breaking changes

**The `effect` peer starts at `4.0.0-rc.118`.** rc.118 moved Effect's HTTP, HTTP API, CLI, AI and process modules out of `effect/unstable/*`, and the package imports them from their new paths, so an older release candidate fails with `Cannot find module 'effect/http'`.

- Migrate: install `effect` and `@effect/platform-node` `4.0.0-rc.118`, and import `effect/http`, `effect/http-api`, `effect/cli`, `effect/ai` and `effect/process` instead of `effect/unstable/http`, `effect/unstable/httpapi`, `effect/unstable/cli`, `effect/unstable/ai` and `effect/unstable/process`.

**MCP tools send their success without the `{ value }` envelope.** `structuredContent` is the encoded success itself, of any JSON type, and the text content is its JSON. A tool's `outputSchema` describes the encoded success. MCP 2026-07-28, the only revision served, allows any JSON value there and any `outputSchema` root. Errors are unchanged.

- Migrate: an MCP client reads `structuredContent` instead of `structuredContent.value`. `Testing.mcpCall` already unwrapped the envelope, so its `value` is unchanged.

  ```ts
  // before: {"structuredContent":{"value":42},"content":[{"type":"text","text":"{\"value\":42}"}]}
  // after:  {"structuredContent":42,"content":[{"type":"text","text":"42"}]}
  ```

**HTTP input is closed.** An HTTP server refuses an input field the action does not declare: an empty 400, or the group's `schemaError` `invalid` answer. Such fields were stripped before. Typed HTTP clients fail with `SchemaError` on an undeclared field, before sending. The published OpenAPI already said `additionalProperties: false`, and MCP tools were already strict.

- Migrate: stop sending the extra fields, or declare them in the action's `input`.

### Additions

- `mcp.text` names a string field of the encoded success, such as a document body. MCP sends it once, raw, as the first text block, followed by the JSON of the rest, and leaves it out of `structuredContent` and of the listed `outputSchema`. A success without the field, which may be optional, is sent whole. Other surfaces serve the whole success. Building the MCP layer fails when the field is not a top-level property of the success's JSON Schema, as for a union of structs.

  ```ts
  export const ReadPage = Action.make("readPage", {
    description: "Read one page of a document as Markdown.",
    input: Schema.Struct({ url: Schema.String }),
    success: Schema.Struct({
      markdown: Schema.String,
      next: Schema.optionalKey(Schema.String),
    }),
    access: "read",
    mcp: { name: "read_page", text: "markdown" },
  });
  ```

- `Testing.mcpCall` resolves a success with `text`, the text field, when one was sent, and accepts any JSON `structuredContent`.
- `ActionCatalog` entries record `mcp.text` in `mcp`.

### Other changes

- `ActionCatalog` schemas are closed (`additionalProperties: false`), as in the OpenAPI document.
- `ActionGroup.make` no longer refuses two actions with the same MCP tool name. The Toolkit or MCP binding that serves both refuses them, so a group served only over HTTP may keep them.
- `docs/ActionMcp.md` lists the fields the native server adds to every result (`_meta["io.modelcontextprotocol/serverInfo"]` and `resultType`), so a result's encoded size can be computed.

## 0.7.0

Built and tested against `effect` and `@effect/platform-node` `4.0.0-rc.117`. The `effect` peer range is unchanged (`>=4.0.0-rc.116 <4.0.0`).

### Breaking changes

**`ActionHttpClient.promise` has no `token` option.** Its options are now the native `HttpApiClient.make` options `baseUrl` and `transformClient`, passed through, plus `fetch`. The native `transformResponse` is not offered: it may change a call's success, failure or required services, which neither the method types nor `Effect.runPromise` can follow.

- Migrate: replace `token` with a `transformClient`, or with a `fetch` wrapper for a token read on each call:

  ```ts
  import { HttpClient, HttpClientRequest } from "effect/unstable/http";

  // before
  ActionHttpClient.promise(Http, { baseUrl, token });

  // after
  ActionHttpClient.promise(Http, {
    baseUrl,
    transformClient: HttpClient.mapRequest(
      HttpClientRequest.bearerToken(token)
    ),
  });
  ```

**`Action.make` has no `http` option.** HTTP serves every action of every group passed to `ActionHttp.make`. Keeping an action off HTTP means putting it in a group that the HTTP binding leaves out. There is no local-only action any more: `ActionCli` runs any action. `Action.Action` and `Action.Options` lose their `Http` type parameter, so `Mcp` moves up one position, and an action has no `http` field. `ActionCatalog` entries lose their `http` field, `httpSchemaErrors` lists a group's policy errors for every action, and the catalog `version` is `"4"`. `make` refuses keys that `Action.Options` does not declare, so a leftover `http` is a compile error rather than an action that is now served. `make` infers the whole options object: its type parameters are now `<Name, O>` instead of `<Name, Input, Output, Errors, Acc, Http, Mcp>`, so explicit type arguments or instantiation expressions no longer compile.

- Migrate: delete `http: true`. For an action with `http: false`, move it to a group of its own (or of other actions hidden from HTTP), and leave that group out of `ActionHttp.make` while still passing it to `ActionMcp`, `ActionToolkit` or `ActionCli`:

  ```ts
  // before
  const ListChanges = Action.make("listChanges", { ..., http: false });
  const Users = ActionGroup.make({ name: "users" }, GetUser, ListChanges);
  const Http = ActionHttp.make({ apiPath: "/api" }, Users);

  // after
  const ListChanges = Action.make("listChanges", { ... });
  const Users = ActionGroup.make({ name: "users" }, GetUser);
  const Audit = ActionGroup.make({ name: "audit" }, ListChanges);
  const Http = ActionHttp.make({ apiPath: "/api" }, Users);
  ```

  Catalog readers: drop `http`, and check for `version: "4"`. Explicit `Action.make<...>` type arguments: delete them and let `make` infer.

  Library authors: a package whose published declarations were built against effect-actions 0.6.0 or earlier names `Action.Action` with seven type arguments. Under 0.7.0 those references do not resolve, and with `skipLibCheck` its contracts silently degrade to `any`. Rebuild and republish such a package against 0.7.0 before its consumers upgrade.

**An `mcp` option that may serve the action keeps its requirements.** An action is typed hidden from MCP only when its options' type has a required `mcp: false`, such as a literal `mcp: false`. A conditional spread of `{ mcp: false }` and an `Action.Options` value whose `mcp` is optional were typed hidden although they may serve the action, so an MCP layer dropped the handler's request requirements and a served tool could fail on a missing service. They are now typed served: the action's `mcp` type includes the resolved tool, and `ActionMcp` layers keep the handler's requirements. `ActionToolkit` applies the same rule: every action whose `mcp` type is not exactly `false` is a tool of the toolkit's type, carrying its handler's request requirements. Before, an action whose `mcp` might be `false` at runtime (the forms above, `false | undefined`, or `enabled ? { name } : false`) had no tool in the type although it had one at runtime, and calling it could fail on a service the types never asked for. Literal `mcp: false`, `mcp: { ... }` hints and omitted `mcp` infer exactly as before. A ternary between hints and `false` (`enabled ? { name: "nt" } : false`) now types the tool name as `string`; add `as const` to the hints branch to keep the literal name.

- Migrate: nothing for literal options. Where a layer or a toolkit call now requires a service it did not before, the action may be served: provide the service, or state `mcp: false` literally.

**Handlers must be own-property functions of a plain record.** 0.6.0 refused a record without an own property for an action, or with `undefined` there. `implement` now also refuses one whose value is not a function. A record that fails is refused with `Missing handlers for group "<group>": <actions>`, at `implement` or, for a builder Effect's record, when the adapter layer builds; before, a non-function value failed on its first request. Handlers are called without a receiver.

- Migrate: nothing, unless a record held non-function values under action names; bind a function for every action.

### Other changes

- `ActionHttpClient.promise` and `Testing.httpClient` build the native client the same way, over `FetchHttpClient` with the given `fetch`. `promise` still looks the global `fetch` up on each call when none is passed.
- `Testing.mcpCall` reads `arguments` with a destructuring default; an omitted `arguments` is still sent as `{}`.
- `ActionMcp` documents that stdio refuses a host speaking an older revision deliberately, for uniformity with HTTP, although stdio has no sessions.

## 0.6.0

Built and tested against `effect` and `@effect/platform-node` `4.0.0-rc.117`. The `effect` peer range is unchanged (`>=4.0.0-rc.116 <4.0.0`).

### Breaking changes

**MCP is 2026-07-28 only.** `ActionMcp.layerHttp` and `ActionMcp.layerStdio` no longer take `protocols`; both serve `McpProtocol.v2026_07_28` and nothing else. Over HTTP the endpoint is stateless: no `initialize` handshake and no session. A 2025-era client (one that opens with `initialize`) is refused: over HTTP with status 400 and JSON-RPC error `-32020`, over stdio with JSON-RPC error `-32022` on `initialize`. Stdio hosts must speak 2026-07-28. Without a session, `notifications/cancelled` interrupts nothing over HTTP.

- Migrate: delete `protocols` from every `layerHttp`/`layerStdio` call, and delete local protocol lists (`[McpProtocol.v2026_07_28]` and the four-revision stdio lists). Clients must speak 2026-07-28; pin the official client with `versionNegotiation: { mode: { pin: "2026-07-28" } }`.

**`TestingClient.withMcpClient` has no `versionNegotiation` option.** It always pins 2026-07-28, the one revision served.

- Migrate: delete `versionNegotiation` from `withMcpClient` options.

**A group's `schemaError` policy states two answers; the library chooses between them.** `{ errors, map }` is replaced by `{ invalid: { schema, make }, internal: { schema, make } }`. A native `HttpApiSchemaError` from decoding the request (`Payload`, `Params`, `Headers`, `Query`) is answered by `invalid`; one from encoding the handler's result (`Body`, `ResponseHeaders`) by `internal`. `make` receives the failure and returns its schema's value. `ActionGroup.SchemaErrorPolicy` now takes `<Invalid, Internal>` codecs instead of an error tuple, `ActionGroup.SchemaErrorAnswer` is new, and a group's third type parameter is the union of its policy's error codecs rather than a tuple.

- Migrate:

  ```ts
  // before
  const schemaError = {
    errors: [InvalidInput, InternalFailure],
    map: (failure: HttpApiError.HttpApiSchemaError) =>
      failure.kind === "Body" || failure.kind === "ResponseHeaders"
        ? new InternalFailure({ message: "The response could not be encoded." })
        : new InvalidInput({ message: failure.cause.message }),
  };

  // after
  const schemaError = {
    invalid: {
      schema: InvalidInput,
      make: (failure: HttpApiError.HttpApiSchemaError) =>
        new InvalidInput({ message: failure.cause.message }),
    },
    internal: {
      schema: InternalFailure,
      make: () =>
        new InternalFailure({ message: "The response could not be encoded." }),
    },
  };
  ```

  A `make` that reads its failure needs the parameter annotation in a standalone constant (inline in `ActionGroup.make` it is inferred). Policies that branched on `kind === "Payload"` answered `Params`, `Headers` and `Query` as internal; those kinds never occur on action routes, so nothing observable changes.

**`implement` refuses a handler record that lacks an action.** A plain record throws at `implement`; a builder Effect's record fails the adapter layer's build. Before, the missing handler was a defect on the first request for that action. The message is now `Missing handlers for group "<group>": <actions>`. Every adapter also selects its handlers once, when it builds, rather than per request.

- Migrate: nothing, unless a record was deliberately incomplete; the types already required every handler.

### Additions

- `ActionMcp` options are the native `McpServer.layerHttp` / `layerStdio` options minus `protocols`, passed through unchanged: `description`, `websiteUrl`, `icons` and `extensions` now reach the server.
- `Http.openApi(path?)`: the binding's OpenAPI document as one `GET` route, at `<apiPath>/openapi.json` unless a path is given. Replaces `HttpRouter.add("GET", "/api/openapi.json", HttpServerResponse.jsonUnsafe(OpenApi.fromApi(Http.api)))`; pass `"/openapi.json"` to keep a root path.
- `ActionHttpClient.promise(Http, { baseUrl?, token?, fetch? })`, a new subpath `@gjermundgaraba/effect-actions/ActionHttpClient`: `client.<group>.<action>(input)` for every HTTP-served action, resolving with the decoded success. It rejects with what the native `HttpApiClient` fails with: a declared error value (the action's, the policy's, or the binding's surface `errors`), a native `HttpClientError` (unreachable: `response` is `undefined`; or an undeclared status or unreadable body), or a `SchemaError`. `token` is sent as a bearer; `fetch` defaults to the global one, looked up per call; an omitted `baseUrl` keeps routes relative (the page's origin). It replaces hand-written wrappers of `Effect.runSync(HttpApiClient.make(...))`, `FetchHttpClient.Fetch`, a bearer `transformClient` and a `run` that re-throws failures; any classification of statuses into application errors stays with the caller. Other headers go through a wrapping `fetch`.
- `Testing.mcpCall(handler, { url, name, arguments?, headers? })`: one stateless `tools/call`, resolving with `{ isError: false, value }` (the `{ value }` envelope removed) or `{ isError: true, error }` (the error text, parsed as JSON when it is a declared error). It throws for a non-200 answer or a JSON-RPC error; `mcpRequest` still covers those. It replaces test helpers that parse the JSON or event-stream body and unwrap `structuredContent.value` or the `isError` text.

### Effect 4.0.0-rc.117

rc.117 generates MCP tool `outputSchema` differently (a top-level `$ref` is inlined). Every effect-actions tool output is rooted at its `{ value }` object, so published tool schemas are unchanged.
