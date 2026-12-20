import { expectTypeOf } from "@effect/vitest";
import { Context, DateTime, Effect, Layer, Redacted, Schema } from "effect";
import type { Stream } from "effect";
import { Entity } from "effect/cluster";
import type { Sharding } from "effect/cluster";
import { HttpServerRequest } from "effect/http";
import { Rpc as NativeRpc, RpcGroup } from "effect/rpc";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionEntity from "../../src/entity/ActionEntity.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";

class Actor extends Context.Service<Actor, string>()("entity-types/Actor") {
  static principal(actor: string) {
    return actor;
  }
}

class Tenant extends Context.Service<Tenant, string>()("entity-types/Tenant") {
  static principal(tenant: string) {
    return tenant;
  }
}

class Rooms extends Context.Service<Rooms, ReadonlyMap<string, string>>()(
  "entity-types/Rooms"
) {}

class Missing extends Schema.TaggedError<
  Missing,
  { readonly brand: unique symbol }
>()("Missing", { id: Schema.String }) {}

const Get = Action.make("get", {
  description: "Read a note in a room",
  readOnly: true,
  caller: Actor,
  input: { room: Schema.String, id: Schema.String },
  success: Schema.String,
  error: Missing,
});

const Open = Action.make("open", {
  description: "Answer anyone in a room",
  readOnly: true,
  caller: Action.Anyone,
  input: { room: Schema.String },
  success: Schema.String,
});

const Changed = Event.make("changed", {
  description: "A room changed",
  input: { room: Schema.String },
  payload: { id: Schema.String },
  caller: Action.Anyone,
});

const SignedIn = Authentication.make("entity-types.SignedIn", Actor);

const signIn = Authentication.layer(SignedIn, ({ credential: token }) =>
  Effect.succeed(Redacted.value(token))
);

const byRoom = ({ room }: { readonly room: string }) => room;

const Room = ActionEntity.make("Room", [Get, Open, Changed], {
  authentication: SignedIn,
  key: byRoom,
});

expectTypeOf(Room.binding).toEqualTypeOf<
  ActionRpc.Binding<
    ReadonlyArray<typeof Get | typeof Open>,
    [],
    typeof SignedIn,
    ReadonlyArray<typeof Changed>
  >
>();

expectTypeOf(Room.key).toEqualTypeOf<ActionEntity.Key<typeof Room.binding>>();

ActionEntity.make("Room", [Get, Open, Changed], {
  authentication: SignedIn,
  // @ts-expect-error -- one key reads only a field every input of the contracts declares.
  key: ({ id }: { readonly id: string }) => id,
});

ActionEntity.make("Room", [Get, Open, Changed], {
  authentication: SignedIn,
  key: byRoom,
  // @ts-expect-error -- an entity runs no middleware, so it declares no errors of its own.
  error: Missing,
});

// @ts-expect-error -- protected contracts name their authentication.
ActionEntity.make("Room", [Get, Open, Changed], { key: byRoom });

const OtherSignedIn = Authentication.make("entity-types.Other", Tenant);

ActionEntity.make("Room", [Get, Open, Changed], {
  // @ts-expect-error -- the descriptor is of the protected contracts' identity, never one of two.
  authentication: OtherSignedIn as typeof SignedIn | typeof OtherSignedIn,
  key: byRoom,
});

const widened: readonly Action.Any[] = [Get, Open];

// @ts-expect-error -- a list that may hold a protected action names its authentication.
ActionEntity.make("Widened", widened, { key: () => "x" });

const options: ActionEntity.MakeOptions<
  readonly [typeof Get, typeof Open, typeof Changed],
  typeof SignedIn
> = { authentication: SignedIn, key: byRoom };

expectTypeOf(
  ActionEntity.make("Named", [Get, Open, Changed], options).binding
).toEqualTypeOf<typeof Room.binding>();

