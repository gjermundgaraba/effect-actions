import { describe, expect, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  ErrorReporter,
  Fiber,
  Layer,
  Schema,
  Stream,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OpenApi } from "effect/http-api";
import { TestClock } from "effect/testing";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as Testing from "../../src/testing/Testing.js";
import { verify } from "../support/app/authentication.js";
import { CurrentActor } from "../support/app/authorization.js";
import { makeMessages, Posted, settle } from "../support/events.js";
import { recorder } from "../support/reporter.js";
import { as } from "../support/requests.js";
import { call, framesOf, Json } from "../support/sse.js";

const Changed = Event.make("user.changed", {
  description: "A user of your tenant changed.",
  payload: { by: Schema.String },
  caller: CurrentActor,
});

const Counted = Event.make("counter.counted", {
  description: "A counter counted.",
  payload: { n: Schema.Int },
  caller: Action.Anyone,
});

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

const failingSecondRead = () => {
  let reads = 0;

  return Event.implement(Counted, {
    check: (_input, cursor) => {
      reads += 1;

      return reads === 2
        ? Effect.die(new Error("upstream blew up"))
        : Effect.succeed(
            cursor === null
              ? { cursor: "0", events: [] }
              : { cursor: "1", events: [{ eventId: "c1", data: { n: 1 } }] }
          );
    },
  });
};

const Login = Authentication.make("events.Login", CurrentActor);

const authenticate = Authentication.layer(Login, verify);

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

const Http = ActionHttp.make([Posted, Changed], { authentication: Login });

const Public = ActionHttp.make([Posted]);

const subscribe = (
  name: string,
  body: Schema.Json,
  {
    token,
    stream = false,
  }: { readonly token?: string; readonly stream?: boolean } = {}
) =>
  call(`events/${name}`, body, {
    ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    ...(stream ? { accept: "text/event-stream" } : {}),
  });

const answerOf = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.map(response.text, (body) => ({
    status: response.status,
    body: Schema.decodeSync(Json)(body),
  }));

const served = (log = makeMessages()) =>
  Testing.layer(
    ActionHttp.layer(Http, [log.implementation, changes]).pipe(
      Layer.provide(authenticate)
    )
  );

