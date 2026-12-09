import {
  Array as Arr,
  Effect,
  Function,
  Layer,
  Predicate,
  Schema,
} from "effect";
import type { Scope, Context } from "effect";

import { authorizerOf } from "./authorizer.js";
import type { Deferred, ErasedAuthorizer } from "./authorizer.js";
import { Anyone, assertCaller } from "./caller.js";
import { codecOf } from "./codec.js";
import type { Codec, CodecOf, Fields, NoInput } from "./codec.js";
import { assertDistinctTags, errorList, projectedErrors } from "./declared.js";
import type {
  Handlers as ErasedHandlers,
  Handling,
  WrittenHandler,
} from "./dispatch.js";
import type { BuiltIn, Refusal } from "./errors.js";
import { Idempotency, keepingAnswers } from "./idempotency.js";
import { actionEntry, Implementation } from "./implementation.js";
import type {
  Authorize,
  BuildError,
  BuildServices,
  Protected,
} from "./implementation.js";
import { memoized, projected } from "./memo.js";
import { assertKnown, assertName, assertOnce } from "./names.js";
import type { ReportingOf } from "./progress.js";
import { provideServed, selectFrom } from "./serving.js";
import type { Member, Served } from "./serving.js";
import { elementOf } from "./stream.js";
import type { Answer } from "./stream.js";

export type {
  AnyImplementation,
  Authorize,
  BuildError,
  BuildServices,
  Implementation,
} from "./implementation.js";

export { client } from "./client.js";

export type { Client, ClientOptions, Watch } from "./client.js";

export { Anyone } from "./caller.js";

export { Stream } from "./stream.js";

export type { StreamOf } from "./stream.js";

/**
 * How the action's tool presents itself over MCP, in MCP's own names; every field is optional
 * and none enforces anything. A hint left out is MCP's default, but `destructiveHint`, which is
 * `false` for a read-only action. `readOnlyHint` is not one: it is always the contract's
 * `readOnly`, so a tool cannot say otherwise than its contract.
 */
export interface Mcp {
  /** The tool's display name, `annotations.title`, beside its name. */
  readonly title?: string | undefined;
  /**
   * `annotations.destructiveHint`, meaningful for a write only. Left out, a write is listed as
   * destructive, MCP's default: state `false` for one that only adds, MCP's "only additive
   * updates". One that replaces, removes or interrupts, such as an edit or a restart, stays
   * destructive, an update of a stored flag such as "read" included.
   */
  readonly destructiveHint?: boolean | undefined;
  /** `annotations.idempotentHint`, meaningful for a write only. */
  readonly idempotentHint?: boolean | undefined;
  /** `annotations.openWorldHint`: whether the tool reaches entities outside its own domain. */
  readonly openWorldHint?: boolean | undefined;
  /** The tool's `_meta`, JSON such as an MCP App's UI resource, sent as given. */
  readonly _meta?: { readonly [key: string]: Schema.Json } | undefined;
}

export {
  BuiltIn,
  Forbidden,
  InvalidInput,
  type Issue,
  Refusal,
  Unauthenticated,
  Unavailable,
  isUnavailable,
} from "./errors.js";

export { Image } from "./media.js";

export { Idempotency, layerIdempotency } from "./idempotency.js";

