# Authentication failure modes

What you see when something is wrong, and the fix: compiler diagnostics and errors the library does not word. Search for a fragment of the message. A message the library throws says its fix itself. Tasks: [Authentication.md](Authentication.md), [Authentication-advanced.md](Authentication-advanced.md).

## Types and startup

- `Provider<CurrentUser, "notes-service.Login">` among a layer's requirements, `Type 'Provider<...>' is not assignable to type 'never'` at `Layer.launch` or `NodeRuntime.runMain`, or `Expected 2 arguments, but got 1` at a web handler's `handler(request)`: a layer serving protected actions requires the provider of the descriptor it names, and nothing else satisfies it, neither the identity nor another descriptor's provider. Provide it, `Layer.provide(authenticate)` ([Verify credentials](Authentication.md#verify-credentials)).
- `Property 'authentication' is missing`, or `No overload matches this call` with `"Protected actions take options naming their authentication"` or `"Authentication descriptor does not cover every protected action"`, at `ActionHttp.make`, `ActionRpc.make`, `ActionEntity.make` or `ActionMcp.layerHttp`: a protected action is served and no descriptor is named. Give `{ authentication: Login }` ([Declare how callers sign in](Authentication.md#declare-how-callers-sign-in)).
- `Property 'principal' is missing` at `Authentication.make` or on a protected action with an `idempotencyKey` means the caller service needs a stable id function. Move the former descriptor option onto the service as `static principal(user: User) { return user.id }` ([Declare how callers sign in](Authentication.md#declare-how-callers-sign-in)).
- `Type 'Other' is not assignable to type 'CurrentUser'` under `Descriptor<…>`, at `authentication`: the descriptor authenticates another identity than the action's `caller`. Name the descriptor made for the caller's identity service.
- `is not assignable to type 'Forbidden | Unauthenticated | Unavailable'` at the verifier. Use a refusal for a rejected credential, `Action.Unavailable` for an outage, or declare the error in the descriptor's `error`. If the diagnostic names a missing identity field, return the full identity.
- `Request<"Requires", WorkspaceHeader>` still owed although its middleware's layer is provided: it is in one `Layer.provide([...])` array with the provider, and an array's layers provide to the routes, not to one another. Provide it in a later `Layer.provide` of its own ([Read request context in a verifier](Authentication-advanced.md#read-request-context-in-a-verifier)).

## Signing in

- An MCP client reports `Protected resource … does not match expected …` and requests no token: the published `protectedResource.resource` is neither the endpoint's public URL nor its origin. Give one of them.

## Scopes

- `Schema validation failed` thrown by `new Action.Forbidden({ scopes })`: a scope is no OAuth scope token, being empty or holding a space, `"`, `\` or a character outside printable ASCII. Give each scope as its own element.
- An MCP client reports `InsufficientScopeError` instead of re-authorizing: it has no OAuth provider configured. Configure one, or grant the scope up front.
