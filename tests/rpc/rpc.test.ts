import {
  NodeHttpServer,
  NodeSocket,
  NodeSocketServer,
} from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Logger,
  Redacted,
  Schema,
  SchemaTransformation,
} from "effect";
import { HttpRouter, HttpServer, HttpServerRequest } from "effect/http";
import {
  RpcClient,
  RpcMiddleware,
  RpcSerialization,
  RpcServer,
} from "effect/rpc";
import { SocketServer } from "effect/socket";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import * as Testing from "../../src/testing/Testing.js";
import { authenticate, verify } from "../support/app/authentication.js";
import { CurrentActor } from "../support/app/authorization.js";
import { Login } from "../support/app/binding.js";
import {
  Double,
  GetUser,
  RenameUser,
  Status,
  UserNotFound,
  WhoAmI,
} from "../support/app/contracts.js";
import { double, status, userActions } from "../support/app/handlers.js";
import { Users } from "../support/app/users.js";
import { sendRawNdjson, valueOrSquashedCause } from "../support/requests.js";
import { rpcRoutes, signedInAs } from "../support/rpc.js";

const Rpc = ActionRpc.make([Status, GetUser, RenameUser, Double, WhoAmI], {
  authentication: Login,
});

const routes = rpcRoutes(
  ActionRpc.layer(Rpc, [status, userActions, double])
).pipe(Layer.provide(authenticate));

const inMemoryProtocolTo = <E, R>(
  server: Layer.Layer<never, E, R>,
  serialization: Layer.Layer<RpcSerialization.RpcSerialization> = RpcSerialization.layerNdjson
) =>
  RpcClient.layerProtocolHttp({ url: "/rpc" }).pipe(
    Layer.provide(serialization),
    Layer.provide(Testing.layer(server))
  );

const withClient = <A, E, R>(
  program: (client: ActionRpc.Client<typeof Rpc>) => Effect.Effect<A, E, R>
) =>
  Effect.flatMap(ActionRpc.client(Rpc), program).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.provideMerge(inMemoryProtocolTo(routes), Users.layerMemory)
    )
  );

const internalServerErrorDefect = new Error("Internal server error");

describe("ActionRpc over the HTTP protocol", () => {
  it.effect("refuses an unknown token with the verifier's own refusal", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        withClient((client) => client.whoAmI().pipe(signedInAs("mallory")))
      );

      expect(error).toBeInstanceOf(Action.Unauthenticated);
      expect(error).toMatchObject({ message: "Unknown demo token." });
    })
  );
});

describe("ActionRpc refusals, in order", () => {
  it.effect(
    "answers input that does not decode, or holds an undeclared field, with InvalidInput and its issues, after authentication",
    () =>
      Effect.gen(function* () {
        const { exits } = yield* sendRawNdjson(
          [
            { tag: "renameUser", payload: { id: "1", name: "" } },
            { tag: "getUser", payload: { id: "1", extra: true } },
          ],
          "alice"
        );

        const [short, extra] = exits.map(valueOrSquashedCause);

        expect(short).toBeInstanceOf(Action.InvalidInput);
        expect(short).toMatchObject({ issues: [{ path: ["name"] }] });
        expect(extra).toBeInstanceOf(Action.InvalidInput);
        expect(extra).toMatchObject({ issues: [{ path: ["extra"] }] });
      }).pipe(
        Effect.provide(
          Layer.provideMerge(Testing.layer(routes), Users.layerMemory)
        )
      )
  );

  it.effect(
    "decodes no input of a protected rpc whose message is not authenticated",
    () => {
      let decoded = 0;

      const CountedDecoding = Schema.String.pipe(
        Schema.decodeTo(
          Schema.String,
          SchemaTransformation.transform({
            decode: (name: string) => {
              decoded += 1;

              return name;
            },
            encode: (name: string) => name,
          })
        )
      );

      const Greet = Action.make("greet", {
        description: "Echo a name.",
        input: { name: CountedDecoding },
        success: Schema.String,
        readOnly: true,
        caller: CurrentActor,
      });

      const greet = Action.implement(
        Greet,
        ({ name }) => Effect.succeed(name),
        {
          authorize: Action.allowAll,
        }
      );

      const server = rpcRoutes(
        ActionRpc.layer(
          ActionRpc.make([Greet], { authentication: Login }),
          greet
        )
      ).pipe(Layer.provide(authenticate));

      return Effect.gen(function* () {
        const anonymous = yield* sendRawNdjson([
          { tag: "greet", payload: { name: "Ada" } },
        ]);

        const before = decoded;

        const signed = yield* sendRawNdjson(
          [{ tag: "greet", payload: { name: "Ada" } }],
          "alice"
        );

        expect(anonymous.exits.map(valueOrSquashedCause)).toStrictEqual([
          new Action.Unauthenticated({
            message: "A bearer token is required.",
          }),
        ]);
        expect(before).toBe(0);
        expect(signed.exits.map(valueOrSquashedCause)).toStrictEqual(["Ada"]);
        expect(decoded).toBe(1);
      }).pipe(Effect.provide(Testing.layer(server)));
    }
  );
});

