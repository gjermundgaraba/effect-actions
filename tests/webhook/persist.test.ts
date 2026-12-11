import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Clock,
  Duration,
  Effect,
  ErrorReporter,
  Exit,
  Fiber,
  Layer,
  Schema,
  Scope,
} from "effect";
import { EntityAddress, EntityId, EntityType, ShardId } from "effect/cluster";
import { HttpClient } from "effect/http";
import { Dns } from "effect/net";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as Testing from "../../src/testing/Testing.js";
import * as Webhook from "../../src/webhook/Webhook.js";
import { verify } from "../support/app/authentication.js";
import { CurrentActor } from "../support/app/authorization.js";
import type { Actor } from "../support/app/authorization.js";
import { recorder } from "../support/reporter.js";
import {
  acknowledging,
  bodyOf,
  events,
  makeWorld,
  passed,
  secretOf,
  sent,
  signedBy,
  subscribed,
  until,
  url,
} from "../support/webhook.js";

const records = "effect-actions/webhook/";

const slept = (at: number) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.sleep(Duration.millis(at - now))
  );

const keptIds = (
  store: KeyValueStore.KeyValueStore,
  prefix: string = records
) => KeyValueStore.prefix(store, prefix).keys;

const failing: typeof acknowledging = (body) =>
  body["type"] === undefined
    ? new Response(null, { status: 500 })
    : acknowledging(body);

const lobby = EntityAddress.make({
  shardId: ShardId.make("default", 1),
  entityType: EntityType.make("Room"),
  entityId: EntityId.make("lobby"),
});

