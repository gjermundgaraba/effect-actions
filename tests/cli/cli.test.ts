import { spawnSync } from "node:child_process";

import { assert, describe, expect, it, vi } from "@effect/vitest";
import {
  Cause,
  Console,
  Context,
  Data,
  Effect,
  Exit,
  flow,
  Layer,
  Logger,
  Match,
  Option,
  Runtime,
  Schema,
  SchemaTransformation,
} from "effect";
import { CliError, Command, Flag, GlobalFlag } from "effect/cli";
import { HttpClient } from "effect/http";

import * as ActionCli from "../../src/cli/ActionCli.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as Testing from "../../src/testing/Testing.js";
import { authenticate } from "../support/app/authentication.js";
import {
  actors,
  authorize,
  CurrentActor,
} from "../support/app/authorization.js";
import { Login } from "../support/app/binding.js";
import { causeOf, exec, logged, printed } from "../support/cli-services.js";
import { post, send, withBearer } from "../support/requests.js";

const lines = flow(
  exec,
  logged,
  Effect.map(([, logs]) => logs)
);

const failure = <A, E>(exit: Exit.Exit<A, E>): E | undefined =>
  Option.getOrUndefined(Exit.findErrorOption(exit));

class Caller extends Context.Service<Caller, string>()("cli-test/Caller") {}

it.effect("derives each field's flag from its encoded JSON value", () =>
  Effect.gen(function* () {
    const inputs: unknown[] = [];

    const Flags = Action.make("flags", {
      description: "One field of every kind",
      readOnly: false,
      caller: Action.Anyone,
      input: {
        tenantId: Schema.String,
        count: Schema.Finite,
        dryRun: Schema.Boolean,
        verbose: Schema.optionalKey(Schema.Boolean),
        mode: Schema.Literals(["fast", "safe"]),
        tags: Schema.Array(Schema.String),
        owner: Schema.Struct({ id: Schema.String }),
        note: Schema.optionalKey(Schema.String),
        at: Schema.optionalKey(Schema.Date),
      },
      success: Schema.String,
    });

    const app = Action.implement(Flags, (input) =>
      Effect.andThen(
        Effect.sync(() => inputs.push(input)),
        () => Effect.succeed("ok")
      )
    );

    const command = ActionCli.command(app, Flags);

    yield* exec(command, [
      "--tenant-id",
      "acme",
      "--count",
      "2.5",
      "--dry-run",
      "--verbose",
      "--mode",
      "fast",
      "--tags",
      "a",
      "--tags",
      "b",
      "--owner",
      '{"id":"alice"}',
      "--note",
      "hi",
      "--at",
      "2026-01-02T03:04:05.000Z",
    ]);

    yield* exec(command, [
      "--tenant-id",
      "acme",
      "--count",
      "1",
      "--mode",
      "safe",
      "--owner",
      '{"id":"bob"}',
    ]);

    expect(inputs).toStrictEqual([
      {
        tenantId: "acme",
        count: 2.5,
        dryRun: true,
        verbose: true,
        mode: "fast",
        tags: ["a", "b"],
        owner: { id: "alice" },
        note: "hi",
        at: new Date("2026-01-02T03:04:05.000Z"),
      },
      {
        tenantId: "acme",
        count: 1,
        dryRun: false,
        mode: "safe",
        tags: [],
        owner: { id: "bob" },
      },
    ]);

    const required = [
      "--count",
      "1",
      "--mode",
      "fast",
      "--owner",
      '{"id":"a"}',
    ];

    const slow = failure(
      yield* Effect.exit(
        exec(command, [
          "--tenant-id",
          "acme",
          "--count",
          "1",
          "--mode",
          "slow",
          "--owner",
          "{}",
        ])
      )
    );

    expect(slow).toBeInstanceOf(CliError.ShowHelp);

    if (slow instanceof CliError.ShowHelp) {
      expect(slow.errors[0]).toBeInstanceOf(CliError.InvalidValue);
    }

    for (const [field, args] of [
      ["count", ["--tenant-id", "acme", ...required.with(1, "many")]],
      ["owner", ["--tenant-id", "acme", ...required.with(5, "[")]],
    ] as const) {
      const refused = causeOf(yield* Effect.exit(exec(command, args)));

      expect(refused).toBeInstanceOf(Action.InvalidInput);

      if (refused instanceof Action.InvalidInput) {
        expect(refused.message).toContain(`at ["${field}"]`);
      }
    }

    const missing = failure(yield* Effect.exit(exec(command, required)));

    expect(missing).toBeInstanceOf(CliError.ShowHelp);

    if (missing instanceof CliError.ShowHelp) {
      expect(missing.errors).toStrictEqual([
        new CliError.MissingOption({ option: "tenant-id" }),
      ]);
    }

    expect(
      causeOf(
        yield* Effect.exit(
          exec(command, ["--tenant-id", "acme", ...required.with(5, "[1]")])
        )
      )
    ).toBeInstanceOf(Action.InvalidInput);

    expect(
      causeOf(
        yield* Effect.exit(
          exec(command, [
            "--tenant-id",
            "acme",
            "--count",
            "1",
            "--mode",
            "fast",
            "--owner",
            '{"id":"a","nmae":"Ada"}',
          ])
        )
      )
    ).toBeInstanceOf(Action.InvalidInput);

    expect(inputs).toHaveLength(2);
  })
);

it.effect(
  "repeats the flag of an array of strings or numbers, one element per occurrence but `[]`",
  () =>
    Effect.gen(function* () {
      const inputs: unknown[] = [];

      const Search = Action.make("search", {
        description: "Search with some providers",
        readOnly: true,
        caller: Action.Anyone,
        input: {
          query: Schema.String,
          provider: Schema.NonEmptyArray(Schema.Literals(["exa", "hn"])),
          site: Schema.optionalKey(Schema.Array(Schema.String)),
          limit: Schema.Array(Schema.Finite),
          filters: Schema.Array(Schema.Struct({ key: Schema.String })),
        },
        success: Schema.String,
      });

      const app = Action.implement(Search, (input) =>
        Effect.andThen(
          Effect.sync(() => inputs.push(input)),
          () => Effect.succeed("ok")
        )
      );

      const command = ActionCli.command(app, Search, { positional: ["query"] });

      yield* exec(command, [
        "golang",
        "--provider",
        "exa",
        "--provider",
        "hn",
        "--site",
        "go.dev",
        "--limit",
        "3",
        "--limit",
        "5",
        "--filters",
        '[{"key":"lang"}]',
      ]);
      yield* exec(command, ["golang", "--provider", "hn", "--filters", "[]"]);
      yield* exec(command, [
        "golang",
        "--provider",
        "hn",
        "--provider",
        "[]",
        "--site",
        "[]",
        "--limit",
        "[]",
        "--filters",
        "[]",
      ]);

      expect(inputs).toStrictEqual([
        {
          query: "golang",
          provider: ["exa", "hn"],
          site: ["go.dev"],
          limit: [3, 5],
          filters: [{ key: "lang" }],
        },
        { query: "golang", provider: ["hn"], limit: [], filters: [] },
        { query: "golang", provider: ["hn"], site: [], limit: [], filters: [] },
      ]);

      const missing = failure(
        yield* Effect.exit(exec(command, ["golang", "--filters", "[]"]))
      );

      expect(missing).toBeInstanceOf(CliError.ShowHelp);

      if (missing instanceof CliError.ShowHelp) {
        expect(missing.errors).toStrictEqual([
          new CliError.MissingOption({ option: "provider" }),
        ]);
      }

      const other = ["golang", "--provider", "bing", "--filters", "[]"];

      expect(failure(yield* Effect.exit(exec(command, other)))).toBeInstanceOf(
        CliError.ShowHelp
      );

      const many = [
        "golang",
        "--provider",
        "hn",
        "--limit",
        "many",
        "--filters",
        "[]",
      ];

      const refused = causeOf(yield* Effect.exit(exec(command, many)));

      expect(refused).toBeInstanceOf(Action.InvalidInput);

      if (refused instanceof Action.InvalidInput) {
        expect(refused.message).toContain('["limit"][0]');
      }

      expect(inputs).toHaveLength(3);
    })
);

