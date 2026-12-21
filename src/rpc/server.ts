import { Cause, Effect, Queue, Result, Schema, Stream } from "effect";
import type { RpcMiddleware } from "effect/rpc";

import { providerOf, requesting } from "../authentication/provider.js";
import type { Any as Authentication } from "../authentication/provider.js";
import type * as Action from "../contract/Action.js";
import { decodeInput } from "../contract/call.js";
import { Anyone } from "../contract/caller.js";
import type { Codec, ErasedValue } from "../contract/codec.js";
import { bindingErrors, eventErrors } from "../contract/declared.js";
import type { Declaring } from "../contract/declared.js";
import { Dispatched } from "../contract/dispatch.js";
import type {
  ErasedHandler,
  ErasedStreamHandler,
} from "../contract/dispatch.js";
import { Unavailable } from "../contract/errors.js";
import type * as Event from "../contract/Event.js";
import type { Feed } from "../contract/feed.js";
import type { Entry } from "../contract/implementation.js";
import { rpcPageOf } from "../contract/pages.js";
import type { Reporting, Progressed } from "../contract/progress.js";
import {
  PushedOf,
  queuedPush,
  StreamSubscriptionOf,
  SubscriptionOf,
} from "../contract/push.js";
import { concealed, reported } from "../contract/reported.js";
import { servedOf } from "../contract/serving.js";
import {
  Subscribed,
  WebhookCancellationOf,
  WebhookSubscriptionOf,
} from "../contract/subscribe.js";
import { offersWebhook } from "../contract/webhooks.js";
import type { WebhookAnswers } from "../contract/webhooks.js";
import {
  DeclaredFailure,
  Poll,
  pollTag,
  subscribeTag,
  unsubscribeTag,
  webhookErrors,
} from "./wire.js";

const PollOf = (event: Event.Any) =>
  Schema.Struct({ ...Poll.fields, ...SubscriptionOf(event).fields });

type CallOptions = Parameters<
  RpcMiddleware.RpcMiddleware<never, never, never>
>[1];

type Step = (
  effect: Effect.Effect<unknown, unknown, unknown>,
  options: CallOptions
) => Effect.Effect<unknown, unknown, unknown>;

const throughSteps = <A, R>(
  steps: readonly Step[],
  call: Effect.Effect<A, unknown, R>,
  options: CallOptions
) => {
  let wrapped: Effect.Effect<unknown, unknown, unknown> = call;

  for (const step of steps) {
    const inner = wrapped;

    wrapped = Effect.suspend(() => step(inner, options));
  }

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return wrapped as Effect.Effect<A, unknown, R>;
};

type Verification = Effect.Effect<unknown, unknown, unknown>;

const authenticatingOf = (authentication: Authentication) =>
  Effect.map(
    providerOf(authentication),
    (provider) =>
      (
        verifying: (verify: Verification, options: CallOptions) => Verification
      ) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>, options: CallOptions) =>
        Effect.provideServiceEffect(
          effect,
          authentication.identity,
          verifying(provider.authenticate, options)
        )
  );

const callBoundaryOf = (error: Schema.Union<Action.Errors>) => {
  const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(error));

  return <A, R>(
    effect: Effect.Effect<A, unknown, R>
  ): Effect.Effect<A, DeclaredFailure, R> =>
    Effect.catchCause(effect, (cause) => {
      if (Cause.hasDies(cause)) {
        return concealed(cause);
      }

      const failure = Cause.findFail(cause);

      return Result.isSuccess(failure)
        ? encode(failure.success.error).pipe(
            Effect.matchCauseEffect({
              onFailure: (unencoded) =>
                concealed(Cause.combine(cause, unencoded)),
              onSuccess: (encoded) => Effect.fail(new DeclaredFailure(encoded)),
            })
          )
        : Effect.failCause(failure.failure);
    });
};

type Boundary = ReturnType<typeof callBoundaryOf>;

const servedCall =
  <A, R>(
    steps: readonly Step[],
    boundary: Boundary,
    call: (
      payload: Schema.Json,
      options: Omit<CallOptions, "payload">
    ) => Effect.Effect<A, unknown, R>
  ) =>
  (payload: Schema.Json, options: Omit<CallOptions, "payload">) =>
    boundary(
      throughSteps(
        steps,
        Effect.suspend(() => call(payload, options)),
        { ...options, payload }
      )
    );

type Checking = (input: ErasedValue) => Effect.Effect<void, Action.Forbidden>;

const handlerOf = (
  action: Action.Any,
  run: ErasedHandler<unknown>,
  steps: readonly Step[],
  error: Schema.Union<Action.Errors>,
  check: Checking
) => {
  const decode = decodeInput(action);
  const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(action.success));

  return servedCall(steps, callBoundaryOf(error), (payload) =>
    decode(payload).pipe(
      Effect.tap(check),
      Effect.flatMap(run),
      Effect.flatMap(encode)
    )
  );
};

