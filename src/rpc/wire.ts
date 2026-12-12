import {
  Array,
  ErrorReporter,
  pipe,
  Predicate,
  Schema,
  SchemaTransformation,
} from "effect";
import type { Effect, Stream } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import type * as Action from "../contract/Action.js";
import { eventErrors } from "../contract/declared.js";
import type { Declaring } from "../contract/declared.js";
import * as Event from "../contract/Event.js";
import { answeringOf, Answering } from "../contract/stream.js";
import { offersWebhook } from "../contract/webhooks.js";

const streams = (action: Action.Any) =>
  !Answering.$is("Value")(answeringOf(action));

export class DeclaredFailure {
  readonly [ErrorReporter.ignore] = true;
  readonly json: Schema.Json;

  constructor(json: Schema.Json) {
    this.json = json;
  }

  toString() {
    return Predicate.isString(this.json)
      ? this.json
      : JSON.stringify(this.json);
  }
}

const asJson = () =>
  Schema.link<DeclaredFailure>()(
    Schema.Json,
    SchemaTransformation.transform({
      decode: (json) => new DeclaredFailure(json),
      encode: (failure) => failure.json,
    })
  );

const Declared = Schema.instanceOf(DeclaredFailure, {
  toCodecJson: asJson,
  toCodecIso: asJson,
});

const streamOf = (name: string) =>
  Rpc.make(name, {
    payload: Schema.Json,
    success: Schema.Json,
    error: Declared,
    stream: true,
  });

const unaryOf = (name: string) =>
  Rpc.make(name, {
    payload: Schema.Json,
    success: Schema.Json,
    error: Declared,
  });

/**
 * The tag of the unary rpc polling the event type `name`, `<name>/poll`, taking `Poll` beside
 * its `input` and answering a `Page`, which `ActionRpc.layer` and an `ActionEntity` serve and
 * `ActionRpc.client`'s polling watch calls.
 */
export const pollTag = (name: string) => `${name}/poll`;

export const subscribeTag = (name: string) => `${name}/subscribe`;

export const unsubscribeTag = (name: string) => `${name}/unsubscribe`;

export const webhookRpcsOf = (events: readonly Event.Any[]) =>
  RpcGroup.make(
    ...pipe(
      events,
      Array.filter(offersWebhook),
      Array.flatMap((event) => [
        unaryOf(subscribeTag(event.name)),
        unaryOf(unsubscribeTag(event.name)),
      ])
    )
  );

export const webhookErrors = (event: Event.Any, binding: Declaring) =>
  Schema.Union([...eventErrors(event, binding), Event.SubscriptionError]);

export const erasedOf = (
  actions: readonly Action.Any[],
  events: readonly Event.Any[]
) =>
  RpcGroup.make(
    ...Array.map(actions, (action) =>
      streams(action) ? streamOf(action.name) : unaryOf(action.name)
    ),
    ...Array.map(events, (event) => unaryOf(pollTag(event.name)))
  );

export const eventStreamRpcsOf = (events: readonly Event.Any[]) =>
  RpcGroup.make(...Array.map(events, (event) => streamOf(event.name)));

const Watch = Schema.String.check(Schema.isUUID());

/**
 * The payload of an event type's poll rpc, `<event>/poll`, past its `input`, as a client sends
 * it: the `cursor` to read after, `null` reading from now, at most `maxEvents` occurrences, and
 * the `watch`, a UUID one watch sends with each of its polls, which tells a page's watches apart
 * on a socket and holds nothing on the server: a poll's subscription hook is its caller's.
 */
export const Poll = Schema.Struct({
  cursor: Schema.NullOr(Schema.String),
  maxEvents: Schema.optionalKey(Schema.Finite),
  watch: Schema.optionalKey(Watch),
});

export interface ErasedCall {
  readonly unary: (
    tag: string,
    payload: Schema.Json
  ) => Effect.Effect<Schema.Json, unknown>;
  readonly stream: (
    tag: string,
    payload: Schema.Json
  ) => Stream.Stream<Schema.Json, unknown>;
}

export const erasedCallOf = (
  send: (
    tag: string,
    payload: Schema.Json
  ) => Effect.Effect<Schema.Json, unknown> | Stream.Stream<Schema.Json, unknown>
): ErasedCall => ({
  unary: (tag, payload) =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    send(tag, payload) as Effect.Effect<Schema.Json, unknown>,
  stream: (tag, payload) =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    send(tag, payload) as Stream.Stream<Schema.Json, unknown>,
});

export const nativeOf = (group: RpcGroup.Any) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  group as RpcGroup.RpcGroup<Rpc.AnyWithProps>;
