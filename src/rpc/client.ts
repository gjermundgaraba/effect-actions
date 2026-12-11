import { Data, Effect, Schema, Stream } from "effect";
import type { Duration } from "effect";

import type * as Action from "../contract/Action.js";
import {
  checked,
  checkedStream,
  sendingJson,
  sentInput,
} from "../contract/call.js";
import type {
  CheckedMethod,
  ErasedMethod,
  ErasedStreamMethod,
} from "../contract/call.js";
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
    Effect.flatMap(Effect.orDie(decode(failure.json)), Effect.fail);
};

type CalledMethod = Data.TaggedEnum<{
  readonly Value: { readonly method: (call: ErasedCall) => ErasedMethod };
  readonly Elements: {
    readonly method: (call: ErasedCall) => ErasedStreamMethod;
  };
}>;

const CalledMethod = Data.taggedEnum<CalledMethod>();

const calledMethodOf = (
  action: Action.Any,
  binding: Declaring
): CalledMethod => {
  const failed = failedOf(Schema.Union(bindingErrors(action, binding)));
  const encode = sendingJson(action);
  const sending = () => encode;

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

  return Answering.$match(answeringOf(action), {
    Value: ({ success }) => {
      const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(success));

      return CalledMethod.Value({
        method: (call) =>
          checked(action, sending, (json) =>
            call.unary(action.name, json).pipe(
              Effect.catchIf(isDeclared, failed),
              Effect.flatMap((sent) => Effect.orDie(decode(sent)))
            )
          ),
      });
    },
    Progressed: ({ success, progress }) => {
      const progressed = progressedBy(ProgressedOf(progress, success));

      return CalledMethod.Value({
        method: (call) =>
          checked(action, sending, (json, onProgress) =>
            answerFrom(progressed(call, json), onProgress)
          ),
      });
    },
    Elements: ({ element, progress }) => {
      const progressed = progressedBy(elementedOf(element, progress));

      return CalledMethod.Elements({
        method: (call) =>
          checkedStream(action, sending, (json, onProgress) =>
            elementsFrom(progressed(call, json), onProgress)
          ),
      });
    },
  });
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
      Effect.orDie(encodeSubscription({ input, delivery, cursor, ttlMs })).pipe(
        Effect.flatMap((json) => call.unary(subscribeTag(event.name), json)),
        Effect.catchIf(isDeclared, failed),
        Effect.flatMap((json) => Effect.orDie(decode(json)))
      ),
    unsubscribe: ({ input, delivery: { url } }) =>
      Effect.orDie(encodeCancellation({ input, delivery: { url } })).pipe(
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
  const reached = (reach: Reach, [input, ...rest]: readonly ErasedValue[]) =>
    Effect.flatMap(sentInput(action, input), ({ value }) =>
      Effect.map(
        reach(action, value),
        (call) => [call, [value, ...rest]] as const
      )
    );

  return CalledMethod.$match(calledMethodOf(action, binding), {
    Value:
      ({ method }): ((reach: Reach) => CheckedMethod<unknown>) =>
      (reach) =>
      (...args) =>
        Effect.flatMap(reached(reach, args), ([call, sent]) =>
          method(call)(...sent)
        ),
    Elements:
      ({ method }): ((reach: Reach) => CheckedMethod<unknown>) =>
      (reach) =>
      (...args) =>
        Stream.unwrap(
          Effect.map(reached(reach, args), ([call, sent]) =>
            method(call)(...sent)
          )
        ),
  });
};

export const methodsOf = (
  binding: ClientBinding,
  transport: EventTransport,
  watchMode?: "stream" | "poll"
) => {
  const actions = binding.actions.map(
    (action) => [action.name, actionMethodOf(action, binding)] as const
  );

  return (reach: Reach) => {
    const methods = Object.fromEntries<unknown>(
      actions.map(([name, method]) => [name, method(reach)] as const)
    );

    if (binding.events.length === 0) {
      return methods;
    }

    const watch = (
      event: Event.Any,
      input?: ErasedValue,
      watchOptions?: Event.WatchOptions<unknown>
    ): Stream.Stream<Event.Received<Event.Any>, unknown> => {
      const feed = transport(event, binding);

      return Stream.unwrap(
        Effect.flatMap(sentInput(event, input), ({ json, value }) =>
          Effect.map(reach(event, value), (call) =>
            watching(feed(call)(json), {
              ...watchOptions,
              mode: watchOptions?.mode ?? watchMode,
            })
          )
        )
      );
    };

    return { ...methods, watch };
  };
};
