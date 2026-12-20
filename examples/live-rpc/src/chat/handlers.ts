import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import { Effect } from "effect";

import { CurrentMember } from "../identity/Identity.js";
import { authorize } from "./authorize.js";
import { ListRooms, MessageChanged, MessagePosted, Messages } from "./Chat.js";
import { CurrentRoom } from "./room.js";
import { MessageStore } from "./store.js";

export const rooms = Action.implement(
  ListRooms,
  Effect.gen(function* () {
    const store = yield* MessageStore;

    return () => Effect.map(store.rooms, (found) => ({ rooms: found }));
  })
);

export const messages = Action.implement(
  Messages,
  Effect.gen(function* () {
    const store = yield* MessageStore;
    const events = yield* Event.Events;

    return {
      snapshot: () =>
        Effect.gen(function* () {
          const { messages: current, cursor } = yield* store.snapshot(
            yield* CurrentRoom
          );

          return { messages: current, cursor };
        }),
      readMessages: ({ after }) =>
        Effect.gen(function* () {
          const room = yield* CurrentRoom;

          return { messages: yield* store.read(room, after) };
        }),
      postMessage: ({ text }) =>
        Effect.gen(function* () {
          const room = yield* CurrentRoom;
          const member = yield* CurrentMember;
          const message = yield* store.post(room, member.id, text);

          yield* events.notify(MessagePosted, { key: room });

          yield* events.notify(MessageChanged, { key: room });

          return message;
        }),
      deleteMessage: ({ id }) =>
        Effect.gen(function* () {
          const room = yield* CurrentRoom;
          const member = yield* CurrentMember;

          yield* store.remove(room, member.id, id);
          yield* events.notify(MessageChanged, { key: room });
        }),
    };
  }),
  { authorize }
);