it.effect(
  "takes an enum's value and a template literal's text as they are, not as JSON",
  () =>
    Effect.gen(function* () {
      const inputs: unknown[] = [];

      const Enums = Action.make("enums", {
        description: "Enum and template-literal fields",
        readOnly: false,
        caller: Action.Anyone,
        input: {
          color: Schema.Enum({ Red: "red", Blue: "blue" }),
          level: Schema.Enum({ Low: 1, High: 2 }),
          id: Schema.TemplateLiteral(["id-", Schema.Finite]),
        },
      });

      const command = ActionCli.command(
        Action.implement(Enums, (input) =>
          Effect.sync(() => {
            inputs.push(input);
          })
        ),
        Enums
      );

      yield* exec(command, ["--color", "red", "--level", "2", "--id", "id-7"]);

      expect(inputs).toStrictEqual([{ color: "red", level: 2, id: "id-7" }]);

      const error = failure(
        yield* Effect.exit(
          exec(command, ["--color", "green", "--level", "2", "--id", "id-7"])
        )
      );

      expect(error).toBeInstanceOf(CliError.ShowHelp);

      expect(
        causeOf(
          yield* Effect.exit(
            exec(command, ["--color", "red", "--level", "2", "--id", "seven"])
          )
        )
      ).toBeInstanceOf(Action.InvalidInput);
    })
);

it.effect(
  "takes an input that is not a struct of fields as one --input JSON flag",
  () =>
    Effect.gen(function* () {
      const values: unknown[] = [];

      const Scalar = Action.make("scalar", {
        description: "Scalar input",
        readOnly: false,
        caller: Action.Anyone,
        input: Schema.String,
        success: Schema.String,
      });

      const Shape = Action.make("shape", {
        description: "A union root",
        readOnly: false,
        caller: Action.Anyone,
        input: Schema.Union([
          Schema.Struct({
            kind: Schema.Literal("circle"),
            radius: Schema.Finite,
          }),
          Schema.Struct({
            kind: Schema.Literal("square"),
            side: Schema.Finite,
          }),
        ]),
        success: Schema.String,
      });

      const Scores = Action.make("scores", {
        description: "A record's keys are not known in advance",
        readOnly: false,
        caller: Action.Anyone,
        input: Schema.Record(Schema.String, Schema.Finite),
        success: Schema.String,
      });

      const record = (input: Schema.Json) =>
        Effect.andThen(
          Effect.sync(() => values.push(input)),
          () => Effect.succeed("ok")
        );

      const app = Action.implement([Scalar, Shape, Scores], {
        scalar: record,
        shape: record,
        scores: record,
      });

      yield* exec(ActionCli.command(app, Scalar), ["--input", '"text"']);
      yield* exec(ActionCli.command(app, Shape), [
        "--input",
        '{"kind":"square","side":2}',
      ]);
      yield* exec(ActionCli.command(app, Scores), ["--input", '{"a":1,"b":2}']);

      yield* exec(ActionCli.command(app, Scalar), ["--input", "plain"]);

      expect(
        causeOf(
          yield* Effect.exit(
            exec(ActionCli.command(app, Shape), ["--input", "{"])
          )
        )
      ).toBeInstanceOf(Action.InvalidInput);

      expect(
        failure(
          yield* Effect.exit(
            exec(ActionCli.command(app, Shape), [
              "--kind",
              "square",
              "--side",
              "2",
            ])
          )
        )
      ).toBeInstanceOf(CliError.ShowHelp);
      expect(
        causeOf(
          yield* Effect.exit(
            exec(ActionCli.command(app, Shape), [
              "--input",
              '{"kind":"square","side":2,"sied":3}',
            ])
          )
        )
      ).toBeInstanceOf(Action.InvalidInput);

      expect(
        causeOf(yield* Effect.exit(exec(ActionCli.command(app, Shape), [])))
      ).toBeInstanceOf(Action.InvalidInput);

      yield* exec(ActionCli.command(app, Scores), []);

      expect(values).toStrictEqual([
        "text",
        { kind: "square", side: 2 },
        { a: 1, b: 2 },
        "plain",
        {},
      ]);
    })
);

it.effect(
  "prints nothing for an action that returns nothing, but prints a declared null",
  () =>
    Effect.gen(function* () {
      const Reset = Action.make("reset", {
        description: "Reset",
        readOnly: false,
        caller: Action.Anyone,
      });

      const Clear = Action.make("clear", {
        description: "Clear",
        readOnly: false,
        caller: Action.Anyone,
        success: Schema.Null,
      });

      const app = Action.implement([Reset, Clear], {
        reset: () => Effect.void,
        clear: () => Effect.succeed(null),
      });

      expect(yield* lines(ActionCli.command(app, Reset), [])).toStrictEqual([]);
      expect(yield* lines(ActionCli.command(app, Clear), [])).toStrictEqual([
        "null",
      ]);
    })
);

it.effect(
  "takes flags from a class input's fields, described by their schemas",
  () =>
    Effect.gen(function* () {
      class Lookup extends Schema.Class<
        Lookup,
        { readonly brand: unique symbol }
      >("Lookup")({
        userId: Schema.String.annotate({ description: "Whose record to read" }),
        attempts: Schema.Finite.annotate({
          description: "How many times to try",
        }),
      }) {}

      const Read = Action.make("readUser", {
        description: "Read a user",
        readOnly: true,
        caller: Action.Anyone,
        input: Lookup,
        success: Schema.String,
      });

      const app = Action.implement(Read, (lookup) =>
        Effect.succeed(
          `${lookup.userId} ${lookup.attempts} ${lookup instanceof Lookup}`
        )
      );

      const command = ActionCli.command(app, Read);

      expect(
        yield* lines(command, ["--user-id", "u1", "--attempts", "2"])
      ).toStrictEqual(['"u1 2 true"']);

      const help = (yield* lines(command, ["--help"])).join("\n");

      expect(help).toMatch(/--user-id string\s+Whose record to read/u);
      expect(help).toMatch(/--attempts value\s+How many times to try/u);
    })
);

