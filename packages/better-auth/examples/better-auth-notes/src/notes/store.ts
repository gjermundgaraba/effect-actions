import { Context, Effect, Layer } from "effect";

import type { Note } from "./Notes.js";

export class NoteStore extends Context.Service<
  NoteStore,
  {
    readonly create: (
      owner: string,
      title: string
    ) => Effect.Effect<typeof Note.Type>;
    readonly list: (
      owner: string
    ) => Effect.Effect<ReadonlyArray<typeof Note.Type>>;
  }
>()("better-auth-notes/NoteStore") {
  static readonly layerMemory = Layer.sync(NoteStore, () => {
    const notes = new Map<string, Array<typeof Note.Type>>();

    return NoteStore.of({
      create: (owner, title) =>
        Effect.sync(() => {
          const note = { id: crypto.randomUUID(), title };
          notes.set(owner, [...(notes.get(owner) ?? []), note]);

          return note;
        }),
      list: (owner) => Effect.sync(() => notes.get(owner) ?? []),
    });
  });
}
