# ActionEntity

`ActionEntity` serves actions and event types as an Effect Cluster entity. An entity type is a kind of stateful object, such as a chat room, and an entity id names one of them, such as the room `lobby`. The cluster's `Sharding` runs each entity id in one place at a time, on whatever runtime provides it: a Node or SQL cluster, `TestRunner` in a test, or a host that runs one entity per object. Each call reaches the entity its input names, and that entity builds its own handlers.

The example is [shopping-carts](node_modules/@gjermundgaraba/effect-actions/examples/shopping-carts/), carts on one process over SQLite. Failures: [ActionEntity-failures.md](ActionEntity-failures.md).

## Define an entity

Give `ActionEntity.make` the entity type's name, its contracts, actions and event types, and a `key`, which reads the entity id from the input: one function of every input, such as `({ cart }) => cart`, so every contract of an entity names its entity in its input. A field one input lacks is a type error. Protected contracts name their `authentication`, as `ActionRpc.make` takes it ([ActionRpc.md](ActionRpc.md#bind-actions-to-rpcs)); the entity builds that RPC binding itself, as `Cart.binding`, which a socket client calls.

```ts example=shopping-carts/src/entities.ts
import * as ActionEntity from "@gjermundgaraba/effect-actions/ActionEntity";

import { Carts, ItemAdded } from "./cart/Cart.js";
import { Login } from "./identity/Identity.js";

export const Cart = ActionEntity.make("Cart", [...Carts, ItemAdded], {
  authentication: Login,
  key: ({ cart }) => cart,
});
```

Each action is an rpc of the entity, named after it. Each event type is a unary rpc named `<event>/poll`, which answers the occurrences past a cursor, as an HTTP poll does, and `ActionRpc.layer` serves under the same name. The entity is Effect's own `Entity`, so `Entity.makeTestClient` and the rest of Effect's cluster functions take it. What its rpcs send, and why none of its actions' and event types' rpcs is persisted, is on `ActionEntity.make`.

A call another part of the application makes, such as a Worker's settings reading an agent's model, is an action the entity lists and no surface's binding does: `ActionEntity.client` calls it, typed, failing with `Action.Unavailable` where the entity is out of reach. `ActionEntity.reaching` implements it too, so a surface given those implementations names what it serves: an HTTP or RPC binding of the public contracts, and MCP's `contracts`. An entity may also serve native rpcs of its own, given to `make` as `rpcs`: tells, such as a persisted one another entity sends through Effect's `Entity.client`. They authenticate nothing, so no surface serves them. An entity scheduling work of its own for later needs none: it wakes itself with `wakeAt`, below.

## Serve it

