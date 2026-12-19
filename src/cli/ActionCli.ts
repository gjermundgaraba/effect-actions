import { Array, Cause, Effect, Logger, pipe, Runtime, Stream } from "effect";
import { Command } from "effect/cli";
import type { CliError } from "effect/cli";
import type { HttpClient, HttpClientError } from "effect/http";

import * as Action from "../contract/Action.js";
import type { CheckedMethod } from "../contract/call.js";
import {
  projectedErrors,
  bindingErrors,
  eventErrors,
} from "../contract/declared.js";
import type { Declaring } from "../contract/declared.js";
import type * as Event from "../contract/Event.js";
import type {
  ContractOf,
  BuildServices,
  BuildError,
  RequestOf,
  Serving,
} from "../contract/implementation.js";
import { assertDistinct, assertKnown } from "../contract/names.js";
import type { Known } from "../contract/options.js";
import { assertHeld, notHeld, selectFrom } from "../contract/serving.js";
import type {
  Member,
  Selected,
  SelectedOf,
  Selection,
  Served,
  ServedActions,
} from "../contract/serving.js";
import * as ActionHttp from "../http/ActionHttp.js";
import {
  command as makeCommand,
  failingAsDerived,
  watchCommand,
} from "./commands.js";
import type { Options as CommandOptions, UserError } from "./commands.js";

export type { Options as CommandOptions, UserError } from "./commands.js";

interface AnyBinding extends Declaring {
  readonly actions: readonly Action.Any[];
}

/**
 * Make a command of your own fail as a derived command does. Give it what the command calls, the
 * binding of `ActionHttp.client` or `ActionRpc.client`, or the actions of `Action.client`, and
 * pipe the command's whole Effect through it: a failure that is a declared error, the binding's
 * and its authentication's included, or a built-in one becomes a `UserError` whose message is its
 * JSON, and any other, a transport failure for one, a `UserError` naming it and the causes
 * beneath it. An Effect CLI error, your own `new CliError.UserError({ cause, userMessage })`
 * included, passes through as it is.
 *
 * **Gotchas**
 *
 * - A failure left unmapped, one call's included, is reported as a crash, `ERROR (#n)` with a stack trace: pipe the whole Effect through it, once.
 * - To add context, such as how far a batch got, print it before this in the pipe, `Effect.tapError(() => Console.error(…))`: a `UserError` wrapped around the result puts its JSON mid-sentence and hides the action's failure from `catchReason`.
 */
export const toUserError = (calls: AnyBinding | readonly Action.Any[]) =>
  "actions" in calls
    ? failingAsDerived(
        Array.flatMap(calls.actions, (action) => bindingErrors(action, calls))
      )
    : failingAsDerived(
        Array.flatMap(calls, (action) => projectedErrors(action))
      );

/**
 * An aggregate command of the actions `A`: its name, the actions that are its subcommands,
 * and their options.
 */
export interface Options<
  A extends Action.Any | Event.Any = Action.Any | Event.Any,
> {
  /** The aggregate command's name. */
  readonly name: string;
  /**
   * The actions that are subcommands and the event types that have a `watch`, among the
   * binding's or the implementations': `[GetUser, RenameUser, UserRenamed]`, exactly those.
   * Defaults to every one of them.
   *
   * **Gotchas**
   *
   * - A list naming actions alone adds no `watch`: list the event types beside them.
   */
  readonly contracts?: readonly A[] | undefined;
  /**
   * The options of each subcommand, keyed by its action's name, as `command` takes them:
   * `{ readFile: { positional: ["path"], render } }`.
   */
  readonly commands?: {
    readonly [K in Extract<A, Action.Any> as K["name"]]?: CommandOptions<K>;
  };
  /**
   * Commands of your own beside the derived ones, as `Command.withSubcommands` takes them:
   * `[importLinks]`, each made with Effect CLI's `Command.make` and printing its output itself,
   * with `Console.log`. One calls actions through a client in its own handler:
   * `ActionHttp.client` of the binding and the `connection` `remote` takes, which needs no scope,
   * or `Action.client`, acquired inside `Effect.scoped`. It fails as you make it fail: through
   * `toUserError` as a derived command does, or with a `CliError.UserError` for `Command.run` to
   * print its `userMessage` on stderr.
   *
   * **Gotchas**
   *
   * - Write the list in the call, or hold the options with `satisfies ActionCli.Options<…>`: in options annotated `: ActionCli.Options<…>` it adds none of its commands' failures and services to the aggregate's type, so the program compiles, then a command's service is not found.
   * - Never pipe `Command.withSubcommands` onto the aggregate instead: it replaces the derived commands, which then answer with the usage text.
   */
  readonly subcommands?: Subcommands | undefined;
}