it.effect(
  "takes an optional field's plain value, and leaves it out when its flag is omitted",
  () =>
    Effect.gen(function* () {
      const Search = Action.make("search", {
        description: "Searches",
        readOnly: true,
        caller: Action.Anyone,
        input: {
          query: Schema.optional(Schema.String),
          limit: Schema.optional(
            Schema.Finite.annotate({ description: "How many to return" })
          ),
          exact: Schema.optional(Schema.Boolean).annotate({
            description: "Match whole words",
          }),
        },
        success: Schema.String,
      });

      const command = ActionCli.command(
        Action.implement(Search, (input) =>
          Effect.succeed(JSON.stringify(input))
        ),
        Search
      );

      expect(
        yield* lines(command, ["--query", "x", "--limit", "3", "--exact"])
      ).toStrictEqual([
        JSON.stringify(JSON.stringify({ query: "x", limit: 3, exact: true })),
      ]);
      expect(yield* lines(command, [])).toStrictEqual([JSON.stringify("{}")]);

      const help = (yield* lines(command, ["--help"])).join("\n");

      expect(help).toMatch(/--query string/u);
      expect(help).toMatch(/--limit value\s+How many to return/u);
      expect(help).toMatch(/--exact\s+Match whole words/u);
    })
);

it.effect(
  "keeps the null an optional field declares itself, so the flag can send it",
  () =>
    Effect.gen(function* () {
      const Note = Action.make("note", {
        description: "Sets or clears a note",
        readOnly: false,
        caller: Action.Anyone,
        input: { note: Schema.optionalKey(Schema.NullOr(Schema.String)) },
        success: Schema.String,
      });

      const command = ActionCli.command(
        Action.implement(Note, (input) =>
          Effect.succeed(JSON.stringify(input))
        ),
        Note
      );

      expect(yield* lines(command, ["--note", "null"])).toStrictEqual([
        JSON.stringify(JSON.stringify({ note: null })),
      ]);
      expect(yield* lines(command, ["--note", '"x"'])).toStrictEqual([
        JSON.stringify(JSON.stringify({ note: "x" })),
      ]);
      expect(yield* lines(command, [])).toStrictEqual([JSON.stringify("{}")]);
    })
);

it.effect(
  "takes a number, a non-finite number or a string beside it as JSON or plain text",
  () =>
    Effect.gen(function* () {
      const Page = Action.make("page", {
        description: "Reads a page",
        readOnly: true,
        caller: Action.Anyone,
        input: {
          limit: Schema.Union([Schema.Finite, Schema.Literal("auto")]),
          scale: Schema.optionalKey(Schema.Number),
        },
        success: Schema.String,
      });

      const command = ActionCli.command(
        Action.implement(Page, ({ limit, scale }) =>
          Effect.succeed([limit, scale].map(String).join(" "))
        ),
        Page
      );

      expect(yield* lines(command, ["--limit", "3"])).toStrictEqual([
        '"3 undefined"',
      ]);
      expect(yield* lines(command, ["--limit", "auto"])).toStrictEqual([
        '"auto undefined"',
      ]);
      expect(yield* lines(command, ["--limit", '"auto"'])).toStrictEqual([
        '"auto undefined"',
      ]);
      expect(
        yield* lines(command, ["--limit", "1", "--scale", "Infinity"])
      ).toStrictEqual(['"1 Infinity"']);
      expect((yield* lines(command, ["--help"])).join("\n")).toMatch(
        /--limit value/u
      );
    })
);

it.effect(
  "builds a local command's implementation per invocation and releases it after the call",
  () =>
    Effect.gen(function* () {
      let acquired = 0;
      let released = 0;

      const Counted = Action.make("counted", {
        description: "Counts builds",
        readOnly: false,
        caller: Action.Anyone,
        success: Schema.String,
      });

      const app = Action.implement(
        Counted,
        Effect.acquireRelease(
          Effect.sync(() => {
            acquired += 1;

            return () => Effect.succeed("done");
          }),
          () =>
            Effect.sync(() => {
              released += 1;
            })
        )
      );

      const counted = ActionCli.command(app, Counted);

      yield* exec(counted, []);
      yield* exec(counted, []);

      expect({ acquired, released }).toStrictEqual({
        acquired: 2,
        released: 2,
      });
    })
);

it.effect(
  "adds --json only to a command with a renderer, without contesting a host's own --json",
  () =>
    Effect.gen(function* () {
      const Plain = Action.make("plain", {
        description: "No renderer",
        readOnly: true,
        caller: Action.Anyone,
        success: Schema.String,
      });

      const Pretty = Action.make("pretty", {
        description: "Rendered",
        readOnly: true,
        caller: Action.Anyone,
        success: Schema.String,
      });

      const app = Action.implement([Plain, Pretty], {
        plain: () => Effect.succeed("plain"),
        pretty: () => Effect.succeed("pretty"),
      });

      const render = vi.fn<(value: string) => string>(
        (value) => `rendered ${value}`
      );

      const pretty = ActionCli.command(app, Pretty, { render });

      expect(yield* lines(pretty, [])).toStrictEqual(["rendered pretty"]);
      expect(yield* lines(pretty, ["--json"])).toStrictEqual(['"pretty"']);
      expect(render).toHaveBeenCalledOnce();
      expect(yield* lines(ActionCli.command(app, Plain), [])).toStrictEqual([
        '"plain"',
      ]);
      expect(
        failure(
          yield* Effect.exit(exec(ActionCli.command(app, Plain), ["--json"]))
        )
      ).toBeInstanceOf(CliError.ShowHelp);

      const HostJson = GlobalFlag.Setting("host-json")({
        flag: Flag.Boolean("json").pipe(Flag.withDefault(false)),
      });

      const hosted = Command.make("host", { json: Flag.Boolean("json") }).pipe(
        Command.withSubcommands([
          pretty,
          ActionCli.make(app, { name: "output" }),
        ]),
        Command.withGlobalFlags([HostJson])
      );

      expect(yield* lines(hosted, ["pretty", "--json"])).toStrictEqual([
        '"pretty"',
      ]);
      expect(yield* lines(hosted, ["output", "plain"])).toStrictEqual([
        '"plain"',
      ]);
    })
);

