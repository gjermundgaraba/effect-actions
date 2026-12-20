# live-rpc

A chat served as Effect RPC over a WebSocket: one connection per page, many calls on it. Members post, read and delete messages in the rooms they belong to, and watch a room, each post reaching their page as it is made; anyone may list the rooms. The client sends a token and room with each protected call and watch. To serve these same actions as JSON too, see [ActionRpc.md](../../docs/ActionRpc.md#serve-the-rpcs).

## Run it

From the repository root, after `vp install` (from an installed package, see [Run one](../README.md#run-one)):

```sh
node --import tsx examples/live-rpc/src/server.ts     # 127.0.0.1:3000, HOST and PORT to change
node --import tsx examples/live-rpc/src/client.ts     # CHAT_URL to change, ws://127.0.0.1:3000/rpc

vp test examples/live-rpc
```

`client.ts` runs the browser's client from Node: two members on one socket, a watch of the room, then each declared error and refusal a page handles. `browser.ts` is imported by a page, not run: `openChat` for a page that is an Effect program; `page.ts` wraps it as `connect(url)` for one that calls with promises.

## Layout

```text
src/
├── chat/
│   ├── Chat.ts        contract: schemas, errors, actions, MessagePosted, MessageChanged, the room header and its default
│   ├── store.ts       MessageStore, the service the handlers call, and its Layer
│   ├── room.ts        CurrentRoom, and the RPC middleware providing it per message
│   ├── authorize.ts   the one authorization rule: a member of the room
│   ├── handlers.ts    Action.implement: contract to store, a post or removal notifying its room
│   ├── changes.ts    MessageChanged: replacements and removals since a snapshot
│   └── events.ts      Event.implement: MessagePosted read from the store, keyed by room
├── identity/
│   ├── Identity.ts    contract: CurrentMember and the Login descriptor
│   ├── members.ts     the demo members
│   └── verifier.ts    Authentication.layer: tokens to members, server only
├── Rpc.ts             the RPC binding of every action and event
├── routes.ts          the rpcs, authenticated and with their middleware, not yet on a protocol
├── server.ts          entrypoint: the rpcs over a WebSocket at /rpc, its messages bounded, one Events
├── browser.ts         client module: the connection and the chat, as one Effect program
├── live.ts            a snapshot and synchronized watch as one cancellable room view
├── page.ts            the same chat as promises, for a page that is not one
└── client.ts          entrypoint: that client, run from Node
test/
├── chat/              in process, with Action.client, a watch included
├── routes.test.ts     over RPC in memory, with Testing.layer, a watch over NDJSON
├── browser.test.ts    the page's client against the same rpcs
└── server.test.ts     the socket itself: a listening port, connect(url), a watch, the bound on a message
```

## Where to look

| To see | Read |
| --- | --- |
| An RPC binding naming its authentication descriptor | `src/Rpc.ts` |
| Serving the binding with `ActionRpc.layer` before choosing a protocol | `src/routes.ts` |
| Serving them over a WebSocket, speaking JSON | `src/server.ts` |
| A verifier that runs for each protected call or watch | `src/identity/verifier.ts` |
| Native `RpcMiddleware` providing a per-request service, with a default | `src/chat/room.ts` |
| Handlers reading that service, and the rule that reads it | `src/chat/handlers.ts`, `src/chat/authorize.ts` |
| A public rpc beside protected ones | `src/chat/Chat.ts` |
| A socket client setting headers for room actions and watches | `src/browser.ts` |
| Who owns the socket, and how a promise page keeps it open | `src/browser.ts`, `src/page.ts` |
| A declared error and the built-in refusals handled by tag | `src/browser.ts` |
| Running that client from Node, two callers on one socket | `src/client.ts` |
| Testing handlers and authorization with no transport | `test/chat/chat.test.ts` |
| Testing rpcs, authentication and middleware in memory | `test/routes.test.ts` |
| Testing the client's handling of each error and refusal | `test/browser.test.ts` |
| Testing over a real WebSocket | `test/server.test.ts` |
| An event read from the store, its `key` the room a header names | `src/chat/events.ts` |
| A handler notifying the room it posted to | `src/chat/handlers.ts` |
| A page watching a room, its headers on the stream, across drops | `src/browser.ts`, `src/page.ts` |
| Testing a watch in process, over RPC, and over a real WebSocket | `test/chat/chat.test.ts`, `test/routes.test.ts`, `test/server.test.ts` |

## A live room instead of post notifications

A post notification cannot remove a deleted message. [followRoom](src/live.ts) starts from a snapshot of the authorized room and watches [changes](src/chat/changes.ts) at its cursor. The [in-memory store](src/chat/store.ts) saves only the last ten changed ids, not the text of deleted messages. A change supplies the message as it is now or removes it. This is a list, not a transcript of every edit. A real store must read the list and cursor together and commit a change and its position together.

Treat every view with `current: false` as provisional. A gap clears the list, then the reader takes a replacement snapshot after the watch ends. A second gap before catching up fails with `RepeatedGap`. On exit, including a refusal, `null` clears the view.

- [Two readers on one scoped socket](test/server.test.ts): interrupt one without closing the other, then reconnect with no changes.
- [Replay, a gap and a change of account](test/routes.test.ts): await interruption of the old reader before starting the next one. Its reload must not write to the new member's screen.
