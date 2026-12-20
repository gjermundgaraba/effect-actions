import * as Event from "@gjermundgaraba/effect-actions/Event";
import { Effect } from "effect";

import { authorize } from "./authorize.js";
import { MessageChanged } from "./Chat.js";
import { CurrentRoom } from "./room.js";
import { MessageStore } from "./store.js";

export const changes = Event.implement(
  MessageChanged,
  Effect.gen(function* () {
    const store = yield* MessageStore;

    return {
      key: () => CurrentRoom,
      check: (_input, after) =>
        Effect.gen(function* () {
          const name = yield* CurrentRoom;

          const {
            cursor,
            messages,
            changes: history,
          } = yield* store.snapshot(name);

          if (after === null || after === cursor) {
            return { cursor, events: [] };
          }

          const start = history.findIndex((change) => change.after === after);

          if (start === -1) {
            return { cursor, events: [], truncated: true };
          }

          return {
            cursor,
            events: history.slice(start).map((change) => ({
              eventId: `${name}:${change.after}`,
              data: {
                id: change.id,
                message: messages.find(({ id }) => id === change.id) ?? null,
              },
            })),
          };
        }),
    };
  }),
  { authorize }
);