const notes = Action.implement(
  [Get, Open],
  Effect.gen(function* () {
    const { entityId } = yield* Entity.CurrentAddress;
    const rooms = yield* Rooms;
    const tenant = yield* Tenant;

    return {
      get: ({ id }) =>
        Effect.map(
          Actor,
          (actor) => `${tenant}/${rooms.get(entityId) ?? ""}/${id}/${actor}`
        ),
      open: () => Effect.succeed(entityId),
    };
  }),
  { authorize: () => Effect.void }
);

const changes = Event.implement(Changed, { log: {} });

const served = ActionEntity.layer(Room, [notes, changes]);

type Services = Layer.Services<typeof served>;

expectTypeOf<Layer.Error<typeof served>>().toEqualTypeOf<never>();

expectTypeOf<Rooms>().toExtend<Services>();

expectTypeOf<Tenant>().toExtend<Services>();

expectTypeOf<Event.Events>().toExtend<Services>();

expectTypeOf<Layer.Success<typeof signIn>>().toExtend<Services>();

expectTypeOf<Sharding.Sharding>().toExtend<Services>();

expectTypeOf<
  Exclude<
    Services,
    | Rooms
    | Tenant
    | Event.Events
    | Layer.Success<typeof signIn>
    | Sharding.Sharding
  >
>().toBeNever();

const readingPerCall = Action.implement(
  [Get, Open],
  {
    get: ({ id }) => Effect.map(Tenant, (tenant) => `${tenant}/${id}`),
    open: () => Effect.succeed(""),
  },
  { authorize: () => Effect.void }
);

// @ts-expect-error -- an entity provides no service per call, so a handler reads none.
ActionEntity.layer(Room, [readingPerCall, changes]);

const tenantPerEntity = Layer.succeed(Tenant)("acme");

const servedTenantPerCall = ActionEntity.layer(
  Room,
  [readingPerCall, changes],
  { services: tenantPerEntity }
);

expectTypeOf<Tenant>().not.toExtend<
  Layer.Services<typeof servedTenantPerCall>
>();

ActionEntity.layer(
  Room,
  // @ts-expect-error -- services' output is provided per call, but no other service.
  [readingPerCall, changes],
  { services: Layer.succeed(Rooms)(new Map()) }
);

const wakingLater = ActionEntity.wakeAt(DateTime.nowUnsafe());

expectTypeOf<
  Effect.Error<typeof wakingLater>
>().toEqualTypeOf<Action.Unavailable>();

expectTypeOf<
  Effect.Services<typeof wakingLater>
>().toExtend<ActionEntity.Activation>();

const wakingPerCall = Action.implement(
  [Get, Open],
  {
    get: () => Effect.as(wakingLater, ""),
    open: () => Effect.succeed(""),
  },
  { authorize: () => Effect.void }
);

const servedWaking = ActionEntity.layer(Room, [wakingPerCall, changes], {
  services: tenantPerEntity,
  onWake: () =>
    Effect.gen(function* () {
      yield* Tenant;
      yield* Rooms;
    }),
});

expectTypeOf<
  Exclude<
    Layer.Services<typeof servedWaking>,
    Event.Events | Layer.Success<typeof signIn> | Sharding.Sharding
  >
>().toEqualTypeOf<Rooms>();

const authorizingPerCall = Action.implement(
  [Get, Open],
  { get: () => Effect.succeed(""), open: () => Effect.succeed("") },
  { authorize: () => Effect.asVoid(Tenant) }
);

// @ts-expect-error -- an entity provides no service per call, so an authorizer reads none.
ActionEntity.layer(Room, [authorizingPerCall, changes]);

const checkingPerCall = Event.implement(Changed, {
  check: (_input, cursor) =>
    Effect.map(Tenant, (tenant) => ({
      cursor: cursor ?? "0",
      events: [{ eventId: tenant, data: { id: tenant } }],
    })),
});

// @ts-expect-error -- an entity provides no service per call, so an event source reads none per subscription.
ActionEntity.layer(Room, [notes, checkingPerCall]);

