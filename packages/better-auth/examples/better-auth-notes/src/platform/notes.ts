import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Note } from "../notes/Notes.js";
import { NoteStore } from "../notes/store.js";

const decodeNotes = Schema.decodeUnknownEffect(Schema.Array(Note));

export const layerNoteStore = Layer.effect(
  NoteStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`CREATE TABLE IF NOT EXISTS note (id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL)`;

    return NoteStore.of({
      create: (owner, title) => {
        const note = { id: crypto.randomUUID(), title };

        return sql`INSERT INTO note ${sql.insert({ ...note, owner })}`.pipe(
          Effect.as(note),
          Effect.orDie
        );
      },
      list: (owner) =>
        sql`SELECT id, title FROM note WHERE owner = ${owner} ORDER BY rowid`.pipe(
          Effect.flatMap(decodeNotes),
          Effect.orDie
        ),
    });
  }).pipe(Effect.orDie)
);