type Subcommands = readonly Command.Command.SubcommandEntry[];

type OwnCommand<Own extends Subcommands> = Subcommands extends Own
  ? never
  : Own[number] extends infer Sub
    ? Sub extends Command.Command<
        infer _N,
        infer _I,
        infer _C,
        infer _E,
        infer _R
      >
      ? Sub
      : Sub extends Command.Command.SubcommandGroup<infer Commands>
        ? Commands[number]
        : never
    : never;

type CommandsOf<O> = O extends unknown
  ? "commands" extends keyof O
    ? NonNullable<O["commands" & keyof O]>
    : never
  : never;

type KeysOf<C> = C extends unknown ? keyof C : never;

type CommandOf<C, K> = C extends unknown
  ? K extends keyof C
    ? C[K]
    : never
  : never;

type KnownOptions<O, Keys, A extends Action.Any> = Known<O, Keys> &
  ([CommandsOf<O>] extends [never]
    ? unknown
    : {
        readonly commands?: Known<
          CommandsOf<O>,
          { readonly [K in A["name"]]: CommandOptions<A> }
        > & {
          readonly [K in KeysOf<CommandsOf<O>>]?: Known<
            CommandOf<CommandsOf<O>, K>,
            CommandOptions<Action.Any>
          >;
        };
      });

type Owning<App, A extends Action.Any> = App extends unknown
  ? A extends Extract<ContractOf<App>, Action.Any>
    ? App
    : never
  : never;

type Local<App, A extends Action.Any> = Effect.Effect<
  A["success"]["Type"],
  A["error"][number]["Type"] | BuildError<App, A> | Action.BuiltIn,
  RequestOf<App, A> | BuildServices<App, A>
>;

const overClient = <A extends Action.Any>(
  action: A,
  client: Effect.Effect<
    ActionHttp.Client<ActionHttp.Any, unknown, unknown> | Action.Client<Served>,
    unknown,
    unknown
  >,
  options: CommandOptions<A> | undefined,
  errors: Action.Errors
) =>
  makeCommand(
    action,
    (input, onProgress) =>
      client.pipe(
        Effect.map((methods) => {
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          const method = methods[action.name] as CheckedMethod<unknown>;

          const answer = method(input, { onProgress });

          return Stream.isStream(answer) ? answer : Stream.fromEffect(answer);
        }),
        Stream.unwrap
      ),
    options,
    errors
  );

const connected = (
  binding: ActionHttp.Any,
  connection: Connecting<unknown, unknown, unknown, unknown>["connection"]
): Effect.Effect<
  ActionHttp.Client<ActionHttp.Any, unknown, unknown>,
  unknown,
  unknown
> =>
  Effect.flatMap(
    Effect.isEffect(connection) ? connection : Effect.succeed(connection),
    (options) => ActionHttp.client(binding, options ?? {})
  );

type LocalCall<Apps extends Served, O> = [
  Extract<SelectedOf<O, Apps>, Action.Any>,
] extends [never]
  ? never
  : Local<Member<Apps>, Extract<SelectedOf<O, Apps>, Action.Any>>;

type WatchedOf<App, Listed extends Event.Any> = Extract<
  Serving<App, Listed>,
  Event.Any
