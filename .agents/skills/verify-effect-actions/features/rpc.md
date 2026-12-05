# Effect RPC

`ActionRpc` binds actions and events to Effect rpcs, served on a protocol, here a WebSocket. live-rpc is a chat: members post, read and delete in their rooms and watch a room.

## Sub-features

- `rpc-call` posts and reads over one socket, each message carrying its token and room.
- `rpc-watch` streams a post to a member watching the room.
- `rpc-refuse` answers a declared error to a member who may not delete, and to a non-member or an expired token.

## How to get to it (user POV)

A page opens a socket to `/rpc` and calls the chat through `browser.ts`. `src/client.ts` runs that client from Node.

## Driving it with the example's client

Preconditions: `PORT=3418 node --import tsx examples/live-rpc/src/server.ts >"$run/rpc-server.log" 2>&1 &`, its PID recorded, and the log prints `Listening`.

- **Run the client.** `CHAT_URL=ws://127.0.0.1:3418/rpc node --import tsx examples/live-rpc/src/client.ts | tee "$run/rpc-client.txt"` exits 0.
- **Proof.** Its output shows, in order: `ada posts` the message `Deploying at noon.`, `grace reads` it as a member, `grace watches` one `Occurrence` named `message.posted` with that message as `data`, `grace removes it: not-yours`, `ada removes it: removed`, `grace reads ops: { access: 'not-a-member', … }` and `an expired token reads: { access: 'signed-out', … }`.

## Gotchas

- The client prints `rooms, before signing in: []`: listing rooms is public, and the store starts empty.
- The client runs once against a fresh server; a second run sees the first run's state, so restart the server between runs.
