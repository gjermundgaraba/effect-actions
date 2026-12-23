import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import { Effect, Layer } from "effect";

import { CurrentCaller } from "../../src/identity/Identity.js";
import type { Member, Operator } from "../../src/identity/Identity.js";
import { demoMembers } from "../../src/identity/members.js";
import { Permissions } from "../../src/identity/permissions.js";
import { tasks } from "../../src/tasks/handlers.js";
import { TaskStore } from "../../src/tasks/store.js";

const as = (caller: Member | Operator) =>
  Effect.provideService(CurrentCaller, caller);

const operator: Operator = { kind: "operator", id: "root" };

const services = Layer.mergeAll(TaskStore.layerMemory, Permissions.layerMemory);

describe("tasks, in process", () => {
  it.effect("records which caller added a task, a member or the operator", () =>
    Effect.gen(function* () {
      const client = yield* Action.client(tasks);

      yield* client
        .addTask({ title: "Book the venue", assignee: "ada" })
        .pipe(as(demoMembers.ada));
      yield* client
        .addTask({ title: "Send invitations", assignee: "grace" })
        .pipe(as(operator));

      const { tasks: listed } = yield* client
        .listTasks()
        .pipe(as(demoMembers.grace));

      expect(listed.map(({ id, addedBy }) => [id, addedBy])).toStrictEqual([
        ["1", "ada"],
        ["2", "root"],
      ]);
      expect(
        yield* client
          .listTasks({ assignee: "grace" })
          .pipe(as(demoMembers.grace))
      ).toMatchObject({
        tasks: [{ title: "Send invitations" }],
      });
    }).pipe(Effect.provide(services))
  );
});
