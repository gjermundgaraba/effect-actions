import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionCli from "@gjermundgaraba/effect-actions/ActionCli";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as ActionMcp from "@gjermundgaraba/effect-actions/ActionMcp";
import * as ActionToolkit from "@gjermundgaraba/effect-actions/ActionToolkit";
import * as Authentication from "@gjermundgaraba/effect-actions/Authentication";
import * as RequestPolicy from "@gjermundgaraba/effect-actions/RequestPolicy";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import { Context, Effect, Layer, Redacted, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { OpenApi } from "effect/http-api";
import type { HttpApiClient } from "effect/http-api";

import { Http } from "../../examples/quickstart/src/Api.js";
import { Greet } from "../../examples/quickstart/src/greeting/Greeting.js";
import { routes } from "../../examples/quickstart/src/routes.js";

const packageRoot = "@gjermundgaraba/effect-actions";

const policy = RequestPolicy.make({
  publicUrl: new URL("https://consumer.example"),
});

if (
  !policy.allows(
    new Request("https://consumer.example/api", {
      headers: { host: "consumer.example" },
    })
  ) ||
  policy.allows(
    new Request("https://consumer.example/api", {
      headers: { host: "other.example" },
    })
  )
) {
  throw new Error("Published request policy failed");
}

const rootImport = await import(packageRoot)
  .then(() => "resolved")
  .catch(() => "absent");

if (rootImport !== "absent") {
  throw new Error("The package root must not be an entry point");
}

export const checkTypes = (client: HttpApiClient.ForApi<typeof Http.api>) => {
  // @ts-expect-error -- Published declarations must reject incorrect input.
  void client.greet({ payload: { name: 123 } });

  const greeting = client.greet({ payload: { name: "Ada" } });

  // @ts-expect-error -- Published declarations must retain the result type.
  const wrong: Effect.Effect<number, Effect.Error<typeof greeting>> = greeting;

  return wrong;
};

const greetingClient = ActionHttp.client(Http);

export const checkClientTypes = (
  client: Effect.Success<typeof greetingClient>
) => {
  // @ts-expect-error -- Published declarations must type the client's input.
  void client.greet({ name: 123 });

  type Greeting = ReturnType<typeof client.greet>;

  // @ts-expect-error -- Published declarations must retain the client's result type.
  const wrong: Effect.Effect<number, Effect.Error<Greeting>> = client.greet({
    name: "Ada",
  });

  return wrong;
};

const served = await Effect.gen(function* () {
  const client = yield* greetingClient;
  const greeting = yield* client.greet({ name: "Ada" });
  const mcp = yield* ActionMcp.client([Greet]);
  const called = yield* mcp.greet({ name: "Ada" });
  const listed = yield* HttpClient.execute(ActionMcp.request("tools/list"));

  const raw = yield* HttpClient.execute(
    ActionMcp.request("tools/call", {
      name: "greet",
      arguments: { name: "Ada" },
    })
  );

  return {
    greeting,
    called,
    listed: listed.status,
    raw: yield* raw.text,
  };
}).pipe(Effect.provide(Testing.layer(routes)), Effect.runPromise);

if (served.greeting !== "Hello, Ada!") {
  throw new Error(`Unexpected greeting: ${served.greeting}`);
}

if (served.called !== "Hello, Ada!") {
  throw new Error("MCP tool call failed");
}

if (served.listed !== 200) {
  throw new Error("MCP request failed");
}

if (
  !served.raw.includes('"content":[{"type":"text","text":"Hello, Ada!"}]') ||
  served.raw.includes('"structuredContent"')
) {
  throw new Error(`Unexpected MCP result: ${served.raw}`);
}

if (!Object.hasOwn(OpenApi.fromApi(Http.api).paths, "/api/greet")) {
  throw new Error("The OpenAPI document lacks the greet route");
}

const greet = Action.implement(Greet, ({ name }) =>
  Effect.succeed(`Hello, ${name}!`)
);

const binding = ActionToolkit.make(greet);

// @ts-expect-error -- Published Toolkit names must remain literal.
export type MissingTool = (typeof binding.toolkit.tools)["missing"];

const toolResults = await Effect.gen(function* () {
  const tools = yield* binding.toolkit;

  return yield* tools
    .handle("greet", { name: "Ada" })
    .pipe(Effect.flatMap(Stream.runCollect));
}).pipe(Effect.provide(binding.layer), Effect.runPromise);

if (toolResults[0]?.result !== "Hello, Ada!") {
  throw new Error("Native Toolkit projection failed");
}

class Identity extends Context.Service<Identity, string>()(
  "consumer/Identity"
) {
  static principal(identity: string) {
    return identity;
  }
}

const Read = Action.make("read", {
  description: "Read",
  readOnly: true,
  caller: Identity,
  success: Schema.String,
});

const Write = Action.make("write", {
  description: "Write",
  readOnly: false,
  caller: Identity,
  success: Schema.String,
});

export const checkCliTypes = (
  failure: ActionCli.UserError<Action.Forbidden>
): Action.Forbidden => {
  // @ts-expect-error -- Remote commands accept only the binding's own actions.
  void ActionCli.remoteCommand(Http, Read);

  return failure.cause;
};

if (!Read.readOnly || Write.readOnly) {
  throw new Error("Published readOnly metadata failed");
}

const Login = Authentication.make("consumer.Login", Identity);

const authenticate = Authentication.layer(Login, ({ credential: token }) =>
  Effect.succeed(Redacted.value(token))
);

const guarded = Action.implement(
  [Read, Write],
  {
    read: () => Effect.map(Identity, (identity) => identity),
    write: () => Effect.succeed("write"),
  },
  {
    authorize: (action) =>
      action.readOnly
        ? Effect.void
        : Effect.fail(new Action.Forbidden({ message: "Read only." })),
  }
);

const GuardedHttp = ActionHttp.make([Read, Write], { authentication: Login });

class Denied extends Schema.TaggedError<
  Denied,
  { readonly brand: unique symbol }
>()("Denied", {}) {}

export const checkImplementTypes = () => {
  Action.implement(Read, () => Effect.succeed("read"), {
    // @ts-expect-error -- A published authorizer only refuses.
    authorize: () => Effect.fail(new Denied()),
  });

  // @ts-expect-error -- A published protected implementation states who may call it.
  Action.implement(Read, () => Effect.succeed("read"));
  Action.implement(
    Greet,
    // @ts-expect-error -- A published `Effect.fn` handler is typed from its action.
    Effect.fn(function* ({ nam }) {
      return `${String(nam)}${yield* Effect.succeed("!")}`;
    })
  );
  Action.implement(
    Greet,
    Effect.succeed(
      // @ts-expect-error -- So is one a published builder returns.
      Effect.fn(function* ({ nam }) {
        return `${String(nam)}${yield* Effect.succeed("!")}`;
      })
    )
  );
  Action.implement(
    [Read, Write],
    {
      read: () => Effect.succeed("read"),
      write: () => Effect.succeed("write"),
    },
    {
      authorize: Effect.succeed((action) =>
        // @ts-expect-error -- A built authorizer's action, inferred from the protected actions, refuses a misspelled field.
        action.acess === "write"
          ? Effect.fail(new Action.Forbidden())
          : Effect.void
      ),
    }
  );
};

const guardedRoutes = ActionHttp.layer(GuardedHttp, guarded).pipe(
  Layer.provide(authenticate)
);

const signedInClient = ActionHttp.client(GuardedHttp, {
  transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken("ada")),
});

