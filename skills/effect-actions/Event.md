# Event

`Event.make` defines an event type: something that happens, which subscribers receive as it happens, each subscription selecting with its own arguments. `Event.implement` binds it to the source its occurrences come from, behind an authorizer. Event implementations go in the same list as action implementations: `Action.client` watches them in process; an MCP endpoint ([ActionMcp.md](ActionMcp.md#serve-events)), HTTP routes ([ActionHttp.md](ActionHttp.md#serve-and-watch-events)) and rpcs ([ActionRpc-events.md](ActionRpc-events.md)) serve them, and a cluster entity answers watches by polling ([ActionEntity.md](ActionEntity.md#watch-an-event)); a server POSTs them to a subscriber's callback by webhook ([Webhook.md](Webhook.md)); and a CLI watches them ([ActionCli.md](ActionCli.md#watch-events)). Events are experimental: their surfaces follow MCP's events extension, SEP-3415, a draft, and may change with it.

Failures: [Event-failures.md](Event-failures.md).

## Define an event type

One `Event.make` per event type, in the domain's contract file, beside its actions: `input` is what a subscription takes, `payload` what each occurrence carries, and `caller` who may subscribe, as on an action ([Action.md](Action.md#say-who-may-call-an-action)).

```ts example=build-events/src/builds/Builds.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import { Schema } from "effect";

import { CurrentMember } from "../identity/Identity.js";

const Pipeline = Schema.String.annotate({
  description: "A pipeline's name, such as api.",
});

const Status = Schema.Literals(["passed", "failed"]).annotate({
  description: "How the build ended.",
});

export const Build = Schema.Struct({
  id: Schema.String,
  pipeline: Pipeline,
  status: Status,
});

export type Build = typeof Build.Type;

export const FinishBuild = Action.make("finishBuild", {
  description: "Record that a build of a pipeline finished.",
  input: { pipeline: Pipeline, status: Status },
  success: Build,
  readOnly: false,
  caller: CurrentMember,
});

export const StartBuild = Action.make("startBuild", {
  description:
    "Run a build of a pipeline, reporting each step, and record how it ended.",
  input: { pipeline: Pipeline },
  success: Build,
  progress: {
    step: Schema.String.annotate({
      description: "The step that started, such as test.",
    }),
    done: Schema.Finite.annotate({
      description: "How many steps finished before it.",
    }),
    total: Schema.Finite.annotate({
      description: "How many steps the build has.",
    }),
  },
  readOnly: false,
  caller: CurrentMember,
});

export class BuildNotFound extends Schema.TaggedError<
  BuildNotFound,
  { readonly brand: unique symbol }
>()("BuildNotFound", { buildId: Schema.String }, { httpApiStatus: 404 }) {}

export const TailLog = Action.make("tailLog", {
  description: "Stream a build's log, line by line.",
  input: {
    buildId: Schema.String.annotate({
      description: "The build's id, such as build-1.",
    }),
  },
  success: Action.Stream({ line: Schema.String }),
  error: BuildNotFound,
  readOnly: true,
  caller: CurrentMember,
});

export const BuildFinished = Event.make("build.finished", {
  description: "A build of a pipeline you may see finished.",
  input: {
    pipeline: Schema.optional(Pipeline).annotate({
      description: "Only this pipeline's builds.",
    }),
    status: Schema.optional(Status).annotate({
      description: "Only builds that ended so.",
    }),
  },
  payload: Build,
  caller: CurrentMember,
});

export const PipelineStatus = Event.make("pipeline.status", {
  description:
    "The pipeline's latest build status, first as it is and then whenever it changes.",
  input: { pipeline: Pipeline },
  payload: {
    status: Schema.NullOr(Status).annotate({
      description: "How it ended; null before any did.",
    }),
  },
  caller: CurrentMember,
});
```

The name's form is in the message `Invalid event name` throws. A contract says nothing about how it is delivered: each surface decides that, as it decides an action's route.

## Read from an upstream you can ask

When the upstream can be asked what happened since a position, such as a table with a sequence column, a change feed or a history API, give `check`: one function, from the subscription's input and a cursor to the occurrences since it and the cursor after them. It answers every subscriber, one that polls and one that holds a stream open alike, running as that subscriber.

```ts example=build-events/src/builds/events.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import { Effect } from "effect";

import { CurrentMember } from "../identity/Identity.js";
import { BuildFinished } from "./Builds.js";
import { BuildStore } from "./store.js";

export const buildEvents = Event.implement(
  BuildFinished,
  Effect.gen(function* () {
    const store = yield* BuildStore;

    return {
      check: ({ pipeline, status }, cursor) =>
        Effect.gen(function* () {
          const member = yield* CurrentMember;

          const page = yield* store.finishedSince(
            member.pipelines,
            cursor,
            100
          );

          return {
            cursor: page.cursor,
            hasMore: page.hasMore,
            truncated: page.truncated,
            events: page.builds
              .filter(
                (build) => pipeline === undefined || build.pipeline === pipeline
              )
              .filter(
                (build) => status === undefined || build.status === status
              )
              .map((build) => ({
                eventId: `${page.epoch}/${build.id}`,
                data: build,
              })),
          };
        }),
    };
  }),
  { authorize: Action.allowAll }
);
```

[build-events/src/builds/store.ts](node_modules/@gjermundgaraba/effect-actions/examples/build-events/src/builds/store.ts) is the store. What a check answers for a first subscription and a stale cursor is on `Event.Page`; the rest of a check's rules are on `Event.Check`.

By default a stream checks again after 5 seconds. The source can change the interval with `Event.Page.nextPoll`, or rely on notifications alone with `Event.Check.notified`. After a local write, call `Event.Events`' `notify` as [build-events/src/builds/handlers.ts](node_modules/@gjermundgaraba/effect-actions/examples/build-events/src/builds/handlers.ts) does. Keep polling if other processes can write without notifying this server.

Where the store appends entries under increasing integer ids that last as long as it does, such as a SQLite table's `INTEGER PRIMARY KEY`, `Event.appended` builds the check from the newest id and a read after an id, as [shopping-carts/src/cart/handlers.ts](node_modules/@gjermundgaraba/effect-actions/examples/shopping-carts/src/cart/handlers.ts) does over [its SQL table](node_modules/@gjermundgaraba/effect-actions/examples/shopping-carts/src/platform/sql-carts.ts): the cursor is the last id read, and what a stale cursor answers is on `Event.appended`.

- **Check what a subscriber may see where the data is read**, as an action's handler does: `authorize` decides whether it may subscribe at all, and receives the event type, not the subscription's input.

## Send a value whole

Use `current` when subscribers need the latest value, such as a pipeline's status. They receive the initial value, then a new one only when a notification leads to a different value. The library tracks the revision and the digest of the last value in the cursor. Use `check` or `log` when every change matters.

```ts example=build-events/src/builds/status.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import { Effect } from "effect";

import { CurrentMember } from "../identity/Identity.js";
import { PipelineStatus } from "./Builds.js";
import { BuildStore } from "./store.js";

export const statusEvents = Event.implement(
  PipelineStatus,
  Effect.gen(function* () {
    const store = yield* BuildStore;

    return {
      current: ({ pipeline }) =>
        Effect.gen(function* () {
          const member = yield* CurrentMember;

          return { status: yield* store.statusOf(member.pipelines, pipeline) };
        }),
      key: ({ pipeline }) => pipeline,
    };
  }),
  { authorize: Action.allowAll }
);
```

[build-events/src/builds/handlers.ts](node_modules/@gjermundgaraba/effect-actions/examples/build-events/src/builds/handlers.ts) notifies after each build with its pipeline as the key, so a build wakes only that pipeline's subscribers. A notify that leaves the value as the subscriber saw it sends nothing. A polling client asks again at the source's `nextPoll`, 5 seconds by default, where a value changing faster is worth a quicker poll; why a value written as it is read is not missed is on `Event.Current`.

## Keep what nothing else keeps

When no store keeps the occurrences, such as a request made and answered at once or an upstream that only pushes, give `log`: the library keeps each occurrence published to it for subscribers resuming from a cursor, and gives each subscriber what its `match` accepts, shaped by its `transform`.

```ts example=build-events/src/deploys/events.ts
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as Event from "@gjermundgaraba/effect-actions/Event";
import { Effect } from "effect";

import { CurrentMember } from "../identity/Identity.js";
import { Approvers } from "./approvers.js";
import { DeployRequested } from "./Deploys.js";

export const deployEvents = Event.implement(
  DeployRequested,
  Effect.gen(function* () {
    const approvers = yield* Approvers;

    return {
      log: {},
      match: ({ environment }, deploy) =>
        environment === undefined || deploy.environment === environment,
      subscription: ({ environment }) =>
        Effect.flatMap(CurrentMember, (member) =>
          approvers.standBy(environment, member.id)
        ),
    };
  }),
  { authorize: Action.allowAll }
);
```

The action publishes each request with `Event.Events`' `publish`, in [build-events/src/deploys/handlers.ts](node_modules/@gjermundgaraba/effect-actions/examples/build-events/src/deploys/handlers.ts). An upstream that is a stream, such as a message bus, gives it as `log.emit`, each occurrence with the `key` `publish` would take, which the library consumes from the start of a surface serving its event type: kitchen-sink's [issues/events.ts](node_modules/@gjermundgaraba/effect-actions/examples/kitchen-sink/src/issues/events.ts). How much the log keeps, and what a cursor from another process or a restart reads as under each `Event.Events`, are on `Event.Log`.

- **Prefer `check` when the upstream keeps its own cursor.** Subscribers can resume after a restart as long as the upstream still serves that cursor.

## Set up a subscription upstream

When each subscription needs something set up upstream while it lasts, such as joining the channel it watches, give the source a `subscription`, as `deployEvents` above does: a scoped Effect, whose finalizer tears it down, run as the subscriber. How long it lasts is on `Event.Check`'s `subscription` and `lease` options, which `Event.Current` and `Event.Log` share.

## Announce to the subscribers

Use `Event.Events` to announce writes. Call `notify` for a `check` or `current` source and `publish` for a `log` source. A `key` limits which subscribers wake, as [live-rpc/src/chat/events.ts](node_modules/@gjermundgaraba/effect-actions/examples/live-rpc/src/chat/events.ts) does for rooms. See `Event.KeyOptions` for unkeyed subscribers.

Provide one `Event.layerMemory` around the handlers and the surfaces serving the events, as [build-events/src/server.ts](node_modules/@gjermundgaraba/effect-actions/examples/build-events/src/server.ts) does. To keep logs and revisions across restarts, provide `Stored.layerEvents` over a persistent SQLite `SqlClient`. Its log can replay occurrences within the retention limits on `Event.Log`. A `check` source still needs its own durable history. See both layers' JSDoc for when subscribers wake and what survives a transaction rollback.

## Watch in process

Give `Action.client` the event implementations and call `watch(event, input, options)`. The stream authorizes the caller when it starts. It emits `Event.Received` values, including a `Gap` when occurrences were missed. To resume across watches, reuse a cursor store such as `Event.memoryCursors()` in `resume: { store }`. Use `onWatch` to observe reconnects and progress even when the watch has no occurrences to deliver. See `Event.WatchOptions` for signals and cursor keys and [Testing.md](Testing.md#test-events) for an in-process watch.

## Keep a snapshot current

For a view that must distinguish “connected” from “finished replaying”, use `synchronize: true` on the watch, not the `onWatch` observer. See [the room view](node_modules/@gjermundgaraba/effect-actions/examples/live-rpc/src/live.ts) and its [change source](node_modules/@gjermundgaraba/effect-actions/examples/live-rpc/src/chat/changes.ts). The snapshot and its cursor describe the same authorized view. Post notifications alone cannot keep this list current: a deletion must remove the row too.

Fold changes in order. Keep showing the value as stale until the watch says it caught up, even if an occurrence has already arrived. On a gap, read a replacement snapshot **and its cursor** before subscribing again. A stream retry around the whole loop can run forever because each snapshot counts as progress. The example bounds repeated gaps by successful catch-up instead. Stop the old reader before changing identities.

Upgrade HTTP and RPC servers first. Older servers that reject extra input fields refuse a synchronized stream before it opens. Automatic selection can use polling when a peer lacks stream support, but never treats invalid input as permission to try another mode. Use `mode: "poll"` explicitly during a rolling upgrade if the server already returns complete pages.