/** What `make` needs to define an action. */
export interface Options {
  /**
   * Who may call the action: `Action.Anyone`, or the identity service a caller must have,
   * which every surface enforces whether or not the handler reads it. Required: an action that
   * names no caller is not public. A remote surface gets the identity by authenticating the
   * request; on a local surface the host provides it.
   *
   * **Gotchas**
   *
   * - Declare the identity as a `Context.Service`, in a contract file, apart from its verifier.
   * - One identity per action, and every protected action one remote surface serves names the same one; a tenant is a request-time requirement of the handler, not a second identity.
   * - No surface provides a public action an identity: an action whose answer depends on the caller is protected.
   * - Never provide an identity at startup, to a surface's layer: a call no authentication reaches, a public action's or a local surface's, runs as that identity, and the types do not stop it.
   */
  readonly caller:
    | typeof Anyone
    | (Context.Key<unknown, unknown> & {
        readonly defaultValue?: "An identity is a Context.Service, not a Context.Reference";
      });
  /** A model reads it beside the tool; a CLI prints it in `--help`. */
  readonly description: string;
  /**
   * A schema or struct fields. Omit, or give `{}`, for an action without arguments. A field's
   * `description` annotation is what a model reads in a tool's listing and a flag's help in a CLI.
   *
   * **Gotchas**
   *
   * - Never `Schema.Struct({})` for no arguments: it accepts any value but `null` and `undefined`, and MCP refuses it as a tool's input. Omit `input`: the action then takes `{}`.
   * - A field callers may omit is `Schema.optional`: on the wire `null` is also accepted and read as left out, as a tool's schema lists, while a typed client refuses `null`. `Schema.optionalKey` takes omission alone; `Schema.NullOr` keeps `null` as a value.
   * - A field with a decoding default, `Schema.withDecodingDefault`, is still required in a typed client's argument, whose type is the decoded one; the argument itself may be left out only when every field has one, as `{}` then encodes.
   * - An input that is a class encodes only its instances: a typed client given a plain object fails with `InvalidInput`, `Expected <Class>`.
   * - A `Schema.makeFilter` check adds nothing to a tool's listed input schema, and `Schema.isPattern` its `pattern` only for a RegExp with the `u` flag: say such a rule in the field's `description`, annotated before the check, since after a custom one it is lost too.
   */
  readonly input?: Codec | Fields | undefined;
  /**
   * A schema or struct fields, or `Action.Stream(element)` for an action answering a stream of
   * elements. Omit for an action that returns nothing, `Schema.Void`; what each surface answers
   * is on its `layer`, `layerHttp`, `runStdio`, `make` or `command`. A top-level field whose
   * schema is `Action.Image` is a media field: see `Action.Image`.
   */
  readonly success?: Codec | Fields | undefined;
  /**
   * A schema or struct fields: what the handler reports while it runs, through its second
   * argument's `progress`, before it answers. Omit for an action that reports nothing; the
   * handler then takes its input alone. A client's call takes `onProgress` after the input;
   * how each surface carries progress is on `ActionHttp.layer`, `ActionRpc.make`,
   * `ActionMcp.layerHttp`, `ActionToolkit.make` and `ActionCli.command`.
   *
   * **Gotchas**
   *
   * - Progress is a snapshot to show, not an event to count: values a caller falls behind on are dropped, the oldest first, while the answer never is.
   * - A value breaking the schema is the call's defect, as an answer breaking `success` is.
   * - A caller's `onProgress` that fails or dies is logged as a warning, and the call goes on and answers: the handler is never interrupted for it.
   * - In process, `Action.client`, the toolkit and a local command hand `onProgress` each value as reported, checked by the schema and never encoded: a value with no JSON form reaches them, and is the call's defect on a surface sending JSON.
   * - A value the caller's `progress` schema cannot decode, where client and server differ, is logged and dropped by MCP's client; RPC's and HTTP's clients decode it with the response, so the call fails with a `SchemaError`, `onProgress` given or not.
   */
  readonly progress?: Codec | Fields | undefined;
  /**
   * The declared failures: one schema, or a list of them, as `HttpApiEndpoint` takes them;
   * each keeps its own HTTP status annotation, the third argument of
   * `Schema.TaggedError<NoteNotFound>()("NoteNotFound", { id: Schema.String }, { httpApiStatus: 404 })`.
   * Defaults to none. A handler fails only with these and the built-in errors; every client
   * decodes each as a typed value.
   *
   * **Gotchas**
   *
   * - Over HTTP a declared error answers with its `httpApiStatus`, 422 without one; what the other surfaces answer is on their `layerHttp`, `runStdio`, `layer`, `make` or `command`.
   * - Two schemas sharing a `_tag` throw at `make`, `error _tag "<tag>" names two error schemas`, or at a binding's `make`, `binding of "<name>"`, for one of its errors against the action's or the authentication's; the message says the fix.
   * - A schema reached twice, listed again, through a union or `Schema.suspend`, is one schema; a union is its members unless it has its own `httpApiStatus`, checks or a transformation, so each member's `_tag` is checked against every other error's.
   * - Errors without a `_tag` are told apart by their other fields, the first that decodes winning: a failure an earlier schema also accepts is decoded as that one.
   * - An entry that is a `Schema.suspend` whose thunk reads a `const` declared further down throws a `ReferenceError` at `make`, which reads every `_tag` when called: declare the error first.
   * - A failure the schemas reject, undeclared or breaking a check, is the call's defect on every surface, beside the `SchemaError` saying why; a class error built with `disableChecks` is accepted and fails to encode instead.
   */
  readonly error?: Codec | readonly Codec[] | undefined;
  /**
   * Whether the action leaves its resource unchanged. Required: an action nobody classified
   * is the one a reviewer must check. An implementation's `authorize` may read it, and MCP's
   * `readOnlyHint` is it; the library itself authorizes nothing with it. Derive authorization
   * from it, never from an `mcp` hint: changing an action's `readOnly` then changes who may
   * call it.
   */
  readonly readOnly: boolean;
  /** How the action's tool presents itself over MCP, and on a native Toolkit's tools. */
  readonly mcp?: Mcp;
  /**
   * The input field, a string, holding the call's idempotency key: a call repeated with the key
   * and the same input is answered as the first was, its handler run once, on every surface, as
   * the key travels with the input. The caller makes the key at random for the call it means,
   * and sends it again on each retry; a call without it runs as any other. What is answered
   * again is kept by `Action.Idempotency`, which an implementation of the action requires at
   * startup: provide `Action.layerIdempotency`, or `Stored.layerIdempotency` over a
   * `SqlClient`, as a cluster entity does over its own database.
   *
   * **Gotchas**
   *
   * - Kept are an answer and a failure the action declares or a built-in one; a defect, an interruption and a declared failure whose status is 408, 429, 500, 502, 503 or 504 are not, and the call runs again when retried: at least once, not exactly once.
   * - A repeat with the key and another input fails with `InvalidInput`, naming the key: the key stands for one call, and a record's keys in another order are the same input.
   * - A repeat while the first runs waits for its answer, in the same server, traced as an `Idempotency.wait` span; two servers sharing a store run both, the later answer kept.
   * - A repeat answers without the progress the first reported.
   * - An answer kept before a deployment changed `success` or an error schema, so that it no longer decodes, is ignored: the call runs again.
   * - An action answering `Action.Stream` throws at `make`: an answer is kept whole.
   * - A key is each caller's own only on a surface with an authentication, by its `principal`: a public action's callers, and every caller over `Action.client`, `ActionToolkit` or the CLI, share one key space, so another sending it with the same input is given the answer, as a model filling the field in may: make it at random, never from the input.
   */
  readonly idempotencyKey?: string | undefined;
}

