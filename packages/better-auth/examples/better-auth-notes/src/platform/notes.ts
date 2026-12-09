import { Effect, Layer, Schema } from "effect";
import { Migrator, SqlClient, SqlSchema } from "effect/sql";

import { Note } from "../notes/Notes.js";
import { NoteStore } from "../notes/store.js";

const migrations = Layer.effectDiscard(
  Migrator.make({})({
    loader: Migrator.fromRecord({
      "1_note": SqlClient.SqlClient.use(
        (sql) =>
          sql`CREATE TABLE note (id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL)`
      ),
    }),
    table: "note_migrations",
  })
);

export const layerNoteStore = Layer.effect(
  NoteStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const list = SqlSchema.findAll({
      Request: Schema.String,
      Result: Note,
      execute: (owner) =>
        sql`SELECT id, title FROM note WHERE owner = ${owner} ORDER BY rowid`,
    });

    return NoteStore.of({
      create: (owner, title) => {
        const note = { id: crypto.randomUUID(), title };

        return sql`INSERT INTO note ${sql.insert({ ...note, owner })}`.pipe(
          Effect.as(note),
          Effect.orDie
        );
      },
      list: (owner) => list(owner).pipe(Effect.orDie),
    });
  })
).pipe(Layer.provide(Layer.orDie(migrations)));
