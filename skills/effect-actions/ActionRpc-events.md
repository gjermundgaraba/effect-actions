# Events over rpcs

An [event type](Event.md) in an RPC binding is a stream rpc named after it, taking `{ input, cursor }`, which pushes each occurrence as the server reads it, beside a unary `<event>/poll` answering a page. By default, `watch(event, input, options)` opens the stream over a socket or HTTP and falls back to polling if the server lacks the stream rpc. After a drop it reconnects from its last cursor. Experimental, as [events](Event.md) are.

Failures: [ActionRpc-failures.md](ActionRpc-failures.md).

## Bind and serve events

List the event types in `ActionRpc.make` beside the actions, and their implementations in `ActionRpc.layer`'s list ([ActionRpc.md](ActionRpc.md#serve-the-rpcs)); live-rpc's binding holds `MessagePosted` beside its actions. The same implementations serve HTTP and MCP too: [build-events/src/routes.ts](node_modules/@gjermundgaraba/effect-actions/examples/build-events/src/routes.ts) serves them all three ways, and says which serialization a watch needs over HTTP.

```ts example=build-events/src/Rpc.ts
import * as ActionRpc from "@gjermundgaraba/effect-actions/ActionRpc";

import {
  BuildFinished,
  FinishBuild,
  PipelineStatus,
  StartBuild,
  TailLog,
} from "./builds/Builds.js";
import { DeployRequested, RequestDeploy } from "./deploys/Deploys.js";
import { Login } from "./identity/Identity.js";

export const Rpc = ActionRpc.make(
  [
    FinishBuild,
    StartBuild,
    TailLog,
    BuildFinished,
    PipelineStatus,
    RequestDeploy,
    DeployRequested,
  ],
  { authentication: Login }
);
```

What a stream rpc sends is on `ActionRpc.layer`; what a watch fails with, and when it reconnects, on `ActionRpc.client`.

## Follow what a request names

Each stream connection and each poll runs the layer's authentication and `middleware`, so a source can read the same request services as an action handler. live-rpc's room travels in a header, which `ResolveRoom` turns into `CurrentRoom` ([ActionRpc.md](ActionRpc.md#send-request-context-with-a-call)): the event's check reads that room's messages, and its `key` is the room, so `postMessage`'s notify for one room wakes that room's pages alone.

```ts example=live-rpc/src/chat/events.ts
import * as Event from "@gjermundgaraba/effect-actions/Event";
import { Effect, Option, Schema } from "effect";

import { authorize } from "./authorize.js";
import { MessagePosted } from "./Chat.js";
import { CurrentRoom } from "./room.js";
import { MessageStore } from "./store.js";

const decodeCursor = Schema.decodeUnknownOption(
  Schema.TemplateLiteralParser([Schema.String, ":", Schema.Int])
);

const positionOf = (epoch: string, cursor: string | null) =>
  decodeCursor(
    cursor?.includes(":") === true ? cursor : `${epoch}:${cursor}`
  ).pipe(
    Option.filter(([of]) => of === epoch),
    Option.map((parts) => parts[2])
  );

export const messageEvents = Event.implement(
  MessagePosted,
  Effect.gen(function* () {
    const store = yield* MessageStore;

    return {
      check: (_input, cursor) =>
        Effect.gen(function* () {
          const room = yield* CurrentRoom;
          const last = yield* store.last(room);

          const after = Option.filter(
            positionOf(store.epoch, cursor),
            (id) => id >= 0 && id <= last
          );

          if (Option.isNone(after)) {
            return {
              cursor: `${store.epoch}:${last}`,
              events: [],
              truncated: cursor !== null,
            };
          }

          const messages = yield* store.read(room, after.value);

          return {
            cursor: `${store.epoch}:${messages.at(-1)?.id ?? after.value}`,
            events: messages.map((data) => ({
              eventId: `${store.epoch}:${room}:${data.id}`,
              data,
            })),
          };
        }),
      key: () => CurrentRoom,
    };
  }),
  { authorize }
);
```

The page sends the room and its token with the watch: `RpcClient.withHeaders` wraps an Effect, so `browser.ts`'s `messages` sets them around the stream, and so on every request it sends again after a drop ([live-rpc/src/browser.ts](node_modules/@gjermundgaraba/effect-actions/examples/live-rpc/src/browser.ts)).

- **Stream or poll.** A watch holds the stream open by default, and polls where the server serves no stream rpc, as an [entity](ActionEntity.md) does; one that should not hold it, such as a page whose socket an object holds while it hibernates, watches with `mode: "poll"`, a unary call for each page, which `ActionRpc.layer` and an entity both serve.
- **Which deployment.** A notification wakes only subscribers in the same process. The live-rpc store is also local. To share a room across processes, use a shared store and keep the check source's periodic reads enabled, or notify every process serving the room. A log fed by `emit` and a `subscription` hook need a server that outlives a request.