type UnknownMcp<O> = O extends { readonly mcp?: infer H }
  ? Exclude<H extends unknown ? keyof H : never, keyof Mcp>
  : never;

interface KnownMcp<O> {
  readonly mcp?: { readonly [K in UnknownMcp<O>]: never };
}

type StringFields<I> = {
  readonly [F in keyof I]-?: I[F] extends string | undefined ? F : never;
}[keyof I] &
  string;

type KnownKey<O> = O extends { readonly idempotencyKey: infer K extends string }
  ? K extends StringFields<SchemaOf<O, "input", typeof NoInput>["Type"]>
    ? unknown
    : {
        readonly idempotencyKey: K & {
          readonly "~": "idempotencyKey names a string field of the input";
        };
      }
  : unknown;

type KeyOf<O> = O extends { readonly idempotencyKey: infer K extends string }
  ? K
  : undefined;

type ErrorMembers<G> = G extends ReadonlyArray<infer E> ? E : G;

type OnlyOptions<O> = {
  readonly [
    K in Exclude<O extends unknown ? keyof O : never, keyof Options>
  ]: never;
};

type Rules<O> = Options extends O
  ? unknown
  : OnlyOptions<O> & KnownMcp<O> & KnownKey<O>;

type OptionOf<O, K extends keyof Options, Default> = O extends unknown
  ? K extends keyof O
    ? | Exclude<O[K], undefined>
      | ({} extends Pick<O, K>
          ? Default
          : undefined extends O[K]
            ? Default
            : never)
    : Default
  : never;