describe("HTTP events", () => {
  it.effect(
    "starts only the sources of the event types it serves, the shared builder run once",
    () =>
      Effect.gen(function* () {
        const Tailed = Event.make("job.tailed", {
          description: "A job wrote a line.",
          payload: { line: Schema.String },
          caller: Action.Anyone,
        });

        let built = 0;
        let tailed = 0;

        const both = Event.implement(
          [Counted, Tailed],
          Effect.sync(() => {
            built += 1;

            return {
              [Counted.name]: {
                check: () => Effect.succeed({ cursor: "1", events: [] }),
              },
              [Tailed.name]: {
                log: {
                  emit: Stream.fromEffect(
                    Effect.sync(() => {
                      tailed += 1;

                      return { data: { line: "started" } };
                    })
                  ),
                },
              },
            };
          })
        );

        const answers = yield* Effect.forEach([0, 1], () =>
          Effect.flatMap(
            subscribe("counter.counted", { input: {}, cursor: null }),
            answerOf
          )
        ).pipe(
          Effect.tap(settle),
          Effect.provide(
            Layer.provideMerge(
              Testing.layer(
                ActionHttp.layer(ActionHttp.make([Counted]), [both], {
                  contracts: [Counted],
                })
              ),
              Event.layerMemory
            )
          )
        );

        expect(answers.map(({ status }) => status)).toStrictEqual([200, 200]);
        expect([built, tailed]).toStrictEqual([1, 0]);
      })
  );

  it.effect(
    "answers a poll whose source fails with no refusal 500, reporting it",
    () =>
      Effect.gen(function* () {
        const reportedCauses: string[] = [];

        const failing = Event.implement(Posted, {
          check: () => Effect.die(new Error("upstream down")),
        });

        const response = yield* subscribe("message.posted", {
          input: {},
          cursor: "0",
        }).pipe(
          Effect.provide(
            Layer.provideMerge(
              Testing.layer(ActionHttp.layer(Public, failing)),
              ErrorReporter.layer([recorder(reportedCauses)])
            )
          )
        );

        expect(response.status).toBe(500);
        expect(reportedCauses.join("\n")).toContain("upstream down");
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "answers a poll whose check or current source fails with Unavailable 503, as an action's",
    () =>
      Effect.gen(function* () {
        const down = new Action.Unavailable({ message: "Storage is down." });

        const answers = yield* Effect.forEach(
          [
            Event.implement(Posted, { check: () => Effect.fail(down) }),
            Event.implement(Posted, { current: () => Effect.fail(down) }),
          ],
          (failing) =>
            subscribe("message.posted", { input: {}, cursor: "0" }).pipe(
              Effect.flatMap((response) =>
                Effect.map(answerOf(response), (answer) => ({
                  ...answer,
                  retryAfter: response.headers["retry-after"],
                }))
              ),
              Effect.provide(Testing.layer(ActionHttp.layer(Public, failing)))
            )
        );

        expect(answers).toStrictEqual(
          [0, 1].map(() => ({
            status: 503,
            body: { _tag: "Unavailable", message: "Storage is down." },
            retryAfter: "1",
          }))
        );
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "answers a nextPoll over 5 minutes, Duration.infinity included, as 5 minutes",
    () =>
      Effect.gen(function* () {
        const waits = [
          Duration.infinity,
          Duration.minutes(10),
          Duration.seconds(30),
        ];

        const answered = yield* Effect.forEach(waits, (nextPoll) =>
          Effect.flatMap(
            subscribe("counter.counted", { input: {}, cursor: null }),
            answerOf
          ).pipe(
            Effect.provide(
              Testing.layer(
                ActionHttp.layer(
                  ActionHttp.make([Counted]),
                  Event.implement(Counted, {
                    check: () =>
                      Effect.succeed({ cursor: "0", events: [], nextPoll }),
                  })
                )
              )
            )
          )
        );

        expect(
          answered.map(({ status, body }) => [status, body])
        ).toMatchObject([
          [200, { nextPollMs: 300_000 }],
          [200, { nextPollMs: 300_000 }],
          [200, { nextPollMs: 30_000 }],
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "polls from now as JSON, then answers what happened since with its cursor",
    () =>
      Effect.gen(function* () {
        const log = makeMessages();

        const answers = yield* Effect.gen(function* () {
          const first = yield* Effect.flatMap(
            subscribe("message.posted", { input: {}, cursor: null }),
            answerOf
          );

          log.post("general", "hello");

          const second = yield* Effect.flatMap(
            subscribe("message.posted", {
              input: { channel: "general" },
              cursor: "0",
            }),
            answerOf
          );

          return [first, second];
        }).pipe(
          Effect.provide(
            Testing.layer(ActionHttp.layer(Public, log.implementation))
          )
        );

        expect(answers).toStrictEqual([
          {
            status: 200,
            body: {
              events: [],
              cursor: "0",
              truncated: false,
              hasMore: false,
              nextPollMs: 5000,
            },
          },
          {
            status: 200,
            body: {
              events: [
                {
                  _tag: "Occurrence",
                  eventId: "m1",
                  name: "message.posted",
                  timestamp: "1970-01-01T00:00:00.000Z",
                  data: { id: "m1", channel: "general", text: "hello" },
                  cursor: "1",
                },
              ],
              cursor: "1",
              truncated: false,
              hasMore: false,
              nextPollMs: 5000,
            },
          },
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "streams a confirmation, each occurrence and a heartbeat every 30 seconds, as SSE",
    () =>
      Effect.gen(function* () {
        const log = makeMessages();

        const reading = yield* Effect.gen(function* () {
          const response = yield* subscribe(
            "message.posted",
            { input: {} },
            { stream: true }
          );

          const frames = yield* Effect.forkChild(framesOf(response, 3));

          yield* settle;
          log.post("general", "hello");
          yield* TestClock.adjust("5 seconds");
          yield* TestClock.adjust("25 seconds");

          return {
            type: response.headers["content-type"],
            frames: yield* Fiber.join(frames),
          };
        }).pipe(
          Effect.scoped,
          Effect.provide(
            Testing.layer(ActionHttp.layer(Public, log.implementation))
          ),
          Effect.forkChild
        );

        const { type, frames } = yield* Fiber.join(reading);

        expect(type).toContain("text/event-stream");
        expect(frames.map(({ data }) => data)).toMatchObject([
          { _tag: "Checked", cursor: "0" },
          {
            _tag: "Occurrence",
            eventId: "m1",
            data: { text: "hello" },
            cursor: "1",
          },
          { _tag: "Checked", cursor: "1" },
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "refuses a protected event's subscriber with the route's 401 or 403, streaming or polling",
    () =>
      Effect.gen(function* () {
        const answers = yield* Effect.all(
          [false, true].flatMap((stream) => [
            Effect.flatMap(
              subscribe("user.changed", { input: {} }, { stream }),
              answerOf
            ),
            Effect.flatMap(
              subscribe(
                "user.changed",
                { input: {} },
                { stream, token: "reader" }
              ),
              answerOf
            ),
          ])
        ).pipe(Effect.provide(served()));

        expect(answers).toMatchObject([
          { status: 401, body: { _tag: "Unauthenticated" } },
          {
            status: 403,
            body: { _tag: "Forbidden", message: "Requires users:write." },
          },
          { status: 401, body: { _tag: "Unauthenticated" } },
          {
            status: 403,
            body: { _tag: "Forbidden", message: "Requires users:write." },
          },
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "sends a source's failure as Failed without its cause, and reads on, before and after confirming",
    () =>
      Effect.gen(function* () {
        let pages = 0;
        const data = { id: "m1", channel: "general", text: "after the outage" };

        const flaky = Event.implement(Posted, {
          check: () =>
            Effect.suspend(() => {
              pages += 1;

              return pages === 1 || pages === 3
                ? Effect.die(new Error("The upstream answered 503."))
                : Effect.succeed({
                    cursor: String(pages),
                    events: pages === 4 ? [{ eventId: data.id, data }] : [],
                  });
            }),
        });

        const reading = yield* Effect.flatMap(
          subscribe("message.posted", { input: {} }, { stream: true }),
          (response) => framesOf(response, 4)
        ).pipe(
          Effect.scoped,
          Effect.provide(Testing.layer(ActionHttp.layer(Public, flaky))),
          Effect.forkChild
        );

        yield* settle;
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("5 seconds");

        const frames = yield* Fiber.join(reading);

        expect(frames.map((frame) => frame.data)).toStrictEqual([
          { _tag: "Failed" },
          { _tag: "Checked", cursor: "2" },
          { _tag: "Failed" },
          expect.objectContaining({
            _tag: "Occurrence",
            eventId: "m1",
            cursor: "4",
          }),
        ]);
        expect(JSON.stringify(frames)).not.toContain("503");
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "sends a Gap with its cursor in place of an occurrence its payload schema refuses, nothing of its value, and reads on",
    () =>
      Effect.gen(function* () {
        const reading = yield* Effect.flatMap(
          subscribe("counter.counted", { input: {} }, { stream: true }),
          (response) => framesOf(response, 3)
        ).pipe(
          Effect.scoped,
          Effect.provide(
            Testing.layer(
              ActionHttp.layer(ActionHttp.make([Counted]), breakingBeforeValid)
            )
          ),
          Effect.forkChild
        );

        yield* settle;
        yield* TestClock.adjust("5 seconds");
        yield* TestClock.adjust("5 seconds");

        const frames = yield* Fiber.join(reading);

        expect(frames.map(({ data }) => data)).toStrictEqual([
          { _tag: "Checked", cursor: "0" },
          { _tag: "Gap", cursor: "0" },
          expect.objectContaining({
            _tag: "Occurrence",
            eventId: "c2",
            cursor: "2",
          }),
        ]);
        expect(JSON.stringify(frames)).not.toContain("integer");
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "ends a stream with Effect's failure event when the source refuses later",
    () =>
      Effect.gen(function* () {
        let pages = 0;

        const revoked = Event.implement(Posted, {
          check: () =>
            Effect.suspend(() => {
              pages += 1;

              return pages === 1
                ? Effect.succeed({ cursor: "1", events: [] })
                : Effect.fail(new Action.Forbidden({ message: "Revoked." }));
            }),
        });

        const reading = yield* Effect.flatMap(
          subscribe("message.posted", { input: {} }, { stream: true }),
          (response) => framesOf(response, 2)
        ).pipe(
          Effect.scoped,
          Effect.provide(Testing.layer(ActionHttp.layer(Public, revoked))),
          Effect.forkChild
        );

        yield* settle;
        yield* TestClock.adjust("5 seconds");

        expect(yield* Fiber.join(reading)).toMatchObject([
          { event: "message", data: { _tag: "Checked", cursor: "1" } },
          { event: "effect/http-api/stream/failure" },
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "sets up a subscription hook once for each principal polling, as that caller, until 5 minutes after its last poll",
    () =>
      Effect.gen(function* () {
        const held: string[] = [];

        const hooked = Event.implement(
          Changed,
          {
            check: () => Effect.succeed({ cursor: "0", events: [] }),
            subscription: () =>
              Effect.flatMap(CurrentActor, ({ id }) =>
                Effect.acquireRelease(
                  Effect.sync(() => held.push(id)),
                  () => Effect.sync(() => held.splice(held.indexOf(id), 1))
                )
              ),
          },
          { authorize: Action.allowAll }
        );

        yield* Effect.gen(function* () {
          expect(
            (yield* subscribe(
              "user.changed",
              { input: {} },
              { token: "alice" }
            )).status
          ).toBe(200);
          expect(
            (yield* subscribe("user.changed", { input: {} }, { token: "bob" }))
              .status
          ).toBe(200);
          yield* TestClock.adjust("4 minutes");
          expect(
            (yield* subscribe(
              "user.changed",
              { input: {} },
              { token: "alice" }
            )).status
          ).toBe(200);
          expect(held).toStrictEqual(["alice", "bob"]);
          yield* TestClock.adjust("4 minutes");
          expect(held).toStrictEqual(["alice"]);
          yield* TestClock.adjust("1 minute");
          expect(held).toStrictEqual([]);
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionHttp.layer(
                ActionHttp.make([Changed], { authentication: Login }),
                hooked
              ).pipe(Layer.provide(authenticate))
            )
          )
        );
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "sets a subscription hook up again at the next poll after one it failed",
    () =>
      Effect.gen(function* () {
        let joins = 0;

        const hooked = Event.implement(Posted, {
          check: () => Effect.succeed({ cursor: "0", events: [] }),
          subscription: () =>
            Effect.suspend(() => {
              joins += 1;

              return joins === 1 ? Effect.die("join failed") : Effect.void;
            }),
        });

        const poll = Effect.map(
          subscribe("message.posted", { input: {} }),
          ({ status }) => status
        );

        expect(
          yield* Effect.all([poll, poll, poll]).pipe(
            Effect.provide(Testing.layer(ActionHttp.layer(Public, hooked)))
          )
        ).toStrictEqual([500, 200, 200]);
        expect(joins).toBe(2);
      }).pipe(Effect.provide(Event.layerMemory))
  );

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

        yield* Effect.flatMap(
          subscribe("message.posted", { input: {} }, { stream: true }),
          (response) => framesOf(response, 1)
        ).pipe(
          Effect.scoped,
          Effect.provide(Testing.layer(ActionHttp.layer(Public, hooked)))
        );

        yield* settle;

        expect(held).toStrictEqual(["set up", "torn down"]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it("lists each event's route with its JSON page and its event stream", () => {
    const document = OpenApi.fromApi(Http.api);
    const operation = document.paths["/api/events/user.changed"]?.post;

    expect(
      Object.keys(operation?.responses["200"]?.content ?? {})
    ).toStrictEqual(["application/json", "text/event-stream"]);
    expect(operation?.description).toBe("A user of your tenant changed.");
    expect(operation?.security).not.toStrictEqual([]);
    expect(
      document.paths["/api/events/message.posted"]?.post?.security ?? []
    ).toStrictEqual([]);
  });

  it.effect(
    "serves one list through two layers of a binding, each the actions and event types it lists",
    () =>
      Effect.gen(function* () {
        const Ping = Action.make("ping", {
          description: "Ping",
          readOnly: true,
          caller: Action.Anyone,
          success: Schema.String,
        });

        const Both = ActionHttp.make([Ping, Posted]);

        const implementations = [
          Action.implement(Ping, () => Effect.succeed("pong")),
          makeMessages().implementation,
        ];

        const read = Effect.all([
          Effect.map(
            subscribe("message.posted", { input: {}, cursor: null }),
            (r) => r.status
          ),
          Effect.flatMap(ActionHttp.client(Both), (client) => client.ping()),
        ]);

        const split = yield* read.pipe(
          Effect.provide(
            Testing.layer(
              Layer.mergeAll(
                ActionHttp.layer(Both, implementations, { contracts: [Ping] }),
                ActionHttp.layer(Both, implementations, { contracts: [Posted] })
              )
            )
          )
        );

        const actionsAlone = yield* read.pipe(
          Effect.provide(
            Testing.layer(
              ActionHttp.layer(Both, implementations, { contracts: [Ping] })
            )
          )
        );

        expect(split).toStrictEqual([200, "pong"]);
        expect(actionsAlone).toStrictEqual([404, "pong"]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it("refuses a listed event type its binding lacks", () => {
    expect(() =>
      ActionHttp.layer(Public, [makeMessages().implementation, changes], {
        // @ts-expect-error -- The failure under test: an event type the binding does not hold.
        contracts: [Posted, Changed],
      })
    ).toThrow(
      "Listed in contracts, but the binding does not hold it: user.changed (add it to the binding's actions)"
    );
  });

  it("refuses an event and an action sharing a name, and an event listed twice", () => {
    const Pinged = Event.make("pinged", {
      description: "Pinged.",
      payload: {},
      caller: Action.Anyone,
    });

    const Ping = Action.make("pinged", {
      description: "Ping",
      readOnly: false,
      caller: Action.Anyone,
    });

    expect(() => ActionHttp.make([Pinged, Ping])).toThrow(/pinged/u);
    expect(() => ActionHttp.make([Posted, Posted])).toThrow(/message\.posted/u);
  });
});

const watchedBy = <A, E>(
  watch: Effect.Effect<A, E, HttpClient.HttpClient>,
  log = makeMessages()
) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(watch);

    yield* settle;
    log.post("general", "hello");
    yield* TestClock.adjust("5 seconds");

    return yield* Fiber.join(fiber);
  }).pipe(Effect.provide(served(log)));

describe("ActionHttp.client's watch", () => {
  it.effect("streams and polls from a cursor", () =>
    Effect.gen(function* () {
      const watched = yield* watchedBy(
        Effect.gen(function* () {
          const client = yield* ActionHttp.client(Http);

          return yield* Effect.all(
            (["stream", "poll"] as const).map((mode) =>
              client
                .watch(Posted, { channel: "general" }, { mode, cursor: "0" })
                .pipe(Stream.take(1), Stream.runCollect)
            ),
            { concurrency: "unbounded" }
          );
        })
      );

      expect(watched).toMatchObject([
        [
          {
            _tag: "Occurrence",
            eventId: "m1",
            data: { text: "hello" },
            cursor: "1",
          },
        ],
        [
          {
            _tag: "Occurrence",
            eventId: "m1",
            data: { text: "hello" },
            cursor: "1",
          },
        ],
      ]);
    }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "watches a protected event as the client's caller, refused as declared",
    () =>
      Effect.gen(function* () {
        const changed = yield* watchedBy(
          Effect.flatMap(ActionHttp.client(Http, as("alice")), (client) =>
            client
              .watch(Changed, {}, { cursor: "0" })
              .pipe(Stream.take(1), Stream.runCollect)
          )
        );

        const refused = yield* Effect.flatMap(
          ActionHttp.client(Http, as("reader")),
          (client) => Effect.flip(Stream.runDrain(client.watch(Changed)))
        ).pipe(Effect.provide(served()));

        expect(changed).toMatchObject([
          { eventId: "by-alice", data: { by: "alice" } },
        ]);
        expect(refused).toMatchObject({
          _tag: "Forbidden",
          message: "Requires users:write.",
        });
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "reconnects after a status the route does not declare, streaming or polling",
    () =>
      Effect.gen(function* () {
        const attempts: number[] = [];

        const watched = yield* watchedBy(
          Effect.gen(function* () {
            const client = yield* ActionHttp.client(Http, {
              transformClient: HttpClient.transform((response, request) =>
                Effect.flatMap(
                  Effect.clockWith((clock) => clock.currentTimeMillis),
                  (now) => {
                    attempts.push(now);

                    return attempts.length <= 2
                      ? Effect.succeed(
                          HttpClientResponse.fromWeb(
                            request,
                            new Response("", { status: 503 })
                          )
                        )
                      : response;
                  }
                )
              ),
            });

            const fiber = yield* Effect.forkChild(
              Effect.all(
                (["stream", "poll"] as const).map((mode) =>
                  client
                    .watch(Posted, {}, { mode, cursor: "0" })
                    .pipe(Stream.take(1), Stream.runCollect)
                ),
                { concurrency: "unbounded" }
              )
            );

            yield* TestClock.adjust("1 second");
            yield* TestClock.adjust("2 seconds");

            return yield* Fiber.join(fiber);
          })
        );

        expect(attempts.slice(0, 2)).toStrictEqual([0, 0]);
        expect(attempts.slice(2, 4)).toStrictEqual([1000, 1000]);
        expect(watched).toMatchObject([
          [{ eventId: "m1" }],
          [{ eventId: "m1" }],
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "reconnects after a request unanswered for 60 seconds, streaming or polling",
    () =>
      Effect.gen(function* () {
        let stalling = true;

        const stallingFirstRead = Event.implement(Counted, {
          check: () => {
            if (stalling) {
              stalling = false;

              return Effect.never;
            }

            return Effect.succeed({
              cursor: "1",
              events: [{ eventId: "c1", data: { n: 1 } }],
            });
          },
        });

        const watched = yield* Effect.gen(function* () {
          const client = yield* ActionHttp.client(ActionHttp.make([Counted]));

          return yield* Effect.forEach(["stream", "poll"] as const, (mode) =>
            Effect.gen(function* () {
              stalling = true;

              const fiber = yield* client
                .watch(Counted, {}, { mode, cursor: "0" })
                .pipe(
                  Stream.take(1),
                  Stream.runCollect,
                  Effect.timeoutOption("2 minutes"),
                  Effect.forkChild
                );

              yield* settle;
              yield* TestClock.adjust("2 minutes");

              return yield* Fiber.join(fiber);
            })
          );
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionHttp.layer(ActionHttp.make([Counted]), stallingFirstRead)
            )
          )
        );

        expect(watched).toMatchObject([
          { _tag: "Some", value: [{ eventId: "c1" }] },
          { _tag: "Some", value: [{ eventId: "c1" }] },
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect.each([
    {
      answer: "an older server's Checked",
      response: () =>
        new Response('data: {"_tag":"Checked","cursor":"1"}\n\n', {
          headers: { "content-type": "text/event-stream" },
        }),
      expected: ["m1", "m2"],
    },
    {
      answer: "a finite first page",
      response: () =>
        Response.json({
          cursor: "1",
          events: [],
          truncated: false,
          hasMore: true,
          nextPollMs: 5000,
        }),
      expected: ["m2"],
    },
  ])(
    "rejects $answer on a forced synchronized stream but continues by poll in automatic mode",
    ({ response, expected }) =>
      Effect.gen(function* () {
        const log = makeMessages();
        log.post("general", "one");
        log.post("general", "two");

        const client = yield* ActionHttp.client(Http, {
          transformClient: HttpClient.transform((reply, request) =>
            request.headers["accept"]?.includes("text/event-stream") === true
              ? Effect.succeed(HttpClientResponse.fromWeb(request, response()))
              : reply
          ),
        }).pipe(Effect.provide(served(log)));

        const options = { cursor: "0", synchronize: true } as const;

        const forced = yield* client
          .watch(Posted, {}, { ...options, mode: "stream" })
          .pipe(Stream.runDrain, Effect.flip);

        expect(forced).toMatchObject({
          _tag: "SubscriptionError",
          reason: { _tag: "Unsupported", feature: "synchronize" },
        });

        const watched = yield* client.watch(Posted, {}, options).pipe(
          Stream.takeUntil((item) => item._tag === "CaughtUp"),
          Stream.runCollect
        );

        expect(watched).toMatchObject([
          { _tag: "CatchingUp" },
          ...expected.map((eventId) => ({ _tag: "Occurrence", eventId })),
          { _tag: "CaughtUp", cursor: "2" },
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect.each([false, true])(
    "resumes after Failed on the same stream (synchronize: %s)",
    (synchronize) =>
      Effect.gen(function* () {
        const watched = yield* Effect.gen(function* () {
          const client = yield* ActionHttp.client(ActionHttp.make([Counted]));

          const fiber = yield* client
            .watch(Counted, {}, { mode: "stream", synchronize })
            .pipe(
              Stream.take(synchronize ? 5 : 1),
              Stream.runCollect,
              Effect.forkChild
            );

          yield* settle;
          yield* TestClock.adjust("5 seconds");
          yield* TestClock.adjust("5 seconds");

          return yield* Fiber.join(fiber);
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionHttp.layer(ActionHttp.make([Counted]), failingSecondRead())
            )
          )
        );

        const occurrence = { _tag: "Occurrence", eventId: "c1" };
        expect(watched).toMatchObject(
          synchronize
            ? [
                { _tag: "CatchingUp" },
                { _tag: "CaughtUp", cursor: "0" },
                { _tag: "CatchingUp" },
                occurrence,
                { _tag: "CaughtUp", cursor: "1" },
              ]
            : [occurrence]
        );
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "reconnects after its stream's body breaks, and reads on from where it reached",
    () =>
      Effect.gen(function* () {
        let requests = 0;
        let frames = 0;
        const log = makeMessages();

        log.post("general", "hello");

        const watched = yield* Effect.gen(function* () {
          const client = yield* ActionHttp.client(Http, {
            transformClient: HttpClient.transform((response, request) => {
              requests += 1;

              return requests === 1
                ? Effect.succeed(
                    HttpClientResponse.fromWeb(
                      request,
                      new Response(
                        new ReadableStream({
                          pull(controller) {
                            if (frames === 1) {
                              controller.error(new Error("connection reset"));
                            } else {
                              frames += 1;
                              controller.enqueue(
                                new TextEncoder().encode(
                                  `data: ${JSON.stringify({ _tag: "Checked", cursor: "0" })}\n\n`
                                )
                              );
                            }
                          },
                        }),
                        { headers: { "content-type": "text/event-stream" } }
                      )
                    )
                  )
                : response;
            }),
          });

          const fiber = yield* client
            .watch(Posted, {}, { mode: "stream" })
            .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

          yield* TestClock.adjust("1 second");
          yield* TestClock.adjust("1 second");

          return yield* Fiber.join(fiber);
        }).pipe(Effect.provide(served(log)));

        expect(requests).toBe(2);
        expect(watched).toMatchObject([{ eventId: "m1", cursor: "1" }]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect("fails with NotServed for an event the server does not serve", () =>
    Effect.gen(function* () {
      const error = yield* Effect.gen(function* () {
        const client = yield* ActionHttp.client(Http);

        return yield* Effect.flip(Stream.runDrain(client.watch(Changed)));
      }).pipe(
        Effect.provide(
          Testing.layer(ActionHttp.layer(Public, makeMessages().implementation))
        )
      );

      expect(error).toMatchObject({
        _tag: "SubscriptionError",
        event: "user.changed",
        reason: { _tag: "NotServed" },
      });
    }).pipe(Effect.provide(Event.layerMemory))
  );
});
