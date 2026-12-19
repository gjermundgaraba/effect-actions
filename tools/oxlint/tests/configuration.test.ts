import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

const Report = Schema.Struct({
  diagnostics: Schema.Array(
    Schema.Struct({
      code: Schema.optional(Schema.String),
      message: Schema.String,
      filename: Schema.String,
    })
  ),
});

const decodeReport = Schema.decodeUnknownSync(Schema.fromJsonString(Report));

const root = fileURLToPath(new URL("../../../", import.meta.url));

const probe = path.join(
  root,
  "tools/oxlint/tests",
  `probe-${process.pid}-${Date.now()}`
);

const openSwitch = `export const label = (kind: string) => {
  switch (kind) {
    case "a": { return 1; }

    default: { return 2; }
  }
};
`;

const cases = [
  {
    name: "imports public project modules under their own namespace",
    files: {
      "src/contract/Event.ts": "export const name = 'changed';\n",
      "src/contract/named.ts":
        'import { name } from "./Event.js";\n\nexport const label = name.toUpperCase();\n',
      "src/http/alias.ts":
        'import * as E from "../contract/Event.js";\n\nexport const label = E.name;\n',
      "packages/auth/src/auth/named.ts":
        'import type { Errors } from "@gjermundgaraba/effect-actions/Action";\n\nexport type Failures = Errors;\n',
      "packages/better-auth/package.json": JSON.stringify({
        name: "@gjermundgaraba/effect-actions-better-auth",
        type: "module",
        exports: { "./BetterAuth": "./src/better-auth/BetterAuth.ts" },
      }),
      "packages/better-auth/src/better-auth/BetterAuth.ts":
        "export interface Instance { readonly name: string }\n",
      "packages/better-auth/src/auth/provider.ts":
        'import type { Instance } from "@gjermundgaraba/effect-actions-better-auth/BetterAuth";\n\nexport type Provider = Instance;\n',
      "src/contract/private.ts": "export const count = 1;\n",
      "src/contract/allowed.ts": [
        'import { isString } from "effect/Predicate";',
        'import * as Event from "./Event.js";',
        'import { count } from "./private.js";',
        "export const known = isString(Event.name) && count > 0;",
      ].join("\n\n"),
      "packages/auth/src/auth/allowed.ts":
        'import type * as Action from "@gjermundgaraba/effect-actions/Action";\n\nexport type Failures = Action.Errors;\n',
    },
    findings: [
      "packages/auth/src/auth/named.ts: effect-actions(import-modules-as-namespaces)",
      "packages/better-auth/src/auth/provider.ts: effect-actions(import-modules-as-namespaces)",
      "src/contract/named.ts: effect-actions(import-modules-as-namespaces)",
      "src/http/alias.ts: effect-actions(import-modules-as-namespaces)",
    ],
  },
  {
    name: "checks presence on the Option and permits conversion at a boundary",
    files: {
      "src/contract/read.ts": [
        'import { Option } from "effect";',
        "const maybeValue = Option.some<undefined | string>(undefined);",
        "const value = Option.getOrUndefined(maybeValue);",
        "export const missing = value === undefined;",
      ].join("\n\n"),
      "packages/auth/src/auth/check.ts": [
        'import { getOrNull, some } from "effect/Option";',
        'export const found = getOrNull(some("Ada")) !== null;',
      ].join("\n\n"),
      "src/contract/allowed.ts": [
        'import { Option } from "effect";',
        'const maybeName = Option.some("Ada");',
        "export const present = Option.isSome(maybeName);",
        "export const wire = Option.getOrNull(maybeName);",
        "export const optional = Option.getOrUndefined(maybeName);",
        "export const check = (name: string | undefined) => name === undefined;",
      ].join("\n\n"),
      "src/contract/local.ts":
        "const Option = { getOrUndefined: (value?: string) => value };\n\nexport const missing = Option.getOrUndefined() === undefined;\n",
    },
    findings: [
      "packages/auth/src/auth/check.ts: effect-actions(represent-missing-lookups-explicitly)",
      "src/contract/read.ts: effect-actions(represent-missing-lookups-explicitly)",
    ],
  },
  {
    name: "names fields taken from local types with unknown in place of a type argument",
    files: {
      "src/contract/options.ts":
        "export interface Options<A> { readonly onDone?: (value: A) => void }\n",
      "src/contract/job.ts": [
        "export class Job<A> { declare readonly done: (value: A) => boolean; declare readonly value: A }",
        'export const finish = (done: Job<unknown>["done"]) => done("ok");',
      ].join("\n\n"),
      "src/contract/send.ts": [
        'import type { Job } from "./job.js";',
        'import type { Options } from "./options.js";',
        'export const send = (done: Options<unknown>["onDone"]) => done?.("sent");',
        'export const finish = (done: Job<unknown>["done"]) => done("ok");',
      ].join("\n\n"),
      "packages/auth/src/auth/notify.ts": [
        "type Call<A> = Partial<{ readonly onSuccess: (value: A) => boolean }>;",
        'export const notify = (done: NonNullable<Call<unknown>["onSuccess"]>) => done("ok");',
      ].join("\n\n"),
      "src/contract/allowed.ts": [
        'import type { Option } from "effect/Option";',
        'import type { Options } from "./options.js";',
        "interface Box<A> { readonly Type: A; readonly Service: A }",
        'export type Done = Options<unknown>["onDone"];',
        'export const send = <A>(done: Options<A>["onDone"], value: A) => done?.(value);',
        'export const show = (tag: Option<unknown>["_tag"]) => tag.toLowerCase();',
        'export const read = (box: Box<unknown>["Service"]): Box<unknown>["Type"] => box;',
      ].join("\n\n"),
    },
    findings: [
      "packages/auth/src/auth/notify.ts: effect-actions(prefer-direct-types)",
      "src/contract/job.ts: effect-actions(prefer-direct-types)",
      "src/contract/send.ts: effect-actions(prefer-direct-types)",
      "src/contract/send.ts: effect-actions(prefer-direct-types)",
    ],
  },
  {
    name: "keeps variant constructors qualified while allowing guards and matchers",
    files: {
      "src/contract/state.ts": [
        'import { Data } from "effect";',
        'type State = { _tag: "Ready" } | { _tag: "Busy"; task: string };',
        "const State = Data.taggedEnum<State>();",
        "const { Busy: start, $is } = State;",
        'export const active = $is("Busy")(start({ task: "write" }));',
        "export const reset = State.Ready;",
      ].join("\n\n"),
      "packages/auth/src/auth/reason.ts": [
        'import { taggedEnum } from "effect/Data";',
        'type Reason = { _tag: "Denied" } | { _tag: "Unavailable" };',
        "const { Denied } = taggedEnum<Reason>();",
        "export const refused = Denied();",
      ].join("\n\n"),
      "src/contract/allowed.ts": [
        'import { Data } from "effect";',
        'type State = { _tag: "Ready" } | { _tag: "Busy" };',
        "const State = Data.taggedEnum<State>();",
        "export const { $is, $match } = State;",
        "export const initial = State.Ready();",
        "const buttons = { Ready: () => State.Ready() };",
        "export const { Ready } = buttons;",
      ].join("\n\n"),
    },
    findings: [
      "packages/auth/src/auth/reason.ts: effect-actions(qualify-variant-constructors)",
      "src/contract/state.ts: effect-actions(qualify-variant-constructors)",
      "src/contract/state.ts: effect-actions(qualify-variant-constructors)",
    ],
  },
  {
    name: "uses a variant guard only when the typed union provides one",
    files: {
      "src/contract/state.ts": [
        'import { Data } from "effect";',
        'type State = { _tag: "Ready" } | { _tag: "Busy"; task: string };',
        "declare const initial: State;",
        'export const initiallyReady = initial._tag === "Ready";',
        "const State = Data.taggedEnum<State>();",
        'export const ready = (state: State) => state._tag === "Ready";',
        'export const busy = State.$is("Busy");',
        'export const wire = (state: { _tag: string }) => state._tag === "Ready";',
      ].join("\n\n"),
      "packages/auth/src/auth/reason.ts": [
        'import { taggedEnum } from "effect/Data";',
        'type Reason = { _tag: "Denied" } | { _tag: "Unavailable" };',
        "export const Reason = taggedEnum<Reason>();",
        'export const retry = (reason: Reason) => reason._tag !== "Denied";',
      ].join("\n\n"),
      "src/contract/allowed.ts": [
        'type State = { _tag: "Ready" } | { _tag: "Busy" };',
        'export const ready = (state: State) => state._tag === "Ready";',
      ].join("\n\n"),
    },
    findings: [
      "packages/auth/src/auth/reason.ts: effect-actions(prefer-union-variant-guards)",
      "src/contract/state.ts: effect-actions(prefer-union-variant-guards)",
    ],
  },
  {
    name: "uses constructors for returned variants of local tagged unions",
    files: {
      "src/contract/state.ts": [
        'import { Data } from "effect";',
        'type State = { _tag: "Idle" } | { _tag: "Busy"; task: string };',
        "const State = Data.taggedEnum<State>();",
        'export const start = (task: string): State => ({ _tag: "Busy", task });',
        "export const stop = (): State => State.Idle();",
      ].join("\n\n"),
      "packages/auth/src/auth/error.ts": [
        'type Reason = { _tag: "Denied" } | { _tag: "Unavailable" };',
        'export const reason = (denied: boolean): Reason | undefined => {\n  if (denied) {\n    return { _tag: "Denied" };\n  }\n};',
      ].join("\n\n"),
      "src/contract/allowed.ts": [
        'type Wire = { _tag?: "Pending" } | { _tag: "Sent"; id: string };',
        'export const sent = (id: string): Wire => ({ _tag: "Sent", id });',
        'interface Frame { _tag: "Progress"; value: number }',
        'export const frame = (value: number): Frame => ({ _tag: "Progress", value });',
        'export const raw = (value: number) => ({ _tag: "Progress", value });',
      ].join("\n\n"),
      "tests/sample.ts": [
        'type State = { _tag: "Idle" } | { _tag: "Busy"; task: string };',
        'export const start = (task: string): State => ({ _tag: "Busy", task });',
      ].join("\n\n"),
    },
    findings: [
      "packages/auth/src/auth/error.ts: effect-actions(derive-tagged-constructors)",
      "src/contract/state.ts: effect-actions(derive-tagged-constructors)",
    ],
  },
  {
    name: "reports a repeated return type once per tagged match",
    files: {
      "src/contract/method.ts": [
        'import { Data } from "effect";',
        "type State = Data.TaggedEnum<{ Idle: { since: number }; Busy: { task: string }; Done: { elapsed: number } }>;",
        "const State = Data.taggedEnum<State>();",
        "export const label = State.$match({ Idle: (): string => 'idle', Busy: (): string => 'busy', Done: (): string => 'done' });",
      ].join("\n\n"),
      "packages/auth/src/auth/result.ts": [
        'import { Effect, Match as M } from "effect";',
        'type Result = { _tag: "Yes" } | { _tag: "No" };',
        "export const read = (result: Result) => M.valueTags(result, { Yes: (): Effect.Effect<number> => Effect.succeed(1), No: (): Effect.Effect<\n  number\n> => Effect.succeed(0) });",
      ].join("\n\n"),
      "src/contract/allowed.ts": [
        'import { Match } from "effect";',
        'type Result = { _tag: "Yes" } | { _tag: "No" };',
        "export const read = Match.typeTags<Result, number>()({ Yes: () => 1, No: () => 0 });",
        "export const mixed = Match.typeTags<Result>()({ Yes: (): number => 1, No: (): string => 'no' });",
        "export const flags = { yes: (): number => 1, no: (): number => 0 };",
      ].join("\n\n"),
    },
    findings: [
      "packages/auth/src/auth/result.ts: effect-actions(constrain-match-results-once)",
      "src/contract/method.ts: effect-actions(constrain-match-results-once)",
    ],
  },
  {
    name: "names Effect Option bindings once and leaves unwrapped values and fields alone",
    files: {
      "src/contract/created.ts":
        'import { Option as O } from "effect";\n\nconst user = O.some("Ada");\n\nexport const found = O.isSome(user);\n',
      "src/contract/consumed.ts":
        'import { Option } from "effect";\n\nconst read = () => Option.some(1);\n\nconst count = read();\n\nexport const value = Option.getOrUndefined(count);\n',
      "packages/auth/src/auth/read.ts":
        'import type { Option } from "effect/Option";\n\nexport const show = (item: Option<string>) => item._tag;\n',
      "src/contract/allowed.ts": [
        'import { Array, Option } from "effect";',
        "",
        "export interface Item { readonly name?: string; readonly id: Option.Option<string> }",
        "",
        "const maybeFirst = Array.findFirst([1, 2], (n) => n > 0);",
        "",
        "export const first = Option.getOrUndefined(maybeFirst);",
        "",
        "export const positive = Array.findFirst<number>((n) => n > 0);",
        "",
        "export const label = Option.getOrElse(() => 'unknown');",
        "",
        "export const present: (input: unknown) => boolean = (input) => Option.isOption(input) && Option.isSome(input);",
      ].join("\n"),
      "src/contract/local.ts":
        "const Option = { some: (n: number) => [n] };\n\nexport const list = Option.some(1);\n",
      "tests/sample.ts":
        'import { Option } from "effect";\n\nexport const user = Option.some("Ada");\n',
    },
    findings: [
      "packages/auth/src/auth/read.ts: effect-actions(name-option-bindings-maybe)",
      "src/contract/consumed.ts: effect-actions(name-option-bindings-maybe)",
      "src/contract/created.ts: effect-actions(name-option-bindings-maybe)",
    ],
  },
  {
    name: "prefers Effect helpers for array methods in library code",
    files: {
      "src/contract/items.ts":
        "export const next = (xs: readonly number[]) => xs.map((n) => n + 1);\n",
      "packages/auth/src/auth/keys.ts":
        "export const first = (xs: string[]) => xs.find((key) => key !== '');\n",
      "src/contract/allowed.ts":
        'import { Array } from "effect";\n\nexport const next = (xs: readonly number[]) => Array.map(xs, (n) => n + 1);\n',
      "tests/sample.ts":
        "export const next = (xs: readonly number[]) => xs.map((n) => n + 1);\n",
    },
    findings: [
      "packages/auth/src/auth/keys.ts: effecttsgo(prefer-effect-array)",
      "src/contract/items.ts: effecttsgo(prefer-effect-array)",
    ],
  },
  {
    name: "rejects even exhaustive switches in library code",
    files: {
      "src/contract/closed.ts": `export const label = (kind: "a" | "b") => {
  switch (kind) {
    case "a": { return 1; }

    case "b": { return 2; }
  }
};
`,
      "packages/auth/src/auth/open.ts": openSwitch,
      "tests/sample.ts": openSwitch,
    },
    findings: [
      "packages/auth/src/auth/open.ts: effect-actions(dispatch-unions-exhaustively)",
      "src/contract/closed.ts: effect-actions(dispatch-unions-exhaustively)",
    ],
  },
  {
    name: "counts Effect steps without treating constructors as transformations",
    files: {
      "src/contract/chain.ts":
        'import { Option } from "effect";\n\nexport const result = (maybeX: Option.Option<number>) => maybeX.pipe(Option.map((n) => n + 1)).pipe(Option.getOrUndefined);\n',
      "src/contract/mixed.ts":
        'import { Option } from "effect";\n\nexport const result = (maybeX: Option.Option<number>) => Option.map(maybeX, (n) => n + 1).pipe(Option.map((n) => n * 2), Option.getOrUndefined);\n',
      "src/contract/nested.ts":
        'import { Array } from "effect";\n\nexport const visible = (xs: readonly number[]) => Array.map(Array.filter(xs, (x) => x > 0), (x) => x + 1);\n',
      "src/contract/single.ts":
        'import { Stream as S } from "effect";\n\nexport const head = (stream: S.Stream<string>) => stream.pipe(S.runHead);\n',
      "packages/auth/src/auth/one.ts":
        'import { pipe as apply, Option } from "effect";\n\nexport const next = (maybeX: Option.Option<number>) => apply(maybeX, Option.map((n) => n + 1));\n',
      "src/contract/allowed.ts": [
        'import { Effect, Option, Schema } from "effect";',
        "",
        "export const rows = Schema.optional(Schema.Array(Schema.Unknown));",
        "",
        "export const next = (x: number) => Option.map(Option.some(x), (n) => n + 1);",
        "",
        "export const result = (maybeX: Option.Option<number>) => maybeX.pipe(Option.map((n) => n + 1), Option.getOrUndefined);",
        "",
        "export const loaded = Effect.gen(function* () {",
        "  const value = yield* Effect.succeed(1);",
        "",
        "  return value + 1;",
        "}).pipe(Effect.orDie);",
        "",
      ].join("\n"),
      "examples/single.ts":
        'import { Stream } from "effect";\n\nexport const head = (stream: Stream.Stream<string>) => stream.pipe(Stream.runHead);\n',
    },
    findings: [
      "packages/auth/src/auth/one.ts: effect-actions(choose-pipes-by-step-count)",
      "src/contract/chain.ts: effecttsgo(unnecessary-pipe-chain)",
      "src/contract/mixed.ts: effect-actions(choose-pipes-by-step-count)",
      "src/contract/nested.ts: effect-actions(choose-pipes-by-step-count)",
      "src/contract/single.ts: effect-actions(choose-pipes-by-step-count)",
    ],
  },
  {
    name: "keeps Effect module names distinct from native values in library code",
    files: {
      "src/contract/named.ts":
        'import { Array as Arr } from "effect";\n\nexport const first = Arr.head;\n',
      "packages/auth/src/auth/namespace.ts":
        'import * as R from "effect/Record";\n\nexport const fields = R.keys({ a: 1 });\n',
      "src/contract/native.ts":
        "export const check = (value: unknown) => Number.isFinite(value);\n",
      "src/contract/allowed.ts": [
        'import { Array, Option as O } from "effect";',
        "",
        "export const first = (items: readonly string[]) => O.getOrNull(Array.head(items));",
        "",
        "export const check = (value: unknown) => globalThis.Number.isFinite(value);",
        "",
        "export const local = (String: (n: number) => string) => String(1);",
        "",
        "export type Values = Record<string, Array<number>>;",
        "",
        'export const key: unique symbol = Symbol("key");',
        "",
      ].join("\n"),
      "tests/sample.ts":
        'import { Array as Arr } from "effect";\n\nexport const fixture = Arr.map([1], String);\n',
    },
    findings: [
      "packages/auth/src/auth/namespace.ts: effect-actions(keep-effect-import-names)",
      "src/contract/named.ts: effect-actions(keep-effect-import-names)",
      "src/contract/native.ts: eslint(no-restricted-globals)",
    ],
  },
  {
    name: "reports empty and nonempty array checks and leaves counts alone",
    files: {
      "src/contract/empty.ts":
        "export const empty = (items: readonly string[]) => items.length === 0;\n",
      "packages/auth/src/auth/nonempty.ts":
        "export const nonempty = (items: readonly string[]) => items.length > 0;\n",
      "src/contract/at-least-one.ts":
        "export const atLeastOne = (items: readonly string[]) => items.length >= 1;\n",
      "src/contract/allowed.ts": [
        'import { Array } from "effect";',
        "",
        "export const one = (items: readonly string[]) => items.length === 1;",
        "",
        "export const many = (items: readonly string[]) => items.length > 1;",
        "",
        'export const first = (items: readonly string[]): string => Array.isReadonlyArrayNonEmpty(items) ? items[0] : "";',
        "",
      ].join("\n"),
      "tests/sample.ts":
        "export const fixture = (items: readonly string[]) => items.length === 0;\n",
    },
    findings: [
      "packages/auth/src/auth/nonempty.ts: effect-actions(prefer-effect-array-helpers)",
      "src/contract/at-least-one.ts: effect-actions(prefer-effect-array-helpers)",
      "src/contract/empty.ts: effect-actions(prefer-effect-array-helpers)",
    ],
  },
  {
    name: "recognizes named Effect conversions without reporting positional filters or unrelated matches",
    files: {
      "src/contract/array.ts":
        'import { Option as O } from "effect";\n\nexport const items = O.match({ onNone: () => [], onSome: (n: number) => [n] });\n',
      "src/contract/nullable.ts":
        'import { Option } from "effect";\n\nexport const title = Option.match(Option.some("A"), { onNone: () => null, onSome: (s) => s.length });\n',
      "src/contract/optional.ts":
        'import { match } from "effect/Option";\n\nexport const optional = match({ onNone: () => undefined, onSome: (n: number) => n });\n',
      "packages/auth/src/auth/effect.ts":
        'import { Effect, Result } from "effect";\n\nexport const convert = Result.match({ onFailure: (e: Error) => Effect.fail(e), onSuccess: Effect.succeed });\n',
      "src/contract/record.ts":
        'import { Array } from "effect";\n\nexport const fields = Object.fromEntries(Array.filter(Object.entries({ a: 1 }), ([key]) => key !== "b"));\n',
      "src/contract/allowed.ts": [
        'import { Array, Effect, Option, Result } from "effect";',
        "",
        "export const first = Object.fromEntries(Array.filter(Object.entries({ a: 1 }), (_, index) => index === 0));",
        "",
        "export const pair = Option.match({ onNone: () => [], onSome: (n: number) => [n, n] });",
        "",
        "export const log = Result.match({ onFailure: Effect.fail, onSuccess: Effect.log });",
        "",
      ].join("\n"),
      "tests/sample.ts":
        'export const fixture = Object.fromEntries(Object.entries({ a: 1 }).filter(([key]) => key !== "b"));\n',
    },
    findings: [
      "packages/auth/src/auth/effect.ts: effect-actions(use-named-combinators)",
      "src/contract/array.ts: effect-actions(use-named-combinators)",
      "src/contract/nullable.ts: effect-actions(use-named-combinators)",
      "src/contract/optional.ts: effect-actions(use-named-combinators)",
      "src/contract/record.ts: effect-actions(use-named-combinators)",
    ],
  },
  {
    name: "keeps mutations of captured state and input objects out of inline predicates",
    files: {
      "src/contract/cache.ts":
        'import { filter as keep } from "effect/Array";\n\nexport class Cache {\n  readonly seen = new Set<number>();\n\n  select(ids: readonly number[]) {\n    return keep(ids, (id) => this.seen.delete(id));\n  }\n}\n',
      "src/contract/count.ts":
        "import { Array } from 'effect';\n\nlet count = 0;\n\nexport const maybeFirst = Array.findFirst([1, 2], () => {\n  count += 1;\n\n  return count > 1;\n});\n",
      "src/contract/items.ts":
        "import { Array } from 'effect';\n\nexport const active = Array.filter([{ active: false }], (item) => {\n  item.active = true;\n\n  return item.active;\n});\n",
      "packages/auth/src/auth/seen.ts":
        'import { Array } from "effect";\n\nconst seen = new Set<number>();\n\nexport const found = Array.some([1, 2], (id) => seen.delete(id));\n',
      "src/contract/allowed.ts": [
        'import { Array, HashSet, Option as O } from "effect";',
        "",
        "const seen = new Set<number>();",
        "",
        "export const maybeRemove = O.some((id: number) => seen.delete(id));",
        "",
        "export const known = Array.every([1, 2], (id) => seen.has(id));",
        "",
        "export const selected = Array.filter([1, 2], (id) => {\n  let local = id;\n\n  local += 1;\n\n  return local > 2;\n});",
        "",
        "export const contains = Array.some([1, 2], (id) => HashSet.has(HashSet.add(HashSet.empty<number>(), id), 1));",
        "",
      ].join("\n"),
      "tests/sample.ts":
        "const seen = new Set<number>();\n\nexport const fixture = [1, 2].some((id) => seen.delete(id));\n",
    },
    findings: [
      "packages/auth/src/auth/seen.ts: effect-actions(no-predicate-mutation)",
      "src/contract/cache.ts: effect-actions(no-predicate-mutation)",
      "src/contract/count.ts: effect-actions(no-predicate-mutation)",
      "src/contract/items.ts: effect-actions(no-predicate-mutation)",
    ],
  },
  {
    name: "flags flatMap only when the callback keeps or drops the original item",
    files: {
      "src/contract/positive.ts":
        "import { Array } from 'effect';\n\nexport const positive = (xs: readonly number[]) => Array.flatMap(xs, (x) => x > 0 ? [x] : []);\n",
      "packages/auth/src/auth/negative.ts":
        "import { Array } from 'effect';\n\nexport const negative = (xs: readonly number[]) => Array.flatMap(xs, (x) => x >= 0 ? [] : [x]);\n",
      "src/contract/allowed.ts": [
        'import { Array } from "effect";',
        "",
        "export const indices = (xs: readonly number[]) => Array.flatMap(xs, (x, i) => x > 0 ? [i] : []);",
        "",
        "export const repeated = (xs: readonly number[]) => Array.flatMap(xs, (x) => x > 0 ? [x, x] : []);",
        "",
      ].join("\n"),
      "tests/sample.ts":
        "export const fixture = (xs: readonly number[]) => xs.flatMap((x) => x > 0 ? [x] : []);\n",
    },
    findings: [
      "packages/auth/src/auth/negative.ts: effect-actions(prefer-filter)",
      "src/contract/positive.ts: effect-actions(prefer-filter)",
    ],
  },
  {
    name: "rejects literal failure reasons only for Effect APIs in library code",
    files: {
      "src/contract/send.ts":
        'import { Effect as Fx } from "effect";\n\nexport const failed = Fx.fail("offline" as const);\n',
      "src/contract/parse.ts":
        'import { Result } from "effect";\n\nexport const refused = Result.fail(false);\n',
      "packages/auth/src/auth/read.ts":
        'import * as Stream from "effect/Stream";\n\nexport const missing = Stream.fail(-1);\n',
      "packages/auth/src/auth/check.ts":
        'import { fail as reject } from "effect/Effect";\n\nexport const invalid = (id: string) => reject(`Invalid ${id}`);\n',
      "src/contract/allowed.ts": [
        'import { Cause, Effect } from "effect";',
        "",
        'export const cause = Cause.fail("offline");',
        "",
        'export const refused = Effect.fail({ _tag: "Refused" });',
        "",
        'export const defect = Effect.die("bug");',
        "",
        "export const signal = Effect.fail(undefined);",
        "",
        "export const local = (Stream: { readonly fail: (code: number) => string }) => Stream.fail(1);",
        "",
      ].join("\n"),
      "tests/sample.ts":
        'import { Effect } from "effect";\n\nexport const fixture = Effect.fail("offline");\n',
    },
    findings: [
      "packages/auth/src/auth/check.ts: effect-actions(no-literal-failures)",
      "packages/auth/src/auth/read.ts: effect-actions(no-literal-failures)",
      "src/contract/parse.ts: effect-actions(no-literal-failures)",
      "src/contract/send.ts: effect-actions(no-literal-failures)",
    ],
  },
  {
    name: "requires names for repeated primitive arguments after the subject in each library",
    files: {
      "src/contract/send.ts":
        "export const send = (id: number, key: string, at: number, body: string) => ({ id, key, at, body });\n",
      "packages/auth/src/auth/retry.ts":
        "export default function retry(id: string, since: number, at: number) { return { id, since, at }; }\n",
      "src/contract/flags.ts":
        "export const flags = function (id: string, dryRun: boolean, force: boolean = dryRun) { return { id, dryRun, force }; };\n",
      "src/contract/allowed.ts": [
        "export const tag = (id: string, key: string, at: number) => ({ id, key, at });",
        "",
        "export const send = (id: number, { key, body }: { readonly key: string; readonly body: string }) => ({ id, key, body });",
        "",
        "export const callbacks = [(id: number, a: string, b: string) => ({ id, a, b })];",
        "",
        "export const format: (id: number, a: string, b: string) => string = (id: number, a: string, b: string) => `${id}/${a}/${b}`;",
        "",
      ].join("\n"),
      "src/contract/overloaded.ts": [
        "export function route(id: number, a: string, b: string): number;",
        "export function route(id: number, a: string, b: string, c: string): string;",
        "export function route(id: number, a: string, b: string, c?: string) { return c === undefined ? id : `${a}/${b}/${c}`; }",
        "",
      ].join("\n"),
      "examples/send.ts":
        "export const send = (id: number, a: string, b: string) => ({ id, a, b });\n",
    },
    findings: [
      "packages/auth/src/auth/retry.ts: effect-actions(named-parameters)",
      "src/contract/flags.ts: effect-actions(named-parameters)",
      "src/contract/send.ts: effect-actions(named-parameters)",
    ],
  },
  {
    name: "rejects module mocking through the repository's test import",
    files: {
      "users.ts": "export const users = 1;\n",
      "spy.test.ts":
        "import { vi } from '@effect/vitest';\n\nexport const spy = vi.fn<() => void>();\n",
      "mock.test.ts":
        "import { vi } from '@effect/vitest';\n\nvi.mock(import('./users.js'));\n",
    },
    findings: ["mock.test.ts: vitest(no-restricted-vi-methods)"],
  },
  {
    name: "reports an unused disable directive as an error",
    files: {
      "used.ts": [
        "// oxlint-disable-next-line eqeqeq -- Probe of a justified directive.",
        "export const same = (a: number, b: number): boolean => a == b;",
        "",
      ].join("\n"),
      "unused.ts": [
        "// oxlint-disable-next-line eqeqeq -- Probe of a stale directive.",
        "export const same = (a: number, b: number): boolean => a === b;",
        "",
      ].join("\n"),
    },
    findings: [
      "unused.ts: Unused oxlint-disable directive (no problems were reported).",
    ],
  },
  {
    name: "reports every relative import in source but the allowed forms",
    files: {
      "documented.ts": "export const documented = 1;\n",
      "src/contract/Action.ts":
        "/** A contract. */\nexport const action = 1;\n",
      "src/contract/named.ts":
        'export { make } from "@gjermundgaraba/effect-actions/Action";\n',
      "src/contract/outside.ts": 'export { server } from "../mcp/server.js";\n',
      "src/contract/public.ts": 'export { mcp } from "../mcp/ActionMcp.js";\n',
      "src/contract/spelled.ts": 'export { action } from "././Action.js";\n',
      "src/mcp/ActionMcp.ts": "export const mcp = 1;\n",
      "src/authentication/provider.ts": "export const provider = 1;\n",
      "src/http/allowed.ts": [
        'export { action } from "../contract/Action.js";',
        "",
        'export { mcp } from "../mcp/ActionMcp.js";',
        "",
        'export { provider } from "../authentication/provider.js";',
        "",
      ].join("\n"),
      "src/http/named.ts":
        'export { make } from "@gjermundgaraba/effect-actions/Action";\n',
      "src/http/outside.ts":
        'export { documented } from "../../documented.js";\n',
      "src/http/hidden.ts": 'export { server } from "../mcp/server.js";\n',
      "src/http/slashed.ts": 'export { mcp } from "../mcp//ActionMcp.js";\n',
      "src/http/spelled.ts": 'export { mcp } from "./../mcp/ActionMcp.js";\n',
      "src/mcp/server.ts": "export const server = 1;\n",
    },
    findings: [
      "src/contract/named.ts: eslint(no-restricted-imports)",
      "src/contract/outside.ts: eslint(no-restricted-imports)",
      "src/contract/public.ts: eslint(no-restricted-imports)",
      "src/contract/spelled.ts: eslint(no-restricted-imports)",
      "src/http/hidden.ts: eslint(no-restricted-imports)",
      "src/http/named.ts: eslint(no-restricted-imports)",
      "src/http/outside.ts: eslint(no-restricted-imports)",
      "src/http/slashed.ts: eslint(no-restricted-imports)",
      "src/http/spelled.ts: eslint(no-restricted-imports)",
    ],
  },
  {
    name: "reports a workspace package's relative import into the core's source",
    files: {
      "src/contract/Action.ts":
        "/** A contract. */\nexport const contract = 1;\n",
      "packages/auth/src/contract/Contract.ts":
        "/** A contract. */\nexport const contract = 1;\n",
      "packages/auth/src/auth/allowed.ts":
        'export { contract } from "../contract/Contract.js";\n',
      "packages/auth/src/auth/core.ts":
        'export { contract } from "../../../../src/contract/Action.js";\n',
    },
    findings: ["packages/auth/src/auth/core.ts: eslint(no-restricted-imports)"],
  },
] as const;