type SchemaOf<
  O,
  K extends "input" | "success",
  Default extends Codec,
> = CodecOf<Extract<OptionOf<O, K, Default>, Codec | Fields>>;

type ProgressOf<O> = [
  Extract<OptionOf<O, "progress", never>, Codec | Fields>,
] extends [never]
  ? undefined
  : CodecOf<Extract<OptionOf<O, "progress", never>, Codec | Fields>>;

type ErrorSchemasOf<O> = ReadonlyArray<
  ErrorMembers<Extract<OptionOf<O, "error", []>, Codec | readonly Codec[]>>
>;

/**
 * A pure contract: schemas and transport metadata, bound to handlers by `implement`. Its
 * `name`, `input`, `success`, `error` and `readOnly` are public: reuse them, as in
 * `Schema.Array(SaveLink.input)`.
 */
export interface Action<
  Name extends string,
  Input extends Codec,
  Success extends Codec,
  ErrorSchemas extends readonly Codec[],
  ReadOnly extends boolean = boolean,
  Caller extends Options["caller"] = Options["caller"],
  Progress extends Codec | undefined = Codec | undefined,
  Key extends string | undefined = string | undefined,
> {
  readonly caller: Caller;
  readonly name: Name;
  readonly description: string;
  /**
   * The input as a schema, a `Schema.Struct` where fields were given: reuse it as it is, as in
   * `Schema.Array(action.input)`.
   */
  readonly input: Input;
  readonly success: Success;
  /** The declared failures, as a list: one given alone is a list of one. */
  readonly error: ErrorSchemas;
  /** What the handler reports while it runs, as a schema; `undefined` where none is declared. */
  readonly progress: Progress;
  readonly readOnly: ReadOnly;
  /** The `mcp` options as given, none when left out. */
  readonly mcp: Mcp;
  /** The input field holding the call's idempotency key; `undefined` where none is named. */
  readonly idempotencyKey: Key;
}

/** Any action, with its schemas erased. */
export type Any = Action<string, Codec, Codec, readonly Codec[]>;

/**
 * A list of declared errors, as an action's `error` holds it, and a binding's or an
 * authentication descriptor's: `<E extends Action.Errors>` constrains one.
 */
export type Errors = readonly Codec[];

/**
 * Receives decoded input, and what it reports progress by where `A` declares `progress`; may
 * fail only with the declared errors and the built-in ones.
 */
export type Handler<A extends Any, R = never> = (
  input: A["input"]["Type"],
  ...reporting: ReportingOf<A>
) => Answer<A["success"], A["error"][number]["Type"] | BuiltIn, R>;

/**
 * The handlers of the actions `A`, keyed by name, as `implement` takes them: what a builder
 * written apart from `implement` returns, `satisfies Action.Handlers<typeof actions>`, so its
 * handlers are typed from their contracts, as another authorizer of the same handlers needs.
 */
export type Handlers<A extends readonly Any[], R = never> = {
  readonly [Each in A[number] as Each["name"]]: Handler<Each, R>;
};

