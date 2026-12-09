import {
  DateTime,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Stream,
} from "effect";

import { jsonRoundTrip } from "./call.js";
import { Anyone } from "./caller.js";
import { canonical, canonicalInput } from "./canonical.js";
import { sha256Hex } from "./digest.js";
import { Unauthenticated } from "./errors.js";
import type * as Event from "./Event.js";
import { attachmentsOf, Events, reaches } from "./hub.js";
import type { Checking } from "./hub.js";
import type {
  Entry as Held,
  ErasedAuthorize,
  ErasedValue,
} from "./implementation.js";
import { makeLeases } from "./lease.js";
import type { Leases } from "./lease.js";
import type { Entry, Log, Logged, Read } from "./log.js";
import { memoized } from "./memo.js";
import type { Memoized } from "./memo.js";
import { AnyOccurrence, Gap } from "./occurrence.js";
import { fedOf, pagedFrom } from "./pages.js";
import type { Fed, Page } from "./pages.js";
import { reported } from "./reported.js";
import { Wake } from "./wake.js";
import type { WebhookHolder } from "./webhooks.js";

type ErasedOccurrence = Event.Occurrence<Event.Any>;

export interface Feed {
  readonly event: Event.Any;
  readonly polls: boolean;
  readonly release?:
    | ((input: ErasedValue, subscriber: string) => Effect.Effect<void>)
    | undefined;
  readonly reachedEntityWebhooks?: WebhookHolder | undefined;
  readonly admit: Effect.Effect<void, unknown, unknown>;
  readonly poll: (
    input: ErasedValue,
    cursor: string | null,
    options: PollOptions
  ) => Effect.Effect<Page, unknown, unknown>;
  readonly stream: (
    input: ErasedValue
  ) => Effect.Effect<
    (cursor: string | null) => Stream.Stream<Fed, unknown, unknown>,
    unknown,
    unknown
  >;
}

export interface PollOptions {
  readonly subscriber?: string | undefined;
  readonly maxEvents?: number | undefined;
}

export interface Run extends Omit<Feed, "event" | "stream" | "admit"> {
  readonly stream: (
    input: ErasedValue,
    cursor: string | null
  ) => Stream.Stream<Fed, unknown, unknown>;
}

type ErasedSource = Event.Source<Event.Any, unknown>;

export const defaultNextPoll = Duration.seconds(5);

const shortestNextPoll = Duration.seconds(1);

const longestNextPoll = Duration.minutes(5);

const logPageSize = 100;

const pageLimit = (maxEvents: number) =>
  Math.min(Math.max(Math.floor(maxEvents), 1), logPageSize);

const occurrencesOf = (event: Event.Any) => {
  const sent = jsonRoundTrip(event.payload);

  return (
    emitted: Event.Emitted<Event.Any>,
    cursor: string | null
  ): Effect.Effect<ErasedOccurrence | Gap> =>
    Effect.matchCauseEffect(sent(emitted.data), {
      onFailure: (cause) =>
        Effect.as(
          Effect.annotateLogs(reported(cause), "event", event.name),
          Gap.make({ cursor })
        ),
      onSuccess: ({ value }) =>
        Effect.map(DateTime.now, (now) =>
          AnyOccurrence.make({
            eventId: emitted.eventId ?? globalThis.crypto.randomUUID(),
            name: event.name,
            timestamp: emitted.timestamp ?? now,
            data: value,
            cursor,
          })
        ),
    });
};

const isOccurrence = (fed: Fed): fed is ErasedOccurrence =>
  Predicate.isTagged(fed, "Occurrence");

const pageFrom = (
  items: ReadonlyArray<ErasedOccurrence | Gap>,
  { truncated, ...page }: Omit<Page, "events">
): Page => {
  const events = items.filter(isOccurrence);

  return {
    ...page,
    events,
    truncated: truncated || events.length < items.length,
  };
};

const lifted = <A, R>(
  value: A | Effect.Effect<A, never, R>
): Effect.Effect<A, never, R> =>
  Effect.isEffect(value) ? value : Effect.succeed(value);

const keyOf = (source: ErasedSource, input: ErasedValue) =>
  source.key === undefined ? Effect.undefined : lifted(source.key(input));

const leaseKey = (
  event: Event.Any,
  subscriber: string | undefined,
  input: ErasedValue
) =>
  Effect.map(
    canonicalInput(event.input, input),
    (encoded) => `${subscriber ?? ""}\u0000${encoded}`
  );

const answeredPage = ({
  answered,
  items,
}: {
  readonly answered: Event.Page<Event.Any>;
  readonly items: ReadonlyArray<ErasedOccurrence | Gap>;
}): Page =>
  pageFrom(items, {
    cursor: answered.cursor,
    truncated: answered.truncated === true,
    hasMore: answered.hasMore === true,
    nextPoll: Duration.clamp(
      Duration.fromInputUnsafe(answered.nextPoll ?? defaultNextPoll),
      { minimum: shortestNextPoll, maximum: longestNextPoll }
    ),
  });

