import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, Layer, References } from "effect";

import { demoMembers } from "../../src/identity/members.js";
import { issues } from "../../src/issues/handlers.js";
import { IssueNotFound } from "../../src/issues/Issues.js";
import { IssueStore } from "../../src/issues/store.js";
import { limiter } from "../../src/memory.js";
import { as } from "../support/as.js";

const services = Layer.mergeAll(IssueStore.layerMemory, limiter);

describe("issues, in process", () => {
  it.effect("keeps each workspace's issues its own", () =>
    Effect.gen(function* () {
      const client = yield* Action.client(issues);

      const issue = yield* client
        .createIssue({ title: "Crash", body: "On save." })
        .pipe(as("ada"));

      expect(issue).toMatchObject({ id: "ACME-1", status: "open" });
      expect(yield* client.listIssues().pipe(as("linus"))).toStrictEqual({
        issues: [{ id: "ACME-1", title: "Crash", status: "open" }],
      });
      expect(yield* client.listIssues().pipe(as("grace"))).toStrictEqual({
        issues: [],
      });
      expect(
        yield* Effect.flip(client.getIssue({ id: issue.id }).pipe(as("grace")))
      ).toStrictEqual(new IssueNotFound({ id: "ACME-1" }));
    }).pipe(Effect.provide(services))
  );

  it.effect("keeps both of two comments made at once", () =>
    Effect.gen(function* () {
      const store = yield* IssueStore;
      const { workspace } = demoMembers.ada;

      const { id } = yield* store.create(workspace, {
        title: "Crash",
        body: "",
      });

      yield* Effect.forEach(
        ["One", "Two"],
        (text) => store.comment(workspace, id, { author: "ada", text }),
        { concurrency: "unbounded" }
      ).pipe(Effect.provideService(References.MaxOpsBeforeYield, 3));

      expect((yield* store.get(workspace, id)).comments).toHaveLength(2);
    }).pipe(Effect.provide(services))
  );
});
