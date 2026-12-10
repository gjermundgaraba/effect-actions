import { expectTypeOf } from "@effect/vitest";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import type { Scope } from "effect";
import type { HttpRouter } from "effect/http";
import { HttpApiSecurity } from "effect/http-api";
import type { HttpApiMiddleware } from "effect/http-api";

import * as Authentication from "../../src/authentication/Authentication.js";
import type { SecurityMiddleware } from "../../src/authentication/provider.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import * as Testing from "../../src/testing/Testing.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import { authenticate } from "../support/app/authentication.js";
import { actors, CurrentActor } from "../support/app/authorization.js";
import { Login } from "../support/app/binding.js";
import { Double, Status } from "../support/app/contracts.js";

declare const erasedImplementation: Action.Implementation<
  Action.Any,
  never,
  never,
  never
>;

class Stranger extends Context.Service<Stranger, string>()(
  "auth-types/Stranger"
) {}

class Permissions extends Context.Service<Permissions, ReadonlySet<string>>()(
  "auth-types/Permissions"
) {}

const handlers = {
  status: () => Effect.succeed({ service: "pins", users: 0 }),
  double: ({ value }: { readonly value: number }) => Effect.succeed(value * 2),
};

const appNotReadingIdentity = Action.implement([Status, Double], handlers, {
  authorize: Action.allowAll,
});

const guardedByStartupPermissions = Action.implement(
  [Status, Double],
  handlers,
  {
    authorize: Effect.map(
      Permissions,
      (permissions) => () =>
        permissions.has("double")
          ? Effect.void
          : Effect.fail(new Action.Forbidden())
    ),
  }
);

const run = async <A, E>(layer: Layer.Layer<A, E>) => {
  await Effect.runPromise(Effect.void.pipe(Effect.provide(layer)));
};

const bindPublic = <
  const A extends ReadonlyArray<
    Action.Any & { readonly caller: typeof Action.Anyone }
  >,
>(
  actions: A
) => ActionHttp.make(actions);