const checkRun = (
  event: Event.Any,
  source: Event.Check<Event.Any, unknown>,
  { wakes }: Checking
): Run => {
  const occurrenceOf = occurrencesOf(event);
  const polls = source.notified !== true;

  const read = (input: ErasedValue, cursor: string | null) =>
    Effect.flatMap(source.check(input, cursor), (answered) =>
      Effect.map(
        Effect.forEach(answered.events, (emitted, index) =>
          occurrenceOf(
            emitted,
            index === answered.events.length - 1 ? answered.cursor : cursor
          )
        ),
        (items) => ({ answered, items })
      )
    );

  return {
    polls,
    poll: (input, cursor) => Effect.map(read(input, cursor), answeredPage),
    stream: (input, cursor) =>
      Stream.unwrap(
        Effect.map(Effect.flatMap(keyOf(source, input), wakes), (woken) =>
          pagedFrom(
            (at) =>
              Effect.map(read(input, at), (delivered) => ({
                ...answeredPage(delivered),
                fed: fedOf({
                  items: delivered.items,
                  truncated: delivered.answered.truncated === true,
                  from: at,
                  to: delivered.answered.cursor,
                }),
              })),
            cursor,
            woken,
            polls
          )
        )
      ),
  };
};

const currentRun = (
  event: Event.Any,
  source: Event.Current<Event.Any, unknown>,
  checking: Checking
): Run => {
  const sent = jsonRoundTrip(event.payload);

  return checkRun(
    event,
    {
      key: source.key,
      notified: true,
      check: (input, cursor) =>
        Effect.gen(function* () {
          const key = yield* keyOf(source, input);
          const at = yield* checking.revision(key);

          const { digest: seen, revision } =
            cursor?.match(/^(?<digest>[0-9a-f]*)\.(?<revision>.*)$/su)
              ?.groups ?? {};

          if (cursor !== null && revision === at) {
            return { cursor, events: [], nextPoll: source.nextPoll };
          }

          const data = yield* source.current(input);
          const snapshot = yield* Effect.exit(sent(data));

          const digest = Exit.isSuccess(snapshot)
            ? yield* sha256Hex(
                canonical([
                  yield* canonicalInput(event.input, input),
                  key ?? null,
                  snapshot.value.json,
                ])
              )
            : "";

          const next = `${digest}.${at}`;

          return {
            cursor: next,
            events:
              digest === seen
                ? []
                : [
                    {
                      eventId: next,
                      data: Exit.isSuccess(snapshot)
                        ? snapshot.value.value
                        : data,
                    },
                  ],
            nextPoll: source.nextPoll,
          };
        }),
    },
    checking
  );
};

const logRun = (
  event: Event.Any,
  source: Event.Log<Event.Any, unknown>,
  log: Log<Event.Emitted<Event.Any>>
): Run => {
  const occurrenceOf = occurrencesOf(event);

  const delivered = (
    input: ErasedValue,
    key: string | undefined,
    {
      cursor,
      at,
      value: logged,
    }: Entry<Logged<Event.Emitted<Event.Any>> | undefined>
  ): Effect.Effect<ErasedOccurrence | Gap | undefined, never, unknown> =>
    Effect.gen(function* () {
      if (logged === undefined) {
        yield* Effect.annotateLogs(
          Effect.logWarning(
            `An entry of the log of ${event.name} could not be read: sent as a gap`
          ),
          "event",
          event.name
        );

        return Gap.make({ cursor });
      }

      const emitted = logged.value;

      if (!reaches(logged.key, key)) {
        return;
      }

      if (
        source.match !== undefined &&
        !(yield* lifted(source.match(input, emitted.data)))
      ) {
        return;
      }

      const data =
        source.transform === undefined
          ? emitted.data
          : yield* lifted(source.transform(input, emitted.data));

      return yield* occurrenceOf(
        {
          data,
          eventId: emitted.eventId ?? cursor,
          timestamp: emitted.timestamp ?? DateTime.makeUnsafe(at),
        },
        cursor
      );
    });

  const received = (
    input: ErasedValue,
    key: string | undefined,
    read: Read<Logged<Event.Emitted<Event.Any>> | undefined>
  ) =>
    Effect.map(
      Effect.forEach(read.entries, (entry) => delivered(input, key, entry)),
      (items) => items.filter(Predicate.isNotUndefined)
    );

  return {
    polls: false,
    poll: (input, cursor, { maxEvents = logPageSize }) =>
      Effect.flatMap(
        Effect.all([
          keyOf(source, input),
          log.read(cursor, pageLimit(maxEvents)),
        ]),
        ([key, read]) =>
          Effect.map(received(input, key, read), (items) =>
            pageFrom(items, {
              cursor: read.cursor,
              truncated: read.truncated,
              hasMore: read.hasMore,
              nextPoll: defaultNextPoll,
            })
          )
      ),
    stream: (input, cursor) =>
      Stream.unwrap(
        Effect.map(keyOf(source, input), (key) =>
          log.follow(cursor, logPageSize).pipe(
            Stream.mapEffect((read) =>
              Effect.map(received(input, key, read), (items) =>
                fedOf({
                  items,
                  truncated: read.truncated,
                  from: read.from,
                  to: read.cursor,
                })
              )
            ),
            Stream.flattenIterable
          )
        )
      ),
  };
};

