import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect } from "effect";

import { CurrentUser } from "../identity/Identity.js";
import { Notes } from "./Notes.js";
import { NoteStore } from "./store.js";

export const notes = Action.implement(
  Notes,
  Effect.gen(function* () {
    const store = yield* NoteStore;

    return {
      createNote: ({ title }) =>
        Effect.flatMap(CurrentUser, (user) => store.create(user.id, title)),
      listNotes: () =>
        Effect.flatMap(CurrentUser, (user) => store.list(user.id)),
    };
  }),
  { authorize: Action.allowAll }
);
