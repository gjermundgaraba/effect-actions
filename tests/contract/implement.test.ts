import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Redacted, Schema } from "effect";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import {
  Permissions,
  whoAmI as storedWhoAmI,
} from "../support/app/authorization-built.js";
import { CurrentActor } from "../support/app/authorization.js";
import { Login } from "../support/app/binding.js";
import { WhoAmI as WhoAmIContract } from "../support/app/contracts.js";
import { defectOf } from "../support/defect.js";
import { post, withBearer } from "../support/requests.js";
import { serve } from "../support/serve.js";

class Tenant extends Context.Service<Tenant, string>()(
  "implement-test/Tenant"
) {}

const greet = () => Effect.succeed("hi");

describe("implement", () => {
  const Hello = Action.make("hello", {
    description: "Greets",
    readOnly: false,
    caller: Action.Anyone,
    input: { name: Schema.String },
    success: Schema.String,
  });

  const Bye = Action.make("bye", {
    description: "Parts",
    readOnly: false,
    caller: Action.Anyone,
    success: Schema.String,
  });

  it.each([
    {
      form: "one action, a handler",
      make: () =>
        Action.implement(Hello, ({ name }) => Effect.succeed(`hi ${name}`)),
      hello: "hi Ada",
      bye: { status: 404, body: "" },
    },
    {
      form: "one action, a builder",
      make: () =>
        Action.implement(
          Hello,
          Effect.map(
            Tenant,
            (tenant) =>
              ({ name }) =>
                Effect.succeed(`hi ${name}@${tenant}`)
          )
        ),
      hello: "hi Ada@acme",
      bye: { status: 404, body: "" },
    },
    {
      form: "several actions, a record",
      make: () =>
        Action.implement([Hello, Bye], {
          hello: ({ name }) => Effect.succeed(`hi ${name}`),
          bye: () => Effect.succeed("bye"),
        }),
      hello: "hi Ada",
      bye: { status: 200, body: JSON.stringify("bye") },
    },
    {
      form: "several actions, a builder",
      make: () =>
        Action.implement(
          [Hello, Bye],
          Effect.gen(function* () {
            const tenant = yield* Tenant;

            return {
              hello: ({ name }) => Effect.succeed(`hi ${name}@${tenant}`),
              bye: () => Effect.succeed(`bye@${tenant}`),
            };
          })
        ),
      hello: "hi Ada@acme",
      bye: { status: 200, body: JSON.stringify("bye@acme") },
    },
  ])("binds $form", async ({ make, hello, bye }) => {
    const app = make();

    const { handler } = serve(
      ActionHttp.layer(ActionHttp.make(app.contracts), app).pipe(
        Layer.provide(Layer.succeed(Tenant, "acme"))
      )
    );

    const helloResponse = await handler(post("/api/hello", { name: "Ada" }));

    await expect(helloResponse.json()).resolves.toBe(hello);

    const byeResponse = await handler(post("/api/bye"));

    expect({
      status: byeResponse.status,
      body: await byeResponse.text(),
    }).toStrictEqual(bye);
  });
});

describe("authorization", () => {
  const Hello = Action.make("hello", {
    description: "Greets",
    readOnly: true,
    caller: CurrentActor,
    success: Schema.String,
  });

  const missing = "Protected actions require authorize, or Action.allowAll";

  const notAFunction =
    "Missing authorize: not a function (pass your rule, Action.allowAll, or an Effect returning one)";

  it.effect(
    "refuses an implementation of protected actions stating no authorize, as plain JavaScript may write it",
    () =>
      Effect.gen(function* () {
        // @ts-expect-error -- A protected action's implementation states who may call.
        expect(() => Action.implement(Hello, greet)).toThrow(missing);
        // @ts-expect-error -- Nor may its options leave it out.
        expect(() => Action.implement(Hello, greet, {})).toThrow(missing);
        expect(() =>
          // @ts-expect-error -- `undefined` is not an authorizer.
          Action.implement(Hello, greet, { authorize: undefined })
        ).toThrow(missing);
        expect(() =>
          // @ts-expect-error -- Nor is anything else but a function or an Effect building one.
          Action.implement(Hello, greet, { authorize: "allowAll" })
        ).toThrow(notAFunction);

        const unbuilt = Action.implement(Hello, greet, {
          // @ts-expect-error -- An Effect building something other than an authorizer.
          authorize: Effect.succeed("allowAll"),
        });

        expect(
          yield* defectOf(Layer.build(ActionToolkit.make(unbuilt).layer))
        ).toMatchObject({
          message: notAFunction,
        });
      })
  );

  it("serves a built authorizer: its store provided at startup, the actor per call", async () => {
    const Http = ActionHttp.make([WhoAmIContract], { authentication: Login });

    const tokenAsActorWithoutPermissions = Authentication.layer(
      Login,
      ({ credential: token }) =>
        Effect.succeed({
          id: Redacted.value(token),
          tenantId: "acme",
          permissions: [],
        })
    );

    const web = serve(
      ActionHttp.layer(Http, storedWhoAmI).pipe(
        Layer.provide([tokenAsActorWithoutPermissions, Permissions.layerMemory])
      )
    );

    const callAs = async (token: string) =>
      await web.handler(withBearer(post("/api/whoAmI"), token));

    const readerResponse = await callAs("reader");

    await expect(readerResponse.json()).resolves.toStrictEqual({
      id: "reader",
      tenantId: "acme",
    });

    const nobodyResponse = await callAs("nobody");

    expect(nobodyResponse.status).toBe(403);
  });
});
