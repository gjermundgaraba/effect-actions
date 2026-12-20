import {
  Cause,
  Effect,
  Function,
  Predicate,
  Schema,
  Stream as Elements,
} from "effect";
import type { Scope } from "effect";

import type * as Action from "./Action.js";
import { checked, checkedStream, jsonRoundTrip, sentInput } from "./call.js";
import type { Call, CheckedInput, CheckedMethod } from "./call.js";
import type { Codec, ErasedValue } from "./codec.js";
import { projectedErrors } from "./declared.js";
import { Dispatched, failuresThrough } from "./dispatch.js";
import type { ErasedHandler } from "./dispatch.js";
import type { BuiltIn } from "./errors.js";
import type * as Event from "./Event.js";
import { NotServed, SubscriptionError } from "./Event.js";
import { defaultNextPoll } from "./feed.js";
import type { Feed } from "./feed.js";
import type {
  BuildError,
  BuildServices,
  Contract,
  ContractOf,
  RequestOf,
  Serving,
} from "./implementation.js";
import { assertOnce, heldOnce } from "./names.js";
import type { Known, OptionalUnless } from "./options.js";
import type { Page } from "./pages.js";
import { progressSink } from "./progress.js";
import { queuedPush, readOn, refusalIn } from "./push.js";
import { reported } from "./reported.js";
import { builtWith, selectFrom, servedOf } from "./serving.js";
import type { Member, Offered, SelectedOf, Served } from "./serving.js";
import type { Answer } from "./stream.js";
import { watching } from "./watch.js";
import type { WatchArgs, WatchResult } from "./watch.js";

type Method<A extends Action.Any, R> = Call<
  A,
  Answer<A["success"], A["error"][number]["Type"] | BuiltIn, R>
>;

/**
 * Every action of the implementations `Apps`, one or a list, as `client.<action>(input)`, and
 * `watch` for their event types, or those of the contracts `Listed`: what `client` gives, each
 * method owing per call what its handler and `authorize` read.
 */
export type Client<
  Apps extends Served,
  Listed extends Contract = ContractOf<Member<Apps>>,
> = {
  readonly [
    A in Extract<Serving<Member<Apps>, Listed>, Action.Any> as A["name"]
  ]: Method<A, RequestOf<Member<Apps>, A>>;
} & Watching<Member<Apps>, Listed>;

/**
 * Watch one of the event types of the implementations `App`, or of those among `Listed`: its
 * occurrences, and the gaps where occurrences were missed, owing per subscription what its
 * source and `authorize` read.
 */
export type Watch<
  App,
  Listed extends Contract = Extract<ContractOf<App>, Contract>,
> = <
  E extends Extract<Serving<App, Listed>, Event.Any>,
  SE = never,
  const O extends Event.WatchOptions<unknown, boolean> = Pick<
    Event.WatchOptions,
    "synchronize"
  >,
>(
  event: E,
  ...args: WatchArgs<E, SE, O>
) => Elements.Stream<
  WatchResult<E, O>,
  Event.SubscriptionError | BuiltIn | SE,
  RequestOf<App, E>
>;

type Watching<App, Listed extends Contract> = [
  Extract<Serving<App, Listed>, Event.Any>,
] extends [never]
  ? unknown
  : { readonly watch: Watch<App, Listed> };

const received = <S extends Codec>(schema: S) => {
  const sent = jsonRoundTrip(schema);

  return (value: S["Type"]): Effect.Effect<S["Type"], Schema.SchemaError> =>
    Effect.map(sent(value), (roundTripped) => roundTripped.value);
};

const receivedInput: CheckedInput<ErasedValue> = (action) =>
  received(action.input);

const methodOf = (
  action: Action.Any,
  dispatched: Dispatched
): CheckedMethod<unknown> => {
  const failure = received(Schema.Union(projectedErrors(action)));

  const declared = (cause: Cause.Cause<ErasedValue>) =>
    Effect.flatMap(
      failuresThrough(cause, (error) =>
        Effect.map(failure(error), (decoded) =>
          Predicate.isError(error) && Predicate.isError(decoded)
            ? Object.assign(decoded, { stack: error.stack })
            : decoded
        )
      ),
      Effect.failCause
    );

  const answering = ({ run }: { readonly run: ErasedHandler<unknown> }) => {
    const success = received(action.success);

    return checked(action, receivedInput, (input, onProgress) =>
      Effect.catchCause(run(input, progressSink(onProgress)), declared).pipe(
        Effect.flatMap((value) => Effect.orDie(success(value)))
      )
    );
  };

  return Dispatched.$match(dispatched, {
    Value: answering,
    Progressed: answering,
    Elements: ({ element, run }) => {
      const success = received(element);

      return checkedStream(action, receivedInput, (input, onProgress) =>
        run(input, progressSink(onProgress)).pipe(
          Elements.catchCause((cause) => Elements.fromEffect(declared(cause))),
          Elements.mapEffect((value) => Effect.orDie(success(value)))
        )
      );
    },
  });
};