const readingTheRequest = Action.implement(
  [Get, Open],
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    return {
      get: () => Effect.succeed(request.url),
      open: () => Effect.succeed(request.url),
    };
  }),
  { authorize: () => Effect.void }
);

const servedReadingTheRequest = ActionEntity.layer(Room, [
  readingTheRequest,
  changes,
]);

expectTypeOf<HttpServerRequest.HttpServerRequest>().toExtend<
  Layer.Services<typeof servedReadingTheRequest>
>();

const clientOf = ActionEntity.client(Room);

expectTypeOf<
  Effect.Services<typeof clientOf>
>().toEqualTypeOf<Sharding.Sharding>();

type RoomClient = ActionEntity.Client<typeof Room.binding>;

expectTypeOf<Effect.Success<typeof clientOf>>().toEqualTypeOf<RoomClient>();

expectTypeOf<ReturnType<RoomClient["get"]>>().toEqualTypeOf<
  Effect.Effect<string, Missing | Action.BuiltIn>
>();

const Pinged = ActionEntity.make("Pinged", [Get, Open, Changed], {
  authentication: SignedIn,
  key: byRoom,
  rpcs: RpcGroup.make(
    NativeRpc.make("ping", { success: Schema.Int, error: Missing })
  ),
});

const nativesOf = ActionEntity.nativeClient(Pinged, { timeout: "5 seconds" });

expectTypeOf<
  Effect.Services<typeof nativesOf>
>().toEqualTypeOf<Sharding.Sharding>();

declare const natives: Effect.Success<typeof nativesOf>;

expectTypeOf(natives("a").ping()).toEqualTypeOf<
  Effect.Effect<number, Missing | Action.Unavailable>
>();

expectTypeOf(natives("a").ping(undefined, { discard: true })).toEqualTypeOf<
  Effect.Effect<void, Action.Unavailable>
>();

expectTypeOf(natives("a")).not.toHaveProperty("get");

declare const room: RoomClient;

expectTypeOf(room.watch(Changed, { room: "a" })).toEqualTypeOf<
  Stream.Stream<
    Event.Received<typeof Changed>,
    Event.SubscriptionError | Action.BuiltIn
  >
>();

const replay = room.watch(
  Changed,
  { room: "a" },
  { mode: "poll", synchronize: true }
);

expectTypeOf<Stream.Success<typeof replay>>().toEqualTypeOf<
  Event.Received<typeof Changed> | Event.CatchingUp | Event.CaughtUp
>();

// @ts-expect-error -- an entity serves its events by poll alone.
room.watch(Changed, { room: "a" }, { mode: "stream" });

declare const webhook: Event.WebhookDelivery;

// @ts-expect-error -- an entity's client receives no webhook delivery.
room.watch(Changed, { room: "a" }, { mode: webhook });

const Http = ActionHttp.make([Get, Open, Changed], {
  authentication: SignedIn,
});

const reached = ActionEntity.reaching(Room);

const overHttp = ActionHttp.layer(Http, reached);

const overRpc = ActionRpc.layer(Room.binding, reached);

const overMcp = ActionMcp.layerHttp(reached, {
  name: "rooms",
  version: "0.0.0",
  authentication: SignedIn,
});

type ReachedOverHttp = Layer.Services<typeof overHttp>;

type ReachedOverRpc = Layer.Services<typeof overRpc>;

type ReachedOverMcp = Layer.Services<typeof overMcp>;

expectTypeOf<Sharding.Sharding>().toExtend<ReachedOverHttp>();

expectTypeOf<Sharding.Sharding>().toExtend<ReachedOverRpc>();

expectTypeOf<Sharding.Sharding>().toExtend<ReachedOverMcp>();

expectTypeOf<Actor>().not.toExtend<ReachedOverHttp>();

expectTypeOf<Actor>().not.toExtend<ReachedOverRpc>();

expectTypeOf<Actor>().not.toExtend<ReachedOverMcp>();
