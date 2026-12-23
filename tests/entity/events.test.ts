import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Logger, Schema } from "effect";
import {
  ClusterError,
  MessageStorage,
  RunnerHealth,
  Runners,
  RunnerStorage,
  Sharding,
  ShardingConfig,
  Snowflake,
} from "effect/cluster";
import { HttpClient, HttpClientRequest } from "effect/http";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionEntity from "../../src/entity/ActionEntity.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as Testing from "../../src/testing/Testing.js";
import * as Webhook from "../../src/webhook/Webhook.js";
import { verify } from "../support/app/authentication.js";
import { CurrentActor } from "../support/app/authorization.js";
import { eventually } from "../support/live.js";
import { Ticked } from "../support/ticked.js";
import { challengeIn, postedTo, secretOf } from "../support/webhook.js";

class Offline extends Schema.TaggedError<
  Offline,
  { readonly brand: unique symbol }
>()("Offline", { issuer: Schema.String }, { httpApiStatus: 503 }) {}

const Principal = Authentication.make("reaching.Principal", CurrentActor, {
  error: Offline,
});

const signIn = Authentication.layer(Principal, verify);

const Ticker = ActionEntity.make("Ticker", [Ticked], {
  authentication: Principal,
  key: ({ room }) => room,
});

const TickerHttp = ActionHttp.make([Ticked], { authentication: Principal });

const failingPolls = (fails: (call: number) => boolean, lasting: boolean) => {
  let calls = 0;

  const runners = Layer.effect(
    Runners.Runners,
    Effect.map(Runners.makeNoop, (noop) =>
      Runners.Runners.of({
        ...noop,
        sendLocal: (options) => {
          const { message } = options;

          if (
            message._tag === "OutgoingRequest" &&
            message.envelope.tag === "ticked/poll"
          ) {
            calls += 1;

            if (fails(calls)) {
              return Effect.fail(
                lasting
                  ? new ClusterError.AlreadyProcessingMessage({
                      envelopeId: message.envelope.requestId,
                      address: message.envelope.address,
                    })
                  : new ClusterError.PersistenceError({
                      cause: new Error("storage down"),
                    })
              );
            }
          }

          return noop.sendLocal(options);
        },
      })
    )
  ).pipe(Layer.provide(Snowflake.layerGenerator));

  return Sharding.layer.pipe(
    Layer.provideMerge(runners),
    Layer.provideMerge(MessageStorage.layerMemory),
    Layer.provide([RunnerStorage.layerMemory, RunnerHealth.layerNoop]),
    Layer.provide(ShardingConfig.layer())
  );
};

interface TickerOptions {
  readonly fails?: (call: number) => boolean;
  readonly lasting?: boolean;
  readonly entityUnavailable?: (call: number) => boolean;
  readonly requestScoped?: boolean;
  readonly entityWebhooks?: boolean;
  readonly notified?: boolean;
}

