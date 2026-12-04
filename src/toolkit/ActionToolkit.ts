import { Effect, Predicate, Schema, SchemaGetter } from "effect";
import type { Context, Layer } from "effect";
import { Prompt, Tool, Toolkit } from "effect/ai";

import type * as Action from "../contract/Action.js";
import type { Codec } from "../contract/codec.js";
import { projectedErrors } from "../contract/declared.js";
import type { BuiltIns } from "../contract/errors.js";
import { hintsOf } from "../contract/hints.js";
import {
  acquire,
  actionKind,
  answeringWhole,
  Implementation,
  select,
  toList,
} from "../contract/implementation.js";
import type {
  ActionOf,
  AnyImplementation,
  BuildServices,
  BuildError,
  Holding,
  Known,
  Member,
  Offered,
  OptionalUnless,
  RequestOf,
  SelectedOf,
  ServedActions,
  Serving,
  ErasedValue,
} from "../contract/implementation.js";
import { liftedFrom, liftOf } from "../contract/lift.js";
import type { Lifted } from "../contract/lift.js";
import { assertOnce, heldOnce } from "../contract/names.js";
import { progressSink } from "../contract/progress.js";
import { provideServed } from "../contract/serving.js";
import { toolSuccessOf } from "../contract/stream.js";
import type { ToolSuccess } from "../contract/stream.js";

type NativeTool<A extends Action.Any, R> = Tool.Tool<
  A["name"],
  {
    readonly parameters: Schema.toCodecJson<A["input"]>;
    readonly success: A["progress"] extends Codec
      ? Schema.toCodecJson<
          Schema.Union<
            readonly [ProgressOf<A["progress"]>, ToolSuccess<A["success"]>]
          >
        >
      : Schema.toCodecJson<ToolSuccess<A["success"]>>;
    readonly failure: Schema.toCodecJson<
      Schema.Union<ReadonlyArray<A["error"][number] | BuiltIns>>
    >;
    readonly failureMode: "return";
  },
  R
>;

type ToolFor<App, Listed extends Action.Any> = App extends unknown
  ? Serving<App, Listed> extends infer A extends Action.Any
    ? A extends Action.Any
      ? NativeTool<A, RequestOf<App, A>>
      : never
    : never
  : never;

/**
 * Native tools bound to their action implementations: a native `Toolkit` and the layer of
 * its handlers, for `LanguageModel`, `Toolkit.merge` or `handle`. Tools belong to their
 * implementations: the `layer` of a `make` call serves the tools it selected in any `toolkit`
 * of the same implementations, while two implementations never run each other's handlers,
 * even with tools of one name.
 *
 * **Gotchas**
 *
 * - Two `make` calls of one implementation share their handlers: their `layer`s, given different startup services and provided together, serve both toolkits with one of them; use separate implementations for separate services.
 * - Another implementation's `layer` with tools of the same names type-checks, and the first call dies with Effect's `Cannot read properties of undefined (reading 'context')`: provide the `layer` the same `make` returned.
 * - `handle(name, arguments)` on `yield* toolkit` takes the JSON a model sends; its handler starts when `handle` runs, so the caller is provided around the whole `handle(...).pipe(Effect.flatMap(Stream.runCollect))`, never around the stream alone.
 */
export interface Tools<T extends Record<string, Tool.Any>, E, R> {
  /**
   * The native toolkit: its `tools` are the definitions, by name, with schemas, hints and approval.
   */
  readonly toolkit: Toolkit.Toolkit<T>;
  /** Acquires handlers once in the layer scope; handler requirements remain at invocation. */
  readonly layer: Layer.Layer<Tool.HandlersFor<T>, E, R>;
}

/**
 * One call of a tool, as `needsApproval` receives it: its action's name, the action, and
 * the call's decoded input.
 */
export type ToolCall<A extends Action.Any = Action.Any> = A extends Action.Any
  ? {
      readonly name: A["name"];
      readonly action: A;
      readonly input: A["input"]["Type"];
    }
  : never;