it.effect(
  "shows a field's description in help wherever it is annotated: before a check, after one, with none, or on either side of a transformation",
  () =>
    Effect.gen(function* () {
      const even = Schema.makeFilter((value: number) => value % 2 === 0);

      const Save = Action.make("save", {
        description: "Saves a link",
        readOnly: false,
        caller: Action.Anyone,
        input: {
          url: Schema.String.annotate({ description: "Where it is" }).check(
            Schema.isPattern(/^https?:/u)
          ),
          title: Schema.String.check(Schema.isMinLength(1)).annotate({
            description: "Its name",
          }),
          count: Schema.Finite.annotate({ description: "How many" }).check(
            even
          ),
          revised: Schema.String.annotate({ description: "An earlier wording" })
            .check(Schema.isMinLength(1))
            .annotate({ description: "The later wording" })
            .check(Schema.isMaxLength(9)),
          note: Schema.optional(
            Schema.String.annotate({ description: "A remark" })
          ),
          weight: Schema.String.annotate({
            description: "In grams, as digits",
          }).pipe(
            Schema.decodeTo(
              Schema.Finite,
              SchemaTransformation.numberFromString
            )
          ),
          height: Schema.FiniteFromString.annotate({
            description: "In metres",
          }),
          labels: Schema.Array(
            Schema.String.annotate({ description: "A label" })
          ),
          days: Schema.optional(
            Schema.Array(
              Schema.DateTimeUtcFromString.annotate({ description: "A day" })
            )
          ),
          sizes: Schema.Array(
            Schema.String.annotate({ description: "A size, as digits" }).pipe(
              Schema.decodeTo(
                Schema.Finite,
                SchemaTransformation.numberFromString
              )
            )
          ),
          keyed: Schema.String.annotate({ description: "Any text" })
            .check(Schema.isMinLength(1))
            .annotateKey({ description: "What this field holds" }),
          bare: Schema.String.check(Schema.isMinLength(1)),
        },
      });

      const command = ActionCli.command(
        Action.implement(Save, () => Effect.void),
        Save
      );

      const help = (yield* lines(command, ["--help"])).join("\n");

      expect(help).toMatch(/--url string\s+Where it is\n/u);
      expect(help).toMatch(/--title string\s+Its name\n/u);
      expect(help).toMatch(/--count value\s+How many\n/u);
      expect(help).toMatch(/--revised string\s+The later wording\n/u);
      expect(help).toMatch(/--note string\s+A remark\n/u);
      expect(help).toMatch(/--keyed string\s+What this field holds\n/u);
      expect(help).toMatch(
        /--labels string\s+A label\. Repeat for each value\.\n/u
      );
      expect(help).toMatch(
        /--days string\s+A day\. Repeat for each value\.\n/u
      );
      expect(help).toMatch(
        /--sizes string\s+A size, as digits\. Repeat for each value\.\n/u
      );
      expect(help).toMatch(/--weight \w+\s+In grams, as digits\n/u);
      expect(help).toMatch(/--height \w+\s+In metres\n/u);
      expect(help).toMatch(/--bare string\s*\n/u);
    })
);

it.effect(
  "says in a flag's help that it repeats, how a switch sends false, and that a value is JSON",
  () =>
    Effect.gen(function* () {
      const File = Action.make("file", {
        description: "Files a link",
        readOnly: false,
        caller: Action.Anyone,
        input: {
          url: Schema.String,
          tags: Schema.Array(Schema.String).annotate({
            description: "Labels to file it under",
          }),
          also: Schema.optional(Schema.Array(Schema.String)),
          pinned: Schema.Boolean,
          read: Schema.optional(Schema.Boolean).annotate({
            description: "Only read ones?",
          }),
          answers: Schema.Array(
            Schema.Struct({
              id: Schema.String,
              approved: Schema.optional(Schema.Boolean),
            })
          ),
          moves: Schema.NonEmptyArray(
            Schema.Struct({ from: Schema.String, to: Schema.String })
          ),
          pair: Schema.Tuple([
            Schema.Struct({ id: Schema.String }),
            Schema.Struct({ at: Schema.Finite }),
          ]),
          grid: Schema.Array(Schema.Array(Schema.Finite)),
          filter: Schema.optional(Schema.Struct({ id: Schema.String })),
          limit: Schema.optional(Schema.Finite),
        },
        success: Schema.String,
      });

      const sent: unknown[] = [];

      const app = Action.implement(File, (input) =>
        Effect.as(
          Effect.sync(() => sent.push(input)),
          "filed"
        )
      );

      const command = ActionCli.command(app, File);
      const help = (yield* lines(command, ["--help"])).join("\n");

      expect(help).toMatch(/--url string\s*\n/u);
      expect(help).toMatch(
        /--tags string\s+Labels to file it under\. Repeat for each value\.\n/u
      );
      expect(help).toMatch(/--also string\s+Repeat for each value\.\n/u);
      expect(help).toMatch(/--pinned\s+Left out, it sends false\.\n/u);
      expect(help).toMatch(
        /--read\s+Only read ones\? --no-read sends false\.\n/u
      );
      expect(help).toMatch(
        /--answers value\s+A JSON array of \{id, approved\?\}\.\n/u
      );
      expect(help).toMatch(/--moves value\s+A JSON array of \{from, to\}\.\n/u);
      expect(help).toMatch(/--pair value\s+A JSON array\.\n/u);
      expect(help).toMatch(/--grid value\s+A JSON array\.\n/u);
      expect(help).toMatch(/--filter value\s+A JSON object\.\n/u);
      expect(help).toMatch(/--limit value\s*\n/u);

      const listed = ActionCli.command(app, File, { positional: ["tags"] });

      expect((yield* lines(listed, ["--help"])).join("\n")).toMatch(
        /tags\.\.\. string\s+Labels to file it under \(optional\)\n/u
      );

      yield* exec(command, [
        "--url=u",
        "--tags=a",
        "--tags=b",
        "--no-read",
        '--answers=[{"id":"1"}]',
        '--moves=[{"from":"a","to":"b"}]',
        '--pair=[{"id":"1"},{"at":2}]',
        "--grid=[[1]]",
        '--filter={"id":"2"}',
      ]);

      expect(sent).toStrictEqual([
        {
          url: "u",
          tags: ["a", "b"],
          pinned: false,
          read: false,
          answers: [{ id: "1" }],
          moves: [{ from: "a", to: "b" }],
          pair: [{ id: "1" }, { at: 2 }],
          grid: [[1]],
          filter: { id: "2" },
        },
      ]);
    })
);