/** What `client` takes: the actions to call and the event types to watch. */
export interface ClientOptions<A extends Contract> {
  /**
   * The actions to call and the event types to watch, among the implementations':
   * `[GetUser, UserRenamed]`, exactly those. Defaults to every one of them. Options whose
   * `contracts` may be absent are typed as every one, as they may run.
   *
   * **Gotchas**
   *
   * - A list naming actions alone watches no event type: the client has no `watch` until the event types are listed beside them.
   */
  readonly contracts?: readonly A[] | undefined;
}

type ErasedWatch = (
  event: Event.Any,
  input?: ErasedValue,
  options?: Event.WatchOptions<unknown, boolean>
) => Elements.Stream<WatchResult<Event.Any>, unknown, unknown>;

const polledOn =
  (surface: string, name: string) =>
  <E, R>(poll: (cursor: string | null) => Effect.Effect<Page, E, R>) =>
  (cursor: string | null): Effect.Effect<Page, E, R> =>
    Effect.catchCauseIf(
      poll(cursor),
      (cause) =>
        !Cause.hasInterruptsOnly(cause) && refusalIn(cause) === undefined,
      (cause) =>
        Effect.as(
          Effect.andThen(
            reported(cause),
            Effect.logWarning(
              `${surface} event "${name}" failed to read, and resumes`
            )
          ),
          {
            interrupted: true,
            events: [],
            cursor,
            truncated: false,
            hasMore: false,
            nextPoll: defaultNextPoll,
          }
        )
    );

const watcherOf =
  (feeds: readonly Feed[]): ErasedWatch =>
  (event, input, options) => {
    const feed = feeds.find((held) => held.event === event);

    if (feed === undefined) {
      return Elements.fail(SubscriptionError.of(event.name, new NotServed()));
    }

    return Elements.unwrap(
      Effect.map(
        Effect.flatMap(sentInput(event, input), ({ value }) =>
          feed.open(value)
        ),
        (opened) =>
          watching(
            {
              name: event.name,
              transient: Function.constFalse,
              poll: polledOn(
                "In process",
                event.name
              )((cursor) => opened.poll(cursor)),
              stream: (cursor, synchronize) =>
                Elements.unwrap(
                  Effect.map(
                    queuedPush(opened.stream, cursor, Effect.succeed, {
                      synchronize,
                      ending: Function.identity,
                      positions: "watermark",
                      capacity: 1,
                    }),
                    (queue) => Elements.fromQueue(queue)
                  )
                ).pipe(readOn("In process", event.name, synchronize)),
            },
            options
          )
      )
    );
  };

/**
 * Call implementations in process: one method per action, taking its input directly as
 * `ActionHttp.client`'s methods do, `client.renameUser({ id, name })`, so moving between the
 * two changes the line acquiring it; and `watch(event, input, options)` for the implementations'
 * event types or those `contracts` lists, as every client of a surface serving
 * events has it. A call runs as a remote one does, its input and its answer through their JSON
 * codecs, the implementation's `authorize` and the handler in a scope of
 * their own, failing with the action's errors and the built-in ones. Acquiring it builds the
 * implementations' builders into the layer graph it is acquired in, as a layer does, and its
 * scope holds them: acquire it where builders live.
 *
 * **Gotchas**
 *
 * - Provide the caller around each call, and startup services around the acquisition: a call reads its own context, never the one the client was acquired in, so one client serves every caller.
 * - Acquiring it needs a `Scope`: `it.effect` supplies one, elsewhere `Effect.scoped` does; acquired in a handler, it builds on every request.
 * - Two acquisitions share a build only inside one layer graph, such as under a layer provided around the program; with none around them, each builds its own.
 * - Every implemented action has a method, whether or not a surface serves it; `contracts` lists the ones to call, and an implementation holding none of them is left unbuilt.
 * - It drops undeclared input fields as it encodes, and fails with `InvalidInput`, running nothing, for an input that does not encode.
 * - A builder acquiring a client of its own implementation is refused by the compiler, TS7022, and with the types bypassed never completes: call the services both use instead.
 * - `watch` runs as the caller around the stream, authorized when it starts.
 */
export function client<
  const Apps extends Served,
  const O extends ClientOptions<ContractOf<Member<Apps>>> = {},
>(
  implementations: Apps,
  ...options: OptionalUnless<
    O,
    ClientOptions<ContractOf<Member<Apps>>> &
      O &
      NoInfer<Known<O, ClientOptions<Contract>>>
  >
): Effect.Effect<
  Client<Apps, Offered<O, ContractOf<Member<Apps>>>>,
  BuildError<Member<Apps>, SelectedOf<O, Apps>>,
  BuildServices<Member<Apps>, SelectedOf<O, Apps>> | Scope.Scope
>;
export function client(
  served: Served,
  options?: { readonly contracts?: readonly Contract[] | undefined }
): Effect.Effect<
  { readonly [name: string]: CheckedMethod<unknown> | ErasedWatch },
  unknown,
  unknown
> {
  const { entries, actions, events } = selectFrom(served, options?.contracts);

  assertOnce("action", actions, heldOnce);
  assertOnce("event", events, heldOnce);

  return Effect.map(
    builtWith(entries, servedOf(entries, undefined)),
    ({ bound, feeds }) => ({
      ...Object.fromEntries(
        bound.map(([action, run]) => [action.name, methodOf(action, run)])
      ),
      ...(feeds.length === 0 ? {} : { watch: watcherOf(feeds) }),
    })
  );
}
