import { Effect, Layer, Schema } from "effect";
import { Migrator, SqlClient, SqlSchema } from "effect/sql";

import { CartStore } from "../cart/store.js";

const addedPerRead = 100;

const migrations = Layer.effectDiscard(
  Migrator.make({})({
    loader: Migrator.fromRecord({
      "1_cart_items": SqlClient.SqlClient.use(
        (sql) =>
          sql`CREATE TABLE cart_items (id INTEGER PRIMARY KEY AUTOINCREMENT, cart TEXT NOT NULL, item TEXT NOT NULL)`
      ),
    }),
    table: "cart_items_migrations",
  })
);

export const layerSqlCarts = Layer.effect(CartStore)(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const items = SqlSchema.findAll({
      Request: Schema.String,
      Result: Schema.Struct({ item: Schema.String }),
      execute: (cart) =>
        sql`SELECT item FROM cart_items WHERE cart = ${cart} ORDER BY id`,
    });

    const newest = SqlSchema.findOne({
      Request: Schema.String,
      Result: Schema.Struct({ id: Schema.Int }),
      execute: (cart) =>
        sql`SELECT COALESCE(MAX(id), 0) AS id FROM cart_items WHERE cart = ${cart}`,
    });

    const addedAfter = SqlSchema.findAll({
      Request: Schema.Struct({ cart: Schema.String, id: Schema.Int }),
      Result: Schema.Struct({ id: Schema.Int, item: Schema.String }),
      execute: ({ cart, id }) =>
        sql`SELECT id, item FROM cart_items WHERE cart = ${cart} AND id > ${id} ORDER BY id LIMIT ${addedPerRead}`,
    });

    return CartStore.of({
      items: (cart) =>
        items(cart).pipe(
          Effect.map((rows) => rows.map(({ item }) => item)),
          Effect.orDie
        ),
      add: (cart, item) =>
        sql`INSERT INTO cart_items (cart, item) VALUES (${cart}, ${item})`.pipe(
          Effect.asVoid,
          Effect.orDie
        ),
      newest: (cart) =>
        newest(cart).pipe(
          Effect.map(({ id }) => id),
          Effect.orDie
        ),
      addedAfter: (cart, id) => addedAfter({ cart, id }).pipe(Effect.orDie),
    });
  })
).pipe(Layer.provide(Layer.orDie(migrations)));
