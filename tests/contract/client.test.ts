import { assert, describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Effect,
  Exit,
  Layer,
  Schema,
  SchemaTransformation,
  Stream,
} from "effect";

import * as Action from "../../src/contract/Action.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import { actors, CurrentActor } from "../support/app/authorization.js";
import { userActions } from "../support/app/handlers.js";
import { Users } from "../support/app/users.js";
import { defectOf } from "../support/defect.js";

const asAlice = Effect.provideService(CurrentActor, actors.alice);

const asReader = Effect.provideService(CurrentActor, actors.reader);

const acquiredAsAlice = <A, E, R>(
  call: (users: Action.Client<typeof userActions>) => Effect.Effect<A, E, R>
) =>
  Effect.flatMap(Action.client(userActions).pipe(asAlice), call).pipe(
    Effect.scoped,
    Effect.provide(Users.layerMemory)
  );

const Ping = Action.make("ping", {
  description: "Ping",
  readOnly: true,
  caller: Action.Anyone,
  success: Schema.Finite,
});

describe("Action.client", () => {
  it.effect(
    "calls each action with its input, behind its authorize, as the caller around each call",
    () =>
      Effect.gen(function* () {
        const users = yield* Action.client(userActions);

        const renamed = yield* users
          .renameUser({ id: "1", name: "Bea" })
          .pipe(asAlice);

        const refused = yield* Effect.flip(
          users.renameUser({ id: "1", name: "Cy" }).pipe(asReader)
        );

        const unchangedByRefusal = yield* users
          .getUser({ id: "1" })
          .pipe(asReader);

        const { changes } = yield* users.listChanges().pipe(asReader);

        expect(renamed).toStrictEqual({ id: "1", name: "Bea" });
        expect(refused).toBeInstanceOf(Action.Forbidden);
        expect(refused).toMatchObject({ scopes: ["users:write"] });
        expect(unchangedByRefusal).toStrictEqual({ id: "1", name: "Bea" });
        expect(changes).toStrictEqual([
          { actorId: "alice", userId: "1", name: "Bea" },
        ]);
      }).pipe(Effect.provide(Users.layerMemory))
  );

  it("reads the caller around each call, never one around its acquisition", async () => {
    const who = await Effect.runPromise(
      acquiredAsAlice((users) => users.whoAmI().pipe(asReader))
    );

    expect(who).toStrictEqual({ id: "reader", tenantId: "acme" });

    const callWithoutCaller = await Effect.runPromiseExit(
      // @ts-expect-error -- Deliberately call without a caller: the acquisition's is not the call's.
      acquiredAsAlice((users) => users.whoAmI())
    );

    assert(Exit.isFailure(callWithoutCaller));

    expect(Cause.squash(callWithoutCaller.cause)).toBeInstanceOf(
      Action.Unauthenticated
    );
  });

  it.effect(
    "refuses input that does not pass through its codec with InvalidInput, before authorize",
    () =>
      Effect.gen(function* () {
        const calls: string[] = [];

        const NonEmpty = Schema.String.check(Schema.isMinLength(1));

        const Rename = Action.make("rename", {
          description: "Rename",
          readOnly: false,
          caller: CurrentActor,
          input: { id: NonEmpty, name: NonEmpty },
          success: Schema.String,
        });

        const app = Action.implement(
          Rename,
          (input) =>
            Effect.sync(() => {
              calls.push(`handler ${JSON.stringify(input)}`);

              return input.name;
            }),
          {
            authorize: () =>
              Effect.sync(() => {
                calls.push("authorize");
              }),
          }
        );

        const widerThanInput = { id: "1", name: "Bea", admin: true };

        const client = yield* Action.client(app);

        const invalid = yield* Effect.flip(
          client.rename({ id: "", name: "" }).pipe(asAlice)
        );

        const undeclaredFieldDropped = yield* client
          .rename(widerThanInput)
          .pipe(asAlice);

        expect(invalid).toBeInstanceOf(Action.InvalidInput);
        expect(invalid.message).toContain('at ["id"]');
        expect(invalid.message).toContain('at ["name"]');
        expect(undeclaredFieldDropped).toBe("Bea");
        expect(calls).toStrictEqual([
          "authorize",
          'handler {"id":"1","name":"Bea"}',
        ]);
      })
  );

  it.effect(
    "gives the handler the input a remote one decodes, and the caller the success",
    () =>
      Effect.gen(function* () {
        class Filters extends Schema.Class<Filters>("Filters")({
          tag: Schema.optionalKey(Schema.String),
        }) {}

        const Double = Action.make("double", {
          description: "Double",
          readOnly: true,
          caller: Action.Anyone,
          input: { value: Schema.FiniteFromString },
          success: Schema.Finite,
        });

        const Search = Action.make("search", {
          description: "Search",
          readOnly: true,
          caller: Action.Anyone,
          input: Filters,
          success: Schema.String,
        });

        const Greet = Action.make("greet", {
          description: "Greet",
          readOnly: true,
          caller: Action.Anyone,
          input: {
            name: Schema.String.pipe(
              Schema.decode(SchemaTransformation.trim())
            ),
          },
          success: Schema.String,
        });

        const Zero = Action.make("zero", {
          description: "Zero",
          readOnly: true,
          caller: Action.Anyone,
          input: { value: Schema.Finite },
          success: Schema.Array(Schema.Finite),
        });

        const app = Action.implement([Double, Search, Greet, Zero], {
          double: ({ value }) => Effect.succeed(value * 2),
          search: (filters) =>
            Effect.succeed(filters instanceof Filters ? "instance" : "plain"),
          greet: ({ name }) => Effect.succeed(`Hello, ${name}`),
          zero: ({ value }) => Effect.succeed([value, -0]),
        });

        const client = yield* Action.client(app);
        const doubled = yield* client.double({ value: 21 });
        const greeted = yield* client.greet({ name: " Bea " });
        const negativeZerosAsZero = yield* client.zero({ value: -0 });
        const omittedInputAsClassInstance = yield* client.search();

        const plain = structuredClone(new Filters({ tag: "x" }));
        const plainObjectRefused = yield* Effect.flip(client.search(plain));

        expect(doubled).toBe(42);
        expect(greeted).toBe("Hello, Bea");
        expect(
          negativeZerosAsZero.map((zero) => Object.is(zero, 0))
        ).toStrictEqual([true, true]);
        expect(omittedInputAsClassInstance).toBe("instance");
        expect(plainObjectRefused).toBeInstanceOf(Action.InvalidInput);
        expect(plainObjectRefused.message).toContain("Expected Filters");
      })
  );

  it.effect(
    "dies with a success that does not pass through its codec, as a server's 500, and gives one that does as its encoding decodes",
    () =>
      Effect.gen(function* () {
        const Name = Action.make("name", {
          description: "A name",
          readOnly: true,
          caller: Action.Anyone,
          success: Schema.String.check(Schema.isMinLength(1)),
        });

        const Profile = Action.make("profile", {
          description: "A profile",
          readOnly: true,
          caller: Action.Anyone,
          success: { id: Schema.String },
        });

        const Nothing = Action.make("nothing", {
          description: "Returns nothing",
          readOnly: false,
          caller: Action.Anyone,
        });

        const Label = Action.make("label", {
          description: "A label",
          readOnly: true,
          caller: Action.Anyone,
          success: Schema.String.pipe(
            Schema.decode(SchemaTransformation.trim())
          ),
        });

        const widerThanSuccess = { id: "1", secret: "s" };

        const app = Action.implement([Name, Profile, Nothing, Label], {
          name: () => Effect.succeed(""),
          profile: () => Effect.succeed(widerThanSuccess),
          nothing: () => Effect.void,
          label: () => Effect.succeed(" Bea "),
        });

        const client = yield* Action.client(app);
        const defect = yield* defectOf(client.name());

        expect(Schema.isSchemaError(defect) && defect.message).toContain(
          "Expected a value with a length of at least 1"
        );

        expect(yield* client.profile()).toStrictEqual({ id: "1" });
        expect(yield* client.nothing()).toBeUndefined();
        expect(yield* client.label()).toBe("Bea");
      })
  );

  it.effect(
    "calls a selection of its actions with its builder and its authorize",
    () =>
      Effect.gen(function* () {
        let built = 0;

        const Read = Action.make("read", {
          description: "Read",
          readOnly: true,
          caller: CurrentActor,
        });

        const Write = Action.make("write", {
          description: "Write",
          readOnly: false,
          caller: CurrentActor,
        });

        const app = Action.implement(
          [Read, Write],
          Effect.sync(() => {
            built += 1;

            return { read: () => Effect.void, write: () => Effect.void };
          }),
          {
            authorize: (action) =>
              action.readOnly
                ? Effect.void
                : Effect.fail(new Action.Forbidden()),
          }
        );

        const all = yield* Action.client(app);
        const writer = yield* Action.client(app, { contracts: [Write] });

        expect(yield* Effect.flip(all.write().pipe(asAlice))).toBeInstanceOf(
          Action.Forbidden
        );
        expect(yield* Effect.flip(writer.write().pipe(asAlice))).toBeInstanceOf(
          Action.Forbidden
        );
        expect(yield* all.read().pipe(asAlice)).toBeUndefined();
        expect(Object.keys(writer)).toStrictEqual(["write"]);
        expect(built).toBe(1);
      }).pipe(Effect.provide(Layer.empty))
  );

  it.effect.each(["the builder acquiring it", "the surface"])(
    "shares a builder's run with a surface of its graph when %s builds first",
    (first) =>
      Effect.gen(function* () {
        let built = 0;

        const inner = Action.implement(
          Ping,
          Effect.sync(() => {
            built += 1;

            const run = built;

            return () => Effect.succeed(run);
          })
        );

        const Pong = Action.make("pong", {
          description: "Pong",
          readOnly: true,
          caller: Action.Anyone,
          success: Schema.Finite,
        });

        const outer = Action.implement(
          Pong,
          Effect.map(Action.client(inner), (client) => () => client.ping())
        );

        const { toolkit, layer: composite } = ActionToolkit.make(outer);
        const served = ActionToolkit.make(inner).layer;

        const layer =
          first === "the surface"
            ? Layer.mergeAll(served, composite)
            : Layer.mergeAll(composite, served);

        const results = yield* Effect.gen(function* () {
          const tools = yield* toolkit;

          return yield* Stream.runCollect(yield* tools.handle("pong", {}));
        }).pipe(Effect.provide(layer));

        expect(results).toMatchObject([{ result: 1 }]);
        expect(built).toBe(1);
      })
  );
});