/** How `make` projects its tools, the actions `A`. */
export interface Options<A extends Action.Any> {
  /**
   * The actions that are tools, among the implementations' actions: `[GetUser, RenameUser]`.
   * Each keeps its implementation's authorization and builder. Defaults to every action of them,
   * one added to an implementation later included.
   */
  readonly actions?: readonly A[] | undefined;
  /**
   * Whether a model's call needs approval before it runs: a boolean, or an Effect of one, for
   * each call, with Effect's native approval context. `LanguageModel` asks for approval
   * instead of calling the tool when it is `true`, and when the Effect fails, so a policy that
   * cannot be read asks; a defect, a throw included, ends the turn as Effect's own does. The
   * Effect runs in the caller's context and requires nothing, so it reads the caller with
   * `Effect.serviceOption`. Defaults to none.
   *
   * **Gotchas**
   *
   * - `call` ranges over every action of the implementations, whatever `actions` lists: check `call.name` to narrow `action` and `input`.
   * - Approval authorizes nothing, which stays `authorize`'s, and only a model's turn asks for it: `handle` and `ActionMcp` never do.
   */
  readonly needsApproval?: (
    call: ToolCall<A>,
    context: Tool.NeedsApprovalContext
  ) => boolean | Effect.Effect<boolean, unknown>;
}

const annotateIfGiven = <I, S>(
  tool: Tool.Any,
  key: Context.Key<I, S>,
  value: S | undefined
) => (value === undefined ? tool : tool.annotate(key, value));

const annotateFromContract = (tool: Tool.Any, action: Action.Any) => {
  const { readOnlyHint, destructiveHint, idempotentHint, openWorldHint } =
    hintsOf(action);

  const { title, _meta } = action.mcp;

  const hinted = tool
    .annotate(Tool.Readonly, readOnlyHint)
    .annotate(Tool.Destructive, destructiveHint)
    .annotate(Tool.Idempotent, idempotentHint)
    .annotate(Tool.OpenWorld, openWorldHint);

  return annotateIfGiven(
    annotateIfGiven(hinted, Tool.Title, title),
    Tool.Meta,
    _meta === undefined ? undefined : { ..._meta }
  );
};

class Reported<A> {
  readonly _tag = "Progress";
  readonly value: A;

  constructor(value: A) {
    this.value = value;
  }
}

const ProgressOf = (progress: Codec) =>
  Schema.TaggedStruct("Progress", { value: progress }).pipe(
    Schema.decodeTo(
      Schema.declare(
        (input): input is Reported<unknown> => input instanceof Reported
      ),
      {
        decode: SchemaGetter.transform(({ value }) => new Reported(value)),
        encode: SchemaGetter.transform((reported) => ({
          _tag: "Progress" as const,
          value: reported.value,
        })),
      }
    )
  );

type ProgressOf<P> = P extends Codec
  ? Schema.decodeTo<
      Schema.declare<Reported<P["Type"]>>,
      Schema.TaggedStruct<"Progress", { readonly value: P }>
    >
  : never;

const jsonTextPartOf = (encoded: unknown) =>
  Prompt.textPart({
    text: Predicate.isString(encoded) ? encoded : JSON.stringify(encoded),
  });

const filePartsOf = (lifted: readonly Lifted[]) =>
  lifted.map(({ value }) =>
    Prompt.filePart({ mediaType: value.mimeType, data: value.data })
  );

