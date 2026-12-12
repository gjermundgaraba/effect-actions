import {
  Array,
  Console,
  Effect,
  Option,
  Predicate,
  Runtime,
  Schema,
  SchemaAST,
  Stream,
} from "effect";
import type { Types } from "effect";
import { CliError, Command, Flag } from "effect/cli";

import type * as Action from "../contract/Action.js";
import type { ErasedValue } from "../contract/codec.js";
import { errorSchemas } from "../contract/declared.js";
import * as Event from "../contract/Event.js";
import { assertDistinct } from "../contract/names.js";
import { ReceivedOf } from "../contract/occurrence.js";
import type { CallOptions } from "../contract/progress.js";
import { elementOf } from "../contract/stream.js";
import type { Each } from "../contract/stream.js";
import { withStderrConsole } from "../stdio/console.js";
import { inputConfig, kebab } from "./params.js";
import type { Parsed } from "./params.js";

/**
 * What a command fails with when its action fails: Effect CLI's `UserError`, typed with the
 * action's failure as its `cause` and `reason`, and whose `userMessage` is its JSON, or for a
 * failure no schema encodes, as `command` says. A type only.
 *
 * **Gotchas**
 *
 * - `Command.run` has printed it before a recovery runs, so a recovery decides what follows, such as the exit code, not the text: for text of your own, provide `CliOutput.layer(Object.assign({}, CliOutput.defaultFormatter(), { formatError }))`, or pass `renderErrors: false` to `Command.run` and print every failure, the parser's too.
 * - A run also fails with Effect CLI's own errors, such as a flag that does not parse, and only a `UserError` has a `userMessage`: match `Effect.catchTag("UserError", …)` before reading one.
 */
export class UserError<out E = unknown> extends CliError.UserError {
  declare readonly cause: E;

  /**
   * The action's failure, as Effect names an error's nested one, so the native
   * `Effect.catchReason("UserError", "UserNotFound", f)` and `catchReasons` match it by tag.
   */
  get reason(): E {
    return this.cause;
  }

  override get [Runtime.errorExitCode](): number {
    return Runtime.getErrorExitCode(this.cause);
  }
}

const ownStringProperty = (
  error: unknown,
  key: "_tag" | "message"
): string | undefined => {
  if (!Predicate.hasProperty(error, key)) {
    return undefined;
  }

  const value = error[key];

  return Predicate.isString(value) ? value : undefined;
};

const describedWithoutFields = (
  error: unknown,
  seen = new Set<unknown>()
): string => {
  const name =
    ownStringProperty(error, "_tag") ??
    (error instanceof Error ? error.name : "Error");

  const message = Predicate.isString(error)
    ? error
    : (ownStringProperty(error, "message") ?? "");

  const named = message === "" ? name : `${name}: ${message}`;

  seen.add(error);

  return Predicate.hasProperty(error, "cause") &&
    error.cause !== undefined &&
    !seen.has(error.cause)
    ? `${named}: ${describedWithoutFields(error.cause, seen)}`
    : named;
};

const userErrorOf = (errors: Action.Errors) => {
  const encode = Schema.encodeUnknownEffect(
    Schema.fromJsonString(Schema.toCodecJson(Schema.Union(errors)))
  );

  return <E>(error: E) =>
    encode(error, { onExcessProperty: "error" }).pipe(
      Effect.catch(() => encode(error)),
      Effect.orElseSucceed(() => describedWithoutFields(error)),
      Effect.flatMap((userMessage) =>
        Effect.fail(new UserError<E>({ cause: error, userMessage }))
      )
    );
};

export const failingAsDerived = (errors: Action.Errors) => {
  const failure = userErrorOf(errorSchemas(errors));

  return <A, E, R>(self: Effect.Effect<A, E, R>) =>
    Effect.catchIf(
      self,
      (error): error is Exclude<E, CliError.CliError> =>
        !CliError.isCliError(error),
      failure
    );
};

type Field<A extends Action.Any> = A["input"]["Encoded"] extends infer E
  ? true extends Types.IsUnion<E>
    ? never
    : E extends readonly unknown[]
      ? never
      : E extends object
        ? string extends keyof E
          ? never
          : Extract<keyof E, string>
        : never
  : never;

