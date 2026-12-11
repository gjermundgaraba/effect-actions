import {
  Context,
  DateTime,
  Duration,
  Effect,
  Equal,
  Exit,
  Hash,
  Predicate,
  RcMap,
  Scope,
  Stream,
} from "effect";

import { jsonRoundTrip } from "./call.js";
import { principalOf } from "./caller.js";
import type { Admit, Keyed } from "./caller.js";
import { canonical, canonicalInput } from "./canonical.js";
import type { ErasedValue } from "./codec.js";
import { sha256Hex } from "./digest.js";
import type * as Event from "./Event.js";
import { Host } from "./host.js";
import { attach, Events } from "./hub.js";
import type { Checking, Logging, Wakes } from "./hub.js";
import type { Entry, Logged, Read } from "./log.js";
import { memoized, projected } from "./memo.js";
import type { Memoized } from "./memo.js";
import { assertKnown } from "./names.js";
import { AnyOccurrence, Gap } from "./occurrence.js";
import { fedOf, pagedFrom, pollFloor } from "./pages.js";
import type { Fed, Page } from "./pages.js";
import { reported } from "./reported.js";
import type { WebhookHolder } from "./webhooks.js";

class Lease implements Equal.Equal {
  readonly key: string;
  readonly input: ErasedValue;
  readonly context: Context.Context<never>;

  constructor(
    key: string,
    input: ErasedValue,
    context: Context.Context<never>
  ) {
    this.key = key;
    this.input = input;
    this.context = context;
  }

  [Equal.symbol](that: Equal.Equal): boolean {
    return that instanceof Lease && that.key === this.key;
  }

  [Hash.symbol](): number {
    return Hash.string(this.key);
  }
}

const defaultLease = Duration.minutes(5);

const makeLeaseHold = (
  subscription: (input: ErasedValue) => Effect.Effect<void, never, unknown>,
  ttl: Duration.Input = defaultLease
) =>
  Effect.map(
    RcMap.make({
      lookup: (lease: Lease) =>
        Effect.provideContext(
          subscription(lease.input),
          Context.omit(Scope.Scope)(lease.context)
        ),
      idleTimeToLive: ttl,
    }),
    (map) => (key: string, input: ErasedValue) =>
      Effect.flatMap(Effect.context(), (context) =>
        Effect.scoped(RcMap.get(map, new Lease(key, input, context)))
      )
  );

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
  readonly webhooks?: WebhookHolder | undefined;
  readonly admit: Effect.Effect<void, unknown, unknown>;
  readonly poll: Poll;
  readonly open: (
    input: ErasedValue
  ) => Effect.Effect<Opened, unknown, unknown>;
}

interface Opened {
  readonly poll: (
    cursor: string | null
  ) => Effect.Effect<Page, unknown, unknown>;
  readonly stream: (
    cursor: string | null
  ) => Stream.Stream<Fed, unknown, unknown>;
}

interface PollOptions {
  readonly maxEvents?: number | undefined;
}

interface Hook {
  readonly hold: (input: ErasedValue) => Effect.Effect<void, never, unknown>;
  readonly lease: (
    principal: string | undefined,
    input: ErasedValue
  ) => Effect.Effect<void, never, unknown>;
}

export interface Run extends Pick<Feed, "polls" | "webhooks"> {
  readonly poll: Poll;
  readonly stream: (
    input: ErasedValue,
    cursor: string | null
  ) => Stream.Stream<Fed, unknown, unknown>;
  readonly hook?: Hook | undefined;
}

const unhooked: Hook = { hold: () => Effect.void, lease: () => Effect.void };

type ErasedSource = Event.Source<Event.Any, unknown>;

export type BuiltSources =
  | ErasedSource
  | Readonly<Record<string, ErasedSource>>;

export const defaultNextPoll = Duration.seconds(5);

const longestNextPoll = Duration.minutes(5);

const nextPollOf = (nextPoll: Duration.Input | undefined) =>
  Duration.clamp(Duration.fromInputUnsafe(nextPoll ?? defaultNextPoll), {
    minimum: pollFloor,
    maximum: longestNextPoll,
  });