>;

type LocalWatch<App, Listed extends Event.Any> = [
  WatchedOf<App, Listed>,
] extends [never]
  ? never
  : Effect.Effect<
      void,
      Event.SubscriptionError | Action.BuiltIn | BuildError<App, Listed>,
      RequestOf<App, WatchedOf<App, Listed>> | BuildServices<App, Listed>
    >;

type WatchFailure<H extends ActionHttp.Any, W extends Event.Any, E> = [
  W,
] extends [never]
  ? never
  : ActionHttp.WatchError<W, H> | E;

type WatchServices<W extends Event.Any, R> = [W] extends [never]
  ? never
  : HttpClient.HttpClient | R;

const watched = (
  event: Event.Any,
  client: Effect.Effect<
    Pick<ActionHttp.Client<ActionHttp.Any, unknown, unknown>, "watch">,
    unknown,
    unknown
  >,
  errors: Action.Errors
) =>
  watchCommand(
    event,
    (input, cursor) =>
      client.pipe(
        Effect.map((methods) => methods.watch(event, input, { cursor })),
        Stream.unwrap
      ),
    errors
  );

const aggregateCommand = (
  name: string,
  actions: readonly Action.Any[],
  commands: NonNullable<Options["commands"]>,
  own: Subcommands,
  project: (
    action: Action.Any,
    options: CommandOptions<Action.Any> | undefined
  ) => Command.Command<string, never, {}, unknown, unknown>,
  watches: ReadonlyArray<Command.Command<string, never, {}, unknown, unknown>>
) => {
  const derived = [
    ...Array.map(actions, (action) => ({
      claimant: `action ${action.name}`,
      command: project(
        action,
        Object.hasOwn(commands, action.name) ? commands[action.name] : undefined
      ),
    })),
    ...(Array.isReadonlyArrayEmpty(watches)
      ? []
      : [
          {
            claimant: "the event types",
            command: Command.make("watch").pipe(
              Command.withDescription(
                "Watch an event type, each occurrence a line of JSON"
              ),
              Command.withSubcommands(watches)
            ),
          },
        ]),
  ];

  assertDistinct(
    "command",
    [
      ...Array.map(derived, ({ claimant, command: derivedCommand }) => ({
        claimant,
        name: derivedCommand.name,
      })),
      ...pipe(
        own,
        Array.flatMap((entry) =>
          Command.isCommand(entry) ? [entry] : entry.commands
        ),
        Array.map((subcommand) => ({
          claimant: "subcommands",
          name: subcommand.name,
        }))
      ),
    ],
    ({ name: claimed }) => claimed,
    {
      claimantOf: ({ claimant }) => claimant,
      fix: "rename one of your subcommands, or give an action's command another name in commands",
    }
  );

  return Command.make(name).pipe(
    Command.withSubcommands([
      ...Array.map(derived, ({ command: derivedCommand }) => derivedCommand),
      ...own,
    ])
  );
};

const checkedCommandsOf = (
  commands: Options["commands"],
  actions: readonly Action.Any[]
): NonNullable<Options["commands"]> => {
  const given = commands ?? {};

  assertKnown(
    "commands",
    Object.keys(given),
    Array.map(actions, (action) => action.name),
    "key it by the action's own name, not its command's"
  );

  return given;
};