it.effect(
  "makes subcommands of the listed actions only, from implementations or a binding",
  () =>
    Effect.gen(function* () {
      const builds: string[] = [];

      const Read = Action.make("read", {
        description: "Read",
        readOnly: true,
        caller: Action.Anyone,
        success: Schema.String,
      });

      const Write = Action.make("write", {
        description: "Write",
        readOnly: false,
        caller: Action.Anyone,
      });

      const Other = Action.make("other", {
        description: "Other",
        readOnly: true,
        caller: Action.Anyone,
      });

      const app = Action.implement(
        [Read, Write],
        Effect.sync(() => {
          builds.push("app");

          return {
            read: () => Effect.succeed("read"),
            write: () => Effect.void,
          };
        })
      );

      const other = Action.implement(
        Other,
        Effect.sync(() => {
          builds.push("other");

          return () => Effect.void;
        })
      );

      const local = ActionCli.make([app, other], {
        name: "tool",
        contracts: [Read],
      });

      expect(yield* lines(local, ["read"])).toStrictEqual(['"read"']);
      expect(
        local.subcommands.flatMap(({ commands }) =>
          commands.map(({ name }) => name)
        )
      ).toStrictEqual(["read"]);
      expect(builds).toStrictEqual(["app"]);

      const remote = ActionCli.remote(ActionHttp.make([Read, Write]), {
        name: "tool",
        contracts: [Write],
      });

      expect(
        remote.subcommands.flatMap(({ commands }) =>
          commands.map(({ name }) => name)
        )
      ).toStrictEqual(["write"]);

      const erasedBinding: ActionHttp.Any = ActionHttp.make([Read]);

      expect(() =>
        ActionCli.remote(erasedBinding, { name: "tool", contracts: [Write] })
      ).toThrow(
        "Listed in contracts, but the binding does not hold it: write (add it to the binding's actions)"
      );

      const shared = { read: {}, write: { name: "put" } };

      const reader = ActionCli.make(app, {
        name: "tool",
        contracts: [Read],
        commands: shared,
      });

      expect(
        reader.subcommands.flatMap(({ commands }) =>
          commands.map(({ name }) => name)
        )
      ).toStrictEqual(["read"]);
      expect(() =>
        ActionCli.remote(erasedBinding, {
          name: "tool",
          commands: Object.fromEntries([["write", {}]]),
        })
      ).toThrow(
        "Unknown commands: write (key it by the action's own name, not its command's)"
      );
    })
);

describe("positional arguments", () => {
  it.effect(
    "takes the listed fields as positional arguments, in their order, parsed as their flags",
    () =>
      Effect.gen(function* () {
        const inputs: unknown[] = [];

        const Copy = Action.make("copy", {
          description: "Copy a file",
          readOnly: false,
          caller: Action.Anyone,
          input: {
            from: Schema.String,
            to: Schema.String,
            count: Schema.Finite,
            mode: Schema.Literals(["fast", "safe"]),
            verbose: Schema.Boolean,
            note: Schema.optional(Schema.String),
            dryRun: Schema.Boolean,
          },
          success: Schema.String,
        });

        const app = Action.implement(Copy, (input) =>
          Effect.andThen(
            Effect.sync(() => inputs.push(input)),
            () => Effect.succeed("copied")
          )
        );

        const copy = ActionCli.command(app, Copy, {
          positional: ["to", "from", "count", "mode", "verbose", "note"],
        });

        yield* exec(copy, ["b", "a", "3", "safe", "true"]);
        yield* exec(copy, ["--dry-run", "b", "a", "3", "fast", "false", "hi"]);

        expect(inputs).toStrictEqual([
          {
            to: "b",
            from: "a",
            count: 3,
            mode: "safe",
            verbose: true,
            dryRun: false,
          },
          {
            to: "b",
            from: "a",
            count: 3,
            mode: "fast",
            verbose: false,
            note: "hi",
            dryRun: true,
          },
        ]);

        expect(
          failure(
            yield* Effect.exit(
              exec(copy, ["--from", "a", "b", "3", "safe", "true"])
            )
          )
        ).toBeInstanceOf(CliError.ShowHelp);
        expect(
          failure(yield* Effect.exit(exec(copy, ["b", "a", "3"])))
        ).toBeInstanceOf(CliError.ShowHelp);
        expect(
          failure(
            yield* Effect.exit(exec(copy, ["b", "a", "3", "slow", "true"]))
          )
        ).toBeInstanceOf(CliError.ShowHelp);
        expect(inputs).toHaveLength(2);
      })
  );

  it.effect(
    "takes an array field as the last positional, one value per argument",
    () =>
      Effect.gen(function* () {
        const inputs: unknown[] = [];

        const Remove = Action.make("remove", {
          description: "Remove files",
          readOnly: false,
          caller: Action.Anyone,
          input: { force: Schema.Boolean, paths: Schema.Array(Schema.String) },
          success: Schema.String,
        });

        const Tag = Action.make("tag", {
          description: "Tag a file",
          readOnly: false,
          caller: Action.Anyone,
          input: {
            path: Schema.String,
            tags: Schema.optional(Schema.Array(Schema.Literals(["a", "b"]))),
          },
          success: Schema.String,
        });

        const app = Action.implement([Remove, Tag], {
          remove: (input) =>
            Effect.as(
              Effect.sync(() => inputs.push(input)),
              "removed"
            ),
          tag: (input) =>
            Effect.as(
              Effect.sync(() => inputs.push(input)),
              "tagged"
            ),
        });

        const remove = ActionCli.command(app, Remove, {
          positional: ["paths"],
        });

        const tag = ActionCli.command(app, Tag, {
          positional: ["path", "tags"],
        });

        yield* exec(remove, ["a", "b", "1"]);
        yield* exec(remove, ["--force"]);
        yield* exec(tag, ["f", "a", "b"]);
        yield* exec(tag, ["f"]);
        yield* exec(tag, ["f", "[]"]);

        expect(inputs).toStrictEqual([
          { force: false, paths: ["a", "b", "1"] },
          { force: true, paths: [] },
          { path: "f", tags: ["a", "b"] },
          { path: "f" },
          { path: "f", tags: [] },
        ]);

        expect(
          failure(yield* Effect.exit(exec(tag, ["f", "c"])))
        ).toBeInstanceOf(CliError.ShowHelp);

        expect(() =>
          ActionCli.command(app, Tag, { positional: ["tags", "path"] })
        ).toThrow(
          "Required positional argument after an optional one: path (list every required field first)"
        );
        expect(() =>
          ActionCli.command(app, Remove, { positional: ["paths", "force"] })
        ).toThrow(
          "Repeated positional argument before another one: paths (list an array field last)"
        );
      })
  );
});