/**
 * Define an action contract: what it takes and answers, whether it changes anything, and who
 * may call it. The name is also the route segment, the client method and the tool name.
 * Guide: `docs/Action.md` in this package; in an application: `examples/notes-service/src/notes/`.
 *
 * **Gotchas**
 *
 * - A name is unique within each binding, MCP endpoint, Toolkit, CLI and client holding it; its form is in the message `Invalid action name` throws.
 * - A contract says nothing about where it is served: an HTTP or RPC binding, or a surface given `actions`, serves an action only once it is listed; MCP, a Toolkit and a CLI given implementations alone serve every action they hold.
 * - Surfaces match an implementation to a contract by object identity, never by name: implement, bind and list the one exported value. A list narrowed at run time is still typed as holding every member.
 * - In a helper whose type parameter stands for `mcp`, `make` refuses the option, since it cannot check the hints: type the parameter `Action.Mcp`, or spread a constant.
 */
export function make<const Name extends string, const O extends Options>(
  name: Name,
  options: O & NoInfer<Rules<O>>
): Action<
  Name,
  SchemaOf<O, "input", typeof NoInput>,
  SchemaOf<O, "success", typeof Schema.Void>,
  ErrorSchemasOf<O>,
  O["readOnly"],
  O["caller"],
  ProgressOf<O>,
  KeyOf<O>
>;
export function make(name: string, options: Options): Any {
  assertName(name);

  const { caller, readOnly } = options;

  assertCaller(caller);

  if (!Predicate.isBoolean(readOnly)) {
    throw new Error(
      `Invalid readOnly: ${String(readOnly)} (set true or false)`
    );
  }

  const action: Any = {
    caller,
    name,
    description: options.description,
    input: codecOf(options.input ?? {}),
    success:
      options.success === undefined ? Schema.Void : codecOf(options.success),
    error: errorList(options.error),
    progress:
      options.progress === undefined ? undefined : codecOf(options.progress),
    readOnly,
    mcp: { ...options.mcp },
    idempotencyKey: options.idempotencyKey,
  };

  if (
    action.idempotencyKey !== undefined &&
    elementOf(action.success) !== undefined
  ) {
    throw new Error(
      `Action "${name}" answers a stream, so it takes no idempotencyKey (a kept answer is whole: answer a value, or remove the key)`
    );
  }

  assertDistinctTags(`Action "${action.name}"`, projectedErrors(action));

  return action;
}

const appendErrors = <
  Name extends string,
  Input extends Codec,
  Success extends Codec,
  ErrorSchemas extends Errors,
  ReadOnly extends boolean,
  Caller extends Options["caller"],
  Progress extends Codec | undefined,
  Key extends string | undefined,
  const More extends Errors,
>(
  action: Action<
    Name,
    Input,
    Success,
    ErrorSchemas,
    ReadOnly,
    Caller,
    Progress,
    Key
  >,
  more: More
): Action<
  Name,
  Input,
  Success,
  readonly [...ErrorSchemas, ...More],
  ReadOnly,
  Caller,
  Progress,
  Key
> => {
  const error: readonly [...ErrorSchemas, ...More] = [...action.error, ...more];
  const appended = { ...action, error };

  assertDistinctTags(`Action "${action.name}"`, projectedErrors(appended));

  return appended;
};

/**
 * `action` with the errors `more` declared after its own, as if `make` had been given them in
 * `error`: its handler may fail with them, and every surface answers and every client decodes
 * them. For errors a module adds to the actions it serves, such as a proxy's or a store's,
 * whose contracts are written elsewhere: `pipe(action, Action.withErrors([Throttled]))`, or
 * `Action.withErrors(action, [Throttled])`.
 *
 * **Gotchas**
 *
 * - It returns a new contract with the same name: implement, bind and list the value it returns, since surfaces match a contract by identity; the original and the copy in one surface are one name held twice.
 * - A `_tag` that `more` shares with the action's own errors or a built-in one throws as `make` throws for one `error` list: reuse the one schema value, which is declared once.
 */