/**
 * Project one implemented action into a native Effect CLI command that runs its handler in
 * process, behind its implementation's authorization. It is named after the action in kebab
 * case, with one flag per top-level field of its input (`--user-id`), or `--input` taking the
 * whole input as JSON when it is not a struct of named fields. The host provides the caller on
 * the command, `Command.provideSync`, beside what the authorization, the handler and the builder
 * need. `remoteCommand` calls a server instead.
 *
 * **Gotchas**
 *
 * - A success is its JSON on stdout, indented by two spaces, or `render`'s text; nothing for an action without `success`. Its Effect logs and `Console` output go to stderr; other writes as `logToStderr` says.
 * - Each value an action declaring `progress` reports is one line of compact JSON on stderr, as it arrives, so stdout holds the answer alone; `remoteCommand` asks the server for them too.
 * - An action answering a stream prints each element on stdout as it arrives, one line of compact JSON, or `render`'s text of it; a declared failure ends the command after the elements before it.
 * - A declared error is its JSON on stderr, under Effect CLI's `ERROR` heading, the command failing with a `UserError` whose `cause` is the error, exit 1 or its `Runtime.errorExitCode`; a refusal as `Action.Unauthenticated` and `Action.Forbidden` say; input that does not decode, in `--input` or a flag's JSON value, is `InvalidInput`'s JSON there, while a missing flag or a rejected choice is Effect CLI's own parse error.
 * - Effect CLI styles what it prints, a failure's JSON included, on a terminal and wherever `FORCE_COLOR` forces colour: for plain text there, set `NO_COLOR` or provide `TerminalCapabilities.TerminalCapabilities` with `canColor: false`.
 * - A builder's failure that no schema encodes is a `UserError` printed as its tag or name and its message, then its causes, never its other fields; a defect, an undeclared failure, or a declared error or a success that does not encode is the command's defect, as on every surface, which `runMain` reports as `logToStderr` says.
 * - Provide services with `Command.provide` on the command, built when an action runs: provided around `Command.run`, they are built before parsing, so `--help` and a mistyped flag open the database.
 * - A run calls the action through `Action.client`, which builds the implementation, its builder and an authorizer an Effect builds into the layer graph the command runs in: under a layer the host provides around the program, the build that layer made serves every run; with none, each run builds its own and releases it after the call. Implementations passed beside it are not built.
 * - A field named like a global flag (`help`, `version`, `log-level`) is no clash: its flag shadows the global one on this command.
 * - `--help` adds to a flag's description what the field's kind implies: `Repeat for each value.` on a repeated flag, `--no-<flag> sends false.` on an optional switch, `Left out, it sends false.` on a required one, and `A JSON array.` or `A JSON object.` on a value that is one, an array of objects naming its fields: `A JSON array of {id, approved?}.`
 */
export function command<
  const Apps extends ServedActions,
  A extends Extract<ContractOf<Member<Apps>>, Action.Any>,
  const O = {},
>(
  implementations: Apps,
  action: A,
  options?: O &
    NoInfer<CommandOptions<A>> &
    NoInfer<Known<O, CommandOptions<Action.Any>>>
): Command.Command<
  string,
  never,
  {},
  Failing<Effect.Error<Local<Owning<Member<Apps>, A>, A>>>,
  Effect.Services<Local<Owning<Member<Apps>, A>, A>>
>;
export function command(
  implementations: ServedActions,
  action: Action.Any,
  options?: CommandOptions<Action.Any>
): Command.Command<string, never, {}, unknown, unknown> {
  const served: Served = implementations;

  return overClient(
    action,
    Action.client(served, { contracts: [action] }),
    options,
    projectedErrors(action)
  );
}

/**
 * Project one action of an HTTP binding into a native Effect CLI command, derived as `command`
 * derives it, that calls the action through the method of `ActionHttp.client` of the binding and
 * `connection`, and fails as the method does, or as the Effect of `connection` does. It runs
 * nothing locally and names no caller: the server verifies the credentials its client sends.
 */
export function remoteCommand<
  const H extends ActionHttp.Any,
  A extends H["actions"][number],
  const O = {},
  CE = never,
  CR = never,
>(
  binding: H,
  action: A,
  options?: RemoteCommandOptions<A, O> &
    Connecting<HttpClientError.HttpClientError, never, CE, CR>
): RemoteCommand<
  H,
  A,
  HttpClientError.HttpClientError,
  never,
  NoInfer<CE>,
  NoInfer<CR>