it.effect(
  "reads the field its options name from stdin, without the line endings ending it",
  () =>
    Effect.gen(function* () {
      const inputs: unknown[] = [];

      const Store = Action.make("store", {
        description: "Store a secret",
        readOnly: false,
        caller: Action.Anyone,
        input: {
          name: Schema.String,
          apiToken: Schema.String.check(Schema.isMinLength(1)).annotate({
            description: "The token to store",
          }),
          note: Schema.optional(Schema.String),
        },
      });

      const app = Action.implement(Store, (input) =>
        Effect.sync(() => inputs.push(input))
      );

      const store = ActionCli.command(app, Store, { stdin: "apiToken" });

      yield* exec(store, ["--name", "gh"], { stdin: "s3cret\r\n\n" });
      yield* exec(store, ["--name", "pem"], { stdin: "a\nb\n" });

      expect(inputs).toStrictEqual([
        { name: "gh", apiToken: "s3cret" },
        { name: "pem", apiToken: "a\nb" },
      ]);

      const flagged = yield* Effect.exit(
        exec(store, ["--name", "gh", "--api-token", "x"], { stdin: "s3cret" })
      );

      expect(Exit.isFailure(flagged)).toBe(true);
      expect(inputs).toHaveLength(2);

      const help = (yield* lines(store, ["--help"])).join("\n");

      expect(help).toContain("Reads api-token from stdin: The token to store");
      expect(help).not.toContain("--api-token");

      const listing = yield* lines(
        ActionCli.make(app, {
          name: "vault",
          commands: { store: { stdin: "apiToken" } },
        }),
        ["--help"]
      );

      expect(listing.join("\n")).toContain("Store a secret");
      expect(listing.join("\n")).not.toContain("from stdin");

      const refusal =
        "apiToken is read from stdin, which is a terminal: pipe it in";

      const { exit: terminal, stderr: refusals } = yield* printed(
        exec(store, ["--name", "gh"], { stdin: { terminal: true } })
      );

      expect(causeOf(terminal)).toStrictEqual(
        new Action.InvalidInput({
          message: refusal,
          issues: [{ path: ["apiToken"], message: refusal }],
        })
      );
      expect(refusals.join("\n")).toContain('"_tag":"InvalidInput"');

      const { exit: empty } = yield* printed(
        exec(store, ["--name", "gh"], { stdin: "\n" })
      );

      const refused = causeOf(empty);

      expect(refused).toBeInstanceOf(Action.InvalidInput);

      if (refused instanceof Action.InvalidInput) {
        expect(refused.issues[0]?.path).toStrictEqual(["apiToken"]);
      }

      expect(inputs).toHaveLength(2);

      // @ts-expect-error -- An optional field is not read from stdin.
      expect(() => ActionCli.command(app, Store, { stdin: "note" })).toThrow(
        "Not a required input field: note (stdin names a required field of the action's input)"
      );
      expect(() =>
        ActionCli.command(app, Store, {
          stdin: "apiToken",
          positional: ["apiToken"],
        })
      ).toThrow(
        "Both positional and stdin: apiToken (take it from one of them)"
      );
      expect(() =>
        ActionCli.command(app, Store, {
          stdin: "apiToken",
          aliases: { apiToken: "t" },
        })
      ).toThrow(
        "Not a flag's input field: apiToken (aliases name fields read from flags, neither positional nor stdin)"
      );
    })
);

it.effect(
  "gives a subcommand of an aggregate the options command takes, by action name",
  () =>
    Effect.gen(function* () {
      const Read = Action.make("readFile", {
        description: "Read a file",
        readOnly: true,
        caller: Action.Anyone,
        input: { path: Schema.String, lines: Schema.optional(Schema.Finite) },
        success: Schema.String,
      });

      const Size = Action.make("size", {
        description: "A file's size",
        readOnly: true,
        caller: Action.Anyone,
        input: { path: Schema.String },
        success: Schema.Finite,
      });

      const app = Action.implement([Read, Size], {
        readFile: ({ path, lines: count }) =>
          Effect.succeed(`${path}:${count ?? "all"}`),
        size: () => Effect.succeed(3),
      });

      const command = ActionCli.make(app, {
        name: "files",
        commands: {
          readFile: {
            name: "cat",
            positional: ["path"],
            render: (text) => text.toUpperCase(),
          },
        },
      });

      expect(
        yield* lines(command, ["cat", "a.txt", "--lines", "2"])
      ).toStrictEqual(["A.TXT:2"]);
      expect(yield* lines(command, ["cat", "a.txt", "--json"])).toStrictEqual([
        '"a.txt:all"',
      ]);
      expect(yield* lines(command, ["size", "--path", "a.txt"])).toStrictEqual([
        "3",
      ]);

      const stale = Object.fromEntries([["read", { name: "read" }]]);

      expect(() =>
        ActionCli.make(app, { name: "files", commands: stale })
      ).toThrow("Unknown commands: read");
      expect(() =>
        ActionCli.make(app, {
          name: "files",
          commands: { readFile: { name: "size" } },
        })
      ).toThrow(
        "Duplicate command: size, claimed by action readFile and action size"
      );
    })
);