export const withErrors: {
  <const More extends Errors>(
    more: More
  ): <
    Name extends string,
    Input extends Codec,
    Success extends Codec,
    ErrorSchemas extends Errors,
    ReadOnly extends boolean,
    Caller extends Options["caller"],
    Progress extends Codec | undefined,
    Key extends string | undefined,
  >(
    action: Action<
      Name,
      Input,
      Success,
      ErrorSchemas,
      ReadOnly,
      Caller,
      Progress,
      Key
    >
  ) => Action<
    Name,
    Input,
    Success,
    readonly [...ErrorSchemas, ...More],
    ReadOnly,
    Caller,
    Progress,
    Key
  >;
  <
    Name extends string,
    Input extends Codec,
    Success extends Codec,
    ErrorSchemas extends Errors,
    ReadOnly extends boolean,
    Caller extends Options["caller"],
    Progress extends Codec | undefined,
    Key extends string | undefined,
    const More extends Errors,
  >(
    action: Action<
      Name,
      Input,
      Success,
      ErrorSchemas,
      ReadOnly,
      Caller,
      Progress,
      Key
    >,
    more: More
  ): Action<
    Name,
    Input,
    Success,
    readonly [...ErrorSchemas, ...More],
    ReadOnly,
    Caller,
    Progress,
    Key
  >;
} = Function.dual(2, appendErrors);

/**
 * `actions` keyed by name, each its exact contract: `byName(actions).getUser`, its schemas
 * where a test or a mock reads them, and its types where a helper takes a name,
 * `(typeof contracts)[K]["input"]["Type"]`, which resolves under a generic `K` where
 * `Extract` over the list does not. The list is typed by its members, as every surface types
 * one. A name held twice is refused, as a surface refuses it.
 */
export function byName<const Actions extends readonly Any[]>(
  actions: Actions
): { readonly [A in Actions[number] as A["name"]]: A };
export function byName(actions: readonly Any[]): {
  readonly [name: string]: Any;
} {
  assertOnce("action", actions);

  return Object.fromEntries(actions.map((action) => [action.name, action]));
}

type Target = Any | readonly Any[];

type TakesNoAuthorize<T extends Target> = [Protected<ActionsOf<T>>] extends [
  never,
]
  ? unknown
  : "A protected action takes { authorize }: your rule, or Action.allowAll";

type ActionsOf<T extends Target> = T extends readonly Any[]
  ? T[number]
  : Extract<T, Any>;

type NamesOf<T extends Target> = ActionsOf<T>["name"];

type KeepsAnswers<T extends Target> = [
  Extract<ActionsOf<T>, { readonly idempotencyKey: string }>,
] extends [never]
  ? never
  : Idempotency;

type InferenceAnchor<R> = { readonly "~list": R };

type Single<T extends Target, R> = T extends Any
  ? (
      input: T["input"]["Type"],
      ...reporting: ReportingOf<T>
    ) => Answer<T["success"], T["error"][number]["Type"] | BuiltIn, R>
  : InferenceAnchor<R>;

type Several<T extends Target, RequestServices> = {
  readonly [K in keyof RequestServices]: K extends NamesOf<T>
    ? Handler<Extract<ActionsOf<T>, { readonly name: K }>, RequestServices[K]>
    : never;
};

type HandlersOf<T extends Target, R, RequestServices> =
  | Single<T, R>
  | Several<T, RequestServices>;

type Implemented<
  T extends Target,
  RequestServices,
  R,
  EX,
  RX,
  RA,
  EAX,
  RAX,