interface Sent extends Schema.JsonObject {
  readonly _tag: Progressed["_tag"];
  readonly value: Schema.Json;
}

type Sending = (
  input: ErasedValue,
  reporting: Reporting,
  send: (sent: Sent) => Effect.Effect<void>
) => Effect.Effect<void, unknown, unknown>;

const streamingHandlerOf = (
  action: Action.Any,
  sending: Sending,
  capacity: number,
  steps: readonly Step[],
  error: Schema.Union<Action.Errors>,
  check: Checking
) => {
  const decode = decodeInput(action);
  const boundary = callBoundaryOf(error);

  const encodeProgress = Schema.encodeUnknownEffect(
    Schema.toCodecJson(action.progress ?? Schema.Never)
  );

  return servedCall(steps, boundary, (payload) =>
    Effect.gen(function* () {
      const input = yield* decode(payload);

      yield* check(input);

      const sent = yield* Queue.bounded<
        Schema.Json,
        DeclaredFailure | Cause.Done
      >(capacity);

      const send = (each: Sent) => Effect.asVoid(Queue.offer(sent, each));

      yield* sending(
        input,
        {
          progress: (value) =>
            Effect.flatMap(Effect.orDie(encodeProgress(value)), (json) =>
              send({ _tag: "Progress", value: json })
            ),
        },
        send
      ).pipe(
        boundary,
        Queue.into(sent),
        Effect.forkScoped({ startImmediately: true })
      );

      return sent;
    })
  );
};

const encoder = new TextEncoder();

const fitsTogether = (values: readonly Schema.Json[]) => {
  let remaining = 256 * 1024 - values.length - 1;

  for (const value of values) {
    const json = JSON.stringify(value);

    if (json.length > remaining) {
      return false;
    }

    remaining -= encoder.encode(json).length;

    if (remaining < 0) {
      return false;
    }
  }

  return true;
};

type OpenStream = ReturnType<typeof streamingHandlerOf>;

export const batched =
  (open: OpenStream) =>
  (...args: Parameters<OpenStream>) =>
    Stream.unwrap(Effect.map(open(...args), Stream.fromQueue)).pipe(
      Stream.chunks,
      Stream.flatMap((values) =>
        Stream.suspend(() =>
          values.length === 1 || fitsTogether(values)
            ? Stream.fromArray(values)
            : Stream.fromIterable(values, { chunkSize: 1 })
        ).pipe(
          Stream.catchCauseIf(Cause.hasDies, (cause) =>
            Stream.fromEffect(concealed(cause))
          )
        )
      )
    );

const sendingAnswer = (
  success: Codec,
  run: ErasedHandler<unknown>
): Sending => {
  const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(success));

  return (input, reporting, send) =>
    run(input, reporting).pipe(
      Effect.flatMap(encode),
      Effect.flatMap((value) => send({ _tag: "Final", value }))
    );
};

const sendingElements = (
  element: Codec,
  run: ErasedStreamHandler<unknown>
): Sending => {
  const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(element));

  return (input, reporting, send) =>
    Stream.runForEach(run(input, reporting), (each) =>
      Effect.flatMap(encode(each), (value) => send({ _tag: "Element", value }))
    );
};

const subscriptionHandlerOf = (
  feed: Feed,
  steps: readonly Step[],
  error: Schema.Union<Action.Errors>
) => {
  const decode = decodeInput({ input: StreamSubscriptionOf(feed.event) });
  const encode = Schema.encodeEffect(Schema.toCodecJson(PushedOf(feed.event)));
  const boundary = callBoundaryOf(error);

  return servedCall(steps, boundary, (payload) =>
    Effect.gen(function* () {
      const { input, cursor, synchronize } = yield* decode(payload);
      const { stream: open } = yield* feed.open(input);

      return yield* queuedPush(open, cursor, encode, {
        synchronize,
        ending: boundary,
        positions: "heartbeat",
      });
    })
  );
};

const pollHandlerOf = (
  feed: Feed,
  steps: readonly Step[],
  error: Schema.Union<Action.Errors>,
  check: Checking
) => {
  const decode = decodeInput({ input: PollOf(feed.event) });
  const encode = Schema.encodeEffect(Schema.toCodecJson(rpcPageOf(feed.event)));

  return servedCall(steps, callBoundaryOf(error), (payload) =>
    Effect.gen(function* () {
      const { input, cursor, maxEvents } = yield* decode(payload);

      yield* check(input);

      const page = yield* feed.poll(input, cursor, { maxEvents }).pipe(
        Effect.catchCauseIf(Cause.hasDies, (cause) =>
          Effect.andThen(
            reported(cause),
            Effect.fail(
              new Unavailable({
                message: `Event "${feed.event.name}" could not be read: try again later.`,
              })
            )
          )
        )
      );

      return yield* encode({ ...page, notified: !feed.polls });
    })
  );
};