const makeTicker = ({
  fails = () => false,
  lasting = false,
  entityUnavailable = () => false,
  requestScoped = true,
  entityWebhooks = false,
  notified = true,
}: TickerOptions = {}) => {
  const counted = {
    checks: 0,
    callbacks: 0,
    hooked: 0,
    unhooked: 0,
    verified: 0,
  };

  const ticks: number[] = [];
  const received: Array<{ readonly url: string; readonly body: string }> = [];

  const ticking = Event.implement(
    Ticked,
    {
      notified,
      check: (_input, cursor) =>
        Effect.sync(() => {
          counted.checks += 1;

          return {
            cursor: String(ticks.length),
            events: ticks
              .slice(cursor === null ? ticks.length : Number(cursor))
              .map((at) => ({ data: { at } })),
            nextPoll: "1 second",
          };
        }),
      subscription: () =>
        Effect.acquireRelease(
          Effect.sync(() => {
            counted.hooked += 1;
          }),
          () =>
            Effect.sync(() => {
              counted.unhooked += 1;
            })
        ),
    },
    { authorize: Action.allowAll }
  );

  const receiver = async (request: Request) => {
    const challenge = challengeIn(await request.text());

    counted.callbacks += 1;

    return challenge === undefined
      ? new Response(null, { status: 200 })
      : Response.json({ challenge });
  };

  const entityReceiver = async (request: Request) => {
    const body = await request.text();
    const challenge = challengeIn(body);

    received.push({ url: request.url, body });

    if (challenge === undefined) {
      return new Response(null, { status: 200 });
    }

    return Response.json({
      challenge: request.url.endsWith("/wrong") ? "wrong" : challenge,
    });
  };

  const reached = ActionEntity.reaching(Ticker);

  const edge = Layer.mergeAll(
    ActionHttp.layer(TickerHttp, reached),
    ActionMcp.layerHttp(reached, {
      name: "worker",
      version: "0.0.0",
      authentication: Principal,
      requestScoped,
    })
  ).pipe(
    Layer.provide(signIn),
    Layer.provide(Webhook.layer({ resolveCallbacks: false })),
    Layer.provide(postedTo(receiver))
  );

  const entitySignIn = Authentication.layer(
    Principal,
    ({ credential: token }) => {
      counted.verified += 1;

      return entityUnavailable(counted.verified)
        ? Effect.fail(new Offline({ issuer: "auth.example.com" }))
        : verify({ credential: token });
    }
  );

  const entities = ActionEntity.layer(Ticker, ticking, {
    services: entityWebhooks
      ? Webhook.layer({ resolveCallbacks: false }).pipe(
          Layer.provide(postedTo(entityReceiver))
        )
      : Layer.empty,
  }).pipe(
    Layer.provideMerge(failingPolls(fails, lasting)),
    Layer.provide(entitySignIn),
    Layer.provideMerge(Event.layerMemory)
  );

  const tick = (at: number) =>
    Effect.andThen(
      Effect.sync(() => ticks.push(at)),
      Effect.flatMap(Event.Events, (events) => events.notify(Ticked))
    );

  return {
    counted,
    ticks,
    tick,
    received,
    server: Testing.layer(edge).pipe(Layer.provideMerge(entities)),
  };
};

const Json = Schema.fromJsonString(Schema.Json);

const asAlice = { headers: { authorization: "Bearer alice" } };

const mcpSent = (method: string, params: ActionMcp.Params) =>
  Effect.flatMap(
    HttpClient.execute(ActionMcp.request(method, params, asAlice)),
    (response) => Effect.flatMap(response.text, Schema.decodeEffect(Json))
  );

const delivery = {
  url: "https://hooks.example.com/alice",
  secret: secretOf(1),
};

const subscribeOverHttp = (
  path: "subscribe" | "unsubscribe",
  room: string,
  url: string,
  headers: Record<string, string> = asAlice.headers
) =>
  HttpClient.execute(
    HttpClientRequest.post(`/api/events/ticked/${path}`).pipe(
      HttpClientRequest.setHeaders(headers),
      HttpClientRequest.bodyJsonUnsafe({
        input: { room },
        delivery:
          path === "subscribe" ? { url, secret: delivery.secret } : { url },
      })
    )
  );

const carol = "https://hooks.example.com/carol";

const occurrencesIn = (
  received: ReadonlyArray<{ readonly url: string; readonly body: string }>,
  url: string
) =>
  received.filter(
    (each) => each.url === url && each.body.includes('"name":"ticked"')
  );