it.effect(
  "fails with Effect CLI's UserError, which the runner prints on stderr as the JSON HTTP sends",
  () =>
    Effect.gen(function* () {
      class Gone extends Schema.TaggedError<
        Gone,
        { readonly brand: unique symbol }
      >()("Gone", {
        id: Schema.String,
      }) {
        override readonly [Runtime.errorExitCode] = 3;
      }

      class Missing extends Schema.TaggedError<
        Missing,
        { readonly brand: unique symbol }
      >()("Missing", { id: Schema.String }, { httpApiStatus: 404 }) {}

      class Over extends Schema.TaggedError<
        Over,
        { readonly brand: unique symbol }
      >()("Over", {
        limit: Schema.BigInt,
        hint: Schema.Option(Schema.String),
      }) {}

      class Busy extends Schema.TaggedError<
        Busy,
        { readonly brand: unique symbol }
      >()("Busy", {
        reason: Schema.String.pipe(
          Schema.decodeTo(
            Schema.String,
            SchemaTransformation.transformEffect({
              decode: (reason) => Effect.succeed(reason),
              encode: (reason) =>
                Effect.as(
                  Effect.promise(async () => {}),
                  reason
                ),
            })
          )
        ),
      }) {}

      const Read = Action.make("read", {
        description: "Reads a record",
        readOnly: true,
        caller: CurrentActor,
        input: { id: Schema.String.check(Schema.isMinLength(1)) },
        success: Schema.String,
        error: [Gone, Missing, Over, Busy],
      });

      const over = new Over({ limit: 10n, hint: Option.some("lower it") });

      const Write = Action.make("write", {
        description: "Writes",
        readOnly: false,
        caller: CurrentActor,
      });

      let authorized = 0;

      const refused = new Action.Forbidden({
        message: "Requires users:write.",
        scopes: ["users:write"],
      });

      const app = Action.implement(
        [Read, Write],
        {
          read: ({ id }) =>
            Match.value(id).pipe(
              Match.when("gone", () => Effect.fail(new Gone({ id }))),
              Match.when("over", () => Effect.fail(over)),
              Match.when("busy", () =>
                Effect.fail(new Busy({ reason: "full" }))
              ),
              Match.orElse(() => Effect.fail(new Missing({ id })))
            ),
          write: () => Effect.void,
        },
        {
          authorize: (action) =>
            Effect.andThen(
              Effect.sync(() => {
                authorized += 1;
              }),
              authorize(action)
            ),
        }
      );

      const cli = ActionCli.make(app, { name: "records" }).pipe(
        Command.provideSync(CurrentActor, actors.reader)
      );

      const routes = ActionHttp.layer(
        ActionHttp.make([Read, Write], { authentication: Login }),
        app
      ).pipe(Layer.provide(authenticate));

      const httpBodyFor = (name: string, body: Schema.Json) =>
        Effect.flatMap(
          send(withBearer(post(`/api/${name}`, body), "reader")),
          (response) => response.text
        ).pipe(Effect.provide(Testing.layer(routes)));

      const cases = [
        {
          args: ["read", "--id", "gone"],
          body: { id: "gone" },
          cause: new Gone({ id: "gone" }),
          code: 3,
        },
        {
          args: ["read", "--id", "x"],
          body: { id: "x" },
          cause: new Missing({ id: "x" }),
          code: 1,
        },
        {
          args: ["read", "--id", "over"],
          body: { id: "over" },
          cause: over,
          code: 1,
        },
        {
          args: ["read", "--id", "busy"],
          body: { id: "busy" },
          cause: new Busy({ reason: "full" }),
          code: 1,
        },
        {
          args: ["write"],
          body: {},
          cause: refused,
          code: 1,
        },
      ];

      for (const { args, body, cause, code } of cases) {
        const { exit, stdout, stderr } = yield* printed(exec(cli, args));

        const [name = ""] = args;

        const sent = yield* httpBodyFor(name, body);

        expect(causeOf(exit)).toStrictEqual(cause);
        expect(stdout).toStrictEqual([]);
        expect(stderr).toStrictEqual([expect.stringContaining(sent)]);
        expect(sent).toContain(`"_tag":"${cause._tag}"`);

        const reported = Exit.isFailure(exit)
          ? Cause.squash(exit.cause)
          : undefined;

        expect(Runtime.getErrorExitCode(reported)).toBe(code);
        expect(Runtime.getErrorReported(reported)).toBe(false);
      }

      expect(authorized).toBe(cases.length * 2);

      const { exit: invalid, stderr } = yield* printed(
        exec(cli, ["read", "--id", ""])
      );

      const sent = yield* httpBodyFor("read", { id: "" });

      expect(authorized).toBe(cases.length * 2);
      expect(causeOf(invalid)).toBeInstanceOf(Action.InvalidInput);
      expect(sent).toContain('"_tag":"InvalidInput"');
      expect(stderr).toStrictEqual([expect.stringContaining(sent)]);

      const {
        exit: unrendered,
        stdout: quietOut,
        stderr: quietErr,
      } = yield* printed(
        exec(cli, ["read", "--id", "x"], { renderErrors: false })
      );

      expect(causeOf(unrendered)).toStrictEqual(new Missing({ id: "x" }));
      expect([quietOut, quietErr]).toStrictEqual([[], []]);
      expect(
        Runtime.getErrorReported(
          Exit.isFailure(unrendered)
            ? Cause.squash(unrendered.cause)
            : undefined
        )
      ).toBe(true);
    })
);

it.effect(
  "describes a failure no schema encodes by its tag or an error's name, its message and causes, never its fields",
  () =>
    Effect.gen(function* () {
      class Unreachable extends Data.TaggedError("Unreachable")<{
        readonly url: string;
        readonly cause: Error;
      }> {}

      const DbDown = Schema.TaggedStruct("DbDown", { url: Schema.String });

      const UserExists = Schema.TaggedStruct("UserExists", {
        name: Schema.String,
      });

      const Status = Action.make("status", {
        description: "Status",
        readOnly: true,
        caller: Action.Anyone,
      });

      const url = "postgres://admin:hunter2@db";

      const looping = new Error("db unreachable");

      looping.cause = looping;

      const failures = [
        [
          new Unreachable({
            url,
            cause: new Error("connect ECONNREFUSED 10.0.0.1:5432"),
          }),
          "Unreachable: Error: connect ECONNREFUSED 10.0.0.1:5432",
        ],
        [DbDown.make({ url }), "DbDown"],
        [UserExists.make({ name: url }), "UserExists"],
        [{ name: url, message: "db unreachable" }, "Error: db unreachable"],
        [
          new Error("db unreachable", { cause: { url } }),
          "Error: db unreachable: Error",
        ],
        [looping, "Error: db unreachable"],
      ] as const;

      for (const [failing, description] of failures) {
        const app = Action.implement(
          Status,
          Effect.as(Effect.fail(failing), () => Effect.void)
        );

        const { exit, stdout, stderr } = yield* printed(
          exec(ActionCli.command(app, Status), [])
        );

        expect(causeOf(exit)).toBe(failing);
        expect(stdout).toStrictEqual([]);
        expect(
          stderr.map((text) => String(text).trim().split("\n").at(-1)?.trim())
        ).toStrictEqual([description]);
        expect(stderr.join("\n")).not.toContain("hunter2");
      }
    })
);

const noise = (source: string) =>
  Effect.andThen(Effect.log(`${source} log`), Console.log(`${source} console`));

const noisyString = (source: string) =>
  Schema.String.pipe(
    Schema.decodeTo(
      Schema.String,
      SchemaTransformation.transformEffect({
        decode: (value) => Effect.as(noise(`${source} decode`), value),
        encode: (value) => Effect.as(noise(`${source} encode`), value),
      })
    )
  );