const serving = (
  serialization: Layer.Layer<RpcSerialization.RpcSerialization>
) =>
  rpcRoutes(
    ActionRpc.layer(Rpc, [status, userActions, double]),
    serialization
  ).pipe(Layer.provide(authenticate));

describe("ActionRpc serializations", () => {
  it.effect.each([
    ["json", RpcSerialization.layerJson],
    ["ndjson", RpcSerialization.layerNdjson],
    ["jsonRpc", RpcSerialization.layerJsonRpc()],
    ["ndJsonRpc", RpcSerialization.layerNdJsonRpc()],
    [
      "jsonRpc of its own content type",
      RpcSerialization.layerJsonRpc({ contentType: "application/custom" }),
    ],
    ["schema-binary", RpcSerialization.layerSchemaBinary()],
    [
      "schema-binary fingerprinting its payloads",
      RpcSerialization.layerSchemaBinary({ fingerprintPayloads: true }),
    ],
  ] as const)("serves %s", ([, serialization]) =>
    Effect.gen(function* () {
      const client = yield* ActionRpc.client(Rpc);

      const doubled = yield* client
        .double({ value: 21 })
        .pipe(signedInAs("alice"));

      const missing = yield* Effect.flip(
        client.getUser({ id: "9" }).pipe(signedInAs("alice"))
      );

      expect(doubled).toBe(42);
      expect(missing).toBeInstanceOf(UserNotFound);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.provideMerge(
          inMemoryProtocolTo(serving(serialization), serialization),
          Users.layerMemory
        )
      )
    )
  );
});

const Crashy = Action.make("crashy", {
  description: "Dies.",
  readOnly: true,
  caller: Action.Anyone,
});

const crashy = Action.implement(Crashy, () =>
  Effect.die(new Error("db password hunter2"))
);

describe("ActionRpc internal errors", () => {
  it.effect(
    "answers what the verifier or a layer middleware fails with undeclared, or throws, generically, each its own request's",
    () => {
      const logged: string[] = [];

      class Boom extends RpcMiddleware.Service<Boom>()("rpc-test/Boom") {}

      const Guarded = ActionRpc.make([WhoAmI, Status], {
        authentication: Login,
      });

      const server = rpcRoutes(
        ActionRpc.layer(Guarded, [userActions, status], { middleware: [Boom] })
      ).pipe(
        Layer.provide([
          Layer.succeed(Boom, (effect, { headers }) => {
            if (headers["x-throw"] !== undefined) {
              throw new Error("thrown secret");
            }

            return headers["x-boom"] === undefined
              ? effect
              : Effect.die(new Error("middleware secret"));
          }),
          Authentication.layer(
            Login,
            // @ts-expect-error -- The failure under test: a verifier failing with an error it does not declare.
            ({
              credential: token,
            }: {
              readonly credential: Redacted.Redacted;
            }) =>
              Redacted.value(token) === "broken"
                ? Effect.fail(new UserNotFound({ id: "verifier secret" }))
                : verify({ credential: token })
          ),
        ])
      );

      return Effect.gen(function* () {
        const { text, exits } = yield* sendRawNdjson(
          [
            { tag: "whoAmI", payload: {} },
            { tag: "status", payload: {}, headers: [["x-boom", "1"]] },
            { tag: "status", payload: {}, headers: [["x-throw", "1"]] },
            { tag: "status", payload: {} },
          ],
          "broken"
        );

        expect(exits.map(valueOrSquashedCause)).toStrictEqual([
          internalServerErrorDefect,
          internalServerErrorDefect,
          internalServerErrorDefect,
          { service: "effect-actions", users: 2 },
        ]);
        expect(text).not.toContain("secret");
        expect(logged).toStrictEqual([
          expect.stringContaining("UserNotFound"),
          expect.stringContaining("middleware secret"),
          expect.stringContaining("thrown secret"),
        ]);
      }).pipe(
        Effect.provide(
          Layer.provideMerge(
            Layer.provideMerge(Testing.layer(server), Users.layerMemory),
            Logger.layer([
              Logger.make(({ cause }) => {
                logged.push(Cause.pretty(cause));
              }),
            ])
          )
        )
      );
    }
  );
});