const webhookHandlersOf = (
  feed: Feed,
  steps: readonly Step[],
  error: Schema.Union<Action.Errors>,
  answers: WebhookAnswers,
  check: Checking
) => {
  const subscribing = decodeInput({ input: WebhookSubscriptionOf(feed.event) });
  const cancelling = decodeInput({ input: WebhookCancellationOf(feed.event) });
  const encode = Schema.encodeEffect(Schema.toCodecJson(Subscribed));
  const boundary = callBoundaryOf(error);

  return [
    [
      subscribeTag(feed.event.name),
      servedCall(steps, boundary, (payload) =>
        subscribing(payload).pipe(
          Effect.tap(({ input }) => check(input)),
          Effect.flatMap(answers.subscribe),
          Effect.flatMap(encode)
        )
      ),
    ],
    [
      unsubscribeTag(feed.event.name),
      servedCall(steps, boundary, (payload) =>
        cancelling(payload).pipe(
          Effect.tap(({ input }) => check(input)),
          Effect.flatMap(answers.unsubscribe),
          Effect.as(null)
        )
      ),
    ],
  ] as const;
};

export const verifyingNative = (
  verify: Verification,
  { headers }: CallOptions
) =>
  requesting({ headers })(verify).pipe(
    Effect.catchCauseIf(Cause.hasDies, concealed)
  );

const requested: Step = (effect, { headers }) =>
  requesting({ headers })(effect);

export type InputCheck = (
  contract: Action.Any | Event.Any,
  input: ErasedValue
) => Effect.Effect<void, Action.Forbidden>;

export interface ServerOptions<S> {
  readonly batch?: ((open: OpenStream) => S) | undefined;
  readonly entries: readonly Entry[];
  readonly authentication: Authentication | undefined;
  readonly middleware?: readonly RpcMiddleware.AnyService[];
  readonly check?: InputCheck;
  readonly webhookAnswers?: (
    feeds: readonly Feed[]
  ) => Effect.Effect<(feed: Feed) => WebhookAnswers, never, unknown>;
}

const unchecked: InputCheck = () => Effect.void;

export const handlersOf = Effect.fnUntraced(function* <
  S extends ReturnType<typeof batched> = never,
>(
  binding: Declaring,
  {
    entries,
    authentication,
    middleware = [],
    batch,
    check = unchecked,
    webhookAnswers,
  }: ServerOptions<S>
) {
  const listedMiddleware: readonly Step[] = yield* Effect.forEach(
    middleware,
    (key) => Effect.service(key)
  );

  const authenticating =
    authentication === undefined
      ? undefined
      : yield* authenticatingOf(authentication);

  const { bound, feeds } = yield* servedOf(entries, authentication);

  const answersOf =
    webhookAnswers === undefined ? undefined : yield* webhookAnswers(feeds);

  const stepsOf = (caller: Action.Any["caller"]): readonly Step[] =>
    caller === Anyone || authenticating === undefined
      ? [...listedMiddleware, requested]
      : [...listedMiddleware, authenticating((verify) => verify), requested];

  const handlerFor = (
    action: Action.Any,
    dispatched: Dispatched,
    steps: readonly Step[],
    error: Schema.Union<Action.Errors>
  ) => {
    const checkAction: Checking = (input) => check(action, input);

    const stream = (sending: Sending) => {
      const open = streamingHandlerOf(
        action,
        sending,
        batch === undefined ? 1 : 8,
        steps,
        error,
        checkAction
      );

      return batch === undefined ? open : batch(open);
    };

    return Dispatched.$match(dispatched, {
      Value: ({ run }) => handlerOf(action, run, steps, error, checkAction),
      Progressed: ({ success, run }) => stream(sendingAnswer(success, run)),
      Elements: ({ element, run }) => stream(sendingElements(element, run)),
    });
  };

  const byName = [
    ...bound.map(
      ([action, run]) =>
        [
          action.name,
          handlerFor(
            action,
            run,
            stepsOf(action.caller),
            Schema.Union(bindingErrors(action, binding))
          ),
        ] as const
    ),
    ...feeds.flatMap((feed) => {
      const steps = stepsOf(feed.event.caller);
      const errors = Schema.Union(eventErrors(feed.event, binding));
      const checkEvent: Checking = (input) => check(feed.event, input);

      return [
        [feed.event.name, subscriptionHandlerOf(feed, steps, errors)] as const,
        [
          pollTag(feed.event.name),
          pollHandlerOf(feed, steps, errors, checkEvent),
        ] as const,
        ...(answersOf !== undefined && offersWebhook(feed.event)
          ? webhookHandlersOf(
              feed,
              steps,
              webhookErrors(feed.event, binding),
              answersOf(feed),
              checkEvent
            )
          : []),
      ];
    }),
  ];

  const handlers = Object.fromEntries<(typeof byName)[number][1]>(byName);

  return { handlers, authenticating };
});
