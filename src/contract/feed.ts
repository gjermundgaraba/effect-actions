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

type Poll = (
  input: ErasedValue,
  cursor: string | null,
  options: PollOptions
) => Effect.Effect<Page, unknown, unknown>;

export interface Feed {
  readonly event: Event.Any;
  readonly keyed: Keyed | undefined;
  readonly polls: boolean;
  readonly reachedEntityWebhooks?: WebhookHolder | undefined;
  readonly admit: Effect.Effect<void, unknown, unknown>;
  readonly poll: Poll;
  readonly open: (
    input: ErasedValue
  ) => Effect.Effect<Opened, unknown, unknown>;
}

export interface Opened {
  readonly poll: (
    cursor: string | null
  ) => Effect.Effect<Page, unknown, unknown>;
  readonly stream: (
    cursor: string | null
  ) => Stream.Stream<Fed, unknown, unknown>;
}

export interface PollOptions {
  readonly maxEvents?: number | undefined;
}

interface Hook {
  readonly hold: (input: ErasedValue) => Effect.Effect<void, never, unknown>;
  readonly lease: (
    principal: string | undefined,
    input: ErasedValue
  ) => Effect.Effect<void, never, unknown>;
}

export interface Run extends Pick<Feed, "polls" | "reachedEntityWebhooks"> {
  readonly poll: Poll;
  readonly stream: (
    input: ErasedValue,
    cursor: string | null
  ) => Stream.Stream<Fed, unknown, unknown>;
  readonly hook?: Hook | undefined;
}

const unhooked: Hook = { hold: () => Effect.void, lease: () => Effect.void };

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

interface Delivery extends Omit<Page, "events"> {
  readonly items: ReadonlyArray<ErasedOccurrence | Gap>;
  readonly from: string | null;
}

const pageFrom = ({
  items,
  cursor,
  truncated,
  hasMore,
  nextPoll,
}: Delivery): Page => {
  const events = items.filter(isOccurrence);

  return {
    events,
    cursor,
    truncated: truncated || events.length < items.length,
    hasMore,
    nextPoll,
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
  principal: string | undefined,
  input: ErasedValue
) =>
  Effect.map(
    canonicalInput(event.input, input),
    (encoded) => `${principal ?? ""}\u0000${encoded}`
  );

type Reader = (
  input: ErasedValue,
  key: string | undefined,
  cursor: string | null,
  limit: number
) => Effect.Effect<Delivery, unknown, unknown>;

const runFrom = (
  source: ErasedSource,
  read: Reader,
  wakes: Wakes,
  polls: boolean
): Run => ({
  polls,
  poll: (input, cursor, { maxEvents = logPageSize }) =>
    Effect.map(
      Effect.flatMap(keyOf(source, input), (key) =>
        read(input, key, cursor, pageLimit(maxEvents))
      ),
      pageFrom
    ),
  stream: (input, cursor) =>
    Stream.unwrap(
      Effect.flatMap(keyOf(source, input), (key) =>
        Effect.map(wakes(key), (woken) =>
          pagedFrom(
            (at) =>
              Effect.map(read(input, key, at, logPageSize), (delivered) => ({
                ...pageFrom(delivered),
                fed: fedOf({ ...delivered, to: delivered.cursor }),
              })),
            cursor,
            polls
              ? (delay) => Effect.race(Effect.sleep(delay), woken)
              : () => woken
          )
        )
      )
    ),
});

const checked = (
  event: Event.Any,
  check: (
    input: ErasedValue,
    key: string | undefined,
    cursor: string | null
  ) => Effect.Effect<Event.Page<Event.Any>, unknown, unknown>
): Reader => {
  const occurrenceOf = occurrencesOf(event);

  return (input, key, cursor) =>
    Effect.flatMap(check(input, key, cursor), (answered) =>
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
    );
};

const checkRun = (
  event: Event.Any,
  source: Event.Check<Event.Any, unknown>,
  { wakes }: Checking
): Run =>
  runFrom(
    source,
    checked(event, (input, _key, cursor) => source.check(input, cursor)),
    wakes,
    source.notified !== true
  );

const currentRun = (
  event: Event.Any,
  source: Event.Current<Event.Any, unknown>,
  { wakes, revision }: Checking
): Run => {
  const sent = jsonRoundTrip(event.payload);

  return runFrom(
    source,
    checked(event, (input, key, cursor) =>
      Effect.gen(function* () {
        const at = yield* revision(key);

        const { digest: seen, revision: read } =
          cursor?.match(/^(?<digest>[0-9a-f]*)\.(?<revision>.*)$/su)?.groups ??
          {};

        if (cursor !== null && read === at) {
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
      })
    ),
    wakes,
    false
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
    (input, key, cursor, limit) =>
      Effect.flatMap(logging.read(cursor, limit), (read) =>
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

    const leases = yield* makeLeases(source.subscription, source.lease);

    return {
      ...run,
      hook: {
        hold: source.subscription,
        lease: (principal, input) =>
          Effect.flatMap(leaseKey(event, principal, input), (key) =>
            leases.hold(key, input)
          ),
      },
    };
  });

export const guarded = (
  event: Event.Any,
  run: Run,
  admit: Admit,
  keyed: Keyed | undefined
): Feed => {
  const attributes = { "event.name": event.name };
  const { hold, lease } = run.hook ?? unhooked;

  const polled = (
    input: ErasedValue,
    cursor: string | null,
    options: PollOptions,
    admitted: Effect.Effect<void, unknown, unknown>
  ) =>
    admitted.pipe(
      Effect.andThen(run.poll(input, cursor, options)),
      Effect.annotateLogs(attributes),
      Effect.withSpan(event.name, { attributes }, { captureStackTrace: false })
    );

  return {
    event,
    keyed,
    polls: run.polls,
    reachedEntityWebhooks: run.reachedEntityWebhooks,
    admit,
    poll: (input, cursor, options) =>
      polled(
        input,
        cursor,
        options,
        admit.pipe(
          Effect.andThen(principalOf(event, keyed)),
          Effect.flatMap((principal) => lease(principal, input))
        )
      ),
    open: (input) =>
      Effect.as(Effect.andThen(admit, hold(input)), {
        poll: (cursor) => polled(input, cursor, {}, Effect.void),
        stream: (cursor) =>
          run
            .stream(input, cursor)
            .pipe(Stream.withSpan(event.name, { attributes })),
      }),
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
