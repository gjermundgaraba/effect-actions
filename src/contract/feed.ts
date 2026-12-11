import {
  DateTime,
  Duration,
  Effect,
  Exit,
  Option,
  Predicate,
  Stream,
} from "effect";

import { jsonRoundTrip } from "./call.js";
import { principalOf } from "./caller.js";
import type { Admit, Keyed } from "./caller.js";
import { canonical, canonicalInput } from "./canonical.js";
import type { ErasedValue } from "./codec.js";
import { sha256Hex } from "./digest.js";
import type * as Event from "./Event.js";
import { attach, Events, reaches } from "./hub.js";
import type { Checking, Logging, Wakes } from "./hub.js";
import { makeLeases } from "./lease.js";
import type { Leases } from "./lease.js";
import type { Entry, Logged, Read } from "./log.js";
import { memoized, projected } from "./memo.js";
import type { Memoized } from "./memo.js";
import { AnyOccurrence, Gap } from "./occurrence.js";
import { fedOf, pagedFrom, pollFloor } from "./pages.js";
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

interface Delivery {
  readonly items: ReadonlyArray<ErasedOccurrence | Gap>;
  readonly from: string | null;
  readonly cursor: string | null;
  readonly truncated: boolean;
  readonly hasMore: boolean;
  readonly nextPoll: Duration.Duration;
}

type Reader = (
  input: ErasedValue,
  cursor: string | null,
  limit: number
) => Effect.Effect<Delivery, unknown, unknown>;

const pageOfDelivery = ({
  items,
  cursor,
  truncated,
  hasMore,
  nextPoll,
}: Delivery): Page => pageFrom(items, { cursor, truncated, hasMore, nextPoll });

const runFrom = (
  source: ErasedSource,
  read: Reader,
  wakes: Wakes,
  polls: boolean
): Run => ({
  polls,
  poll: (input, cursor, { maxEvents = logPageSize }) =>
    Effect.map(read(input, cursor, pageLimit(maxEvents)), pageOfDelivery),
  stream: (input, cursor) =>
    Stream.unwrap(
      Effect.map(Effect.flatMap(keyOf(source, input), wakes), (woken) =>
        pagedFrom(
          (at) =>
            Effect.map(read(input, at, logPageSize), (delivered) => ({
              ...pageOfDelivery(delivered),
              fed: fedOf({ ...delivered, to: delivered.cursor }),
            })),
          cursor,
          woken,
          polls
        )
      )
    ),
});

const checkRun = (
  event: Event.Any,
  source: Event.Check<Event.Any, unknown>,
  { wakes }: Checking
): Run => {
  const occurrenceOf = occurrencesOf(event);

  return runFrom(
    source,
    (input, cursor) =>
      Effect.flatMap(source.check(input, cursor), (answered) =>
        Effect.map(
          Effect.forEach(answered.events, (emitted, index) =>
            occurrenceOf(
              emitted,
              index === answered.events.length - 1 ? answered.cursor : cursor
            )
          ),
          (items) => ({
            items,
            from: cursor,
            cursor: answered.cursor,
            truncated: answered.truncated === true,
            hasMore: answered.hasMore === true,
            nextPoll: Duration.clamp(
              Duration.fromInputUnsafe(answered.nextPoll ?? defaultNextPoll),
              { minimum: pollFloor, maximum: longestNextPoll }
            ),
          })
        )
      ),
    wakes,
    source.notified !== true
  );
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
  logging: Logging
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

  return runFrom(
    source,
    (input, cursor, limit) =>
      Effect.flatMap(
        Effect.all([keyOf(source, input), logging.read(cursor, limit)]),
        ([key, read]) =>
          Effect.map(received(input, key, read), (items) => ({
            items,
            from: read.from,
            cursor: read.cursor,
            truncated: read.truncated,
            hasMore: read.hasMore,
            nextPoll: defaultNextPoll,
          }))
      ),
    logging.wakes,
    false
  );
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
    const attachments = (yield* Events)[attach];

    let run: Run;

    if (isCheck(source)) {
      run = checkRun(event, source, yield* attachments.check(event));
    } else if (isCurrent(source)) {
      run = currentRun(event, source, yield* attachments.check(event));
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
        yield* attachments.log(event, source.log, source.log.emit)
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

export const guarded = (
  event: Event.Any,
  run: Run,
  admit: Admit,
  keyed: Keyed | undefined
): Feed => {
  const attributes = { "event.name": event.name };

  return {
    event,
    polls: run.polls,
    release: run.release,
    reachedEntityWebhooks: run.reachedEntityWebhooks,
    admit,
    poll: (input, cursor, options) =>
      admit.pipe(
        Effect.andThen(principalOf(event, keyed)),
        Effect.flatMap((principal) =>
          run.poll(input, cursor, {
            ...options,
            subscriber: options.subscriber ?? principal,
          })
        ),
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

  return (event) =>
    projected(built, (value) => runOf(event, sourceOf(value, event.name)));
};
