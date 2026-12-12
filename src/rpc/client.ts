import { Array, Effect, Schema, Stream } from "effect";
import type { Duration } from "effect";

import type * as Action from "../contract/Action.js";
import { onProgressOf, sentInput } from "../contract/call.js";
import type { CheckedMethod } from "../contract/call.js";
import type { Codec, ErasedValue } from "../contract/codec.js";
import { bindingErrors, eventErrors } from "../contract/declared.js";
import type { Declaring } from "../contract/declared.js";
import type * as Event from "../contract/Event.js";
import { pageOf } from "../contract/pages.js";
import { answerFrom, elementsFrom } from "../contract/progress.js";
import type { Progressed } from "../contract/progress.js";
import { PushedOf } from "../contract/push.js";
import { answeringOf, Answering } from "../contract/stream.js";
import {
  Subscribed,
  WebhookCancellationOf,
  WebhookSubscriptionOf,
} from "../contract/subscribe.js";
import { watching } from "../contract/watch.js";
import type { Transport } from "../contract/watch.js";
import type { WebhookHolder } from "../contract/webhooks.js";
import { isUnknownTag, polledTransportOf, streamingOf } from "./watch.js";
import {
  DeclaredFailure,
  pollTag,
  subscribeTag,
  unsubscribeTag,
  webhookErrors,
} from "./wire.js";
import type { ErasedCall } from "./wire.js";

const isDeclared = (failure: unknown): failure is DeclaredFailure =>
  failure instanceof DeclaredFailure;

const ProgressedOf = <P extends Codec, S extends Codec>(
  progress: P,
  success: S
) =>
  Schema.Union([
    Schema.TaggedStruct("Progress", { value: progress }),
    Schema.TaggedStruct("Final", { value: success }),
  ]);

const elementedOf = (element: Codec, progress: Codec | undefined) =>
  Schema.Union([
    Schema.TaggedStruct("Element", { value: element }),
    ...(progress === undefined
      ? []
      : [Schema.TaggedStruct("Progress", { value: progress })]),
  ]);

const failedOf = (error: Schema.Union<Action.Errors>) => {
  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(error));

  return (failure: DeclaredFailure) =>
    decode(failure.json).pipe(Effect.orDie, Effect.flatMap(Effect.fail));
};

type EventTransport = (
  event: Event.Any,
  binding: Declaring
) => (call: ErasedCall) => (input: Schema.Json) => Transport<unknown, never>;

export const streamedTransport =
  (silenceEnds: boolean, polled: EventTransport): EventTransport =>
  (event, binding) => {
    const decode = Schema.decodeUnknownEffect(
      Schema.toCodecJson(PushedOf(event))
    );

    const failed = failedOf(Schema.Union(eventErrors(event, binding)));

    const polledThrough = polled(event, binding);

    return (call) => {
      const polling = polledThrough(call);

      return (input) => ({
        ...polling(input),
        stream: streamingOf(
          event,
          (cursor) =>
            call.stream(event.name, { input, cursor }).pipe(
              Stream.catchIf(isDeclared, (failure) =>
                Stream.fromEffect(failed(failure))
              ),
              Stream.mapEffect((json) => Effect.orDie(decode(json)))
            ),
          silenceEnds
        ),
      });
    };
  };

export const pollOf = (event: Event.Any, binding: Declaring) => {
  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(pageOf(event)));

  const failed = failedOf(Schema.Union(eventErrors(event, binding)));

  return (call: ErasedCall) =>
    (payload: {
      readonly input: Schema.Json;
      readonly cursor: string | null;
      readonly maxEvents?: number;
      readonly watch?: string;
    }) =>
      call.unary(pollTag(event.name), payload).pipe(
        Effect.catchIf(isDeclared, failed),
        Effect.flatMap((json) => Effect.orDie(decode(json)))
      );
};

export const webhookCallsOf = (
  event: Event.Any,
  binding: Declaring
): ((call: ErasedCall) => WebhookHolder) => {
  const failed = failedOf(webhookErrors(event, binding));

  const encodeSubscription = Schema.encodeUnknownEffect(
    Schema.toCodecJson(WebhookSubscriptionOf(event))
  );

  const encodeCancellation = Schema.encodeUnknownEffect(
    Schema.toCodecJson(WebhookCancellationOf(event))
  );

  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(Subscribed));

  return (call) => ({
    subscribe: ({ input, delivery, cursor, ttlMs }) =>
      encodeSubscription({ input, delivery, cursor, ttlMs }).pipe(
        Effect.orDie,
        Effect.flatMap((json) => call.unary(subscribeTag(event.name), json)),
        Effect.catchIf(isDeclared, failed),
        Effect.flatMap((json) => Effect.orDie(decode(json)))
      ),
    unsubscribe: ({ input, delivery: { url } }) =>
      encodeCancellation({ input, delivery: { url } }).pipe(
        Effect.orDie,
        Effect.flatMap((json) => call.unary(unsubscribeTag(event.name), json)),
        Effect.catchIf(isDeclared, failed),
        Effect.asVoid
      ),
  });
};

