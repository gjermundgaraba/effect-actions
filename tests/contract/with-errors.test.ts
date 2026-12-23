import { describe, expect, it } from "@effect/vitest";
import { Effect, pipe, Schema } from "effect";

import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as Testing from "../../src/testing/Testing.js";

class Missing extends Schema.TaggedError<
  Missing,
  { readonly brand: unique symbol }
>()("NotFound", { id: Schema.String }, { httpApiStatus: 404 }) {}

class Offline extends Schema.TaggedError<
  Offline,
  { readonly brand: unique symbol }
>()("Offline", {}, { httpApiStatus: 503 }) {}

const Lookup = Action.make("lookup", {
  description: "Lookup",
  readOnly: true,
  caller: Action.Anyone,
  input: { id: Schema.String },
  success: Schema.String,
  error: Missing,
});

describe("Action.withErrors", () => {
  it.effect(
    "lets the handler fail with an added error, which a surface answers and its client decodes",
    () =>
      Effect.gen(function* () {
        const Proxied = pipe(Lookup, Action.withErrors([Offline]));

        const app = Action.implement(Proxied, ({ id }) =>
          id === "down" ? Effect.fail(new Offline()) : Effect.succeed(id)
        );

        const Http = ActionHttp.make([Proxied]);

        const remote = yield* ActionHttp.client(Http).pipe(
          Effect.provide(Testing.layer(ActionHttp.layer(Http, app)))
        );

        expect(yield* remote.lookup({ id: "up" })).toBe("up");
        expect(
          yield* Effect.flip(remote.lookup({ id: "down" }))
        ).toBeInstanceOf(Offline);
      })
  );
});
