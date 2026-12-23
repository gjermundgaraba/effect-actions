import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Exit, Layer, Schema, Stream } from "effect";
import { AiError, LanguageModel, Tool, Toolkit } from "effect/ai";
import type { Response } from "effect/ai";

import * as Action from "../../src/contract/Action.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";

class Principal extends Context.Service<Principal, string>()(
  "toolkit-test/Principal"
) {}

const Erase = Action.make("erase", {
  description: "Erase",
  readOnly: false,
  caller: Action.Anyone,
  input: { id: Schema.String },
  success: Schema.String,
});

const modelCalling = (...calls: ReadonlyArray<readonly [string, object]>) =>
  LanguageModel.make({
    generateText: () =>
      Effect.succeed(
        calls.map(([name, params], index) => ({
          type: "tool-call" as const,
          id: `${index + 1}`,
          name,
          params,
        }))
      ),
    streamText: () => Stream.empty,
  });

const approvalsAndResults = <
  Tools extends Record<string, Tool.Any>,
  Mode extends Response.ToolParametersMode,
>(
  response: LanguageModel.GenerateTextResponse<Tools, Mode>
) => ({
  approvals: response.content.flatMap((part) =>
    part.type === "tool-approval-request" ? [part.toolCallId] : []
  ),
  results: response.toolResults.map(({ name, result }) => [name, result]),
});

