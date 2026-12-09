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