const modelOutputOf = (success: Codec) => {
  const lift = liftOf(success);

  switch (lift._tag) {
    case "Plain": {
      return undefined;
    }

    case "Either": {
      const isOtherwise = Schema.is(lift.otherwise);

      const encodeOtherwise = Schema.encodeUnknownSync(
        Schema.toCodecJson(lift.otherwise)
      );

      return (result: ErasedValue): readonly Prompt.ToolModelOutputPart[] =>
        isOtherwise(result)
          ? [jsonTextPartOf(encodeOtherwise(result))]
          : filePartsOf(liftedFrom(lift.fields, result));
    }

    case "Fields": {
      const encodeRest =
        lift.rest === undefined
          ? undefined
          : Schema.encodeUnknownSync(Schema.toCodecJson(lift.rest));

      return (result: ErasedValue): readonly Prompt.ToolModelOutputPart[] => [
        ...(encodeRest === undefined
          ? []
          : [Prompt.textPart({ text: JSON.stringify(encodeRest(result)) })]),
        ...filePartsOf(liftedFrom(lift.fields, result)),
      ];
    }
  }
};

const jsonToolOf = (action: Action.Any) => {
  const success = toolSuccessOf(action.success);

  return Tool.make(action.name, {
    description: action.description,
    parameters: Schema.toCodecJson(action.input),
    success: Schema.toCodecJson(
      action.progress === undefined
        ? success
        : Schema.Union([ProgressOf(action.progress), success])
    ),
    failure: Schema.toCodecJson(Schema.Union(projectedErrors(action))),
    failureMode: "return",
    toModelOutput: modelOutputOf(success),
  });
};

type ErasedTools = Tools<Record<string, Tool.Any>, unknown, unknown>;

/**
 * Project implementations into Effect's native AI toolkit: one tool per action, keyed by its
 * name, of the listed `actions` or, without them, of every action of the implementations.
 * Startup services build `layer`; request services, the identity `authorize` reads included,
 * are provided around each turn or call the toolkit handles. Guide: `docs/ActionToolkit.md` in
 * this package; a loop served behind a route, with approval:
 * `examples/kitchen-sink/src/assistant/`.
 *
 * **Gotchas**
 *
 * - An action answering a stream, `Action.Stream`, answers its elements collected into one array once the stream ends, its tool's success that array.
 * - An action declaring `progress` streams each value as a result with `preliminary: true` before its success, its `result` `{ _tag: "Progress", value }`, so its tool's success schema is that or `success`; a model reads the success alone.
 * - An image where `Action.Image` lifts one reaches the model as a `file` part of the result's `modelOutput`, after one `text` part of the other fields' JSON when the success has any, while `result` and `encodedResult` keep it: a `Chat`'s history holds each image twice, its bytes and their base64.
 * - A provider that takes only text tool results reads each image as a placeholder, `[image/png omitted]` as `Prompt.toolModelOutputToText` writes it, so its model never sees the image.
 * - `setSuccess(…)` on a generated tool drops the mapping: the model reads the JSON again, the bytes in base64.
 * - A success is a result with `isFailure: false`, `result` the value and `encodedResult` its JSON; a declared error a result with `isFailure: true` and `result` the error, which the model reads, never a raised failure; a refusal as `Action.Unauthenticated` and `Action.Forbidden` say.
 * - Arguments that do not decode are a result with `isFailure: true` whose `result` is an `AiError` with `reason` a `ToolParameterValidationError`, never `InvalidInput`, and neither `authorize` nor the handler runs; undeclared arguments are dropped and the call runs.
 * - A defect, or a failure the action's errors reject, is the call's defect; a success or an error that does not encode fails the call with an `AiError`, `Failed to encode result for tool …`.
 */
export function make<
  const Apps extends ServedActions,
  const O extends Options<ActionOf<Member<Apps>>> = {},
>(
  implementations: Apps,
  ...options: OptionalUnless<
    O,
    Options<ActionOf<Member<Apps>>> & O & NoInfer<Known<O, Options<Action.Any>>>
  >
): Tools<
  {
    readonly [
      T in ToolFor<
        Member<Apps>,
        Offered<O, ActionOf<Member<Apps>>>
      > as T["name"]
    ]: T;
  },
  BuildError<Holding<Member<Apps>, SelectedOf<O, Apps>>, SelectedOf<O, Apps>>,
  BuildServices<Holding<Member<Apps>, SelectedOf<O, Apps>>, SelectedOf<O, Apps>>