describe("ActionToolkit.make", () => {
  it.effect(
    "asks approval for the calls one check over every call marks, given each call's name narrowing its input and Effect's native approval context",
    () =>
      Effect.gen(function* () {
        const calls: string[] = [];

        const Read = Action.make("read", {
          description: "Read",
          readOnly: true,
          caller: Action.Anyone,
          input: { path: Schema.String },
          success: Schema.String,
        });

        const app = Action.implement([Read, Erase], {
          read: ({ path }) =>
            Effect.sync(() => {
              calls.push(`read ${path}`);

              return "read";
            }),
          erase: ({ id }) =>
            Effect.sync(() => {
              calls.push(`erase ${id}`);

              return "erased";
            }),
        });

        const contexts: Array<readonly [string, number]> = [];

        const binding = ActionToolkit.make(app, {
          needsApproval: (call, context) => {
            contexts.push([context.toolCallId, context.messages.length]);

            return call.name === "erase" && call.input.id !== "draft";
          },
        });

        const response = yield* LanguageModel.generateText({
          prompt: "go",
          toolkit: binding.toolkit,
        }).pipe(
          Effect.provide(binding.layer),
          Effect.provideServiceEffect(
            LanguageModel.LanguageModel,
            modelCalling(
              ["read", { path: "a" }],
              ["erase", { id: "draft" }],
              ["erase", { id: "x" }]
            )
          )
        );

        expect(approvalsAndResults(response)).toStrictEqual({
          approvals: ["3"],
          results: [
            ["read", "read"],
            ["erase", "erased"],
          ],
        });
        expect(calls).toStrictEqual(["read a", "erase draft"]);
        expect(contexts).toStrictEqual([
          ["1", 1],
          ["2", 1],
          ["3", 1],
        ]);
      })
  );

  it.effect(
    "asks for approval when the check fails, where LanguageModel alone would run the call",
    () =>
      Effect.gen(function* () {
        const calls: string[] = [];

        const binding = ActionToolkit.make(
          Action.implement(Erase, ({ id }) =>
            Effect.sync(() => {
              calls.push(id);

              return "erased";
            })
          ),
          {
            needsApproval: () => Effect.fail("unavailable"),
          }
        );

        const response = yield* LanguageModel.generateText({
          prompt: "go",
          toolkit: binding.toolkit,
        }).pipe(
          Effect.provide(binding.layer),
          Effect.provideServiceEffect(
            LanguageModel.LanguageModel,
            modelCalling(["erase", { id: "x" }])
          )
        );

        expect(approvalsAndResults(response)).toStrictEqual({
          approvals: [expect.any(String)],
          results: [],
        });
        expect(calls).toStrictEqual([]);
      })
  );

  it.effect(
    "names each tool after its action, takes and gives its JSON encoding, as a model speaks, and decodes it for the handler",
    () =>
      Effect.gen(function* () {
        const received: unknown[] = [];

        const Schedule = Action.make("schedule", {
          description: "Schedule a reminder.",
          readOnly: false,
          caller: Action.Anyone,
          input: { at: Schema.Date, note: Schema.optional(Schema.String) },
          success: Schema.BigInt,
        });

        const binding = ActionToolkit.make(
          Action.implement(Schedule, (input) =>
            Effect.sync(() => {
              received.push(input);

              return 42n;
            })
          )
        );

        expect(Object.keys(binding.toolkit.tools)).toStrictEqual(["schedule"]);

        const result = yield* Effect.gen(function* () {
          const tools = yield* binding.toolkit;

          return yield* Stream.runCollect(
            yield* tools.handle("schedule", {
              at: "2026-09-29T00:00:00.000Z",
              note: null,
            })
          );
        }).pipe(Effect.provide(binding.layer));

        expect(received).toStrictEqual([
          { at: new Date("2026-09-29T00:00:00.000Z"), note: undefined },
        ]);
        expect(result).toMatchObject([
          { result: 42n, encodedResult: "42", isFailure: false },
        ]);
        expect(JSON.stringify(result[0]?.encodedResult)).toBe('"42"');
      })
  );

  it.effect(
    "returns arguments that do not decode as a parameter failure, running neither authorize nor handler",
    () =>
      Effect.gen(function* () {
        const ran: string[] = [];

        const Echo = Action.make("echo", {
          description: "Echo a number.",
          readOnly: true,
          caller: Principal,
          input: { value: Schema.Finite },
          success: Schema.Finite,
        });

        const binding = ActionToolkit.make(
          Action.implement(
            Echo,
            ({ value }) =>
              Effect.sync(() => {
                ran.push("handler");

                return value;
              }),
            {
              authorize: () =>
                Effect.sync(() => {
                  ran.push("authorize");
                }),
            }
          )
        );

        const [returned] = yield* Effect.flatMap(binding.toolkit, (tools) =>
          Effect.flatMap(
            tools.handle("echo", { value: "one" }),
            Stream.runCollect
          )
        ).pipe(
          Effect.provideService(Principal, "alice"),
          Effect.provide(binding.layer)
        );

        expect(returned).toMatchObject({
          isFailure: true,
          failureOrigin: "parameters",
        });
        expect(
          AiError.isAiError(returned?.result) && returned.result.reason._tag
        ).toBe("ToolParameterValidationError");
        expect(ran).toStrictEqual([]);
      })
  );

  it("refuses a call without an identity, filling in one provided to layer, which a call's own wins over", async () => {
    const Who = Action.make("who", {
      description: "Current principal",
      readOnly: true,
      caller: Principal,
      success: Schema.String,
    });

    const binding = ActionToolkit.make(
      Action.implement(Who, () => Principal, { authorize: Action.allowAll })
    );

    const call = Effect.flatMap(binding.toolkit, (tools) =>
      Effect.flatMap(tools.handle("who", {}), Stream.runCollect)
    );

    const as = (principal: string) =>
      call.pipe(Effect.provideService(Principal, principal));

    const withoutIdentity = await Effect.runPromise(
      // @ts-expect-error -- The call lacks the Principal its tool requires.
      call.pipe(Effect.provide(binding.layer))
    );

    expect(withoutIdentity).toMatchObject([{ isFailure: true }]);
    expect(withoutIdentity[0]?.result).toBeInstanceOf(Action.Unauthenticated);

    const identityProvidedAtStartup = binding.layer.pipe(
      Layer.provide(Layer.succeed(Principal, "startup"))
    );

    const [own, lacking] = await Effect.runPromise(
      // @ts-expect-error -- The second call lacks the Principal its tool requires.
      Effect.all([as("caller"), call]).pipe(
        Effect.provide(identityProvidedAtStartup)
      )
    );

    expect(own).toMatchObject([{ result: "caller" }]);
    expect(lacking).toMatchObject([{ result: "startup" }]);
  });

  it.effect(
    "keeps each implementation's tools its own beside another's with tools of the same names",
    () =>
      Effect.gen(function* () {
        const Secret = Action.make("secret", {
          description: "A secret.",
          readOnly: true,
          caller: Principal,
          success: Schema.String,
        });

        const guarded = Action.implement(
          Secret,
          () => Effect.succeed("secret"),
          {
            authorize: () => Effect.fail(new Action.Forbidden()),
          }
        );

        const open = Action.implement(Secret, () => Effect.succeed("secret"), {
          authorize: Action.allowAll,
        });

        const guardedTools = ActionToolkit.make(guarded);
        const openTools = ActionToolkit.make(open);

        const secret = ({ toolkit }: typeof guardedTools) =>
          Effect.flatMap(toolkit, (handled) =>
            Effect.flatMap(handled.handle("secret", {}), Stream.runCollect)
          ).pipe(Effect.provideService(Principal, "alice"));

        for (const layers of [
          Layer.mergeAll(guardedTools.layer, openTools.layer),
          Layer.mergeAll(openTools.layer, guardedTools.layer),
        ]) {
          const [refused, answered] = yield* Effect.forEach(
            [guardedTools, openTools],
            secret
          ).pipe(Effect.provide(layers));

          expect(refused).toMatchObject([{ isFailure: true }]);
          expect(refused?.[0]?.result).toBeInstanceOf(Action.Forbidden);
          expect(answered).toMatchObject([
            { isFailure: false, result: "secret" },
          ]);
        }

        const withOnlyOtherImplementationsLayer = yield* Effect.exit(
          secret(guardedTools).pipe(Effect.provide(openTools.layer))
        );

        expect(Exit.hasDies(withOnlyOtherImplementationsLayer)).toBe(true);
      })
  );

  it.effect("merges with native tools into one toolkit a model calls", () =>
    Effect.gen(function* () {
      const Double = Action.make("double", {
        description: "Double a number.",
        readOnly: true,
        caller: Action.Anyone,
        input: { value: Schema.Finite },
        success: Schema.Finite,
      });

      const actions = ActionToolkit.make(
        Action.implement(Double, ({ value }) => Effect.succeed(value * 2))
      );

      const Now = Tool.make("now", { success: Schema.Finite });
      const native = Toolkit.make(Now);

      const model = LanguageModel.make({
        generateText: () =>
          Effect.succeed([
            {
              type: "tool-call",
              id: "1",
              name: "double",
              params: { value: 21 },
            },
            { type: "tool-call", id: "2", name: "now", params: {} },
          ] as const),
        streamText: () => Stream.empty,
      });

      const response = yield* LanguageModel.generateText({
        prompt: "go",
        toolkit: Toolkit.merge(actions.toolkit, native),
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            actions.layer,
            native.toLayer({ now: () => Effect.succeed(7) })
          )
        ),
        Effect.provideServiceEffect(LanguageModel.LanguageModel, model)
      );

      expect(response.toolResults).toMatchObject([
        { name: "double", result: 42 },
        { name: "now", result: 7 },
      ]);
    })
  );
});