const hooked = (
  event: Event.Any,
  run: Run,
  subscription: NonNullable<ErasedSource["subscription"]>,
  leases: Leases
): Run => ({
  ...run,
  poll: (input, cursor, options) =>
    Effect.flatMap(leaseKey(event, options.subscriber, input), (key) =>
      Effect.andThen(leases.hold(key, input), () =>
        run.poll(input, cursor, options)
      )
    ),
  release: (input, subscriber) =>
    Effect.flatMap(leaseKey(event, subscriber, input), leases.release),
  stream: (input, cursor) =>
    Stream.unwrap(
      Effect.map(subscription(input), () => run.stream(input, cursor))
    ),
});

const isCheck = (
  source: ErasedSource
): source is Event.Check<Event.Any, unknown> =>
  Predicate.isFunction(source.check);

const isCurrent = (
  source: ErasedSource
): source is Event.Current<Event.Any, unknown> =>
  Predicate.isFunction(source.current);

const runOf = (
  event: Event.Any,
  source: ErasedSource
): Effect.Effect<Run, never, unknown> =>
  Effect.gen(function* () {
    const attach = yield* Effect.flatMap(Events, attachmentsOf);

    let run: Run;

    if (isCheck(source)) {
      run = checkRun(event, source, yield* attach.check(event));
    } else if (isCurrent(source)) {
      run = currentRun(event, source, yield* attach.check(event));
    } else {
      if (
        source.log.emit !== undefined &&
        Option.isSome(yield* Effect.serviceOption(Wake))
      ) {
        return yield* Effect.die(
          new Error(
            `Event "${event.name}": a cluster entity runs no log source's emit stream, as Effect's entity reaper stops the entity while it runs and what it sends meanwhile is lost (append with Events.publish from a handler, or serve the event from a surface outside the entity)`
          )
        );
      }

      run = logRun(
        event,
        source,
        yield* attach.log(event, source.log, source.log.emit)
      );
    }

    if (source.subscription === undefined) {
      return run;
    }

    return hooked(
      event,
      run,
      source.subscription,
      yield* makeLeases(source.subscription, source.lease)
    );
  });

const guarded = (
  event: Event.Any,
  run: Run,
  before: ErasedAuthorize<Event.Any>
): Feed => {
  const attributes = { "event.name": event.name };

  const admit =
    event.caller === Anyone
      ? Effect.void
      : Effect.flatMap(Effect.serviceOption(event.caller), (subscriber) =>
          Option.isSome(subscriber)
            ? Effect.suspend(() => before(event))
            : Effect.fail(new Unauthenticated())
        );

  return {
    event,
    polls: run.polls,
    release: run.release,
    reachedEntityWebhooks: run.reachedEntityWebhooks,
    admit,
    poll: (input, cursor, options) =>
      Effect.andThen(admit, () => run.poll(input, cursor, options)).pipe(
        Effect.annotateLogs(attributes),
        Effect.withSpan(
          event.name,
          { attributes },
          { captureStackTrace: false }
        )
      ),
    stream: (input) =>
      Effect.as(admit, (cursor: string | null) =>
        run
          .stream(input, cursor)
          .pipe(Stream.withSpan(event.name, { attributes }))
      ),
  };
};

export const eventEntries = (
  events: readonly Event.Any[],
  runs: (event: Event.Any) => Memoized<Run, unknown, unknown>,
  authorizer: Memoized<ErasedAuthorize<Event.Any>, unknown, unknown>
): readonly Held[] =>
  events.map((event) => {
    const isPublic = event.caller === Anyone;
    const run = runs(event);

    const serve = memoized(
      Effect.gen(function* () {
        const before: ErasedAuthorize<Event.Any> = isPublic
          ? () => Effect.void
          : yield* authorizer.key;

        return guarded(event, yield* run.key, before);
      })
    );

    return {
      _tag: "Event",
      contract: event,
      serve: {
        key: serve.key,
        layer: Layer.provide(
          serve.layer,
          isPublic ? run.layer : Layer.merge(run.layer, authorizer.layer)
        ),
      },
    } as const;
  });

export const sourcesOf = (
  single: boolean,
  sources: ErasedValue
): ((event: Event.Any) => Memoized<Run, unknown, unknown>) => {
  const sourceOf = (built: ErasedValue, name: string) => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const record = built as Readonly<Record<string, ErasedValue>>;

    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return (single ? built : record[name]) as ErasedSource;
  };

  const built = memoized(
    Effect.isEffect(sources) ? sources : Effect.succeed(sources)
  );

  return (event) => {
    const run = memoized(
      Effect.flatMap(Effect.service(built.key), (value) =>
        runOf(event, sourceOf(value, event.name))
      )
    );

    return { key: run.key, layer: Layer.provide(run.layer, built.layer) };
  };
};