export const declarationTypes = () => {
  // @ts-expect-error -- A contract states who may call it.
  Action.make("unclassified", { description: "x", readOnly: true });
  Action.make("classified", {
    description: "x",
    readOnly: true,
    caller: Action.Anyone,
  });

  // @ts-expect-error -- A protected binding names how its identity is verified.
  ActionHttp.make([Double]);
  ActionHttp.make([Double], { authentication: Login });

  expectTypeOf(bindPublic([Status]).actions).toEqualTypeOf<
    readonly [typeof Status]
  >();

  const wrong = Authentication.make("auth-types.Wrong", Stranger, {
    principal: (stranger) => stranger,
  });

  const Either = Authentication.make("auth-types.Either", Stranger, {
    principal: (stranger) => stranger,
    security: {
      session: HttpApiSecurity.apiKey({ in: "cookie", key: "session" }),
      basic: HttpApiSecurity.basic,
      bearer: HttpApiSecurity.bearer,
    },
  });

  Authentication.layer(
    Either,
    (presented) => {
      expectTypeOf(presented).toEqualTypeOf<
        | { readonly scheme: "session"; readonly credential: Redacted.Redacted }
        | {
            readonly scheme: "basic";
            readonly credential: HttpApiSecurity.Credentials;
          }
        | { readonly scheme: "bearer"; readonly credential: Redacted.Redacted }
      >();

      return Effect.succeed("s");
    },
    {
      protectedResource: {
        resource: "https://a.example",
        authorizationServers: ["https://as"],
      },
    }
  );

  const Keys = Authentication.make("auth-types.Keys", Stranger, {
    principal: (stranger) => stranger,
    security: {
      session: HttpApiSecurity.apiKey({ in: "cookie", key: "session" }),
      key: HttpApiSecurity.apiKey({ in: "header", key: "x-api-key" }),
    },
  });

  Authentication.layer(Keys, () => Effect.succeed("s"), {
    // @ts-expect-error -- Only a record holding Bearer publishes a resource.
    protectedResource: {
      resource: "https://a.example",
      authorizationServers: ["https://as"],
    },
  });
  Authentication.make("auth-types.Lone", Stranger, {
    principal: (stranger) => stranger,
    // @ts-expect-error -- A lone scheme, not a record naming it.
    security: HttpApiSecurity.bearer,
  });
  Authentication.make("auth-types.None", Stranger, {
    principal: (stranger) => stranger,
    // @ts-expect-error -- No scheme.
    security: {},
  });

  Authentication.make("auth-types.Principal", Stranger, {
    principal: (stranger) => {
      expectTypeOf(stranger).toEqualTypeOf<string>();

      return stranger;
    },
  });
  // @ts-expect-error -- A descriptor names its identity's principal.
  Authentication.make("auth-types.Unnamed", Stranger);
  // @ts-expect-error -- Options without a principal.
  Authentication.make("auth-types.Unkeyed", Stranger, {
    security: { basic: HttpApiSecurity.basic },
  });
  Authentication.make("auth-types.NumberPrincipal", Stranger, {
    // @ts-expect-error -- A principal is a string.
    principal: () => 1,
  });

  const Session = Authentication.make("auth-types.Session", Stranger, {
    principal: (stranger) => stranger,
    security: {
      session: HttpApiSecurity.apiKey({ in: "cookie", key: "session" }),
    },
  });

  Authentication.layer(Session, ({ credential: session }) => {
    expectTypeOf(session).toEqualTypeOf<Redacted.Redacted>();

    return Effect.succeed(Redacted.value(session));
  });

  const Basic = Authentication.make("auth-types.Basic", Stranger, {
    principal: (stranger) => stranger,
    security: { basic: HttpApiSecurity.basic },
  });

  Authentication.layer(Basic, ({ credential: credentials }) => {
    expectTypeOf(credentials).toEqualTypeOf<HttpApiSecurity.Credentials>();

    return Effect.succeed(credentials.username);
  });

  const maybeBasic: Authentication.Options<string> & {
    readonly security?: { readonly basic: typeof HttpApiSecurity.basic };
  } = { principal: (stranger) => stranger };

  const MaybeBearer = Authentication.make(
    "auth-types.Maybe",
    Stranger,
    maybeBasic
  );

  Authentication.layer(MaybeBearer, (presented) => {
    expectTypeOf(presented).toEqualTypeOf<{
      readonly scheme: string;
      readonly credential: HttpApiSecurity.Credentials | Redacted.Redacted;
    }>();

    return Effect.succeed("s");
  });

  const typo = {
    principal: (stranger: string) => stranger,
    securty: HttpApiSecurity.basic,
  };

  // @ts-expect-error -- No option `securty`.
  Authentication.make("auth-types.Typo", Stranger, typo);

  Authentication.layer(Session, () => Effect.succeed("s"), {
    // @ts-expect-error -- Only a Bearer scheme publishes an OAuth protected resource: a cookie names none.
    protectedResource: {
      resource: "https://a.example",
      authorizationServers: ["https://as"],
    },
  });

  Authentication.layer(Session, () => Effect.succeed("s"), {
    // @ts-expect-error -- `keys` names only the descriptor's schemes.
    keys: { sesion: "__Secure-session" },
  });

  const keysFromConfig = Authentication.layer(
    Session,
    Effect.gen(function* () {
      yield* Permissions;

      return {
        verify: () => Effect.succeed("s"),
        keys: { session: yield* Stranger.useSync((name) => name) },
      };
    })
  );

  expectTypeOf<Layer.Services<typeof keysFromConfig>>().toEqualTypeOf<
    Permissions | Stranger
  >();

  // @ts-expect-error -- A descriptor of another identity does not cover the contract.
  ActionHttp.make([Double], { authentication: wrong });

  // @ts-expect-error -- A protected MCP endpoint names its authentication too.
  ActionMcp.layerHttp(appNotReadingIdentity, {
    name: "missing",
    version: "0",
    contracts: [Double],
  });
  ActionMcp.layerHttp(appNotReadingIdentity, {
    name: "named",
    version: "0",
    contracts: [Double],
    authentication: Login,
  });

  const wrongOptions = {
    name: "wrong",
    version: "0",
    contracts: [Double],
    authentication: wrong,
  };

  // @ts-expect-error -- A protected MCP endpoint names a descriptor of the contract's identity.
  ActionMcp.layerHttp(appNotReadingIdentity, wrongOptions);

  ActionMcp.layerHttp(erasedImplementation, {
    name: "erased",
    version: "0",
    authentication: Login,
  });
};