type StdinField<A extends Action.Any> = A["input"]["Encoded"] extends infer E
  ? Exclude<
      Field<A>,
      { [K in keyof E]-?: {} extends Pick<E, K> ? K : never }[keyof E]
    >
  : never;

/** How one command of `A` is named, takes its input and prints its result. */
export interface Options<A extends Action.Any> {
  /** Override the command name. The action name, in kebab case, is used by default. */
  readonly name?: string;
  /**
   * The command's help, where the CLI's command differs from the action, such as one rendering
   * a summary: `"List the open issues, one per line."`. The action's `description` is used by
   * default, and stays what HTTP, MCP and RPC describe. With `stdin`, the paragraph naming the
   * field stdin fills follows it.
   */
  readonly description?: string;
  /**
   * Human output: the decoded success to text for a person, or of an action answering a stream
   * each element to its line. Adds a `--json` flag to the command that selects JSON instead.
   */
  render?(this: void, output: Each<A["success"]>): string;
  /**
   * Input fields taken as positional arguments instead of flags, in this order: `["id"]` takes
   * `get-note 7` for `--id 7`. An optional field is an optional argument, and an array field
   * takes every argument left, one element each.
   *
   * **Gotchas**
   *
   * - A field listed here has no flag: `--<field>` is `Unrecognized flag`, so pass its value as an argument.
   */
  readonly positional?: ReadonlyArray<Field<A>>;
  /**
   * A short name per input field's flag, such as `{ limit: "n" }` for `-n 5` beside
   * `--limit 5`, given as `Param.withAlias` takes it.
   */
  readonly aliases?: { readonly [K in Field<A>]?: string };
  /**
   * A required field read from stdin instead of a flag, such as a secret, which a flag would
   * leave in the process list and the shell's history, or a document. The value is all of
   * stdin until it closes, without the line endings that end it.
   *
   * **Gotchas**
   *
   * - A terminal is never read: run interactively, the command fails with `InvalidInput`.
   * - The command waits without output until stdin closes: a parent process holding the pipe, or `ssh` without `-n`, keeps it open, so redirect stdin from a file or `/dev/null`.
   */
  readonly stdin?: StdinField<A>;
}

type Render = Options<Action.Any>["render"];

const renderedCommandJsonFlag = Flag.Boolean("json").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Print machine-readable JSON")
);

const aliasFlag = (alias: string) =>
  alias.length === 1 ? `-${alias}` : `--${alias}`;

const progressLinesOf = (
  progress: Action.Any["progress"]
): CallOptions<unknown>["onProgress"] => {
  if (progress === undefined) {
    return undefined;
  }

  const encode = Schema.encodeUnknownEffect(
    Schema.fromJsonString(Schema.toCodecJson(progress))
  );

  return (value) =>
    encode(value).pipe(Effect.orDie, Effect.flatMap(Console.log));
};

const printedOf = (action: Action.Any) => {
  const element = elementOf(action.success);

  if (element === undefined) {
    const encode = Schema.encodeEffect(Schema.toCodecJson(action.success));
    const silent = SchemaAST.isVoid(action.success.ast);

    return (
      value: ErasedValue,
      render: Render,
      print: (line: string) => void
    ) =>
      encode(value).pipe(
        Effect.orDie,
        Effect.flatMap((encoded) =>
          render === undefined && silent
            ? Effect.void
            : Effect.sync(() => {
                print(
                  render === undefined
                    ? JSON.stringify(encoded, null, 2)
                    : render(value)
                );
              })
        )
      );
  }

  const encode = Schema.encodeUnknownEffect(
    Schema.fromJsonString(Schema.toCodecJson(element))
  );

  return (each: ErasedValue, render: Render, print: (line: string) => void) =>
    encode(each).pipe(
      Effect.orDie,
      Effect.map((json) => (render === undefined ? json : render(each))),
      Effect.map(print)
    );
};