> = Implementation<
  ActionsOf<T>,
  {
    readonly [K in NamesOf<T>]: Exclude<
      T extends readonly Any[] ? RequestServices[K & keyof RequestServices] : R,
      Scope.Scope
    >;
  },
  Deferred<EX>,
  Deferred<Exclude<RX, Scope.Scope> | KeepsAnswers<T>>,
  Exclude<RA, Scope.Scope>,
  Deferred<EAX>,
  Deferred<Exclude<RAX, Scope.Scope>>
>;

type Built = ErasedHandlers<unknown> | WrittenHandler<unknown>;

/** Every authenticated caller may call a protected action. */
export const allowAll: Authorize<Any> = () => Effect.void;

/**
 * Bind handlers to contracts, behind authorization: one action and its handler, or a list of
 * actions and a record of handlers keyed by action name, given directly or built by an Effect
 * whose services are startup requirements, while what a handler yields is a request-time
 * requirement. `authorize` is required when the list holds a protected contract and runs only
 * for those. Each call runs in a span named after the action, covering authorization, the
 * handler and call cleanup, with `action.name` and `action.read_only` on it and its logs;
 * credential verification and input decoding run before it, response encoding after it.
 *
 * **Gotchas**
 *
 * - A builder runs once per layer graph, however many surfaces serve its implementation; two `implement` calls are two builders, even of one builder Effect.
 * - What the builder yields is shared by every call; what a handler yields is resolved per call, as the caller must be. A builder yielding the caller is refused where the server is launched.
 * - Each call has a scope of its own: a resource that must outlive a call is the builder's.
 * - Pass the builder to `implement` itself: through `.pipe(...)` or a wrapper such as `Effect.withSpan`, an `Effect.fn` handler it returns takes an `any` input. A builder written apart returns its record `satisfies Action.Handlers<typeof actions>`.
 * - A record holds one own function per action of the list and no other key, or `implement` throws, a builder's when its layer builds; an inherited method does not count.
 * - Calling the function you passed to `implement` skips authorization and the codecs: call the implementation through `Action.client`.
 * - What a plain `authorize` yields is a request-time requirement of every surface; to read a store once, make `authorize` an Effect that yields it and returns the function.
 * - An authorizer fails only with `Unauthenticated` or `Forbidden`; a limit callers should see, such as a rate limit, is the handler's, declared in the action's `error`.
 * - A declared error, `Unauthenticated` and `Forbidden` included, ends the action span without failing it and names its `_tag` in `error.type` (`_OTHER` without one); a defect or an interruption fails it, as does a span the error passes through on its way out, such as a named `Effect.fn` or an `ActionRpc` server span.
 */
export function implement<
  const T extends Target,
  RequestServices extends (T extends readonly Any[]
    ? { readonly [K in NamesOf<T>]: unknown }
    : never),
  R = never,
  EX = never,
  RX = never,
  RA = never,
  EAX = never,
  RAX = never,
>(
  actions: T,
  handlers:
    | HandlersOf<T, R, RequestServices>
    | Effect.Effect<HandlersOf<T, R, RequestServices>, EX, RX>,
  options: [Protected<ActionsOf<T>>] extends [never]
    ? | { readonly authorize?: "A public-only target takes no authorize" }
      | undefined
    : {
        // Inline, not a generic alias: through one, TypeScript 7.1 infers no `RA` from a built
        // rule declared apart, https://github.com/microsoft/TypeScript/issues/64757
        readonly authorize:
          | ((
              contract: Protected<ActionsOf<T>>
            ) => Effect.Effect<void, Refusal, RA>)
          | Effect.Effect<
              (
                contract: Protected<ActionsOf<T>>
              ) => Effect.Effect<void, Refusal, RA>,
              EAX,
              RAX
            >;
      }
): Implemented<T, RequestServices, R, EX, RX, RA, EAX, RAX>;
export function implement<
  const T extends Target,
  RequestServices extends (T extends readonly Any[]
    ? { readonly [K in NamesOf<T>]: unknown }
    : never),
  R = never,
  EX = never,
  RX = never,