export const checkErrorTypes = (
  client: Effect.Success<typeof signedInClient>
) =>
  client.read().pipe(
    Effect.catchTags({
      Unauthenticated: () => Effect.succeed(""),
      Forbidden: () => Effect.succeed(""),
      InvalidInput: () => Effect.succeed(""),
    }),
    // @ts-expect-error -- Published clients must type their failures precisely.
    Effect.catchTag("Denied", () => Effect.succeed(""))
  );

const refusals = await Effect.gen(function* () {
  const anonymous = yield* ActionHttp.client(GuardedHttp);

  const client = yield* signedInClient;

  return {
    unauthenticated: yield* Effect.flip(anonymous.read()),
    forbidden: yield* Effect.flip(client.write()),
  };
}).pipe(Effect.provide(Testing.layer(guardedRoutes)), Effect.runPromise);

if (!(refusals.unauthenticated instanceof Action.Unauthenticated)) {
  throw new TypeError("Published authentication allowed an anonymous read");
}

if (!(refusals.forbidden instanceof Action.Forbidden)) {
  throw new TypeError("Published hook allowed a write");
}

export const checkLocalTypes = Effect.gen(function* () {
  const actions = yield* Action.client(guarded);

  // @ts-expect-error -- A published in-process call owes its caller.
  const owed: Effect.Effect<string, Action.BuiltIn> = actions.read();

  return yield* owed;
});