export const command = <A extends Action.Any, E, R>(
  action: A,
  execute: (
    input: A["input"]["Type"],
    onProgress: CallOptions<unknown>["onProgress"]
  ) => Stream.Stream<ErasedValue, E, R>,
  options: Options<A> | undefined,
  errors: Action.Errors
) => {
  const name = options?.name ?? kebab(action.name);
  const description = options?.description ?? action.description;
  const render = options?.render;

  const { flags, positional, decode, stdinHelp } = inputConfig(
    action,
    options?.positional ?? [],
    options?.aliases ?? {},
    options?.stdin
  );

  const failing = failingAsDerived(errors);

  assertDistinct(
    "flag",
    [
      ...Array.map(
        Object.keys(flags),
        (field) =>
          [kebab(field), `--${kebab(field)}`, `field ${field}`] as const
      ),
      ...(render === undefined
        ? []
        : [["json", "--json", "render's --json"] as const]),
      ...Array.flatMap(
        Object.entries(options?.aliases ?? {}),
        ([field, alias]) => {
          const bare = Predicate.isString(alias)
            ? alias.replace(/^-+/u, "")
            : undefined;

          return bare === undefined
            ? []
            : [[bare, aliasFlag(bare), `alias of field ${field}`] as const];
        }
      ),
    ],
    ([key]) => key,
    {
      labelOf: ([, label]) => label,
      claimantOf: (claim) => claim[2],
      fix:
        render === undefined
          ? "rename the field or the alias"
          : "rename the field or the alias, or drop `render`",
    }
  );

  const args = Array.map(positional, ({ param }) => param);

  const parsedFields = (
    input: Parsed,
    values: ReadonlyArray<Option.Option<unknown>>
  ) => ({
    ...input,
    ...Object.fromEntries(
      Array.map(
        positional,
        ({ field }, index) => [field, values[index] ?? Option.none()] as const
      )
    ),
  });

  const progressLines = progressLinesOf(action.progress);
  const printed = printedOf(action);

  const run = (parsed: Parsed, rendered: Render) =>
    Console.consoleWith((stdout) =>
      decode(parsed).pipe(
        Effect.flatMap((input) =>
          Stream.runForEach(execute(input, progressLines), (each) =>
            printed(each, rendered, (line) => {
              stdout.log(line);
            })
          )
        ),
        failing,
        withStderrConsole
      )
    );

  const projected =
    render === undefined
      ? Command.make(name, { input: flags, args }, ({ input, args: values }) =>
          run(parsedFields(input, values), undefined)
        )
      : Command.make(
          name,
          { input: flags, args, json: renderedCommandJsonFlag },
          ({ input, args: values, json }) =>
            run(parsedFields(input, values), json ? undefined : render)
        );

  return stdinHelp === undefined
    ? Command.withDescription(projected, description)
    : projected.pipe(
        Command.withDescription(`${description}\n\n${stdinHelp}`),
        Command.withShortDescription(description)
      );
};

export const watchCommand = <E, R>(
  event: Event.Any,
  watch: (
    input: ErasedValue,
    cursor: string | undefined
  ) => Stream.Stream<Event.Received<Event.Any>, E, R>,
  errors: Action.Errors
) => {
  const { flags, decode } = inputConfig(event, [], {}, undefined);

  const encode = Schema.encodeEffect(
    Schema.fromJsonString(Schema.toCodecJson(ReceivedOf(event)))
  );

  const failing = failingAsDerived([...errors, Event.SubscriptionError]);

  assertDistinct(
    "flag",
    [
      ...Array.map(
        Object.keys(flags),
        (field) => [kebab(field), `field ${field}`] as const
      ),
      ["cursor", "--cursor"] as const,
    ],
    ([key]) => key,
    {
      labelOf: ([key]) => `--${key}`,
      claimantOf: ([, claimant]) => claimant,
      fix: "rename the field",
    }
  );

  const cursor = Flag.String("cursor").pipe(
    Flag.withDescription(
      "Where to resume: a cursor an earlier line carried; omitted, from now"
    ),
    Flag.optional
  );

  return Command.make(
    event.name,
    { input: flags, cursor },
    ({ input, cursor: maybeCursor }) =>
      Console.consoleWith((stdout) =>
        decode(input).pipe(
          Effect.flatMap((value) =>
            Stream.runForEach(
              watch(value, Option.getOrUndefined(maybeCursor)),
              (received) =>
                encode(received).pipe(
                  Effect.orDie,
                  Effect.flatMap((line) =>
                    Effect.sync(() => {
                      stdout.log(line);
                    })
                  )
                )
            )
          ),
          failing,
          withStderrConsole
        )
      )
  ).pipe(Command.withDescription(event.description));
};