>(
  actions: T & TakesNoAuthorize<T>,
  handlers:
    | HandlersOf<T, R, RequestServices>
    | Effect.Effect<HandlersOf<T, R, RequestServices>, EX, RX>
): Implemented<T, RequestServices, R, EX, RX, never, never, never>;
export function implement(
  actions: Target,
  handlers: Built | Effect.Effect<Built, unknown, unknown>,
  options?: { readonly authorize?: ErasedAuthorizer<Any> }
): Implementation<Any, {}, unknown, unknown, unknown, unknown, unknown> {
  const listed = Arr.ensure(actions);
  const names = listed.map((action) => action.name);

  assertOnce("action", listed);

  const authorizer = authorizerOf(
    { singular: "action", module: "Action" },
    listed.some((action) => action.caller !== Anyone),
    options?.authorize
  );

  const pairWithActions = (built: Built): readonly Handling[] => {
    const handlersByName: ErasedHandlers<unknown> = Predicate.isFunction(built)
      ? Object.fromEntries(
          Array.isArray(actions) ? [] : listed.map(({ name }) => [name, built])
        )
      : built;

    assertKnown(
      "handlers",
      Object.keys(handlersByName),
      names,
      "remove it, or list its action"
    );

    const bound = listed.flatMap((action) => {
      const handle = Object.hasOwn(handlersByName, action.name)
        ? handlersByName[action.name]
        : undefined;

      return Predicate.isFunction(handle) ? [handle] : [];
    });

    const missing = names.filter(
      (name) =>
        !Predicate.isFunction(
          Object.hasOwn(handlersByName, name) ? handlersByName[name] : undefined
        )
    );

    if (missing.length > 0) {
      throw new Error(
        `Missing handlers: ${missing.join(", ")} (return the handler for one action, or a record with an own function per listed action)`
      );
    }

    return bound.map((handle): Handling => [handle]);
  };

  const paired = Effect.isEffect(handlers)
    ? Effect.map(handlers, pairWithActions)
    : Effect.succeed(pairWithActions(handlers));

  const recorded = listed.some((action) => action.idempotencyKey !== undefined)
    ? Effect.zipWith(paired, Effect.service(Idempotency), (written, store) =>
        written.map(([handle], index): Handling => [
          handle,
          keepingAnswers(Arr.getUnsafe(listed, index), store),
        ])
      )
    : paired;

  const shared = memoized(recorded);

  return new Implementation(
    listed.map((action, index) =>
      actionEntry(
        action,
        projected(shared, (handled) =>
          Effect.sync(() => Arr.getUnsafe(handled, index))
        ),
        authorizer
      )
    )
  );
}

/**
 * The builders of `implementations`, as one layer providing nothing. Surfaces build them
 * themselves, once per layer graph, but routes under `HttpRouter.serve` or `Testing.layer`
 * are built in a graph of their own, sharing nothing they build: provided above the server and
 * its siblings, it runs each builder once, with the services it is given, for every surface but
 * `ActionEntity.layer`, each of whose entity ids builds its own.
 *
 * **Gotchas**
 *
 * - It builds every implementation it is given, those no surface serves included, so it owes their startup services.
 * - A job merged beside `HttpRouter.serve` with no `Action.layer` above both shares the server's build only when its own side builds first, which depends on timing: put the job inside the layer the server serves, or provide this layer above both.
 * - Do not wrap a server in `Layer.fresh`: two servers already share no build. It is for two surfaces in one graph that must each have a build of their own; provide what they share, authentication included, outside it.
 */
export function layer<const Apps extends Served>(
  implementations: Apps
): Layer.Layer<never, BuildError<Member<Apps>>, BuildServices<Member<Apps>>>;
export function layer(
  implementations: Served
): Layer.Layer<never, unknown, unknown> {
  return Layer.empty.pipe(
    provideServed(selectFrom(implementations, undefined).entries)
  );
}
