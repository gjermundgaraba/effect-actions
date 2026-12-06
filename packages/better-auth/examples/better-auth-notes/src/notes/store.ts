import { Context } from "effect";
import type { Effect } from "effect";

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
>()("better-auth-notes/NoteStore") {}