const reaches = (target: string | undefined, key: string | undefined) =>
  target === undefined || key === undefined || target === key;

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
          nextPoll: nextPollOf(answered.nextPoll),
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
  const nextPoll = nextPollOf(source.nextPoll);

  return runFrom(
    source,
    (input, key, cursor) =>
      Effect.gen(function* () {
        const at = yield* revision(key);

        const { digest: seen, revision: read } =
          cursor?.match(/^(?<digest>[0-9a-f]*)\.(?<revision>.*)$/su)?.groups ??
          {};

        if (cursor !== null && read === at) {
          return {
            items: [],
            from: cursor,
            cursor,
            truncated: false,
            hasMore: false,
            nextPoll,
          };
        }

        const data = yield* source.current(input);
        const snapshot = yield* Effect.exit(sent(data));

        if (Exit.isFailure(snapshot)) {
          const next = `.${at}`;

          if (seen === "") {
            return {
              items: [],
              from: cursor,
              cursor: next,
              truncated: false,
              hasMore: false,
              nextPoll,
            };
          }

          yield* Effect.annotateLogs(
            reported(snapshot.cause),
            "event",
            event.name
          );

          return {
            items: [Gap.make({ cursor: next })],
            from: cursor,
            cursor: next,
            truncated: false,
            hasMore: false,
            nextPoll,
          };
        }

        const digest = yield* sha256Hex(
          canonical([
            yield* canonicalInput(event.input, input),
            key ?? null,
            snapshot.value.json,
          ])
        );

        const next = `${digest}.${at}`;

        const items =
          digest === seen
            ? []
            : [
                AnyOccurrence.make({
                  eventId: next,
                  name: event.name,
                  timestamp: yield* DateTime.now,
                  data: snapshot.value.value,
                  cursor: next,
                }),
              ];

        return {
          items,
          from: cursor,
          cursor: next,
          truncated: false,
          hasMore: false,
          nextPoll,
        };
      }),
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

const isLog = (source: ErasedSource): source is Event.Log<Event.Any, unknown> =>
  Predicate.isObject(source.log);

const isSingleSource = (value: BuiltSources): value is ErasedSource =>
  Predicate.isFunction(value.check) ||
  Predicate.isFunction(value.current) ||
  (Predicate.isObject(value.log) &&
    !("check" in value.log || "current" in value.log || "log" in value.log));

const assertSingleMode = (event: Event.Any, source: ErasedSource): void => {
  const modes = [
    ...(isCheck(source) ? ["check"] : []),
    ...(isCurrent(source) ? ["current"] : []),
    ...(isLog(source) ? ["log"] : []),
  ];

  if (modes.length !== 1) {
    throw new Error(
      `Event "${event.name}" source must hold exactly one of check, current or log${modes.length === 0 ? "" : ` (got ${modes.join(", ")})`}`
    );
  }
};

const runOf = (
  event: Event.Any,
  source: ErasedSource
): Effect.Effect<Run, never, unknown> =>
  Effect.gen(function* () {
    assertSingleMode(event, source);

    const attachments = (yield* Events)[attach];

    let run: Run;

    if (isCheck(source)) {
      run = checkRun(event, source, yield* attachments.check(event));
    } else if (isCurrent(source)) {
      run = currentRun(event, source, yield* attachments.check(event));
    } else {
      const { emitRefused } = yield* Host;

      if (source.log.emit !== undefined && emitRefused !== undefined) {
        return yield* Effect.die(
          new Error(`Event "${event.name}": ${emitRefused}`)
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

    const holdLease = yield* makeLeaseHold(source.subscription, source.lease);

    return {
      ...run,
      hook: {
        hold: source.subscription,
        lease: (principal, input) =>
          Effect.flatMap(leaseKey(event, principal, input), (key) =>
            holdLease(key, input)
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
    webhooks: run.webhooks,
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
  listed: readonly Event.Any[],
  sources: BuiltSources | Effect.Effect<BuiltSources, unknown, unknown>
): ((event: Event.Any) => Memoized<Run, unknown, unknown>) => {
  const names = listed.map(({ name }) => name);

  const resolved = (built: BuiltSources): ReadonlyMap<string, ErasedSource> => {
    if (single) {
      const [only] = listed;

      if (only === undefined || !Predicate.isObject(built)) {
        throw new Error(
          `Missing sources: ${only?.name ?? ""} (return a source for one event, or a record with an own source per listed event)`
        );
      }

      if (!isSingleSource(built)) {
        throw new Error(
          `Event "${only.name}" source must hold exactly one of check, current or log`
        );
      }

      return new Map([[only.name, built]]);
    }

    const record: Readonly<Record<string, ErasedSource>> = isSingleSource(built)
      ? {}
      : built;

    assertKnown(
      "sources",
      Object.keys(record),
      names,
      "remove it, or list its event"
    );

    const missing: string[] = [];
    const byName = new Map<string, ErasedSource>();

    for (const { name } of listed) {
      const source = Object.hasOwn(record, name) ? record[name] : undefined;

      if (Predicate.isObject(source)) {
        byName.set(name, source);
      } else {
        missing.push(name);
      }
    }

    if (missing.length > 0) {
      throw new Error(
        `Missing sources: ${missing.join(", ")} (return a source for one event, or a record with an own source per listed event)`
      );
    }

    return byName;
  };

  const built = memoized(
    Effect.isEffect(sources)
      ? Effect.map(sources, resolved)
      : Effect.sync(() => resolved(sources))
  );

  return (event) =>
    projected(built, (byName) => {
      const source = byName.get(event.name);

      return source === undefined
        ? Effect.die(new Error(`Missing sources: ${event.name}`))
        : runOf(event, source);
    });
};