export const providerTypes = () => {
  const routes = ActionHttp.layer(
    ActionHttp.make([Double], { authentication: Login }),
    appNotReadingIdentity
  );

  // @ts-expect-error -- Neither a caller nor a verifier is supplied.
  void run(Testing.layer(routes));
  void run(Testing.layer(routes.pipe(Layer.provide(authenticate))));

  void run(
    // @ts-expect-error -- A startup identity cannot stand in for the verifier, around the program.
    Testing.layer(routes).pipe(
      Layer.provide(Layer.succeed(CurrentActor, actors.alice))
    )
  );
  void run(
    // @ts-expect-error -- A startup identity provided to the routes cannot stand in for the verifier either.
    Testing.layer(
      routes.pipe(Layer.provide(Layer.succeed(CurrentActor, actors.alice)))
    )
  );

  const OtherLogin = Authentication.make(
    "auth-types.OtherLogin",
    CurrentActor,
    { principal: (actor) => actor.id }
  );

  const other = Authentication.layer(OtherLogin, () =>
    Effect.succeed(actors.alice)
  );

  // @ts-expect-error -- Another descriptor's verifier of the same identity is not this binding's.
  void run(Testing.layer(routes.pipe(Layer.provide(other))));

  const otherRoutes = ActionHttp.layer(
    ActionHttp.make([Double], { authentication: OtherLogin }),
    appNotReadingIdentity
  );

  void run(Testing.layer(otherRoutes.pipe(Layer.provide(other))));
};

export const selectionTypes = () => {
  ActionMcp.layerHttp<
    typeof appNotReadingIdentity,
    { readonly contracts: readonly [typeof Status] }
  >(
    appNotReadingIdentity,
    // @ts-expect-error -- The selection the type argument states is absent.
    { name: "lie", version: "0" }
  );
  ActionMcp.layerHttp<
    typeof appNotReadingIdentity,
    { readonly contracts: readonly [typeof Status] }
  >(appNotReadingIdentity, {
    name: "selected",
    version: "0",
    contracts: [Status],
  });

  const inProcessCallOwingCaller = Effect.flatMap(
    Action.client(appNotReadingIdentity, { contracts: [Double] }),
    (client) => client.double({ value: 2 })
  ).pipe(Effect.scoped);

  expectTypeOf<
    Effect.Services<typeof inProcessCallOwingCaller>
  >().toEqualTypeOf<CurrentActor>();
  // @ts-expect-error -- The contract's identity is owed per call.
  void Effect.runPromise(inProcessCallOwingCaller);
  void Effect.runPromise(
    inProcessCallOwingCaller.pipe(
      Effect.provideService(CurrentActor, actors.alice)
    )
  );

  const toolkit = ActionToolkit.make(appNotReadingIdentity, {
    contracts: [Double],
  });

  const tool = Effect.flatMap(toolkit.toolkit, (tools) =>
    tools.handle("double", { value: 2 })
  ).pipe(Effect.provide(toolkit.layer));

  // @ts-expect-error -- A protected tool's call owes the caller.
  void Effect.runPromise(tool);
  void Effect.runPromise(
    tool.pipe(Effect.provideService(CurrentActor, actors.alice))
  );

  const publicSelection = Action.client(guardedByStartupPermissions, {
    contracts: [Status],
  });

  const publicStatusCall = Effect.flatMap(publicSelection, (client) =>
    client.status()
  ).pipe(Effect.scoped);

  expectTypeOf<
    Effect.Services<typeof publicSelection>
  >().toEqualTypeOf<Scope.Scope>();
  expectTypeOf<Effect.Services<typeof publicStatusCall>>().toBeNever();
  void Effect.runPromise(publicStatusCall);

  expectTypeOf<
    Effect.Services<
      ReturnType<typeof Action.client<typeof guardedByStartupPermissions>>
    >
  >().toEqualTypeOf<Permissions | Scope.Scope>();

  void run(
    Testing.layer(
      ActionHttp.layer(ActionHttp.make([Status]), guardedByStartupPermissions)
    )
  );
  void run(
    Testing.layer(
      ActionMcp.layerHttp(guardedByStartupPermissions, {
        name: "open",
        version: "0",
        contracts: [Status],
      })
    )
  );
};