>;
export function remoteCommand<
  const H extends ActionHttp.Any,
  A extends H["actions"][number],
  const O,
  E,
  R,
  CE = never,
  CR = never,
>(
  binding: H,
  action: A,
  options: RemoteCommandOptions<A, O> & Connecting<E, R, CE, CR>
): RemoteCommand<H, A, E, R, NoInfer<CE>, NoInfer<CR>>;
export function remoteCommand(
  binding: ActionHttp.Any,
  action: Action.Any,
  options?: CommandOptions<Action.Any> &
    Connecting<unknown, unknown, unknown, unknown>
): Command.Command<string, never, {}, unknown, unknown> {
  const { connection, ...syntax } = options ?? {};

  if (!binding.actions.includes(action)) {
    throw new Error(
      `Action "${action.name}" is not in this HTTP binding (pass it to the binding's ActionHttp.make, and select with the contract value it received)`
    );
  }

  return overClient(
    action,
    connected(binding, connection),
    options === undefined ? undefined : syntax,
    bindingErrors(action, binding)
  );
}

/** The `connection` option of `remote` and `remoteCommand`, declared once for both. */
export interface Connecting<E = never, R = never, CE = never, CR = never> {
  /**
   * The options `ActionHttp.client` takes, `{ baseUrl, transformClient }`, from which each command
   * builds the binding's client on the host's `HttpClient`, or an Effect of them, run each time a
   * command runs, so options reading `Config` are an `Effect.gen` returning them and `--help`
   * reads nothing. What the Effect and `transformClient` require, the host provides. Omitted, the
   * client has no `baseUrl`. A command of your own calls through the same connection with
   * `ActionHttp.client(Http, options)`, yielding the options first where `connection` is an Effect.
   *
   * **Gotchas**
   *
   * - A token read with `Config` and not set fails every command, a public one's too, as `ConfigError: …`, which names no fix: map it to a tagged error whose `message` says what to do, or read an optional one with `Config.option`.
   * - Credentials go in `transformClient`: a command adds no headers of its own, so without them a protected action answers `Unauthenticated`.
   * - Never transform the `HttpClient` around the program instead: it rewrites every request the program makes, an absolute URL too, and sends each one the token.
   */
  readonly connection?:
    | ActionHttp.ClientOptions<E, R>
    | Effect.Effect<ActionHttp.ClientOptions<E, R>, CE, CR>
    | undefined;
}

type RemoteKeys<Keys> = Keys & { readonly connection?: unknown };

type Failing<F> = [F] extends [never]
  ? never
  : UserError<Exclude<F, CliError.CliError>> | Extract<F, CliError.CliError>;

type Called<M, A extends Action.Any> = A extends unknown
  ? A["name"] extends keyof M
    ? M[A["name"]] extends (...input: never) => infer Call
      ? Call
      : never
    : never
  : never;

type CallError<Call> = Effect.Error<Call> | Stream.Error<Call>;

type CallRequirements<Call> = Effect.Services<Call> | Stream.Services<Call>;

type RemoteCommandOptions<A extends Action.Any, O> = O &
  NoInfer<CommandOptions<A>> &
  NoInfer<Known<O, RemoteKeys<CommandOptions<Action.Any>>>>;

type RemoteCommand<
  H extends ActionHttp.Any,
  A extends Action.Any,
  E,
  R,
  CE,
  CR,
> = Command.Command<
  string,
  never,
  {},
  Failing<CE | CallError<Called<ActionHttp.Client<H, E, R>, A>>>,
  CallServices<ActionHttp.Client<H, E, R>, A> | CR
>;

type RemoteOptions<H extends ActionHttp.Any, O, Own extends Subcommands> = O &
  NoInfer<Options<H["actions"][number] | H["events"][number]>> &
  NoInfer<KnownOptions<O, RemoteKeys<Options>, H["actions"][number]>> & {
    readonly subcommands?: Own | undefined;
  };

type Remote<
  H extends ActionHttp.Any,
  O,
  Own extends Subcommands,
  E,
  R,
  CE,
  CR,