describe("webhook subscriptions kept by persist", () => {
  it.effect(
    "keeps a root layer's and an entity's subscriptions on one store apart, each restoring its own",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const root = makeWorld({ kept: store });
        const entity = makeWorld({ kept: store, entity: lobby });

        const rootGrant = yield* subscribed(secretOf(1)).pipe(
          Effect.provide(root.server)
        );

        const entityGrant = yield* subscribed(secretOf(2)).pipe(
          Effect.provide(entity.server)
        );

        const rootAgain = makeWorld({ kept: store });
        const entityAgain = makeWorld({ kept: store, entity: lobby });

        rootAgain.world.changes.push({ id: "c1", by: "bob" });
        entityAgain.world.changes.push({ id: "c1", by: "bob" });

        yield* until(
          () => events(rootAgain.world.received).length === 1,
          60
        ).pipe(Effect.provide(rootAgain.server));

        yield* until(
          () => events(entityAgain.world.received).length === 1,
          60
        ).pipe(Effect.provide(entityAgain.server));

        const signed = (
          secret: string,
          delivery: (typeof rootAgain.world.received)[number] | undefined
        ) =>
          Effect.promise(
            async () =>
              delivery !== undefined && (await signedBy(secret, delivery))
          );

        expect({
          root: yield* keptIds(store),
          entity: yield* keptIds(
            store,
            "effect-actions/entity-webhook/Room/lobby/"
          ),
          rootSigned: yield* signed(secretOf(1), rootAgain.world.received[0]),
          entitySigned: yield* signed(
            secretOf(2),
            entityAgain.world.received[0]
          ),
        }).toStrictEqual({
          root: [rootGrant.id],
          entity: [entityGrant.id],
          rootSigned: true,
          entitySigned: true,
        });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "restores a kept subscription as its surface builds again, delivering on from its watermark",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const before = makeWorld({ kept: store });
        const after = makeWorld({ kept: store });

        const grant = yield* Effect.gen(function* () {
          const granted = yield* subscribed(secretOf(1));

          before.world.changes.push({ id: "c1", by: "bob" });

          yield* until(() => events(before.world.received).length === 1);

          return granted;
        }).pipe(Effect.provide(before.server));

        after.world.changes.push(
          { id: "c1", by: "bob" },
          { id: "c2", by: "bob" }
        );

        yield* until(() => events(after.world.received).length === 1).pipe(
          Effect.provide(after.server)
        );

        const [delivery] = after.world.received;

        expect(events(after.world.received)).toMatchObject([
          { eventId: "c2", cursor: "2" },
        ]);
        expect(delivery?.subscription).toBe(grant.id);
        expect(
          delivery &&
            (yield* Effect.promise(
              async () => await signedBy(secretOf(1), delivery)
            ))
        ).toBe(true);
        expect(yield* keptIds(store)).toStrictEqual([grant.id]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "restores over MCP a subscription made over HTTP, as the MCP endpoint builds",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const before = makeWorld({ kept: store });
        const after = makeWorld({ kept: store, over: "MCP" });

        const grant = yield* subscribed(secretOf(1)).pipe(
          Effect.provide(before.server)
        );

        after.world.changes.push({ id: "c1", by: "bob" });

        yield* until(() => events(after.world.received).length === 1).pipe(
          Effect.provide(after.server)
        );

        expect(
          after.world.received.map((delivery) => delivery.subscription)
        ).toStrictEqual([grant.id]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "removes a subscription that is unsubscribed, or that expires, and restores neither",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const before = makeWorld({ kept: store });
        const after = makeWorld({ kept: store });

        yield* Effect.gen(function* () {
          yield* subscribed(secretOf(1), 60_000);
          yield* subscribed(secretOf(2), null, { token: "bob" });
          yield* sent("bob", "unsubscribe", { input: {}, delivery: { url } });
        }).pipe(Effect.provide(before.server));

        const keptBetween = yield* keptIds(store);

        yield* TestClock.adjust("2 minutes");

        after.world.changes.push({ id: "c1", by: "bob" });

        yield* passed().pipe(Effect.provide(after.server));

        expect(keptBetween).toHaveLength(1);
        expect(events(after.world.received)).toStrictEqual([]);
        expect(yield* keptIds(store)).toStrictEqual([]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "writes a subscription again whose write failed, as the layer closes, so a restart restores it",
    () =>
      Effect.gen(function* () {
        const memory = yield* KeyValueStore.KeyValueStore;
        let writes = 0;

        const failingFirstWrite: KeyValueStore.KeyValueStore = {
          ...memory,
          set: (key, value) => {
            writes += 1;

            return writes === 1
              ? Effect.die(new Error("The store is down."))
              : memory.set(key, value);
          },
        };

        const before = makeWorld({ kept: failingFirstWrite });
        const after = makeWorld({ kept: memory });

        const [grant, keptAfterFailure] = yield* Effect.gen(function* () {
          const granted = yield* subscribed(secretOf(1));

          yield* until(() => writes === 1);

          return [granted, yield* keptIds(memory)] as const;
        }).pipe(Effect.provide(before.server));

        after.world.changes.push({ id: "c1", by: "bob" });

        yield* until(() => events(after.world.received).length === 1).pipe(
          Effect.provide(after.server)
        );

        expect([keptAfterFailure, writes]).toStrictEqual([[], 2]);
        expect(
          after.world.received.map((delivery) => delivery.subscription)
        ).toStrictEqual([grant.id]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "removes a subscription its own expiry ends while the layer runs",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const { server } = makeWorld({ kept: store });

        const keptLive = yield* Effect.gen(function* () {
          yield* subscribed(secretOf(1), 60_000);
          yield* Effect.repeat(Effect.yieldNow, { times: 10 });

          const kept = yield* keptIds(store);

          yield* TestClock.adjust("2 minutes");

          return kept;
        }).pipe(Effect.provide(server));

        expect(keptLive).toHaveLength(1);
        expect(yield* keptIds(store)).toStrictEqual([]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "in an entity's services, keeps a subscription past its expiry on no timer, and ends it at its next delivery, posting nothing and removing what was kept",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        const { world, server } = makeWorld({
          kept: store,
          wake: { wakeAt: () => Effect.void, until: (at) => slept(at) },
        });

        const [kept, keptPastExpiry] = yield* Effect.gen(function* () {
          yield* subscribed(secretOf(1), 60_000);
          yield* passed(1);

          const whileGranted = yield* keptIds(store);

          yield* TestClock.adjust("2 minutes");
          yield* passed(1);

          const pastExpiry = yield* keptIds(store);

          world.changes.push({ id: "c1", by: "bob" });

          yield* passed();

          return [whileGranted, pastExpiry] as const;
        }).pipe(Effect.provide(server));

        expect(kept).toHaveLength(1);
        expect(keptPastExpiry).toStrictEqual(kept);
        expect(events(world.received)).toStrictEqual([]);
        expect(yield* keptIds(store)).toStrictEqual([]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "grants a subscription asking for no expiry the longest, and ends one suspended at its grant, removing what was kept",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        const { world, server } = makeWorld({
          retryFor: "10 seconds",
          kept: store,
        });

        const [grant, suspended] = yield* Effect.gen(function* () {
          const granted = yield* subscribed(secretOf(1), null);

          world.answer = failing;
          world.changes.push({ id: "c1", by: "bob" });

          yield* passed();

          const refresh = yield* subscribed(secretOf(1), null);

          const whileSuspended = [
            yield* keptIds(store),
            refresh.deliveryStatus?.active,
          ];

          yield* TestClock.adjust("1 hour");
          yield* passed();

          return [granted, whileSuspended] as const;
        }).pipe(Effect.provide(server));

        expect(grant.refreshBefore).toBe(
          new Date(60 * 60 * 1000).toISOString()
        );
        expect([suspended, yield* keptIds(store)]).toStrictEqual([
          [[grant.id], false],
          [],
        ]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "reports a kept subscription whose identity no longer decodes, restores the rest, and removes it when it is unsubscribed",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const reported: string[] = [];
        const before = makeWorld({ kept: store });
        const after = makeWorld({ kept: store });

        const [alice, bob] = yield* Effect.all([
          subscribed(secretOf(1)),
          subscribed(secretOf(2), undefined, { token: "bob" }),
        ]).pipe(Effect.provide(before.server));

        const key = `${records}${bob.id}`;

        yield* store.set(
          key,
          JSON.stringify({
            ...JSON.parse((yield* store.get(key)) ?? "{}"),
            identity: { id: 7 },
          })
        );

        after.world.changes.push({ id: "c1", by: "bob" });

        const [keptMeanwhile, unsubscribed] = yield* Effect.gen(function* () {
          yield* until(() => events(after.world.received).length === 1);

          const kept = yield* store.has(key);

          const response = yield* sent("bob", "unsubscribe", {
            input: {},
            delivery: { url },
          });

          return [kept, response.status] as const;
        }).pipe(
          Effect.provide(
            Layer.provideMerge(
              after.server,
              ErrorReporter.layer([recorder(reported)])
            )
          )
        );

        expect(
          after.world.received.map((delivery) => delivery.subscription)
        ).toStrictEqual([alice.id]);
        expect(reported).toHaveLength(1);
        expect([keptMeanwhile, unsubscribed]).toStrictEqual([true, 204]);
        expect(yield* store.has(key)).toBe(false);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "posts terminated to a subscriber refused as its subscription is restored",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const before = makeWorld({ kept: store });
        const after = makeWorld({ kept: store });

        yield* subscribed(secretOf(1)).pipe(Effect.provide(before.server));

        after.world.revoked.add("alice");

        yield* until(() => after.world.received.length === 1).pipe(
          Effect.provide(after.server)
        );

        expect(after.world.received.map(bodyOf)).toMatchObject([
          { type: "terminated", error: { message: "Revoked." } },
        ]);
        expect(yield* keptIds(store)).toStrictEqual([]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "keeps and resumes a restored subscription whose authorizer and source fail its first reads with no refusal",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const reported: string[] = [];
        const before = makeWorld({ kept: store });
        const after = makeWorld({ kept: store });

        const grant = yield* subscribed(secretOf(1)).pipe(
          Effect.provide(before.server)
        );

        after.world.authorizerDown = 1;
        after.world.failures = 1;
        after.world.changes.push({ id: "c1", by: "bob" });

        yield* until(() => events(after.world.received).length === 1).pipe(
          Effect.provide(
            Layer.provideMerge(
              after.server,
              ErrorReporter.layer([recorder(reported)])
            )
          )
        );

        expect(events(after.world.received)).toMatchObject([{ eventId: "c1" }]);
        expect(reported).toHaveLength(2);
        expect(yield* keptIds(store)).toStrictEqual([grant.id]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "names a subscription by its callback as parsed, so one restored is unsubscribed as it was made",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const callback = "https://hooks.example.com:443/alice";
        const before = makeWorld({ kept: store });
        const after = makeWorld({ kept: store });

        const grant = yield* subscribed(secretOf(1), undefined, {
          callback,
        }).pipe(Effect.provide(before.server));

        const [refreshed, unsubscribed] = yield* Effect.gen(function* () {
          const refresh = yield* subscribed(secretOf(1), undefined, {
            callback,
          });

          const response = yield* sent("alice", "unsubscribe", {
            input: {},
            delivery: { url: callback },
          });

          return [refresh.id, response.status] as const;
        }).pipe(Effect.provide(after.server));

        expect([refreshed, unsubscribed]).toStrictEqual([grant.id, 204]);
        expect(yield* keptIds(store)).toStrictEqual([]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "keeps a subscription whose record fails to read as the layer builds, reporting the read",
    () =>
      Effect.gen(function* () {
        const memory = yield* KeyValueStore.KeyValueStore;
        const reported: string[] = [];
        const before = makeWorld({ kept: memory });

        const grant = yield* subscribed(secretOf(1)).pipe(
          Effect.provide(before.server)
        );

        const failingReads: KeyValueStore.KeyValueStore = {
          ...memory,
          get: (key) =>
            key === `${records}${grant.id}`
              ? Effect.die(new Error("The store is down."))
              : memory.get(key),
        };

        const after = makeWorld({ kept: failingReads });

        yield* passed().pipe(
          Effect.provide(
            Layer.provideMerge(
              after.server,
              ErrorReporter.layer([recorder(reported)])
            )
          )
        );

        expect(yield* keptIds(memory)).toStrictEqual([grant.id]);
        expect(reported).toHaveLength(1);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "restores a failing subscription with the retry budget its failures began and the retry wait it was in, waiting as long as it has failed",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const before = makeWorld({ retryFor: "90 seconds", kept: store });
        const after = makeWorld({ retryFor: "90 seconds", kept: store });

        yield* Effect.gen(function* () {
          yield* subscribed(secretOf(1));

          before.world.answer = failing;
          before.world.changes.push({ id: "c1", by: "bob" });

          yield* passed();
        }).pipe(Effect.provide(before.server));

        after.world.answer = failing;
        after.world.changes.push({ id: "c1", by: "bob" });

        const refreshed = yield* Effect.gen(function* () {
          yield* passed(3);

          const beforeItsRetry = events(after.world.received).length;

          yield* passed(71);

          return [beforeItsRetry, yield* subscribed(secretOf(1))] as const;
        }).pipe(Effect.provide(after.server));

        expect(refreshed[0]).toBe(0);
        expect(events(after.world.received).length).toBeLessThanOrEqual(3);
        expect(refreshed[1].deliveryStatus).toMatchObject({
          active: false,
          lastError: "http_5xx",
        });
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "restores a suspended subscription suspended, delivering again at its refresh",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const before = makeWorld({ retryFor: "10 seconds", kept: store });
        const after = makeWorld({ retryFor: "10 seconds", kept: store });

        yield* Effect.gen(function* () {
          yield* subscribed(secretOf(1));

          before.world.answer = failing;
          before.world.changes.push({ id: "c1", by: "bob" });

          yield* passed();
        }).pipe(Effect.provide(before.server));

        after.world.changes.push({ id: "c1", by: "bob" });

        const [restored, refreshed] = yield* Effect.gen(function* () {
          yield* passed();

          const delivered = events(after.world.received).length;
          const refresh = yield* subscribed(secretOf(1));

          yield* until(() => events(after.world.received).length >= 1);

          return [delivered, refresh.deliveryStatus?.active] as const;
        }).pipe(Effect.provide(after.server));

        expect([restored, refreshed]).toStrictEqual([0, false]);
        expect(events(after.world.received)).toMatchObject([{ eventId: "c1" }]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "unsubscribes a subscription restored suspended, which a subscribe then starts afresh",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const before = makeWorld({ retryFor: "10 seconds", kept: store });
        const after = makeWorld({ retryFor: "10 seconds", kept: store });

        yield* Effect.gen(function* () {
          yield* subscribed(secretOf(1));

          before.world.answer = failing;
          before.world.changes.push({ id: "c1", by: "bob" });

          yield* passed();
        }).pipe(Effect.provide(before.server));

        after.world.changes.push(
          { id: "c1", by: "bob" },
          { id: "c2", by: "bob" }
        );

        const outcome = yield* Effect.gen(function* () {
          const first = yield* sent("alice", "unsubscribe", {
            input: {},
            delivery: { url },
          });

          const second = yield* sent("alice", "unsubscribe", {
            input: {},
            delivery: { url },
          });

          const fresh = yield* subscribed(secretOf(2));

          return { statuses: [first.status, second.status], fresh };
        }).pipe(Effect.provide(after.server));

        expect(outcome).toMatchObject({
          statuses: [204, 409],
          fresh: { cursor: "2" },
        });
        expect(outcome.fresh).not.toHaveProperty("deliveryStatus");
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "restores a subscription as the identity its latest refresh was made with",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const before = makeWorld({ kept: store });
        const after = makeWorld({ kept: store });

        const moved: Actor = {
          id: "alice",
          tenantId: "other",
          permissions: ["users:read"],
        };

        yield* Effect.gen(function* () {
          yield* subscribed(secretOf(1));

          before.world.known.set("alice", moved);

          yield* subscribed(secretOf(1));
        }).pipe(Effect.provide(before.server));

        after.world.changes.push(
          { id: "for-acme", by: "bob", onlyTenant: "acme" },
          { id: "for-other", by: "bob", onlyTenant: "other" }
        );

        yield* Effect.gen(function* () {
          yield* until(() => events(after.world.received).length >= 1);
          yield* passed(10);
        }).pipe(Effect.provide(after.server));

        expect(
          events(after.world.received).map(({ eventId }) => eventId)
        ).toStrictEqual(["for-other"]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "holds up neither a subscribe nor a delivery behind a store that never answers",
    () =>
      Effect.gen(function* () {
        const memory = yield* KeyValueStore.KeyValueStore;

        const hanging = KeyValueStore.KeyValueStore.of({
          ...memory,
          set: () => Effect.never,
        });

        const { world, server } = makeWorld({ kept: hanging });
        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(server, scope);

        const grant = yield* subscribed(secretOf(1)).pipe(
          Effect.provide(context)
        );

        world.changes.push({ id: "c1", by: "bob" });

        yield* until(() => events(world.received).length === 1).pipe(
          Effect.provide(context)
        );

        const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void));

        yield* TestClock.adjust("5 seconds");
        yield* Fiber.join(closing);

        expect(grant.cursor).toBe("0");
        expect(events(world.received)).toMatchObject([{ eventId: "c1" }]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "restores a subscription once where two surfaces serve one layer",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;
        const before = makeWorld({ kept: store });
        const after = makeWorld({ kept: store, over: "both" });

        yield* subscribed(secretOf(1)).pipe(Effect.provide(before.server));

        after.world.changes.push({ id: "c1", by: "bob" });

        yield* Effect.gen(function* () {
          yield* until(() => events(after.world.received).length > 0);
          yield* passed();
        }).pipe(Effect.provide(after.server));

        expect(events(after.world.received)).toMatchObject([{ eventId: "c1" }]);
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect("carries a subscription's delivery status through a restore", () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const before = makeWorld({ kept: store });
      const after = makeWorld({ kept: store });

      const status = yield* Effect.gen(function* () {
        yield* subscribed(secretOf(1));

        before.world.changes.push({ id: "c1", by: "bob" });

        yield* until(() => events(before.world.received).length === 1);

        return (yield* subscribed(secretOf(1))).deliveryStatus;
      }).pipe(Effect.provide(before.server));

      const restored = yield* subscribed(secretOf(1)).pipe(
        Effect.provide(after.server)
      );

      expect(status?.lastDeliveryAt).not.toBeNull();
      expect(restored.deliveryStatus).toStrictEqual(status);
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect("moves a kept subscription to the id its subscriber now has", () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;
      const before = makeWorld({ kept: store });
      const after = makeWorld({ kept: store });

      const grant = yield* subscribed(secretOf(1)).pipe(
        Effect.provide(before.server)
      );

      yield* store.set(
        `${records}stale`,
        (yield* store.get(`${records}${grant.id}`)) ?? ""
      );
      yield* store.remove(`${records}${grant.id}`);

      after.world.changes.push({ id: "c1", by: "bob" });

      yield* until(() => events(after.world.received).length === 1).pipe(
        Effect.provide(after.server)
      );

      expect(
        after.world.received.map((delivery) => delivery.subscription)
      ).toStrictEqual([grant.id]);
      expect(yield* keptIds(store)).toStrictEqual([grant.id]);
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );
});

const Changed = Event.make("user.changed", {
  description: "A user changed.",
  payload: { id: Schema.String },
  caller: CurrentActor,
});

const Unkept = Authentication.make("webhook-persist.Unkept", CurrentActor, {
  principal: (actor) => actor.id,
});

const implementation = Event.implement(
  Changed,
  { check: () => Effect.succeed({ cursor: "0", events: [] }) },
  { authorize: Action.allowAll }
);

const Member = Schema.Struct({
  id: Schema.String,
  tenantId: Schema.String,
  permissions: Schema.Array(Schema.Literals(["users:read", "users:write"])),
});

const Bearer = Authentication.make("webhook-persist.Bearer", CurrentActor, {
  principal: (actor) => actor.id,
  schema: Member,
});

const OAuth = Authentication.make("webhook-persist.OAuth", CurrentActor, {
  principal: (actor) => actor.id,
  schema: Schema.Struct(Member.fields),
});

const persisted = Webhook.layer({ persist: true }).pipe(
  Layer.provide([
    KeyValueStore.layerMemory,
    Testing.layer(async () => new Response(null)),
    Dns.layerStatic({ hosts: {} }),
  ])
);

describe("Webhook.layer with persist", () => {
  it.effect(
    "refuses to serve a protected event by webhook where its authentication has no schema, over HTTP and MCP alike",
    () =>
      Effect.gen(function* () {
        const surfaces = [
          ActionHttp.layer(
            ActionHttp.make([Changed], { authentication: Unkept }),
            implementation
          ),
          ActionMcp.layerHttp(implementation, {
            name: "persist",
            version: "1.0.0",
            authentication: Unkept,
          }),
        ];

        const refusals = yield* Effect.forEach(surfaces, (surface) =>
          Effect.gen(function* () {
            const exit = yield* Effect.exit(
              Effect.flatMap(HttpClient.HttpClient, (client) =>
                client.get("/")
              ).pipe(
                Effect.provide(
                  Testing.layer(
                    surface.pipe(
                      Layer.provide(Authentication.layer(Unkept, verify)),
                      Layer.provide(persisted)
                    )
                  )
                )
              )
            );

            return Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "";
          })
        );

        expect(refusals).toStrictEqual([
          expect.stringContaining(
            'Webhook.layer persists webhook subscriptions, but the authentication of "user.changed" has no schema to keep a subscriber\'s identity by (give its Authentication.make a schema)'
          ),
          expect.stringContaining(
            "has no schema to keep a subscriber's identity by"
          ),
        ]);
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect(
    "refuses an event two authentications with different schemas serve",
    () =>
      Effect.gen(function* () {
        const surfaces = Layer.mergeAll(
          ActionHttp.layer(
            ActionHttp.make([Changed], { authentication: Bearer }),
            implementation
          ),
          ActionMcp.layerHttp(implementation, {
            name: "persist",
            version: "1.0.0",
            authentication: OAuth,
          })
        ).pipe(
          Layer.provide([
            Authentication.layer(Bearer, verify),
            Authentication.layer(OAuth, verify),
          ]),
          Layer.provide(persisted)
        );

        const exit = yield* Effect.exit(
          Effect.flatMap(HttpClient.HttpClient, (client) =>
            client.get("/")
          ).pipe(Effect.provide(Testing.layer(surfaces)))
        );

        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain(
          'Webhook.layer persists webhook subscriptions, but "user.changed" is served by two authentications with different schemas (serve each event with one authentication, or give them one schema)'
        );
      }).pipe(Effect.provide(Event.layerMemory))
  );
});
