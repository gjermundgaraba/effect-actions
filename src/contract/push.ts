import {
  Cause,
  Duration,
  Effect,
  Latch,
  Match,
  Queue,
  Schema,
  Stream,
} from "effect";

import { Refusal } from "./errors.js";
import * as Event from "./Event.js";
import { defaultNextPoll } from "./feed.js";
import { Checked, Gap, OccurrenceOf } from "./occurrence.js";
import type { Fed } from "./pages.js";
import { reported } from "./reported.js";

export const Failed = Schema.TaggedStruct("Failed", {});

export type Failed = typeof Failed.Type;

export type Pushed = Event.Occurrence<Event.Any> | Gap | Checked | Failed;

export const PushedOf = <E extends Event.Any>(event: E) =>
  Schema.Union([OccurrenceOf(event), Gap, Checked, Failed]);

export const SubscriptionOf = <E extends Event.Any>(event: E) =>
  Schema.Struct({
    input: event.input,
    cursor: Schema.NullOr(Schema.String)
      .annotate({
        description:
          "Where to resume: a cursor an occurrence or a page carried; null or omitted, from now.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  });

export const StreamSubscriptionOf = <E extends Event.Any>(event: E) =>
  SubscriptionOf(event).pipe(
    Schema.fieldsAssign({ synchronize: Schema.optional(Schema.Boolean) })
  );

export type AnySubscription = ReturnType<
  typeof StreamSubscriptionOf<Event.Any>
>["Type"];

const defaultCapacity = 16;

const heartbeatEvery = Duration.seconds(30);

export const synchronizationUnsupported = (name: string) =>
  Event.SubscriptionError.of(
    name,
    new Event.Unsupported({ feature: "synchronize" })
  );

export const readOn =
  (surface: string, name: string, synchronize = false) =>
  <E, R>(
    sent: Stream.Stream<Pushed, E, R>
  ): Stream.Stream<Fed, E | Event.SubscriptionError, R> =>
    Stream.suspend(() => {
      let acknowledged = !synchronize;

      return sent.pipe(
        Stream.mapEffect(
          (element): Effect.Effect<readonly Fed[], Event.SubscriptionError> => {
            if (!acknowledged) {
              if (element._tag !== "Checked" || element.drained === undefined) {
                return Effect.fail(synchronizationUnsupported(name));
              }

              acknowledged = true;

              if (!element.drained) {
                return Effect.succeed([]);
              }
            }

            if (element._tag !== "Failed") {
              return Effect.succeed([element]);
            }

            return Effect.as(
              Effect.logWarning(
                `${surface} event "${name}" failed to read, and resumes`
              ),
              synchronize
                ? [{ ...Checked.make({ cursor: null }), interrupted: true }]
                : []
            );
          }
        ),
        Stream.flattenIterable
      );
    });

const isRefused = Schema.is(Refusal);

export const refusalIn = (cause: Cause.Cause<unknown>): Refusal | undefined =>
  Cause.hasDies(cause)
    ? undefined
    : cause.reasons.flatMap((reason) =>
        Cause.isFailReason(reason) && isRefused(reason.error)
          ? [reason.error]
          : []
      )[0];

interface PushOptions {
  readonly synchronize?: boolean | undefined;
  readonly resumesUnconfirmed?: boolean | undefined;
  readonly positions: "watermark" | "heartbeat";
}

export const pushed = <E, DE, R>(
  open: (cursor: string | null) => Stream.Stream<Fed, E, R>,
  cursor: string | null,
  deliver: (sent: Pushed) => Effect.Effect<void, DE>,
  { resumesUnconfirmed = false, positions, synchronize = false }: PushOptions
): Effect.Effect<void, E | DE, R> =>
  Effect.gen(function* () {
    const confirmed = yield* Latch.make();
    let reached = cursor;
    let active = false;
    let catchingUp = synchronize;
    let wait = Duration.zero;

    const movedTo = (at: string | null) =>
      Effect.suspend(() => {
        active = true;
        reached = at;

        return confirmed.open;
      });

    const sent = (element: Pushed, at: string | null) =>
      Effect.andThen(deliver(element), movedTo(at));

    const sendFrame = (fed: Fed): Effect.Effect<void, DE> =>
      Match.valueTags(fed, {
        Gap: (gap) => sent(gap, gap.cursor),
        Checked: ({ cursor: at, drained }) => {
          if (catchingUp && drained === true) {
            catchingUp = false;

            return sent(Checked.make({ cursor: at, drained }), at);
          }

          const checked = Checked.make({ cursor: at });

          if (!active) {
            return sent(checked, checked.cursor);
          }

          if (checked.cursor === null || checked.cursor === reached) {
            return Effect.void;
          }

          return positions === "watermark"
            ? sent(checked, checked.cursor)
            : movedTo(checked.cursor);
        },
        Occurrence: (occurrence) =>
          Effect.andThen(
            active
              ? Effect.void
              : sent(Checked.make({ cursor: reached }), reached),
            Effect.suspend(() => sent(occurrence, occurrence.cursor ?? reached))
          ),
      });

    const acknowledge = Effect.suspend(() =>
      synchronize && !active
        ? sent(Checked.make({ cursor: reached, drained: false }), reached)
        : Effect.void
    );

    const delivered = (fed: Fed) =>
      Effect.andThen(acknowledge, () => sendFrame(fed));

    const resumes = (cause: Cause.Cause<E | DE>) =>
      (active || resumesUnconfirmed) &&
      !Cause.hasInterruptsOnly(cause) &&
      refusalIn(cause) === undefined;

    const waiting = Effect.sync(() => {
      wait = defaultNextPoll;
    });

    const once = Stream.suspend(() =>
      Duration.isZero(wait)
        ? open(reached)
        : Stream.unwrap(Effect.as(Effect.sleep(wait), open(reached)))
    ).pipe(
      Stream.runForEach(delivered),
      Effect.catchCauseIf(resumes, (cause) => {
        catchingUp = synchronize;

        return Effect.andThen(
          reported(cause),
          Effect.andThen(acknowledge, deliver(Failed.make({})))
        );
      }),
      Effect.andThen(waiting)
    );

    const heartbeat = Effect.andThen(
      confirmed.await,
      Effect.forever(
        Effect.andThen(Effect.sleep(heartbeatEvery), () =>
          Effect.suspend(() => deliver(Checked.make({ cursor: reached })))
        )
      )
    );

    return yield* positions === "watermark"
      ? Effect.forever(once)
      : Effect.raceFirst(Effect.forever(once), heartbeat);
  });

interface QueueOptions<E> extends Pick<
  PushOptions,
  "positions" | "synchronize"
> {
  readonly ending: <R>(
    run: Effect.Effect<void, unknown, R>
  ) => Effect.Effect<void, E, R>;
  readonly capacity?: number | undefined;
}

export const queuedPush = <A, E>(
  open: (cursor: string | null) => Stream.Stream<Fed, unknown, unknown>,
  cursor: string | null,
  encode: (sent: Pushed) => Effect.Effect<A, unknown>,
  {
    ending,
    positions,
    synchronize,
    capacity = defaultCapacity,
  }: QueueOptions<E>
) =>
  Effect.gen(function* () {
    const queue = yield* Queue.bounded<A, E | Cause.Done>(capacity);

    yield* pushed(
      open,
      cursor,
      (sent) =>
        Effect.flatMap(encode(sent), (element) => Queue.offer(queue, element)),
      { resumesUnconfirmed: true, positions, synchronize }
    ).pipe(
      ending,
      Queue.into(queue),
      Effect.forkScoped({ startImmediately: true })
    );

    return queue;
  });
