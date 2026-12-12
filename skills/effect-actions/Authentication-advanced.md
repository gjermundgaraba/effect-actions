# Authentication beyond a bearer token

A verifier reading the request, an API key or a cookie, a route of your own, a policy before authentication, and a refusal outside the router.

Failures: [Authentication-failures.md](Authentication-failures.md).

## Read request context in a verifier

A verifier may read per-request services: the request, or one of your own, such as the workspace a request's header names, which native router middleware provides:

```ts example=kitchen-sink/src/identity/workspace-header.ts
import { Context, Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest } from "effect/http";

export class WorkspaceHeader extends Context.Service<
  WorkspaceHeader,
  Option.Option<string>
>()("tracker/WorkspaceHeader") {}

export const readWorkspaceHeader = HttpRouter.middleware<{
  provides: WorkspaceHeader;
}>()((route) =>
  Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
    Effect.provideService(
      route,
      WorkspaceHeader,
      Option.fromNullishOr(request.headers["x-workspace"])
    )
  )
);
```

The verifier reading it is `authenticate` in [kitchen-sink/src/identity/authenticate.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/identity/authenticate.ts), and `publicRoutes` in [kitchen-sink/src/routes.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/routes.ts) provides the middleware.

## Use a scheme other than Bearer

Name the schemes in `Authentication.Options.security`, a record whose JSDoc says what each scheme gives up; a host accepting several credentials names each, and its verifier switches on the chosen `scheme`. See `Login` in [kitchen-sink/src/identity/Identity.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/identity/Identity.ts) and `authenticate` in [kitchen-sink/src/identity/authenticate.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/identity/authenticate.ts) for a session cookie beside Bearer, and [kitchen-sink/src/admin/Admin.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/admin/Admin.ts) and [kitchen-sink/src/admin/authenticate.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/admin/authenticate.ts) for an API key in a header.

For a cookie covering rpcs over a WebSocket, see [ActionRpc.md](ActionRpc.md#send-request-context-with-a-call). A cookie or header name the deployment decides, such as a cookie a framework prefixes over HTTPS, is still one declaration: the provider names it with `Authentication.LayerOptions.keys`.

## Protect a route of your own

A route of the host's own, such as a download or a WebSocket upgrade, takes `Authentication.protect(descriptor)`, whose rules, authorization and caching included, are on its JSDoc:

```ts example=kitchen-sink/src/attachments/download.ts
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { authorize } from "../identity/authorize.js";
import { CurrentMember, Login } from "../identity/Identity.js";
import { GetAttachment } from "./Attachments.js";
import { AttachmentStore } from "./store.js";

export const download = Layer.unwrap(
  Effect.map(AttachmentStore, (store) =>
    HttpRouter.add(
      "GET",
      "/attachments/:id",
      Effect.gen(function* () {
        yield* authorize(GetAttachment);

        const member = yield* CurrentMember;
        const { id = "" } = yield* HttpRouter.params;
        const { image } = yield* store.get(member.workspace, id);

        return HttpServerResponse.uint8Array(image.data, {
          contentType: image.mimeType,
          headers: {
            "cache-control": "private, max-age=31536000, immutable",
            "content-security-policy": "sandbox",
            "x-content-type-options": "nosniff",
          },
        });
      }).pipe(
        Effect.catchTag("AttachmentNotFound", () =>
          Effect.succeed(HttpServerResponse.empty({ status: 404 }))
        )
      )
    ).pipe(Layer.provide(Authentication.protect(Login).layer))
  )
);
```

[kitchen-sink/test/attachments/attachments.test.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/test/attachments/attachments.test.ts) asserts what it answers.

## Run a request policy before authentication

`RequestPolicy`'s middleware, provided to a route layer, runs before that layer's authentication, so a request from a foreign `Host` or `Origin` is refused 403 before its credential is read, never challenged. [ActionHttp.md](ActionHttp.md#check-host-and-origin) builds and provides it; [kitchen-sink/test/request-policy.test.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/test/request-policy.test.ts) asserts the order. It does not cover the Bearer provider's discovery, which is public and answers before routing, as `Authentication.LayerOptions.protectedResource` says.

## Admit outside the router

Use `Authentication.admit` for requests outside the router, such as a Node `upgrade` request. Pass a web `Request` directly so host-dependent verifiers receive its original URL. The function's JSDoc covers the request services it provides. `Authentication.refusalResponse` renders only a refusal no provider verified, such as a forward-auth check's challenge.
