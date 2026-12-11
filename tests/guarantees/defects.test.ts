import { expect, it } from "@effect/vitest";
import {
  Cause,
  Effect,
  ErrorReporter,
  Exit,
  Layer,
  Logger,
  Option,
  Predicate,
  Schema,
  SchemaGetter,
  Stream,
} from "effect";
import { AiError } from "effect/ai";
import { CliError } from "effect/cli";
import { RpcSerialization, RpcServer } from "effect/rpc";

import * as ActionCli from "../../src/cli/ActionCli.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as ActionRpc from "../../src/rpc/ActionRpc.js";
import * as Testing from "../../src/testing/Testing.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import { exec } from "../support/cli-services.js";
import { recorder } from "../support/reporter.js";
import {
  post,
  rawToolCall,
  send,
  sendRawNdjson,
  toolReplyOf,
  valueOrSquashedCause,
} from "../support/requests.js";

const anyone = {
  readOnly: true,
  caller: Action.Anyone,
  input: { value: Schema.String },
} as const;

const payload = { value: "x" };

class Leaked extends Schema.TaggedError<
  Leaked,
  { readonly brand: unique symbol }
>()("Leaked", {
  id: Schema.String,
}) {}

class Fragile extends Schema.TaggedError<
  Fragile,
  { readonly brand: unique symbol }
>()("Fragile", {
  value: Schema.Finite,
}) {}

const Crash = Action.make("crash", { ...anyone, description: "Dies." });

const Leak = Action.make("leak", {
  ...anyone,
  description: "Fails undeclared.",
});

const Count = Action.make("count", {
  ...anyone,
  description: "Answers a number its success does not encode.",
  success: Schema.Finite,
});

const Brittle = Action.make("brittle", {
  ...anyone,
  description: "Fails with a declared error that does not encode.",
  error: Fragile,
});

const Domain = Schema.TaggedStruct("Domain", { value: Schema.Finite });

const Strict = Action.make("strict", {
  ...anyone,
  description:
    "Fails with a struct error breaking its check, which validation reruns for a struct.",
  error: Domain,
});

const decoderDefect = new Error("decoder hunter2");

const Garbled = Action.make("garbled", {
  ...anyone,
  description: "Takes input whose decoder throws.",
  input: {
    value: Schema.String.pipe(
      Schema.decode({
        decode: SchemaGetter.transform((): string => {
          throw decoderDefect;
        }),
        encode: SchemaGetter.passthrough(),
      })
    ),
  },
});

const Status = Action.make("status", {
  ...anyone,
  description: "Answers.",
  success: Schema.String,
});

const defect = new Error("db password hunter2");

const failing = [Crash, Leak, Count, Brittle, Strict, Garbled] as const;

const served = [...failing, Status] as const;

const app = Action.implement(served, {
  crash: () => Effect.die(defect),
  // @ts-expect-error -- The failure under test: an error the action does not declare.
  leak: () => Effect.fail(new Leaked({ id: "secret-id" })),
  count: () => Effect.succeed(Infinity),
  brittle: () =>
    Effect.fail(new Fragile({ value: Infinity }, { disableChecks: true })),
  strict: () =>
    Effect.fail(Domain.make({ value: Infinity }, { disableChecks: true })),
  garbled: () => Effect.void,
  status: () => Effect.succeed("up"),
});

const routes = Layer.mergeAll(
  ActionHttp.layer(ActionHttp.make(served), app),
  ActionMcp.layerHttp(app, { name: "defects", version: "0" }),
  ActionRpc.layer(ActionRpc.make(served), app).pipe(
    Layer.provide(RpcServer.layerProtocolHttp({ path: "/rpc" })),
    Layer.provide(RpcSerialization.layerNdjson)
  )
);

const tools = ActionToolkit.make(app);

type Failing = (typeof failing)[number];

const defectNames = new Map<unknown, string>([
  [defect, "the handler's defect"],
  [decoderDefect, "the decoder's defect"],
]);

const died = (cause: Cause.Cause<unknown>) => ({
  died: cause.reasons
    .filter(Cause.isDieReason)
    .map(
      ({ defect: thrown }) =>
        defectNames.get(thrown) ??
        (Predicate.hasProperty(thrown, "_tag") ? thrown._tag : "another defect")
    ),
});

const toolkitCall = ({ name }: Failing) =>
  Effect.gen(function* () {
    const toolkit = yield* tools.toolkit;

    return yield* Stream.runCollect(yield* toolkit.handle(name, payload));
  }).pipe(
    Effect.provide(tools.layer),
    Effect.exit,
    Effect.map((exit) => {
      if (Exit.isSuccess(exit)) {
        return { answered: "a result", sent: "" };
      }

      if (Cause.hasDies(exit.cause)) {
        return { answered: died(exit.cause), sent: "" };
      }

      return Cause.findErrorOption(exit.cause).pipe(
        Option.filter(AiError.isAiError),
        Option.match({
          onNone: () => ({ answered: "another failure", sent: "" }),
          onSome: ({ reason }) => ({
            answered: reason.message.startsWith(
              `Failed to encode result for tool '${name}'`
            )
              ? "an AiError naming the tool"
              : reason.message,
            sent: reason.message,
          }),
        })
      );
    })
  );