const resending =
  (
    poll: Transport<unknown, never>["poll"],
    after: Duration.Input
  ): Transport<unknown, never>["poll"] =>
  (cursor, watch) =>
    Effect.timeoutOrElse(poll(cursor, watch), {
      duration: after,
      orElse: () => resending(poll, after)(cursor, watch),
    });

export const polledTransport =
  (
    transient: (error: unknown) => boolean,
    resendAfter?: Duration.Input
  ): EventTransport =>
  (event, binding) => {
    const pollThrough = pollOf(event, binding);
    const pollUnserved = isUnknownTag(pollTag(event.name));

    return (call) => {
      const poll = pollThrough(call);

      return (input) => {
        const polled: Transport<unknown, never>["poll"] = (cursor, watch) =>
          poll({ input, cursor, ...(watch === undefined ? {} : { watch }) });

        return polledTransportOf(
          event,
          {
            poll:
              resendAfter === undefined
                ? polled
                : resending(polled, resendAfter),
          },
          transient,
          pollUnserved
        );
      };
    };
  };

interface ClientBinding extends Declaring {
  readonly actions: readonly Action.Any[];
  readonly events: readonly Event.Any[];
}

export type Reach = (
  contract: Action.Any | Event.Any,
  input: ErasedValue
) => Effect.Effect<ErasedCall, Action.Forbidden>;

export const actionMethodOf = (
  action: Action.Any,
  binding: Declaring
): ((reach: Reach) => CheckedMethod<unknown>) => {
  const failed = failedOf(Schema.Union(bindingErrors(action, binding)));

  const progressedBy = (streamed: Schema.Codec<Progressed>) => {
    const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(streamed));

    return (call: ErasedCall, json: Schema.Json) =>
      call.stream(action.name, json).pipe(
        Stream.catchIf(isDeclared, (failure) =>
          Stream.fromEffect(failed(failure))
        ),
        Stream.mapEffect((sent) => Effect.orDie(decode(sent)))
      );
  };

  const reached = (reach: Reach, args: readonly ErasedValue[]) =>
    Effect.flatMap(sentInput(action, args[0]), ({ json, value }) =>
      Effect.map(reach(action, value), (call) => [call, json] as const)
    );

  return Answering.$match(answeringOf(action), {
    Value: ({ success }): ((reach: Reach) => CheckedMethod<unknown>) => {
      const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(success));

      return (reach) =>
        (...args) =>
          Effect.flatMap(reached(reach, args), ([call, json]) =>
            call.unary(action.name, json).pipe(
              Effect.catchIf(isDeclared, failed),
              Effect.flatMap((sent) => Effect.orDie(decode(sent)))
            )
          );
    },
    Progressed: ({
      success,
      progress,
    }): ((reach: Reach) => CheckedMethod<unknown>) => {
      const progressed = progressedBy(ProgressedOf(progress, success));

      return (reach) =>
        (...args) =>
          Effect.flatMap(reached(reach, args), ([call, json]) =>
            answerFrom(progressed(call, json), onProgressOf(args))
          );
    },
    Elements: ({
      element,
      progress,
    }): ((reach: Reach) => CheckedMethod<unknown>) => {
      const progressed = progressedBy(elementedOf(element, progress));

      return (reach) =>
        (...args) =>
          reached(reach, args).pipe(
            Effect.map(([call, json]) =>
              elementsFrom(progressed(call, json), onProgressOf(args))
            ),
            Stream.unwrap
          );
    },
  });
};

export const methodsOf = (
  binding: ClientBinding,
  transport: EventTransport,
  watchMode?: "stream" | "poll"
) => {
  const actions = Array.map(
    binding.actions,
    (action) => [action.name, actionMethodOf(action, binding)] as const
  );

  return (reach: Reach) => {
    const methods = Object.fromEntries<unknown>(
      Array.map(actions, ([name, method]) => [name, method(reach)] as const)
    );

    if (Array.isReadonlyArrayEmpty(binding.events)) {
      return methods;
    }

    const watch = (
      event: Event.Any,
      input?: ErasedValue,
      watchOptions?: Event.WatchOptions<unknown>
    ): Stream.Stream<Event.Received<Event.Any>, unknown> => {
      const feed = transport(event, binding);

      return sentInput(event, input).pipe(
        Effect.flatMap(({ json, value }) =>
          Effect.map(reach(event, value), (call) =>
            watching(feed(call)(json), {
              ...watchOptions,
              mode: watchOptions?.mode ?? watchMode,
            })
          )
        ),
        Stream.unwrap
      );
    };

    return { ...methods, watch };
  };
};