it.effect(
  "writes the logs and console output of what a command runs to stderr, and only its result to stdout",
  () =>
    Effect.gen(function* () {
      const Noisy = Action.make("noisy", {
        description: "Logs",
        readOnly: true,
        caller: Caller,
        success: Schema.String,
      });

      const app = Action.implement(
        Noisy,
        Effect.as(noise("builder"), () => Effect.as(noise("handler"), "quiet")),
        { authorize: () => noise("authorizer") }
      );

      const command = Command.provideSync(
        ActionCli.command(app, Noisy),
        Caller,
        "alice"
      );

      for (const logger of [Layer.empty, Logger.layer([Logger.consoleJson])]) {
        const { exit, stdout, stderr } = yield* exec(command, []).pipe(
          printed,
          Effect.provide(logger)
        );

        const written = stderr.map(String).join("\n");

        expect(Exit.isSuccess(exit)).toBe(true);
        expect(stdout).toStrictEqual(['"quiet"']);

        for (const source of ["builder", "authorizer", "handler"]) {
          expect(written).toContain(`${source} log`);
          expect(written).toContain(`${source} console`);
        }
      }

      class Refused extends Schema.TaggedError<
        Refused,
        { readonly brand: unique symbol }
      >()("Refused", {
        reason: noisyString("failure"),
      }) {}

      const Coded = Action.make("coded", {
        description: "Logs in its codecs",
        readOnly: true,
        caller: Action.Anyone,
        input: { word: noisyString("input") },
        success: noisyString("success"),
        error: [Refused],
      });

      const coded = ActionCli.command(
        Action.implement(Coded, ({ word }) =>
          word === "no"
            ? Effect.fail(new Refused({ reason: word }))
            : Effect.succeed(word)
        ),
        Coded
      );

      for (const [word, sources, result] of [
        ["yes", ["input decode", "success encode"], ['"yes"']],
        ["no", ["input decode", "failure encode"], []],
      ] as const) {
        const { stdout, stderr } = yield* printed(
          exec(coded, ["--word", word])
        );

        const written = stderr.map(String).join("\n");

        expect(stdout).toStrictEqual(result);

        for (const source of sources) {
          expect(written).toContain(`${source} log`);
          expect(written).toContain(`${source} console`);
        }
      }

      const Quiet = Action.make("quiet", {
        description: "Answers over HTTP",
        readOnly: true,
        caller: Action.Anyone,
        success: Schema.String,
      });

      const Http = ActionHttp.make([Quiet]);

      const routes = ActionHttp.layer(
        Http,
        Action.implement(Quiet, () => Effect.succeed("quiet"))
      );

      const remote = ActionCli.remoteCommand(Http, Quiet).pipe(
        Command.provideEffect(
          HttpClient.HttpClient,
          Effect.map(
            HttpClient.HttpClient,
            HttpClient.tapRequest(() => noise("client"))
          )
        )
      );

      const { exit, stdout, stderr } = yield* exec(remote, []).pipe(
        printed,
        Effect.provide(Testing.layer(routes))
      );

      const written = stderr.map(String).join("\n");

      expect(Exit.isSuccess(exit)).toBe(true);
      expect(stdout).toStrictEqual(['"quiet"']);
      expect(written).toContain("client log");
      expect(written).toContain("client console");
    })
);

const subprocessCompilingTypeScriptTimeout = 30_000;

const runUsersCli = (...args: readonly string[]) =>
  spawnSync(
    process.execPath,
    ["--import", "tsx", "tests/support/app/cli.ts", ...args],
    {
      cwd: process.cwd(),
      encoding: "utf-8",
      env: { ...process.env, FORCE_COLOR: "" },
    }
  );

const exitCodeOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? Runtime.getErrorExitCode(Cause.squash(exit.cause)) : 0;

const reportedByRunMainOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) && Runtime.getErrorReported(Cause.squash(exit.cause));

describe("a command run by Effect's runner", () => {
  it(
    "runs under Effect's own runner: the result on stdout, a failure's JSON once on stderr, and its exit code",
    () => {
      const found = runUsersCli("get-user", "--id", "1");

      expect(found.status).toBe(0);
      expect(JSON.parse(found.stdout)).toStrictEqual({ id: "1", name: "Ada" });
      expect(found.stderr).toBe("");

      const missing = runUsersCli("get-user", "--id", "9");

      expect(missing.status).toBe(1);
      expect(missing.stdout).toBe("");
      expect(missing.stderr.trim().split("\n").at(-1)?.trim()).toBe(
        '{"_tag":"UserNotFound","id":"9"}'
      );
      expect(missing.stderr.match(/UserNotFound/gu)).toHaveLength(1);

      const invalid = runUsersCli("rename-user", "--id", "1", "--name", "");

      expect(invalid.status).toBe(1);
      expect(invalid.stdout).toBe("");
      expect(invalid.stderr).toContain('{"_tag":"InvalidInput"');

      const help = runUsersCli("--help");

      expect(help.status).toBe(0);
      expect(help.stdout).toContain("rename-user");
      expect(help.stderr).toBe("");
    },
    subprocessCompilingTypeScriptTimeout
  );

  it.effect(
    "reports on stderr what runMain would report, once, and keeps its exit code under logToStderr",
    () =>
      Effect.gen(function* () {
        const {
          exit: defect,
          stdout: defectOut,
          stderr: defectErr,
        } = yield* printed(
          ActionCli.logToStderr(
            Effect.log("connecting").pipe(Effect.andThen(Effect.die("bug")))
          )
        );

        expect(defectOut).toStrictEqual([]);
        expect(defectErr.join("\n")).toContain("connecting");
        expect(defectErr.join("\n")).toContain("bug");
        expect(reportedByRunMainOf(defect)).toBe(false);
        expect(exitCodeOf(defect)).toBe(1);

        assert(Exit.isFailure(defect));
        const report = Cause.squash(defect.cause);
        assert(report instanceof Error && Cause.isCause(report.cause));

        expect(Cause.squash(report.cause)).toBe("bug");

        class Exiting extends Schema.TaggedError<
          Exiting,
          { readonly brand: unique symbol }
        >()("Exiting", {}) {
          override readonly [Runtime.errorExitCode] = 3;
        }

        const Quit = Action.make("quit", {
          description: "Quit",
          readOnly: true,
          caller: Action.Anyone,
          error: [Exiting],
        });

        const quit = ActionCli.command(
          Action.implement(Quit, () => Effect.fail(new Exiting())),
          Quit
        );

        const {
          exit: failed,
          stdout: failedOut,
          stderr: failedErr,
        } = yield* printed(ActionCli.logToStderr(exec(quit, [])));

        expect(failedOut).toStrictEqual([]);
        expect(failedErr.join("\n").match(/Exiting/gu)).toHaveLength(1);
        expect(exitCodeOf(failed)).toBe(3);

        const interrupted = yield* Effect.exit(
          ActionCli.logToStderr(Effect.interrupt)
        );

        assert(Exit.isFailure(interrupted));

        expect(Cause.hasInterruptsOnly(interrupted.cause)).toBe(true);
      })
  );
});

it.effect("gives a piped withSubcommands only its own subcommands", () =>
  Effect.gen(function* () {
    const Note = Action.make("note", {
      description: "Keep a note",
      readOnly: false,
      caller: Action.Anyone,
      input: { text: Schema.String },
      success: Schema.String,
    });

    const app = Action.implement(Note, ({ text }) => Effect.succeed(text));

    const piped = ActionCli.make(app, { name: "notes" }).pipe(
      Command.withSubcommands([Command.make("own")])
    );

    expect(
      yield* lines(ActionCli.make(app, { name: "notes" }), [
        "note",
        "--text",
        "hi",
      ])
    ).toStrictEqual(['"hi"']);

    const replaced = failure(
      yield* Effect.exit(exec(piped, ["note", "--text", "hi"]))
    );

    expect(replaced).toBeInstanceOf(CliError.ShowHelp);

    if (replaced instanceof CliError.ShowHelp) {
      expect(replaced.errors[0]).toBeInstanceOf(CliError.UnknownSubcommand);
    }
  })
);