> = Command.Command<
  string,
  {},
  {},
  | Failing<
      | CE
      | CallError<
          Called<ActionHttp.Client<H, E, R>, Selected<O, H["actions"][number]>>
        >
      | WatchFailure<H, Selected<O, H["events"][number]>, E>
    >
  | Command.Error<OwnCommand<Own>>,
  | CR
  | CallServices<ActionHttp.Client<H, E, R>, Selected<O, H["actions"][number]>>
  | WatchServices<Selected<O, H["events"][number]>, R>
  | Command.Services<OwnCommand<Own>>
>;

type CallServices<M, A extends Action.Any> =
  | HttpClient.HttpClient
  | CallRequirements<Called<M, A>>;

/**
 * Project the implemented actions, every one or those `contracts` selects, as subcommands of one
 * aggregate command, each derived as `command` derives it and run in process. `commands` gives a
 * subcommand the options `command` takes, by action name; `subcommands` adds commands of your
 * own. `remote` calls a server instead. Each event type among the implementations, or each
 * `contracts` lists, adds `watch <event>`, a flag per input field and `--cursor`, printing each
 * occurrence, or a `Gap`, as one line of JSON, its `cursor` included, until it is stopped. A test
 * runs it in memory, with no process: `Command.runWith(command, { version })(args)`.
 * Guide: `docs/ActionCli.md` in this package; in an application: `examples/assistant/src/commands.ts`.
 *
 * **Gotchas**
 *
 * - Services provided on it with `Command.provide` are also built when it runs with no subcommand, before it shows its help.
 * - An event input field named `cursor` throws when `make` or `remote` is called, `--cursor` claiming its flag: rename the field.
 * - A watch's refusal, when it starts or later, or `Event.SubscriptionError`, ends the command as its `UserError`, exit 1, after the lines it printed.
 */
export function make<
  const Apps extends Served,
  const O extends Selection<ContractOf<Member<Apps>>> = {},
  const Own extends Subcommands = [],
>(
  implementations: Apps,
  options: O &
    NoInfer<Options<ContractOf<Member<Apps>>>> &
    NoInfer<
      KnownOptions<O, Options, Extract<ContractOf<Member<Apps>>, Action.Any>>
    > & {
      readonly subcommands?: Own | undefined;
    }
): Command.Command<
  string,
  {},
  {},
  | Failing<
      Effect.Error<
        | LocalCall<Apps, O>
        | LocalWatch<Member<Apps>, Extract<SelectedOf<O, Apps>, Event.Any>>
      >
    >
  | Command.Error<OwnCommand<Own>>,
  | Effect.Services<
      | LocalCall<Apps, O>
      | LocalWatch<Member<Apps>, Extract<SelectedOf<O, Apps>, Event.Any>>
    >
  | Command.Services<OwnCommand<Own>>
>;
export function make(
  implementations: Served,
  options: Options
): Command.Command<string, {}, {}, unknown, unknown> {
  const served = selectFrom(implementations, options.contracts);

  const commands =
    options.commands === undefined
      ? {}
      : checkedCommandsOf(
          options.commands,
          options.contracts === undefined
            ? served.actions
            : selectFrom(implementations, undefined).actions
        );

  return aggregateCommand(
    options.name,
    served.actions,
    commands,
    options.subcommands ?? [],
    (action, syntax) =>
      overClient(
        action,
        Action.client(implementations, { contracts: [action] }),
        syntax,
        projectedErrors(action)
      ),
    Array.map(served.events, (event) =>
      watched(
        event,
        Action.client(implementations, { contracts: [event] }),
        eventErrors(event, { error: [] })
      )
    )
  );
}