let reported: ReadonlyArray<{
  readonly directory: string;
  readonly finding: string;
}> = [];

describe("the Oxlint configuration", () => {
  beforeAll(() => {
    for (const [index, { files }] of cases.entries()) {
      for (const [name, source] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(probe, `${index}`, name)), {
          recursive: true,
        });
        writeFileSync(path.join(probe, `${index}`, name), source);
      }
    }

    const { stdout } = spawnSync("vp", ["lint", "--format", "json", probe], {
      cwd: root,
      env: { ...process.env, LINT_PROBE: "1" },
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });

    reported = decodeReport(stdout.slice(stdout.indexOf("{"))).diagnostics.map(
      (diagnostic) => {
        const [directory = "", ...file] = path
          .relative(probe, path.resolve(root, diagnostic.filename))
          .split(path.sep);

        return {
          directory,
          finding: `${file.join("/")}: ${diagnostic.code ?? diagnostic.message}`,
        };
      }
    );
  });

  afterAll(() => {
    rmSync(probe, { recursive: true, force: true });
  });

  it.each(
    cases.map(({ name, findings }, index) => ({ name, findings, index }))
  )("$name", ({ findings, index }) => {
    expect(
      reported
        .flatMap(({ directory, finding }) =>
          directory === `${index}` ? [finding] : []
        )
        .toSorted()
    ).toStrictEqual(findings);
  });
});