export const publicReaderTypes = () => {
  const publicHandlerReadingIdentity = Action.implement(
    [Status, Double],
    {
      status: () => Effect.as(CurrentActor, { service: "pins", users: 1 }),
      double: handlers.double,
    },
    { authorize: Action.allowAll }
  );

  const routes = ActionHttp.layer(
    ActionHttp.make([Status, Double], { authentication: Login }),
    publicHandlerReadingIdentity
  ).pipe(Layer.provide(authenticate));

  expectTypeOf<
    HttpRouter.Request.Only<"Requires", Layer.Services<typeof routes>>
  >().toEqualTypeOf<CurrentActor>();
  // @ts-expect-error -- `status` still owes the caller, beside `double`'s authentication.
  void run(Testing.layer(routes));

  const rpc = ActionRpc.layer(
    ActionRpc.make([Status, Double], { authentication: Login }),
    publicHandlerReadingIdentity
  ).pipe(Layer.provide(authenticate));

  expectTypeOf<
    HttpRouter.Request.Only<"Requires", Layer.Services<typeof rpc>>
  >().toEqualTypeOf<CurrentActor>();

  const tools = ActionMcp.layerHttp(publicHandlerReadingIdentity, {
    name: "t",
    version: "0",
    authentication: Login,
  }).pipe(Layer.provide(authenticate));

  expectTypeOf<
    HttpRouter.Request.Only<"Requires", Layer.Services<typeof tools>>
  >().toEqualTypeOf<CurrentActor>();
};

export const securityMiddlewareSpellsEffectsUnexportedMiddlewareMarker = () => {
  expectTypeOf<
    SecurityMiddleware<Stranger>
  >().toExtend<HttpApiMiddleware.AnyId>();

  expectTypeOf<
    HttpApiMiddleware.Provides<SecurityMiddleware<Stranger>>
  >().toEqualTypeOf<Stranger>();

  expectTypeOf<
    HttpApiMiddleware.Requires<SecurityMiddleware<Stranger>>
  >().toEqualTypeOf<never>();
};

const Member = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  permissions: Schema.Array(Schema.Literals(["users:read", "users:write"])),
});

Authentication.make("auth-types.Kept", CurrentActor, {
  principal: (actor) => actor.id,
  schema: Member,
});

Authentication.make("auth-types.Other", CurrentActor, {
  principal: (actor) => actor.id,
  // @ts-expect-error -- A schema of another type than the identity.
  schema: Schema.Struct({ id: Schema.Finite }),
});

Authentication.make("auth-types.Wider", CurrentActor, {
  principal: (actor) => actor.id,
  // @ts-expect-error -- A schema whose type has a field the identity lacks.
  schema: Schema.Struct({ ...Member.fields, team: Schema.String }),
});

Authentication.make("auth-types.Narrower", CurrentActor, {
  principal: (actor) => actor.id,
  // @ts-expect-error -- A schema whose type lacks one of the identity's fields.
  schema: Schema.Struct({
    id: Member.fields.id,
    tenantId: Member.fields.tenantId,
  }),
});
