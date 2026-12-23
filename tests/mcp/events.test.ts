import { describe, expect, it } from "@effect/vitest";
import {
  Effect,
  ErrorReporter,
  Fiber,
  Layer,
  Queue,
  Schema,
  Stream,
} from "effect";
import { Sse } from "effect/encoding";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as Testing from "../../src/testing/Testing.js";
import { verify } from "../support/app/authentication.js";
import { CurrentActor } from "../support/app/authorization.js";
import { Posted, settle } from "../support/events.js";
import { recorder } from "../support/reporter.js";
import { as, initializeParams, sessionRequest } from "../support/requests.js";
import { Json } from "../support/sse.js";
import { transcript } from "../support/stdio-host.js";

const Changed = Event.make("user.changed", {
  description: "A user of your tenant changed.",
  payload: { by: Schema.String },
  caller: CurrentActor,
});

const Login = Authentication.make("events.Login", CurrentActor);

const authenticate = Authentication.layer(Login, verify);

const makeLog = () => {
  const messages: Array<typeof Posted.payload.Type> = [];

  const post = (channel: string, text: string) =>
    Effect.sync(() =>
      messages.push({ id: `m${messages.length + 1}`, channel, text })
    );

  const check = (
    { channel }: typeof Posted.input.Type,
    cursor: string | null
  ) =>
    Effect.sync(() => ({
      cursor: String(messages.length),
      events: messages
        .slice(cursor === null ? messages.length : Number(cursor))
        .values()
        .filter(
          (message) => channel === undefined || message.channel === channel
        )
        .map((data) => ({ eventId: data.id, data }))
        .toArray(),
    }));

  return { post, posted: Event.implement(Posted, { check }) };
};

const changes = Event.implement(
  Changed,
  {
    check: (_input, cursor) =>
      Effect.map(CurrentActor, (actor) => ({
        cursor: "1",
        events:
          cursor === null
            ? []
            : [{ eventId: `by-${actor.id}`, data: { by: actor.id } }],
      })),
  },
  {
    authorize: () =>
      Effect.flatMap(CurrentActor, (actor) =>
        actor.permissions.includes("users:write")
          ? Effect.void
          : Effect.fail(
              new Action.Forbidden({ message: "Requires users:write." })
            )
      ),
  }
);

const Listed = Schema.Struct({
  result: Schema.Struct({
    events: Schema.Array(Schema.Struct({ name: Schema.String })),
  }),
});

const send = (method: string, params: ActionMcp.Params = {}, token?: string) =>
  Effect.flatMap(
    HttpClient.execute(
      ActionMcp.request(method, params, {
        headers:
          token === undefined ? {} : { authorization: `Bearer ${token}` },
      })
    ),
    (response) =>
      Effect.map(response.text, (body) => ({
        status: response.status,
        reply: Schema.decodeSync(Json)(body),
      }))
  );

const framesOf = (
  response: HttpClientResponse.HttpClientResponse,
  count: number
) =>
  response.stream.pipe(
    Stream.decodeText,
    Stream.pipeThroughChannel(Sse.decode()),
    Stream.map((frame) => Schema.decodeSync(Json)(frame.data)),
    Stream.take(count),
    Stream.runCollect
  );