>;
export function make(
  apps: ServedActions,
  options?: Options<Action.Any>
): ErasedTools {
  const served = select(actionKind, toList(apps), options?.actions);

  const needsApproval = options?.needsApproval;

  assertOnce(
    "tool",
    served.flatMap((app) => app.actions),
    heldOnce
  );

  const toolOf = (action: Action.Any, app: AnyImplementation) =>
    Object.assign(
      needsApproval === undefined
        ? jsonToolOf(action)
        : jsonToolOf(action).setNeedsApproval((input, context) => {
            const decided = needsApproval(
              { name: action.name, action, input },
              context
            );

            return Effect.isEffect(decided)
              ? Effect.orElseSucceed(decided, () => true)
              : decided;
          }),
      { id: `${Implementation.runKey(app)}/${action.name}` }
    );

  const toolkit = Toolkit.make(
    ...served.flatMap((app) =>
      app.actions.map((action) =>
        annotateFromContract(toolOf(action, app), action)
      )
    )
  );

  const layer = toolkit.toLayer(
    Effect.map(acquire(served, undefined), (bound) =>
      Object.fromEntries(
        bound.map(([action, handler]) => {
          const run = answeringWhole(action, handler);

          return [
            action.name,
            (
              input: ErasedValue,
              { preliminary }: Toolkit.HandlerContext<Tool.Any>
            ) =>
              run(
                input,
                progressSink((value) => preliminary(new Reported(value)))
              ),
          ];
        })
      )
    )
  );

  return {
    toolkit,
    layer: layer.pipe(provideServed(served)),
  };
}

/** A tool call a model asked to have approved, which no answer has resolved yet. */
export interface Approval {
  /** What a `tool-approval-response` names to answer it. */
  readonly approvalId: string;
  readonly toolCallId: string;
  /** The tool's name, the action's. */
  readonly name: string;
  /**
   * The call's arguments as the model sent them: show them as JSON, and decode them with
   * `Schema.toCodecJson(<action>.input)`, the tool's parameters, only where you read a field.
   */
  readonly params: unknown;
}

/**
 * The approval requests still open in a conversation's history, such as a `Chat`'s, in the
 * order they were asked: those with neither an answer nor a tool result. An answer recorded
 * without a result, as a `streamText` turn that failed while its call ran leaves it, is not
 * open: the next turn acts on it unasked, and another answer would run the call twice. A turn's
 * response lists only the requests that turn made, and the answering turn's none, so read every
 * open one here. Each names the call an answer would run, found as Effect finds it: the last
 * request with its `approvalId`, listed where it was asked, and the last call with its id.
 * Guide: `docs/ActionToolkit.md` in this package; in an application:
 * `examples/kitchen-sink/src/assistant/handlers.ts`.
 */
export const openApprovals = ({
  content: messages,
}: Prompt.Prompt): readonly Approval[] => {
  const said = messages.flatMap((message) =>
    message.role === "assistant" ? message.content : []
  );

  const told = messages.flatMap((message) =>
    message.role === "tool" ? message.content : []
  );

  const answered = new Set(
    told.flatMap((part) =>
      part.type === "tool-approval-response" ? [part.approvalId] : []
    )
  );

  const ran = new Set(
    told.flatMap((part) => (part.type === "tool-result" ? [part.id] : []))
  );

  const calls = new Map(
    said.flatMap((part) =>
      part.type === "tool-call" ? [[part.id, part] as const] : []
    )
  );

  const requests = said
    .filter((part) => part.type === "tool-approval-request")
    .filter(
      ({ approvalId }, place, all) =>
        all.findLastIndex((later) => later.approvalId === approvalId) === place
    );

  return requests.flatMap(({ approvalId, toolCallId }) => {
    const call = calls.get(toolCallId);

    return call === undefined || answered.has(approvalId) || ran.has(toolCallId)
      ? []
      : [{ approvalId, toolCallId, name: call.name, params: call.params }];
  });
};
