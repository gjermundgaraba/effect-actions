import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CartStore } from "../cart/store.js";

const decodeItems = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ item: Schema.String }))
);

const decodeNewest = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ id: Schema.Int })])
);

const decodeAdded = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.Int, item: Schema.String }))
);

const addedPerRead = 100;

export const layerSqlCarts = Layer.effect(CartStore)(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`CREATE TABLE IF NOT EXISTS cart_items (id INTEGER PRIMARY KEY AUTOINCREMENT, cart TEXT NOT NULL, item TEXT NOT NULL)`;

    return CartStore.of({
      items: (cart) =>
        sql`SELECT item FROM cart_items WHERE cart = ${cart} ORDER BY id`.pipe(
          Effect.flatMap(decodeItems),
          Effect.map((rows) => rows.map(({ item }) => item)),
          Effect.orDie
        ),
      add: (cart, item) =>
        sql`INSERT INTO cart_items (cart, item) VALUES (${cart}, ${item})`.pipe(
          Effect.asVoid,
          Effect.orDie
        ),
      newest: (cart) =>
        sql`SELECT COALESCE(MAX(id), 0) AS id FROM cart_items WHERE cart = ${cart}`.pipe(
          Effect.flatMap(decodeNewest),
          Effect.map(([{ id }]) => id),
          Effect.orDie
        ),
      addedAfter: (cart, id) =>
        sql`SELECT id, item FROM cart_items WHERE cart = ${cart} AND id > ${id} ORDER BY id LIMIT ${addedPerRead}`.pipe(
          Effect.flatMap(decodeAdded),
          Effect.orDie
        ),
    });
  }).pipe(Effect.orDie)
);