const command = (action: Failing) =>
  exec(ActionCli.command(app, action), ["--value", payload.value]).pipe(
    Effect.exit,
    Effect.map((exit) => {
      if (Exit.isSuccess(exit)) {
        return { answered: "a success", sent: "" };
      }

      if (Cause.hasDies(exit.cause)) {
        return { answered: died(exit.cause), sent: "" };
      }

      const error = Cause.squash(exit.cause);

      return error instanceof CliError.UserError
        ? {
            answered: { printed: error.userMessage },
            sent: error.userMessage ?? "",
          }
        : { answered: String(error), sent: String(error) };
    })
  );

const internalToolError =
  "Tool execution failed due to an internal server error.";

const defectMessages = [
  defect.message,
  decoderDefect.message,
  "Leaked",
  "Domain",
];

type Reporting = Layer.Layer<never>;

const overRoutes = (reporting: Reporting) =>
  Testing.layer(routes.pipe(Layer.provide(reporting)));

const surfaces = [
  {
    surface: "HTTP",
    reporting: "each once",
    reports: failing.length,
    logs: failing.length,
    logsNaming: defectMessages,
    reportsNaming: defectMessages,
    answers: (reporting: Reporting) =>
      Effect.forEach(failing, ({ name }) =>
        Effect.flatMap(send(post(`/api/${name}`, payload)), (response) =>
          Effect.map(response.text, (body) => ({
            answered: { status: response.status, body },
            sent: body,
          }))
        )
      ).pipe(Effect.provide(overRoutes(reporting))),
    guaranteed: failing.map(() => ({ status: 500, body: "" })),
  },
  {
    surface: "MCP",
    reporting: "each once",
    reports: failing.length,
    logs: failing.length,
    logsNaming: defectMessages,
    reportsNaming: defectMessages,
    answers: (reporting: Reporting) =>
      Effect.forEach(failing, ({ name }) =>
        Effect.flatMap(send(rawToolCall(name, payload)), (response) =>
          Effect.flatMap(response.text, (text) =>
            Effect.map(toolReplyOf(text), (answered) => ({
              answered,
              sent: text,
            }))
          )
        )
      ).pipe(Effect.provide(overRoutes(reporting))),
    guaranteed: failing.map(() => ({ isError: true, text: internalToolError })),
  },
  {
    surface: "RPC",
    reporting: "each once, answering the connection's other call",
    reports: failing.length,
    logs: failing.length,
    logsNaming: defectMessages,
    reportsNaming: defectMessages,
    answers: (reporting: Reporting) =>
      Effect.map(
        sendRawNdjson(served.map(({ name }) => ({ tag: name, payload }))),
        ({ text, exits }) =>
          exits.map((exit) => ({
            answered: valueOrSquashedCause(exit),
            sent: text,
          }))
      ).pipe(Effect.provide(overRoutes(reporting))),
    guaranteed: [
      ...failing.map(() => new Error("Internal server error")),
      "up",
    ],
  },
  {
    surface: "Toolkit",
    reporting: "nothing",
    reports: 0,
    logs: 0,
    logsNaming: [],
    reportsNaming: [],
    answers: (reporting: Reporting) =>
      Effect.forEach(failing, toolkitCall).pipe(Effect.provide(reporting)),
    guaranteed: failing.map(
      ({ name }) =>
        ({
          crash: { died: ["the handler's defect"] },
          leak: { died: ["Leaked", "SchemaError"] },
          count: "an AiError naming the tool",
          brittle: "an AiError naming the tool",
          strict: { died: ["Domain", "SchemaError"] },
          garbled: { died: ["the decoder's defect"] },
        })[name]
    ),
  },
  {
    surface: "CLI",
    reporting: "nothing",
    reports: 0,
    logs: 0,
    logsNaming: [],
    reportsNaming: [],
    answers: (reporting: Reporting) =>
      Effect.forEach(failing, command).pipe(Effect.provide(reporting)),
    guaranteed: failing.map(
      ({ name }) =>
        ({
          crash: { died: ["the handler's defect"] },
          leak: { died: ["Leaked", "SchemaError"] },
          count: { died: ["SchemaError"] },
          brittle: { died: ["Fragile", "SchemaError"] },
          strict: { died: ["Domain", "SchemaError"] },
          garbled: { died: ["the decoder's defect"] },
        })[name]
    ),
  },
] as const;

it.effect.each(surfaces)(
  "answers a defect, an undeclared failure, and a success or an error that does not encode as its surface's declaration states, sending no cause, over $surface, logging and reporting $reporting",
  ({ answers, guaranteed, reports, logs, logsNaming, reportsNaming }) =>
    Effect.gen(function* () {
      const reported: string[] = [];
      const logged: string[] = [];

      const calls = yield* answers(
        ErrorReporter.layer([recorder(reported)])
      ).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make(({ cause }) => {
              if (cause.reasons.length > 0) {
                logged.push(Cause.pretty(cause));
              }
            }),
          ])
        )
      );

      expect(calls.map(({ answered }) => answered)).toStrictEqual(guaranteed);

      for (const { sent } of calls) {
        expect(sent).not.toMatch(/hunter2|secret-id/u);
      }

      expect(reported).toHaveLength(reports);
      expect(logged).toHaveLength(logs);

      for (const fragment of reportsNaming) {
        expect(
          reported.some((report) => report.includes(fragment)),
          fragment
        ).toBe(true);
      }

      for (const fragment of logsNaming) {
        expect(
          logged.some((log) => log.includes(fragment)),
          fragment
        ).toBe(true);
      }
    })
);
