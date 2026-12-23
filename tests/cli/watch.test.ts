import { describe, expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Schema } from "effect";
import type { Command } from "effect/cli";
import { TestClock, TestConsole } from "effect/testing";

import * as ActionCli from "../../src/cli/ActionCli.js";
import * as Action from "../../src/contract/Action.js";
import * as Event from "../../src/contract/Event.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as Testing from "../../src/testing/Testing.js";
import { exec } from "../support/cli-services.js";
import { serve } from "../support/serve.js";

const Posted = Event.make("message.posted", {
  description: "A message was posted.",
  input: { channel: Schema.optional(Schema.String) },
  payload: {
    id: Schema.String,
    channel: Schema.String,
    at: Schema.DateTimeUtcFromMillis,
  },
  caller: Action.Anyone,
});

const Ping = Action.make("ping", {
  description: "Answers pong.",
  readOnly: true,
  caller: Action.Anyone,
  success: Schema.String,
});

const messages = [
  { id: "m1", channel: "general", at: 1000 },
  { id: "m2", channel: "random", at: 2000 },
  { id: "m3", channel: "general", at: 3000 },
];

const posted = Event.implement(Posted, {
  check: ({ channel }, cursor) =>
    Effect.sync(() => ({
      cursor: String(messages.length),
      events: messages
        .slice(cursor === null ? messages.length : Number(cursor))
        .values()
        .filter(
          (message) => channel === undefined || message.channel === channel
        )
        .map((message) => ({
          eventId: message.id,
          data: {
            ...message,
            at: Schema.decodeSync(Schema.DateTimeUtcFromMillis)(message.at),
          },
        }))
        .toArray(),
    })),
});

const pinged = Action.implement(Ping, () => Effect.succeed("pong"));

const watched = <Name extends string, Input, ContextInput, E, R>(
  command: Command.Command<Name, Input, ContextInput, E, R>,
  args: readonly string[],
  count: number
) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(exec(command, args));

    const lines = yield* Effect.repeat(
      Effect.andThen(TestClock.adjust("0 millis"), TestConsole.logLines),
      { until: (logged) => logged.length >= count, times: 100 }
    );

    yield* Fiber.interrupt(fiber);

    return lines;
  }).pipe(Effect.provide(TestConsole.layer, { local: true }));

const Lines = Schema.Array(Schema.fromJsonString(Schema.Unknown));

const general = [
  {
    _tag: "Occurrence",
    eventId: "m1",
    data: { id: "m1", channel: "general", at: 1000 },
  },
  {
    _tag: "Occurrence",
    eventId: "m3",
    data: { id: "m3", channel: "general", at: 3000 },
  },
];

describe("a CLI's watch", () => {
  it.effect(
    "prints each occurrence of a local event type as a line of JSON, from a cursor",
    () =>
      Effect.gen(function* () {
        const cli = ActionCli.make([pinged, posted], { name: "cli" });

        const lines = yield* watched(
          cli,
          ["watch", "message.posted", "--channel", "general", "--cursor", "0"],
          2
        );

        expect(yield* Schema.decodeUnknownEffect(Lines)(lines)).toMatchObject(
          general
        );
      }).pipe(Effect.provide(Event.layerMemory))
  );

  it.effect("prints each occurrence over HTTP, as the server sends it", () =>
    Effect.gen(function* () {
      const Http = ActionHttp.make([Ping, Posted]);

      const web = serve(
        ActionHttp.layer(Http, [pinged, posted]).pipe(
          Layer.provide(Event.layerMemory)
        )
      );

      const lines = yield* watched(
        ActionCli.remote(Http, { name: "cli" }),
        ["watch", "message.posted", "--channel", "general", "--cursor", "0"],
        2
      ).pipe(Effect.provide(Testing.layer(web.handler)));

      expect(yield* Schema.decodeUnknownEffect(Lines)(lines)).toMatchObject(
        general
      );
    })
  );
});