it.effect(
  "answers a protected rpc with the error its verifier declares, and a public one without verifying",
  () => {
    class Caller extends Context.Service<Caller, { readonly id: string }>()(
      "rpc-test/Caller"
    ) {
      static principal(caller: typeof Caller.Service) {
        return caller.id;
      }
    }

    class Offline extends Schema.TaggedError<
      Offline,
      { readonly brand: unique symbol }
    >()("Offline", {
      retryAfter: Schema.Finite,
    }) {}

    const Checked = Authentication.make("rpc-test.Checked", Caller, {
      error: Offline,
    });

    const Secret = Action.make("secret", {
      description: "Reads what only a caller may",
      readOnly: true,
      caller: Caller,
      success: Schema.String,
    });

    const Open = Action.make("open", {
      description: "Reads what anyone may",
      readOnly: true,
      caller: Action.Anyone,
      success: Schema.String,
    });

    const Guarded = ActionRpc.make([Secret, Open], { authentication: Checked });

    const apps = [
      Action.implement(Secret, () => Effect.map(Caller, ({ id }) => id), {
        authorize: Action.allowAll,
      }),
      Action.implement(Open, () => Effect.succeed("open")),
    ];

    const server = rpcRoutes(ActionRpc.layer(Guarded, apps)).pipe(
      Layer.provide(
        Authentication.layer(Checked, () =>
          Effect.fail(new Offline({ retryAfter: 30 }))
        )
      )
    );

    return Effect.gen(function* () {
      const client = yield* ActionRpc.client(Guarded);

      expect(
        yield* Effect.flip(client.secret().pipe(signedInAs("down")))
      ).toStrictEqual(new Offline({ retryAfter: 30 }));
      expect(yield* client.open().pipe(signedInAs("down"))).toBe("open");
    }).pipe(Effect.scoped, Effect.provide(inMemoryProtocolTo(server)));
  }
);

describe("ActionRpc selection", () => {
  it.effect(
    "serves the listed actions only, owing no provider when none is protected",
    () =>
      Effect.gen(function* () {
        const selected = rpcRoutes(
          ActionRpc.layer(Rpc, [status, userActions, double], {
            contracts: [Status],
          })
        );

        const [up, unserved] = yield* Effect.gen(function* () {
          const client = yield* ActionRpc.client(Rpc);

          return yield* Effect.all([
            client.status(),
            Effect.exit(client.double({ value: 1 })),
          ]);
        }).pipe(Effect.scoped, Effect.provide(inMemoryProtocolTo(selected)));

        expect(up.service).toBe("effect-actions");
        expect(
          Exit.isFailure(unserved) && Cause.pretty(unserved.cause)
        ).toContain("Unknown request tag");
      }).pipe(Effect.provide(Users.layerMemory))
  );
});

class Tenant extends Context.Service<Tenant, string>()("rpc-test/Tenant") {}

class RateLimited extends Schema.TaggedError<
  RateLimited,
  { readonly brand: unique symbol }
>()("RateLimited", {
  retryAfter: Schema.Finite,
}) {}

const TenantName = Action.make("tenantName", {
  description: "Name the request's tenant.",
  readOnly: true,
  caller: Action.Anyone,
  success: Schema.String,
});

const tenantName = Action.implement(TenantName, () => Tenant);

class ResolveTenant extends RpcMiddleware.Service<
  ResolveTenant,
  { provides: Tenant }
>()("rpc-test/ResolveTenant") {}