/**
 * Project the actions of an HTTP binding, every one or those `contracts` selects, as subcommands of
 * one aggregate command, derived as `make` derives them, each calling its action through
 * `ActionHttp.client` of the binding and `connection`, as `remoteCommand` does. `commands` gives
 * one the options `command` takes; `subcommands` adds commands of your own, which build the same
 * client from `connection`. Each event type of the binding, or each `contracts` lists, adds
 * `watch <event>`, as `make` adds it, watching through that client's `watch`, which reconnects as
 * `ActionHttp.client`'s does.
 * In an application: `examples/notes-service/src/commands.ts`, and for events,
 * `examples/build-events/src/commands.ts`.
 */
export function remote<
  const H extends ActionHttp.Any,
  const O extends Selection<H["actions"][number] | H["events"][number]> = {},
  const Own extends Subcommands = [],
  CE = never,
  CR = never,
>(
  binding: H,
  options: RemoteOptions<H, O, Own> &
    Connecting<HttpClientError.HttpClientError, never, CE, CR>
): Remote<
  H,
  O,
  Own,
  HttpClientError.HttpClientError,
  never,
  NoInfer<CE>,
  NoInfer<CR>
>;
export function remote<
  const H extends ActionHttp.Any,
  const O extends Selection<H["actions"][number] | H["events"][number]>,
  const Own extends Subcommands,
  E,
  R,
  CE = never,
  CR = never,
>(
  binding: H,
  options: RemoteOptions<H, O, Own> & Connecting<E, R, CE, CR>
): Remote<H, O, Own, E, R, NoInfer<CE>, NoInfer<CR>>;
export function remote(
  binding: ActionHttp.Any,
  options: Options & Connecting<unknown, unknown, unknown, unknown>
): Command.Command<string, {}, {}, unknown, unknown> {
  const { contracts } = options;
  const client = connected(binding, options.connection);

  if (contracts !== undefined) {
    assertHeld(notHeld.byBinding, contracts, [
      ...binding.actions,
      ...binding.events,
    ]);
  }

  const commands = checkedCommandsOf(options.commands, binding.actions);

  return aggregateCommand(
    options.name,
    contracts === undefined
      ? binding.actions
      : Array.filter(binding.actions, (action) => contracts.includes(action)),
    commands,
    options.subcommands ?? [],
    (action, syntax) =>
      overClient(action, client, syntax, bindingErrors(action, binding)),
    Array.map(
      contracts === undefined
        ? binding.events
        : Array.filter(binding.events, (event) => contracts.includes(event)),
      (event) => watched(event, client, eventErrors(event, binding))
    )
  );
}

/**
 * A program whose stdout carries only its results, such as a CLI feeding scripts or an MCP
 * subprocess, applied last, before `NodeRuntime.runMain`: the default logger of every layer
 * provided within writes to stderr, and a failure `runMain` would report on stdout, such as a
 * defect, a success that does not encode or a failure of a layer the host provides, is reported
 * on stderr instead, once. A command's own failure, which `Command.run` has printed, is not
 * reported again. The exit code is the one `runMain` gives: the failure's
 * `Runtime.errorExitCode`, 1 by default, or 130 for an interruption.
 *
 * **Gotchas**
 *
 * - It moves the default logger only: a host layer's `Console` output, the global `console.log`, and a logger writing through `Console.log` such as `Logger.consoleJson`, still reach stdout; log JSON with `Logger.withConsoleError(Logger.formatJson)`.
 */
export const logToStderr = <A, E, R>(
  self: Effect.Effect<A, E, R>
): Effect.Effect<A, never, R> =>
  self.pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) {
        return Effect.interrupt;
      }

      const squashed = Cause.squash(cause);

      const reportedDefectKeepingCause = Object.assign(
        new Error("Reported on stderr", { cause }),
        {
          [Runtime.errorReported]: false,
          [Runtime.errorExitCode]: Runtime.getErrorExitCode(squashed),
        }
      );

      return Effect.andThen(
        Runtime.getErrorReported(squashed)
          ? Effect.logError(cause)
          : Effect.void,
        Effect.die(reportedDefectKeepingCause)
      );
    }),
    Effect.provideService(Logger.LogToStderr, true)
  );