describe("ActionEntity.reaching's events by webhook", () => {
  it.live(
    "holds a subscription made over HTTP or MCP in the entity its input's key names, which delivers each occurrence and stops at the unsubscribe, the surface's own Webhook.layer holding none",
    () => {
      const { counted, tick, received, server } = makeTicker({
        entityWebhooks: true,
      });

      return Effect.gen(function* () {
        const listed = yield* mcpSent("events/list", {});

        const overHttp = yield* subscribeOverHttp(
          "subscribe",
          "a",
          delivery.url
        );

        const overMcp = yield* mcpSent("events/subscribe", {
          name: "ticked",
          arguments: { room: "b" },
          delivery: {
            mode: "webhook",
            url: "https://hooks.example.com/bob",
            secret: delivery.secret,
          },
        });

        yield* subscribeOverHttp("subscribe", "b", carol);

        yield* tick(1);

        yield* eventually(
          () =>
            occurrencesIn(received, delivery.url).length === 1 &&
            occurrencesIn(received, "https://hooks.example.com/bob").length ===
              1 &&
            occurrencesIn(received, carol).length === 1
        );

        const unsubscribed = yield* subscribeOverHttp(
          "unsubscribe",
          "a",
          delivery.url
        );

        yield* tick(2);

        yield* eventually(
          () =>
            occurrencesIn(received, "https://hooks.example.com/bob").length ===
            2
        );

        const unsubscribedOverMcp = yield* mcpSent("events/unsubscribe", {
          name: "ticked",
          arguments: { room: "b" },
          delivery: { mode: "webhook", url: "https://hooks.example.com/bob" },
        });

        yield* eventually(() => counted.unhooked === 2);

        yield* tick(3);

        yield* eventually(() => occurrencesIn(received, carol).length === 3);

        expect(unsubscribedOverMcp).toMatchObject({ result: {} });
        expect(
          occurrencesIn(received, "https://hooks.example.com/bob")
        ).toHaveLength(2);
        expect(listed).toMatchObject({
          result: {
            events: [{ name: "ticked", delivery: ["poll", "webhook"] }],
          },
        });
        expect(overHttp.status).toBe(200);
        expect(yield* overHttp.json).toMatchObject({ cursor: "0" });
        expect(overMcp).toMatchObject({ result: { cursor: "0" } });
        expect(unsubscribed.status).toBe(204);
        expect(occurrencesIn(received, delivery.url)).toHaveLength(1);
        expect(counted.callbacks).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(server));
    }
  );

  it.live(
    "refuses, in an entity holding a Webhook.layer, a webhook subscription to a check source not notified, with Unsupported before any callback, logging why, and serves its polls and unsubscribes",
    () => {
      const { counted, ticks, received, server } = makeTicker({
        entityWebhooks: true,
        notified: false,
      });

      const warnings: string[] = [];

      const logger = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") {
          warnings.push(String(message));
        }
      });

      return Effect.gen(function* () {
        const overHttp = yield* subscribeOverHttp(
          "subscribe",
          "a",
          delivery.url
        );

        const overMcp = yield* mcpSent("events/subscribe", {
          name: "ticked",
          arguments: { room: "a" },
          delivery: { mode: "webhook", ...delivery },
        });

        const unsubscribed = yield* subscribeOverHttp(
          "unsubscribe",
          "a",
          delivery.url
        );

        const hookedBeforePoll = counted.hooked;

        ticks.push(1);

        const polled = yield* HttpClient.execute(
          HttpClientRequest.post("/api/events/ticked").pipe(
            HttpClientRequest.setHeaders(asAlice.headers),
            HttpClientRequest.bodyJsonUnsafe({
              input: { room: "a" },
              cursor: "0",
            })
          )
        );

        expect(overHttp.status).toBe(409);
        expect(yield* overHttp.json).toMatchObject({
          _tag: "SubscriptionError",
          reason: {
            _tag: "Unsupported",
            feature: "deliveryMode",
            value: "webhook",
          },
        });
        expect(overMcp).toMatchObject({
          error: { data: { feature: "deliveryMode", value: "webhook" } },
        });
        expect(yield* unsubscribed.json).toMatchObject({
          reason: { _tag: "NotSubscribed" },
        });
        expect(received).toStrictEqual([]);
        expect(hookedBeforePoll).toBe(0);
        expect(polled.status).toBe(200);
        expect(yield* polled.json).toMatchObject({
          events: [{ data: { at: 1 } }],
        });
        expect(warnings).toStrictEqual([
          expect.stringContaining("mark the source notified"),
          expect.stringContaining("mark the source notified"),
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provide(Layer.provideMerge(server, Logger.layer([logger])))
      );
    }
  );

  it.live(
    "refuses a webhook subscription without a credential at the surface, reaching no entity and sending no callback",
    () => {
      const { counted, received, server } = makeTicker({
        entityWebhooks: true,
      });

      return Effect.gen(function* () {
        const overHttp = yield* subscribeOverHttp(
          "subscribe",
          "a",
          delivery.url,
          {}
        );

        const overMcp = yield* Effect.map(
          HttpClient.execute(
            ActionMcp.request("events/subscribe", {
              name: "ticked",
              arguments: { room: "a" },
              delivery: { mode: "webhook", ...delivery },
            })
          ),
          (response) => response.status
        );

        expect(overHttp.status).toBe(401);
        expect(overMcp).toBe(401);
        expect(counted.verified).toBe(0);
        expect(received).toHaveLength(0);
      }).pipe(Effect.scoped, Effect.provide(server));
    }
  );
});