`ActionEntity.layer(entity, implementations)` registers the entity with `Sharding`. The implementations are those of the entity's actions and event types, one or a list, as on every surface ([Action.md](Action.md#implement-actions)), and they must cover every one. Provide the layer with what the implementations read at startup, the authentication provider of the entity's descriptor ([Authentication.md](Authentication.md#verify-credentials)), `Event.Events` when the entity has event types, and the cluster's `Sharding`.

Each entity id builds the implementations itself, when the cluster first sends it a message, and shares no build with `Action.layer` provided above it. State an implementation's builder holds belongs to that one entity, and a builder may read `Entity.CurrentAddress` for the id it serves. A service provided to the layer is built once per runner and shared by every entity id on it.

What each entity id must build for itself, such as a store over its own database or `Event.Events` kept there by `Stored.layerEvents`, goes in the layer's `services` option: each entity id builds it as it activates, before its implementations' builders, which read it. The handlers of `make`'s native rpcs go in the layer's `rpcs` option, as Effect's `Entity.toLayer` takes them: each receives Effect's own `Entity.Request`. The handlers may be an object or an Effect that builds one; the Effect runs after `services` and may read their output. Their types come from `make`'s `rpcs`. Handlers written outside `layer` get their types from the entity's `of`, `Room.of({ expire: ({ payload }) => … })`, as with Effect's `Entity.of`. A layer of its own given to `services` reads what each activation provides as `ActionEntity.Activation`.

A handler, an authorizer or an event source reads per call only its caller and what `services` built; the rules, and what a defect does, are on `ActionEntity.layer`.

The example's carts build `CurrentCart` from the entity's address in `services`, and read their items from a store, which the entrypoint provides to the layer, so no state lives in the entity between calls, and the cluster may stop it while idle:

```ts example=shopping-carts/src/routes.ts
import * as ActionEntity from "@gjermundgaraba/effect-actions/ActionEntity";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import { Effect, Layer } from "effect";
import { Entity } from "effect/cluster";

import { CartHttp } from "./Api.js";
import { carts, itemsAdded } from "./cart/handlers.js";
import { CurrentCart } from "./cart/held.js";
import { Cart } from "./entities.js";
import { authenticate } from "./identity/verifier.js";

const cartOfAddress = Layer.effect(CurrentCart)(
  Effect.map(Entity.CurrentAddress, ({ entityId }) => entityId)
);

export const entities = ActionEntity.layer(Cart, [carts, itemsAdded], {
  services: cartOfAddress,
}).pipe(Layer.provide(authenticate));

export const routes = ActionHttp.layer(
  CartHttp,
  ActionEntity.reaching(Cart)
).pipe(Layer.provide(authenticate));
```

Its [server.ts](node_modules/@gjermundgaraba/effect-actions/examples/shopping-carts/src/server.ts) runs both on Effect's `SingleRunner` over one SQLite file.

A protected action authenticates each call from the headers its envelope carries, as an RPC message does. Then the input decodes, and an input whose key names another entity is refused with `Forbidden` before the implementation's `authorize` runs.

## Wake it later

An entity schedules work for later with `ActionEntity.wakeAt(at)`, read in its `services`, a builder or a handler: a persisted tell the entity sends itself, which succeeds once the runtime has stored it and fails with `Action.Unavailable` where it could not. When it is due, the layer's `onWake` runs with the time it was due, in whichever activation is current, built again where the entity had stopped, so the wake outlives eviction, a restart and a deploy.

`onWake` is a check, as a Durable Object's alarm handler is: it does what is due by then and asks `wakeAt` for the next time. The rules are on `ActionEntity.wakeAt` and `ActionEntity.LayerOptions`' `onWake`.

## Call it

`ActionEntity.client(entity)` is Effect's `Entity.client` with one typed method per action, each call sent to the entity its input's key names: `(yield* ActionEntity.client(Room)).postMessage({ room: "lobby", text })`. Send credentials by setting headers with `RpcClient.withHeaders` around a call. The entity's native rpcs are on `ActionEntity.nativeClient(entity)`, Effect's own client for an entity id, `(yield* ActionEntity.nativeClient(Room))("lobby").expire()`. A call through either that the entity could not be reached for, or that did not answer within `client(entity, { timeout })`, 20 seconds by default, fails with the built-in `Action.Unavailable`, as through `reaching` below. What a call fails with is `ActionEntity.MethodError`, and the transport rules are on `ActionEntity.client`.

## Reach it from any surface

`ActionEntity.reaching(entity)` returns one implementation of the entity's actions and event types that any surface serves beside its own, `ActionHttp.layer`, `ActionRpc.layer` or `ActionMcp.layerHttp`, given a binding of the same contracts or some of them, such as an HTTP binding of its actions alone: each call goes through `Entity.client` to the entity its input's key names, with the caller's headers `ActionEntity.forwardedHeaders` keeps, so one HTTP or MCP endpoint serves every room. The example's `routes` above serve every cart that way.

The surface authenticates a protected call with its own binding's descriptor and the entity authenticates it again, so provide the authentication provider to both.

A call the entity could not be reached for, or that did not answer within `reaching(entity, { timeout })`, 20 seconds by default, fails with the built-in `Action.Unavailable`, a 503 with `Retry-After` over HTTP, whose message says the entity may still run it. The deadline bounds each call and each poll, never a stream or a watch; its rules are on `ActionEntity.EntityCallOptions`, the options `client` and `nativeClient` take too.

An event is followed through the entity's poll rpc, so no watcher holds an entity open; a stream polls it from the surface. What crosses the two hops, and what does not, is on `ActionEntity.reaching`.

A server outside the cluster that forwards a socket's calls into the entity, such as a socket host, forwards those rpcs of `ActionEntity.bindingRpcs(entity)` its own binding lists, never the entity's internal actions or native rpcs, which authenticate nothing; its clients call them with `ActionRpc.client` of that binding, whose watch polls them.

## Watch an event

The client's `watch(event, input, options)` follows an event by polling its rpc, as `Action.client`'s does, so an entity holds no stream open for a watcher and a runtime may put an idle entity to sleep. The rules are on `ActionEntity.client`, and what ends a watch on `ActionEntity.WatchError`.

## Deliver its events by webhook

A protected event served through `ActionEntity.reaching` is offered webhook delivery ([Webhook.md](Webhook.md)), held by the entity its input's key names: the surface sends each subscribe and unsubscribe there with the caller's headers, and the entity delivers from the `Webhook.layer` in its layer's `services`. An entity without one refuses the subscribe as `Unsupported`.

Give that layer `persist`, so a later activation restores each entity id's subscriptions, and mark a check source over the entity's own store `notified`. The rules, retry waits and refusals included, are on `ActionEntity.LayerOptions`' `services`, and the rpcs carrying a subscription on `ActionEntity.make`.

## Test it

Provide the layer with `TestRunner.layer`, the in-memory cluster, and call it through `ActionEntity.client`. A `TestRunner` keeps real time, so run such a test with `it.live`, not `it.effect`. `Entity.makeTestClient` runs the entity with no runner, and its client speaks the rpcs' JSON rather than typed methods. The example's test serves its routes over `Testing.layer` and its entity on `TestRunner`, each test on a fresh in-memory database:

```ts example=shopping-carts/test/routes.test.ts
import { SqliteClient } from "@effect/sql-sqlite-node";
import { expect, it } from "@effect/vitest";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Effect, Layer, Result, Stream } from "effect";
import { TestRunner } from "effect/cluster";
import { HttpClient, HttpClientRequest } from "effect/http";

import { CartHttp } from "../src/Api.js";
import { cartLimit, ItemAdded } from "../src/cart/Cart.js";
import { layerSqlCarts } from "../src/platform/sql-carts.js";
import { entities, routes } from "../src/routes.js";

const server = Testing.layer(routes).pipe(
  Layer.provideMerge(entities),
  Layer.provide([TestRunner.layer, layerSqlCarts, Event.layerMemory]),
  Layer.provide(Layer.orDie(SqliteClient.layer({ filename: ":memory:" })))
);

const shopperAs = (token: string) =>
  ActionHttp.client(CartHttp, {
    transformClient: HttpClient.mapRequest(
      HttpClientRequest.bearerToken(token)
    ),
  });

it.live("keeps each cart in the entity its id names, its own shopper's", () =>
  Effect.gen(function* () {
    const ada = yield* shopperAs("ada");
    const grace = yield* shopperAs("grace");

    yield* ada.addItem({ cart: "ada", item: "tea" });
    yield* grace.addItem({ cart: "grace", item: "milk" });

    expect(yield* ada.viewCart({ cart: "ada" })).toStrictEqual({
      items: ["tea"],
    });

    const refused = yield* Effect.flip(
      grace.addItem({ cart: "ada", item: "salt" })
    );

    expect(refused._tag).toBe("Forbidden");
    expect(yield* grace.viewCart({ cart: "grace" })).toStrictEqual({
      items: ["milk"],
    });
  }).pipe(Effect.provide(server))
);

it.live(
  "adds one item past the cart's limit nowhere, however many arrive at once",
  () =>
    Effect.gen(function* () {
      const ada = yield* shopperAs("ada");

      const added = yield* Effect.forEach(
        Array.from({ length: cartLimit + 1 }, (_, n) => `item ${n}`),
        (item) => Effect.result(ada.addItem({ cart: "ada", item })),
        { concurrency: "unbounded" }
      );

      expect(added.filter(Result.isFailure)).toMatchObject([
        { failure: { _tag: "CartFull", limit: cartLimit } },
      ]);
      expect((yield* ada.viewCart({ cart: "ada" })).items).toHaveLength(
        cartLimit
      );
    }).pipe(Effect.provide(server))
);

it.live("sends a watch of a cart the items added to it since its cursor", () =>
  Effect.gen(function* () {
    const ada = yield* shopperAs("ada");
    const grace = yield* shopperAs("grace");

    yield* ada.addItem({ cart: "ada", item: "tea" });
    yield* grace.addItem({ cart: "grace", item: "milk" });
    yield* ada.addItem({ cart: "ada", item: "salt" });

    const added = yield* ada
      .watch(ItemAdded, { cart: "ada" }, { cursor: "0" })
      .pipe(Stream.take(2), Stream.runCollect);

    expect(
      added.map((received) =>
        received._tag === "Occurrence" ? received.data.item : received._tag
      )
    ).toStrictEqual(["tea", "salt"]);
  }).pipe(Effect.provide(server))
);
```