class LimitOnXLimitHeader extends RpcMiddleware.Service<LimitOnXLimitHeader>()(
  "rpc-test/Limit",
  {
    error: RateLimited,
  }
) {}

const resolveTenant = Layer.succeed(ResolveTenant, (effect, { headers }) =>
  Effect.provideService(effect, Tenant, headers["x-tenant"] ?? "default")
);

const limit = Layer.succeed(LimitOnXLimitHeader, (effect, { headers }) =>
  headers["x-limit"] === undefined
    ? effect
    : Effect.fail(new RateLimited({ retryAfter: 30 }))
);

describe("ActionRpc layer middleware", () => {
  const Limited = ActionRpc.make([TenantName], { error: RateLimited });

  it.effect(
    "provides a request service, and fails with the binding's error, which the client decodes",
    () =>
      Effect.gen(function* () {
        const server = rpcRoutes(
          ActionRpc.layer(Limited, tenantName, {
            middleware: [ResolveTenant, LimitOnXLimitHeader],
          })
        ).pipe(Layer.provide([resolveTenant, limit]));

        const [acme, fallback, limited] = yield* Effect.gen(function* () {
          const client = yield* ActionRpc.client(Limited);

          return yield* Effect.all([
            client
              .tenantName()
              .pipe(RpcClient.withHeaders({ "x-tenant": "acme" })),
            client.tenantName(),
            Effect.flip(
              client
                .tenantName()
                .pipe(RpcClient.withHeaders({ "x-limit": "1" }))
            ),
          ]);
        }).pipe(Effect.scoped, Effect.provide(inMemoryProtocolTo(server)));

        expect([acme, fallback]).toStrictEqual(["acme", "default"]);
        expect(limited).toBeInstanceOf(RateLimited);
        expect(limited).toMatchObject({ retryAfter: 30 });
      })
  );

  it.effect(
    "takes a request service from the router's request context, as an HTTP route does",
    () =>
      Effect.gen(function* () {
        const server = rpcRoutes(ActionRpc.layer(Limited, tenantName)).pipe(
          HttpRouter.provideRequest(Layer.succeed(Tenant, "router"))
        );

        const answer = yield* Effect.flatMap(
          ActionRpc.client(Limited),
          (client) => client.tenantName()
        ).pipe(Effect.scoped, Effect.provide(inMemoryProtocolTo(server)));

        expect(answer).toBe("router");
      })
  );

  it.effect(
    "runs authentication, the middleware, the first listed innermost, decoding, the authorizer, then the handler",
    () =>
      Effect.gen(function* () {
        const seen: string[] = [];

        const note = (step: string) =>
          Effect.sync(() => {
            seen.push(step);
          });

        const Noted = Action.make("noted", {
          description: "Echo a name.",
          input: { name: Schema.String.check(Schema.isMinLength(1)) },
          success: Schema.String,
          readOnly: true,
          caller: CurrentActor,
        });

        const noted = Action.implement(
          Noted,
          ({ name }) => Effect.as(note("handler"), name),
          {
            authorize: () => note("authorize"),
          }
        );

        class Inner extends RpcMiddleware.Service<Inner>()("rpc-test/Inner") {}

        class Outer extends RpcMiddleware.Service<Outer>()("rpc-test/Outer") {}

        const server = rpcRoutes(
          ActionRpc.layer(
            ActionRpc.make([Noted], { authentication: Login }),
            noted,
            {
              middleware: [Inner, Outer],
            }
          )
        ).pipe(
          Layer.provide([
            Layer.succeed(Inner, (effect) =>
              Effect.andThen(note("inner"), effect)
            ),
            Layer.succeed(Outer, (effect) =>
              Effect.andThen(note("outer"), effect)
            ),
            Authentication.layer(Login, ({ credential: token }) =>
              Effect.andThen(
                note("authenticate"),
                verify({ credential: token })
              )
            ),
          ])
        );

        const { exits } = yield* sendRawNdjson(
          [
            { tag: "noted", payload: { name: "Ada" } },
            { tag: "noted", payload: { name: "" } },
          ],
          "alice"
        ).pipe(Effect.provide(Testing.layer(server)));

        const [named, invalid] = exits.map(valueOrSquashedCause);

        expect(named).toBe("Ada");
        expect(invalid).toBeInstanceOf(Action.InvalidInput);

        expect(seen).toStrictEqual([
          "authenticate",
          "outer",
          "inner",
          "authorize",
          "handler",
          "authenticate",
          "outer",
          "inner",
        ]);
      })
  );
});

