import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Schema } from "effect";

import { CurrentUser } from "../identity/Identity.js";

export const Note = Schema.Struct({ id: Schema.String, title: Schema.String });

export const CreateNote = Action.make("createNote", {
  description: "Write a note of your own.",
  input: { title: Schema.String, requestId: Schema.optional(Schema.String) },
  success: Note,
  readOnly: false,
  idempotencyKey: "requestId",
  caller: CurrentUser,
});

export const ListNotes = Action.make("listNotes", {
  description: "List your notes.",
  success: Schema.Array(Note),
  readOnly: true,
  caller: CurrentUser,
});

export const Notes = [CreateNote, ListNotes] as const;
