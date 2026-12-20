import { Context, Effect, Layer } from "effect";

import { MessageNotFound, NotAuthor } from "./Chat.js";
import type { Message } from "./Chat.js";

interface Room {
  readonly last: number;
  readonly messages: readonly Message[];
  readonly cursor: string;
  readonly changes: ReadonlyArray<{ after: string; id: number }>;
}

export class MessageStore extends Context.Service<
  MessageStore,
  {
    readonly epoch: string;
    readonly snapshot: (name: string) => Effect.Effect<Room>;
    readonly rooms: Effect.Effect<
      ReadonlyArray<{ name: string; messages: number }>
    >;
    readonly read: (
      room: string,
      after: number
    ) => Effect.Effect<readonly Message[]>;
    readonly last: (room: string) => Effect.Effect<number>;
    readonly post: (
      room: string,
      author: string,
      text: string
    ) => Effect.Effect<Message>;
    readonly remove: (
      room: string,
      author: string,
      id: number
    ) => Effect.Effect<void, MessageNotFound | NotAuthor>;
  }
>()("live-rpc/MessageStore") {
  static readonly layerMemory = Layer.sync(MessageStore, () => {
    const epoch = crypto.randomUUID();

    const rooms = new Map<string, Room>();

    const room = (name: string): Room =>
      rooms.get(name) ?? { last: 0, messages: [], cursor: epoch, changes: [] };

    const save = (name: string, id: number, messages: readonly Message[]) => {
      const previous = room(name);
      rooms.set(name, {
        last: Math.max(previous.last, id),
        messages,
        cursor: crypto.randomUUID(),
        changes: [...previous.changes, { after: previous.cursor, id }].slice(
          -10
        ),
      });
    };

    return MessageStore.of({
      epoch,
      snapshot: (name) => Effect.sync(() => room(name)),
      rooms: Effect.sync(() =>
        Array.from(rooms, ([name, { messages }]) => ({
          name,
          messages: messages.length,
        }))
      ),
      read: (name, after) =>
        Effect.sync(() => room(name).messages.filter(({ id }) => id > after)),
      last: (name) => Effect.sync(() => room(name).last),
      post: (name, author, text) =>
        Effect.sync(() => {
          const { last, messages } = room(name);
          const message = { id: last + 1, author, text };

          save(name, message.id, [...messages, message]);

          return message;
        }),
      remove: Effect.fn("MessageStore.remove")(function* (name, author, id) {
        const { messages } = room(name);
        const message = messages.find((candidate) => candidate.id === id);

        if (message === undefined) {
          return yield* new MessageNotFound({ id });
        }

        if (message.author !== author) {
          return yield* new NotAuthor({ id });
        }

        save(
          name,
          id,
          messages.filter((kept) => kept !== message)
        );
      }),
    });
  });
}