describe("ActionRpc over a WebSocket", () => {
  const Socketed = ActionRpc.make([Status, WhoAmI, Crashy], {
    authentication: Login,
  });

  const server = HttpRouter.serve(
    ActionRpc.layer(Socketed, [status, userActions, crashy]).pipe(
      Layer.provide(RpcServer.layerProtocolWebsocket({ path: "/rpc" })),
      Layer.provide(RpcSerialization.layerJson),
      Layer.provide(authenticate)
    ),
    { disableLogger: true, disableListenLog: true }
  ).pipe(Layer.provideMerge(NodeHttpServer.layerTest));

  const overSocket = <A, E, R>(
    program: (
      client: ActionRpc.Client<typeof Socketed>
    ) => Effect.Effect<A, E, R>
  ) =>
    HttpServer.addressFormattedWith((address) =>
      Effect.flatMap(ActionRpc.client(Socketed), program).pipe(
        Effect.scoped,
        Effect.provide(
          RpcClient.layerProtocolSocket().pipe(
            Layer.provide(
              NodeSocket.layerWebSocket(
                `${address.replace(/^http/u, "ws")}/rpc`
              )
            ),
            Layer.provide(RpcSerialization.layerJson)
          )
        )
      )
    ).pipe(Effect.provide(Layer.provideMerge(server, Users.layerMemory)));

  it.effect(
    "authenticates each message by its own token, several callers on one connection",
    () =>
      Effect.map(
        overSocket((client) =>
          Effect.all([
            client.whoAmI().pipe(signedInAs("alice")),
            Effect.flip(client.whoAmI()),
            client.whoAmI().pipe(signedInAs("bob")),
          ])
        ),
        ([alice, anonymous, bob]) => {
          expect(alice).toStrictEqual({ id: "alice", tenantId: "acme" });
          expect(anonymous).toBeInstanceOf(Action.Unauthenticated);
          expect(bob).toStrictEqual({ id: "bob", tenantId: "other" });
        }
      )
  );
});

describe("ActionRpc over a socket server", () => {
  it.effect(
    "gives a verifier reading the request one holding the message's headers, as no socket gives one",
    () =>
      Effect.gen(function* () {
        const tenanted = ActionRpc.layer(Rpc, [status, userActions]).pipe(
          Layer.provide(RpcServer.layerProtocolSocketServer),
          Layer.provide(RpcSerialization.layerNdjson),
          Layer.provide(
            Authentication.layer(Login, ({ credential: token }) =>
              Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
                Effect.map(verify({ credential: token }), (actor) => ({
                  ...actor,
                  tenantId: request.headers["x-tenant"] ?? "none",
                }))
              )
            )
          ),
          Layer.provideMerge(
            NodeSocketServer.layer({ host: "127.0.0.1", port: 0 })
          )
        );

        const answers = yield* Effect.gen(function* () {
          const { address } = yield* SocketServer.SocketServer;
          const port = "port" in address ? address.port : 0;

          return yield* Effect.flatMap(ActionRpc.client(Rpc), (client) =>
            Effect.all([
              client
                .whoAmI()
                .pipe(
                  signedInAs("alice"),
                  RpcClient.withHeaders({ "x-tenant": "a" })
                ),
              client
                .whoAmI()
                .pipe(
                  signedInAs("bob"),
                  RpcClient.withHeaders({ "x-tenant": "b" })
                ),
              client.whoAmI().pipe(signedInAs("bob")),
            ])
          ).pipe(
            Effect.scoped,
            Effect.provide(
              RpcClient.layerProtocolSocket().pipe(
                Layer.provide(NodeSocket.layerNet({ host: "127.0.0.1", port })),
                Layer.provide(RpcSerialization.layerNdjson)
              )
            )
          );
        }).pipe(
          Effect.provide(Layer.provideMerge(tenanted, Users.layerMemory))
        );

        expect(answers).toStrictEqual([
          { id: "alice", tenantId: "a" },
          { id: "bob", tenantId: "b" },
          { id: "bob", tenantId: "none" },
        ]);
      })
  );
});

describe("ActionRpc over a protocol passing values", () => {});