describe("MCP events over HTTP", () => {
  it.effect(
    "advertises the events extension in 2026-07-28 discovery alone, and lists each event with its schemas and delivery",
    () =>
      Effect.gen(function* () {
        const discovered = yield* send("server/discover");

        const initialized = yield* HttpClient.execute(
          HttpClientRequest.fromWeb(
            sessionRequest({ method: "initialize", params: initializeParams })
          )
        ).pipe(Effect.flatMap((response) => response.text));

        const listed = yield* send("events/list");

        expect(discovered.reply).toMatchObject({
          result: {
            capabilities: {
              extensions: {
                "io.modelcontextprotocol/events": { listChanged: false },
              },
            },
          },
        });
        expect(initialized).not.toContain("io.modelcontextprotocol/events");
        expect(listed.reply).toMatchObject({
          result: {
            resultType: "complete",
            events: [
              {
                name: "message.posted",
                description: "A message was posted.",
                delivery: ["poll", "push"],
                inputSchema: { type: "object", properties: { channel: {} } },
                payloadSchema: {
                  type: "object",
                  required: ["id", "channel", "text"],
                },
              },
            ],
          },
        });
      }).pipe(
        Effect.provide(
          Layer.provideMerge(
            Testing.layer(
              ActionMcp.layerHttp(makeLog().posted, {
                name: "events",
                version: "0",
              })
            ),
            Event.layerMemory
          )
        )
      )
  );

  it.effect(
    "lists the event types its `contracts` lists alone, needing no authentication for the others",
    () =>
      Effect.gen(function* () {
        const listed = yield* send("events/list");

        const polled = yield* send("events/poll", {
          name: "user.changed",
          cursor: null,
        });

        expect(
          (yield* Schema.decodeUnknownEffect(Listed)(listed.reply)).result
            .events
        ).toStrictEqual([{ name: "message.posted" }]);
        expect(polled.reply).toMatchObject({ error: { code: -32_023 } });
      }).pipe(
        Effect.provide(
          Layer.provideMerge(
            Testing.layer(
              ActionMcp.layerHttp([makeLog().posted, changes], {
                name: "events",
                version: "0",
                contracts: [Posted],
              })
            ),
            Event.layerMemory
          )
        )
      )
  );

  it.effect(
    "polls from now, then answers what happened since, each occurrence with its cursor",
    () =>
      Effect.gen(function* () {
        const log = makeLog();

        const answers = yield* Effect.gen(function* () {
          const first = yield* send("events/poll", {
            name: "message.posted",
            cursor: null,
          });

          yield* log.post("general", "hello");

          const second = yield* send("events/poll", {
            name: "message.posted",
            arguments: { channel: "general" },
            cursor: "0",
          });

          return [first.reply, second.reply];
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(log.posted, { name: "events", version: "0" })
            )
          )
        );

        expect(answers).toMatchObject([
          {
            result: {
              resultType: "complete",
              events: [],
              cursor: "0",
              truncated: false,
              hasMore: false,
              nextPollMs: 5000,
            },
          },
          {
            result: {
              events: [
                {
                  eventId: "m1",
                  name: "message.posted",
                  data: { id: "m1", channel: "general", text: "hello" },
                  cursor: "1",
                },
              ],
              cursor: "1",
            },
          },
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "pushes active, each occurrence, and every 30 seconds a heartbeat with its cursor, under the request's id",
    () =>
      Effect.gen(function* () {
        const log = makeLog();

        const frames = yield* Effect.gen(function* () {
          const response = yield* HttpClient.execute(
            ActionMcp.request("events/stream", {
              name: "message.posted",
              cursor: null,
            })
          );

          const reading = yield* Effect.forkChild(framesOf(response, 3));

          yield* settle;
          yield* log.post("general", "hello");
          yield* TestClock.adjust("5 seconds");
          yield* TestClock.adjust("25 seconds");

          return yield* Fiber.join(reading);
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(log.posted, { name: "events", version: "0" })
            )
          )
        );

        const subscription = {
          _meta: { "io.modelcontextprotocol/subscriptionId": 1 },
        };

        expect(frames).toMatchObject([
          {
            method: "notifications/events/active",
            params: { cursor: "0", truncated: false, ...subscription },
          },
          {
            method: "notifications/events/event",
            params: {
              eventId: "m1",
              name: "message.posted",
              cursor: "1",
              ...subscription,
            },
          },
          {
            method: "notifications/events/heartbeat",
            params: { cursor: "1", ...subscription },
          },
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );
});

describe("an MCP push stream", () => {
  it.effect(
    "tears its subscription hook down when the client stops reading",
    () =>
      Effect.gen(function* () {
        const held: string[] = [];

        const hooked = Event.implement(Posted, {
          check: () => Effect.succeed({ cursor: "0", events: [] }),
          subscription: () =>
            Effect.acquireRelease(
              Effect.sync(() => held.push("set up")),
              () => Effect.sync(() => held.push("torn down"))
            ),
        });

        const [active] = yield* Effect.scoped(
          Effect.flatMap(
            HttpClient.execute(
              ActionMcp.request("events/stream", { name: "message.posted" })
            ),
            (response) => framesOf(response, 1)
          )
        ).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(hooked, { name: "events", version: "0" })
            )
          )
        );

        yield* settle;

        expect(active).toMatchObject({ method: "notifications/events/active" });
        expect(held).toStrictEqual(["set up", "torn down"]);
      }).pipe(Effect.provide(Event.layerMemory))
  );
});

const streamOf = (
  implementation: typeof makeLog extends () => { posted: infer I } ? I : never
) =>
  Effect.flatMap(
    HttpClient.execute(
      ActionMcp.request("events/stream", { name: "message.posted" })
    ),
    (response) => framesOf(response, 3)
  ).pipe(
    Effect.provide(
      Testing.layer(
        ActionMcp.layerHttp(implementation, { name: "events", version: "0" })
      )
    ),
    Effect.forkChild
  );

describe("an MCP push stream's lifecycle", () => {
  it.effect(
    "reports an upstream's failure as an error, and goes on from where it reached",
    () =>
      Effect.gen(function* () {
        let pages = 0;
        const data = { id: "m1", channel: "general", text: "after the outage" };

        const flaky = Event.implement(Posted, {
          check: () =>
            Effect.suspend(() => {
              pages += 1;

              return pages === 2
                ? Effect.die(new Error("The upstream answered 503."))
                : Effect.succeed({
                    cursor: String(pages),
                    events: pages === 3 ? [{ eventId: data.id, data }] : [],
                  });
            }),
        });

        const reading = yield* streamOf(flaky);

        yield* settle;
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("5 seconds");

        expect(yield* Fiber.join(reading)).toMatchObject([
          { method: "notifications/events/active", params: { cursor: "1" } },
          {
            method: "notifications/events/error",
            params: { error: { code: -32_603, message: "Internal error" } },
          },
          {
            method: "notifications/events/event",
            params: { eventId: "m1", cursor: "3" },
          },
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "reports an occurrence its payload schema refuses, sends a gap in its place, and reads on to the rest of its page",
    () =>
      Effect.gen(function* () {
        const Counted = Event.make("counter.counted", {
          description: "A counter counted.",
          payload: { n: Schema.Int },
          caller: Action.Anyone,
        });

        const reported: string[] = [];

        const breakingBeforeValid = Event.implement(Counted, {
          check: (_input, cursor) =>
            Effect.succeed(
              cursor === null
                ? { cursor: "0", events: [] }
                : {
                    cursor: "2",
                    events:
                      cursor === "0"
                        ? [
                            { eventId: "c1", data: { n: 1.5 } },
                            { eventId: "c2", data: { n: 2 } },
                          ]
                        : [],
                  }
            ),
        });

        const reading = yield* Effect.flatMap(
          HttpClient.execute(
            ActionMcp.request("events/stream", { name: "counter.counted" })
          ),
          (response) => framesOf(response, 3)
        ).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(breakingBeforeValid, {
                name: "events",
                version: "0",
              }).pipe(Layer.provide(ErrorReporter.layer([recorder(reported)])))
            )
          ),
          Effect.forkChild
        );

        yield* settle;
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("5 seconds");

        expect(yield* Fiber.join(reading)).toMatchObject([
          {
            method: "notifications/events/active",
            params: { cursor: "0", truncated: false },
          },
          {
            method: "notifications/events/active",
            params: { cursor: "0", truncated: true },
          },
          {
            method: "notifications/events/event",
            params: { eventId: "c2", cursor: "2" },
          },
        ]);
        expect(reported).toHaveLength(1);
      }).pipe(Effect.provide(Event.layerMemory))
  );
});

describe("ActionMcp.client's reconnecting watch", () => {
  it.effect(
    "reconnects after a 503 the default client reads, streaming and polling",
    () =>
      Effect.gen(function* () {
        const log = makeLog();
        let unavailable = 0;

        const watched = yield* Effect.gen(function* () {
          const client = yield* ActionMcp.client([Posted], {
            transformClient: HttpClient.transform((response, request) =>
              unavailable > 0
                ? Effect.sync(() => {
                    unavailable -= 1;

                    return HttpClientResponse.fromWeb(
                      request,
                      new Response("unavailable", { status: 503 })
                    );
                  })
                : response
            ),
          });

          yield* log.post("general", "hello");

          return yield* Effect.forEach(["stream", "poll"] as const, (mode) =>
            Effect.gen(function* () {
              unavailable = 1;

              const fiber = yield* client
                .watch(Posted, {}, { cursor: "0", mode })
                .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

              yield* settle;
              yield* TestClock.adjust("1 second");

              return yield* Fiber.join(fiber);
            })
          );
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(log.posted, { name: "events", version: "0" })
            )
          )
        );

        expect(watched).toMatchObject([
          [{ eventId: "m1" }],
          [{ eventId: "m1" }],
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "skips a retry field sent alone, delivering over the stream it opened",
    () =>
      Effect.gen(function* () {
        const log = makeLog();
        let streams = 0;

        const watched = yield* Effect.gen(function* () {
          const client = yield* ActionMcp.client([Posted], {
            transformClient: HttpClient.transform((response, request) =>
              Effect.filterOrElse(
                response,
                (answered) =>
                  !(answered.headers["content-type"] ?? "").startsWith(
                    "text/event-stream"
                  ),
                (answered) =>
                  Effect.map(
                    Stream.toReadableStreamEffect(
                      Stream.concat(
                        Stream.make(
                          new TextEncoder().encode("retry: 5000\n\n")
                        ),
                        answered.stream
                      )
                    ),
                    (body) => {
                      streams += 1;

                      return HttpClientResponse.fromWeb(
                        request,
                        new Response(body, {
                          status: answered.status,
                          headers: answered.headers,
                        })
                      );
                    }
                  )
              )
            ),
          });

          yield* log.post("general", "hello");

          const fiber = yield* client
            .watch(Posted, {}, { cursor: "0" })
            .pipe(
              Stream.take(1),
              Stream.runCollect,
              Effect.timeoutOption("5 seconds"),
              Effect.forkChild
            );

          yield* settle;
          yield* TestClock.adjust("5 seconds");

          return yield* Fiber.join(fiber);
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(log.posted, { name: "events", version: "0" })
            )
          )
        );

        expect([watched, streams]).toMatchObject([
          { _tag: "Some", value: [{ eventId: "m1", data: { text: "hello" } }] },
          1,
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );
});

describe("MCP events over stdio", () => {
  it.effect("polls, and streams until the source refuses, as over HTTP", () =>
    Effect.gen(function* () {
      let pages = 0;

      const numbered = Event.implement(Posted, {
        check: (_input, cursor) =>
          Effect.suspend(() => {
            pages += 1;

            const data = { id: `m${pages}`, channel: "general", text: "hi" };

            return pages === 4
              ? Effect.fail(
                  new Action.Forbidden({ message: "Channel closed." })
                )
              : Effect.succeed({
                  cursor: String(pages),
                  events: cursor === null ? [] : [{ eventId: data.id, data }],
                });
          }),
      });

      const exchanged = yield* Effect.forkChild(
        transcript(
          ActionMcp.runStdio(numbered, { name: "events", version: "0" }).pipe(
            Effect.provide(Event.layerMemory)
          ),
          [
            {
              method: "events/poll",
              params: { name: "message.posted", cursor: "0" },
            },
            { method: "events/stream", params: { name: "message.posted" } },
          ]
        )
      );

      yield* settle.pipe(Effect.repeat({ while: () => pages < 2 }));
      yield* TestClock.adjust("5 seconds");
      yield* TestClock.adjust("5 seconds");

      const [polled, ...streamed] = (yield* Fiber.join(exchanged)).map(
        (written) => Schema.decodeSync(Json)(written)
      );

      expect(polled).toMatchObject({
        result: {
          events: [{ eventId: "m1", data: { id: "m1" } }],
          cursor: "1",
        },
      });
      expect(streamed).toMatchObject([
        { method: "notifications/events/active", params: { cursor: "2" } },
        {
          method: "notifications/events/event",
          params: { eventId: "m3", cursor: "3" },
        },
        {
          method: "notifications/events/terminated",
          params: { error: { code: -32_024, data: { _tag: "Forbidden" } } },
        },
        { result: { resultType: "complete" } },
      ]);
    })
  );
});

describe("ActionMcp.client's watch", () => {
  it.effect("streams and polls what happened since it started", () =>
    Effect.gen(function* () {
      const log = makeLog();

      const [streamed, polled] = yield* Effect.gen(function* () {
        const client = yield* ActionMcp.client([Posted]);

        const fibers = [
          yield* client
            .watch(Posted)
            .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild),
          yield* client
            .watch(Posted, { channel: "general" }, { mode: "poll" })
            .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild),
        ];

        yield* settle;
        yield* log.post("general", "hello");
        yield* TestClock.adjust("5 seconds");

        return yield* Fiber.joinAll(fibers);
      }).pipe(
        Effect.provide(
          Testing.layer(
            ActionMcp.layerHttp(log.posted, { name: "events", version: "0" })
          )
        )
      );

      const hello = {
        _tag: "Occurrence",
        eventId: "m1",
        data: { text: "hello" },
        cursor: "1",
      };

      expect(streamed).toMatchObject([hello]);
      expect(polled).toMatchObject([hello]);
    }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "synchronizes by polling, preserving each occurrence cursor, and refuses a forced stream",
    () =>
      Effect.gen(function* () {
        const log = makeLog();

        yield* log.post("general", "first");
        yield* log.post("general", "second");

        const [polled, forced] = yield* Effect.gen(function* () {
          const client = yield* ActionMcp.client([Posted]);
          const options = { cursor: "0", synchronize: true } as const;

          const items = yield* client
            .watch(Posted, {}, options)
            .pipe(Stream.take(4), Stream.runCollect);

          const failure = yield* client
            .watch(Posted, {}, { ...options, mode: "stream" })
            .pipe(Stream.runDrain, Effect.flip);

          return [items, failure] as const;
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(log.posted, { name: "events", version: "0" })
            )
          )
        );

        expect(polled).toMatchObject([
          { _tag: "CatchingUp" },
          { eventId: "m1", cursor: "0" },
          { eventId: "m2", cursor: "2" },
          { _tag: "CaughtUp", cursor: "2" },
        ]);
        expect(forced).toMatchObject({
          _tag: "SubscriptionError",
          reason: { _tag: "Unsupported" },
        });
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "keeps each polled occurrence of a log source at its own position, resuming after it",
    () =>
      Effect.gen(function* () {
        const events = yield* Event.Events;
        const published = Event.implement(Posted, { log: {} });

        const Page = Schema.Struct({
          result: Schema.Struct({
            cursor: Schema.String,
            events: Schema.Array(Schema.Struct({ eventId: Schema.String })),
          }),
        });

        const [first, resumed] = yield* Effect.gen(function* () {
          const before = (yield* Schema.decodeUnknownEffect(Page)(
            (yield* send("events/poll", {
              name: "message.posted",
              cursor: null,
            })).reply
          )).result.cursor;

          for (const id of ["m1", "m2"]) {
            yield* events.publish(Posted, {
              eventId: id,
              data: { id, channel: "general", text: id },
            });
          }

          const client = yield* ActionMcp.client([Posted]);

          const [m1] = yield* client
            .watch(Posted, {}, { cursor: before, mode: "poll" })
            .pipe(Stream.take(1), Stream.runCollect);

          const after = yield* send("events/poll", {
            name: "message.posted",
            cursor: m1?.cursor ?? null,
          });

          return [
            m1,
            (yield* Schema.decodeUnknownEffect(Page)(after.reply)).result
              .events,
          ] as const;
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(published, { name: "events", version: "0" })
            )
          )
        );

        expect(first).toMatchObject({ eventId: "m1" });
        expect(resumed).toStrictEqual([{ eventId: "m2" }]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "polls where the endpoint serves events by poll alone, and fails a forced stream with Unsupported",
    () =>
      Effect.gen(function* () {
        const log = makeLog();

        const [chosen, forced] = yield* Effect.gen(function* () {
          const client = yield* ActionMcp.client([Posted]);

          const watching = yield* client
            .watch(Posted)
            .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

          const failure = yield* Effect.flip(
            Stream.runDrain(client.watch(Posted, {}, { mode: "stream" }))
          );

          yield* settle;
          yield* log.post("general", "hello");
          yield* TestClock.adjust("5 seconds");

          return [yield* Fiber.join(watching), failure] as const;
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(log.posted, {
                name: "events",
                version: "0",
                requestScoped: true,
              })
            )
          )
        );

        expect(chosen).toMatchObject([{ data: { text: "hello" } }]);
        expect(forced).toMatchObject({
          _tag: "SubscriptionError",
          event: "message.posted",
          reason: {
            _tag: "Unsupported",
            feature: "deliveryMode",
            value: "push",
          },
        });
      }).pipe(Effect.provide(Event.layerMemory))
  );
});

const mixed = () =>
  Testing.layer(
    ActionMcp.layerHttp([makeLog().posted, changes], {
      name: "events",
      version: "0",
      authentication: Login,
    }).pipe(Layer.provide(authenticate))
  );

const watchAs = (token: string) =>
  Effect.flatMap(
    ActionMcp.client([Changed], {
      ...as(token),
      authentication: Login,
    }),
    (client) =>
      client
        .watch(Changed, {}, { mode: "poll" })
        .pipe(Stream.take(1), Stream.runCollect)
  );

describe("a protected MCP event", () => {
  it.effect(
    "is listed and a public one polled signed out, while its own poll asks to sign in first",
    () =>
      Effect.gen(function* () {
        const listed = yield* send("events/list");

        const publicPoll = yield* send("events/poll", {
          name: "message.posted",
          cursor: null,
        });

        const protectedPoll = yield* send("events/poll", {
          name: "user.changed",
          cursor: null,
        });

        expect(listed.status).toBe(200);
        expect(publicPoll.status).toBe(200);
        expect(protectedPoll.status).toBe(401);
      }).pipe(Effect.provide(Layer.provideMerge(mixed(), Event.layerMemory)))
  );

  it.effect(
    "runs as the subscriber its authorize admits, and is Forbidden to one it refuses",
    () =>
      Effect.gen(function* () {
        const admitted = yield* Effect.forkChild(watchAs("alice"));
        const refused = yield* Effect.flip(watchAs("reader"));

        yield* TestClock.adjust("5 seconds");

        expect(yield* Fiber.join(admitted)).toMatchObject([
          { data: { by: "alice" } },
        ]);
        expect(refused).toStrictEqual(
          new Action.Forbidden({ message: "Requires users:write." })
        );
      }).pipe(Effect.provide(Layer.provideMerge(mixed(), Event.layerMemory)))
  );

  it.effect(
    "refuses a public event's Mcp-Name carrying a body that names a protected one",
    () =>
      Effect.gen(function* () {
        const smuggled = yield* HttpClient.execute(
          ActionMcp.request("events/poll", { name: "user.changed" }).pipe(
            HttpClientRequest.setHeader("mcp-name", "message.posted")
          )
        );

        expect(smuggled.status).toBe(400);
        expect(
          yield* Schema.decodeEffect(Json)(yield* smuggled.text)
        ).toMatchObject({
          error: { code: -32_020 },
        });
      }).pipe(Effect.provide(Layer.provideMerge(mixed(), Event.layerMemory)))
  );

  it.effect(
    "reports an internal failure's cause once, and no refusal or request it got wrong",
    () =>
      Effect.gen(function* () {
        const reported: string[] = [];

        const failing = Event.implement(Posted, {
          check: () => Effect.die(new Error("The upstream is down.")),
        });

        const answers = yield* Effect.all([
          send("events/poll", { name: "message.posted" }),
          send("events/poll", { name: "nothing.here" }, "alice"),
          send("events/poll", {
            name: "message.posted",
            arguments: { channel: 1 },
          }),
          send("events/poll", { name: "user.changed" }, "reader"),
        ]).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp([failing, changes], {
                name: "events",
                version: "0",
                authentication: Login,
              }).pipe(
                Layer.provide(authenticate),
                Layer.provide(ErrorReporter.layer([recorder(reported)]))
              )
            )
          )
        );

        expect(answers.map(({ reply }) => reply)).toMatchObject([
          { error: { code: -32_603, message: "Internal error" } },
          { error: { code: -32_023 } },
          { error: { code: -32_602 } },
          { error: { code: -32_024, data: { _tag: "Forbidden" } } },
        ]);
        expect(reported).toHaveLength(1);
        expect(reported[0]).toContain("The upstream is down.");
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "ends a stream with terminated when the source refuses the subscriber later",
    () =>
      Effect.gen(function* () {
        let pages = 0;

        const revoking = Event.implement(
          Changed,
          {
            check: () =>
              Effect.suspend(() => {
                pages += 1;

                return pages > 1
                  ? Effect.fail(
                      new Action.Forbidden({ message: "Access revoked." })
                    )
                  : Effect.succeed({ cursor: "0", events: [] });
              }),
          },
          { authorize: Action.allowAll }
        );

        const [frames, failure] = yield* Effect.gen(function* () {
          const response = yield* HttpClient.execute(
            ActionMcp.request(
              "events/stream",
              { name: "user.changed" },
              { headers: { authorization: "Bearer alice" } }
            )
          );

          const reading = yield* Effect.forkChild(framesOf(response, 3));

          const watched = yield* ActionMcp.client([Changed], {
            ...as("alice"),
            authentication: Login,
          }).pipe(
            Effect.flatMap((client) =>
              Effect.forkChild(
                Effect.flip(Stream.runDrain(client.watch(Changed)))
              )
            )
          );

          yield* TestClock.adjust("5 seconds");

          return [
            yield* Fiber.join(reading),
            yield* Fiber.join(watched),
          ] as const;
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(revoking, {
                name: "events",
                version: "0",
                authentication: Login,
              }).pipe(Layer.provide(authenticate))
            )
          )
        );

        expect(frames).toMatchObject([
          { method: "notifications/events/active" },
          {
            method: "notifications/events/terminated",
            params: { error: { code: -32_024, message: "Access revoked." } },
          },
          { result: { resultType: "complete" } },
        ]);
        expect(failure).toStrictEqual(
          new Action.Forbidden({ message: "Access revoked." })
        );
      }).pipe(Effect.provide(Event.layerMemory))
  );
});

describe("a request-scoped MCP endpoint", () => {
  it.effect(
    "polls a log source fed by emit and holds its subscription hook between requests, both built once with the endpoint",
    () =>
      Effect.gen(function* () {
        const emitted = yield* Queue.unbounded<{
          readonly eventId: string;
          readonly data: typeof Posted.payload.Type;
        }>();

        let hooks = 0;

        const posted = Event.implement(Posted, {
          log: { emit: Stream.fromQueue(emitted) },
          subscription: () =>
            Effect.sync(() => {
              hooks += 1;
            }),
        });

        const answer = yield* Effect.gen(function* () {
          const first = yield* send("events/poll", {
            name: "message.posted",
            cursor: null,
          });

          const { cursor } = (yield* Schema.decodeUnknownEffect(
            Schema.Struct({ result: Schema.Struct({ cursor: Schema.String }) })
          )(first.reply)).result;

          const data = { id: "m1", channel: "general", text: "hello" };

          yield* Queue.offer(emitted, { eventId: data.id, data });
          yield* settle;

          return (yield* send("events/poll", {
            name: "message.posted",
            cursor,
          })).reply;
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(posted, {
                name: "events",
                version: "0",
                requestScoped: true,
              })
            )
          )
        );

        expect(answer).toMatchObject({
          result: { events: [{ eventId: "m1", data: { text: "hello" } }] },
        });
        expect(hooks).toBe(1);
      }).pipe(Effect.provide(Event.layerMemory))
  );
});
