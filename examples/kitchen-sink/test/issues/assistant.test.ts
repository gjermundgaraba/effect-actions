import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, Layer, Stream } from "effect";

import { CurrentMember } from "../../src/identity/Identity.js";
import { demoMembers } from "../../src/identity/members.js";
import { layer, toolkit } from "../../src/issues/assistant.js";
import { memory } from "../../src/memory.js";

const services = layer.pipe(Layer.provideMerge(memory));

describe("the assistant's tools", () => {
  it.effect(
    "offers the listed actions alone, and runs `authorize` for a call made by hand",
    () =>
      Effect.gen(function* () {
        const tools = yield* toolkit;

        expect(Object.keys(tools.tools)).toStrictEqual([
          "listIssues",
          "getIssue",
          "commentOnIssue",
          "closeIssue",
        ]);

        const refused = yield* tools
          .handle("closeIssue", { id: "ACME-1" })
          .pipe(
            Effect.flatMap(Stream.runCollect),
            Effect.provideService(CurrentMember, demoMembers.linus)
          );

        expect(
          refused.map(({ isFailure, result }) => [isFailure, result])
        ).toStrictEqual([
          [true, new Action.Forbidden({ scopes: ["issues:write"] })],
        ]);
      }).pipe(Effect.provide(services))
  );
});
