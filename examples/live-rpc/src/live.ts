import type * as ActionRpc from "@gjermundgaraba/effect-actions/ActionRpc";
import { Data, Effect, Schedule, Stream } from "effect";
import { RpcClient } from "effect/rpc";

import type { Message } from "./chat/Chat.js";
import { MessageChanged, roomHeader } from "./chat/Chat.js";
import type { Rpc } from "./Rpc.js";

export interface View {
  readonly messages: readonly Message[];
  readonly current: boolean;
}

export class RepeatedGap extends Data.TaggedError("RepeatedGap")<{
  readonly room: string;
}> {}

export const followRoom = Effect.fn("followRoom")(
  function* (
    client: Pick<ActionRpc.Client<typeof Rpc>, "watch" | "snapshot">,
    room: string,
    _token: string,
    show: (view: View | null) => Effect.Effect<void>
  ) {
    let resetting = false;

    const publish = (view: View) => {
      if (view.current) {
        resetting = false;
      }

      return show(view);
    };

    while (true) {
      const { messages, cursor } = yield* client.snapshot();

      yield* client
        .watch(
          MessageChanged,
          {},
          {
            cursor,
            synchronize: true,
            reconnect: Schedule.recurs(5),
          }
        )
        .pipe(
          Stream.scan(
            (): View => ({ messages, current: false }),
            (view, item) => {
              switch (item._tag) {
                case "CatchingUp": {
                  return { ...view, current: false };
                }

                case "CaughtUp": {
                  return { ...view, current: true };
                }

                case "Occurrence": {
                  const { id, message } = item.data;
                  const others = view.messages.filter((row) => row.id !== id);

                  return {
                    ...view,
                    messages: message === null ? others : [...others, message],
                  };
                }

                case "Gap": {
                  return { current: false, messages: [] };
                }
              }
            }
          ),
          Stream.drop(1),
          Stream.runForEach(publish)
        );

      if (resetting) {
        return yield* new RepeatedGap({ room });
      }

      resetting = true;
    }
  },
  (effect, _client, room, token, show) =>
    effect.pipe(
      RpcClient.withHeaders({
        authorization: `Bearer ${token}`,
        [roomHeader]: room,
      }),
      Effect.ensuring(show(null))
    )
);
