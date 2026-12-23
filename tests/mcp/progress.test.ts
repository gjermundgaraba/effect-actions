import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Schema } from "effect";

import * as Action from "../../src/contract/Action.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as Testing from "../../src/testing/Testing.js";
import {
  initializeParams,
  mcpRequest,
  send,
  sessionRequest,
} from "../support/requests.js";

const Import = Action.make("importAll", {
  description: "Import every item, reporting how many are done.",
  input: { count: Schema.Finite },
  success: { imported: Schema.Finite },
  progress: { done: Schema.Finite },
  readOnly: false,
  caller: Action.Anyone,
});

const imports = Action.implement(Import, ({ count }, { progress }) =>
  Effect.as(
    Effect.forEach(
      Array.from({ length: count }, (_, index) => index + 1),
      (done) => progress({ done })
    ),
    { imported: count }
  )
);

const served = Testing.layer(
  ActionMcp.layerHttp(imports, { name: "test", version: "0" })
);

const Json = Schema.fromJsonString(Schema.Json);

const Answered = Schema.Struct({
  result: Schema.Struct({ structuredContent: Schema.Json }),
});

const notified = (progressToken: string | number, done: number) => ({
  jsonrpc: "2.0",
  method: "notifications/progress",
  params: {
    _meta: { "io.github.gjermundgaraba.effect-actions/progress": { done } },
    progressToken,
    progress: done,
    message: JSON.stringify({ done }),
  },
});

const framesOf = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => Schema.decodeSync(Json)(line.slice(6)));

describe("an MCP tool of an action reporting progress", () => {
  it.effect(
    "sends each value as notifications/progress on the request's token, then the result",
    () =>
      Effect.gen(function* () {
        const response = yield* send(
          mcpRequest({
            method: "tools/call",
            params: {
              name: "importAll",
              arguments: { count: 2 },
              _meta: { progressToken: "t1" },
            },
          })
        );

        const text = yield* response.text;

        const frames = framesOf(text);

        expect(frames.slice(0, 2)).toStrictEqual([
          notified("t1", 1),
          notified("t1", 2),
        ]);
        expect(
          (yield* Schema.decodeUnknownEffect(Answered)(frames[2])).result
            .structuredContent
        ).toStrictEqual({
          imported: 2,
        });
      }).pipe(Effect.provide(served))
  );
});

describe("an MCP tool of an action reporting progress, in a 2025 session", () => {
  it.effect(
    "sends each call's values on its own token, and none to a call without one",
    () =>
      Effect.gen(function* () {
        const opened = yield* send(
          sessionRequest({ method: "initialize", params: initializeParams })
        );

        const session = opened.headers["mcp-session-id"] ?? "";
        const headers = { "mcp-protocol-version": "2025-11-25" };

        yield* send(
          sessionRequest({
            method: "notifications/initialized",
            session,
            headers,
          })
        );

        const call = (token: string | undefined) =>
          Effect.flatMap(
            send(
              sessionRequest({
                method: "tools/call",
                params: {
                  name: "importAll",
                  arguments: { count: 2 },
                  ...(token === undefined
                    ? {}
                    : { _meta: { progressToken: token } }),
                },
                session,
                headers,
              })
            ),
            (response) => response.text
          );

        const [tokened, untokened] = yield* Effect.all(
          [call("a"), call(undefined)],
          {
            concurrency: "unbounded",
          }
        );

        expect(framesOf(tokened).slice(0, 2)).toStrictEqual([
          notified("a", 1),
          notified("a", 2),
        ]);
        expect(untokened).toContain('"imported":2');
        expect(untokened).not.toContain("notifications/progress");
      }).pipe(Effect.provide(served))
  );
});

describe("ActionMcp.client's onProgress", () => {
  it.effect("hands on each value, in order, then answers", () =>
    Effect.gen(function* () {
      const mcp = yield* ActionMcp.client([Import]);
      const seen: number[] = [];

      const answer = yield* mcp.importAll(
        { count: 3 },
        { onProgress: ({ done }) => Effect.sync(() => seen.push(done)) }
      );

      expect([seen, answer]).toStrictEqual([[1, 2, 3], { imported: 3 }]);
    }).pipe(Effect.provide(served))
  );

  it.effect(
    "hands on each value as its notification arrives, before the result",
    () =>
      Effect.gen(function* () {
        const seen = yield* Deferred.make<undefined>();

        const Wait = Action.make("waitForCaller", {
          description: "Report once, then answer once the caller has seen it.",
          success: { ok: Schema.Boolean },
          progress: { step: Schema.Finite },
          readOnly: false,
          caller: Action.Anyone,
        });

        const waits = Action.implement(Wait, (_input, { progress }) =>
          Effect.as(
            Effect.andThen(progress({ step: 1 }), Deferred.await(seen)),
            { ok: true }
          )
        );

        const answer = yield* Effect.gen(function* () {
          const mcp = yield* ActionMcp.client([Wait]);

          return yield* mcp.waitForCaller(
            {},
            { onProgress: () => Deferred.succeed(seen, undefined) }
          );
        }).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp(waits, { name: "test", version: "0" })
            )
          )
        );

        expect(answer).toStrictEqual({ ok: true });
      })
  );
});
