import { expectTypeOf } from "@effect/vitest";
import type { Layer, Scope } from "effect";
import { Context, Effect, Schema } from "effect";
import type { Command } from "effect/cli";

import * as Authentication from "../../src/authentication/Authentication.js";
import * as ActionCli from "../../src/cli/ActionCli.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";

class Actor extends Context.Service<Actor, { readonly id: string }>()(
  "selection/Actor"
) {}

class Boot extends Context.Service<Boot, true>()("selection/Boot") {}

const Public = Action.make("open", {
  description: "Open",
  readOnly: true,
  caller: Action.Anyone,
  success: Schema.String,
});

const Guarded = Action.make("guarded", {
  description: "Guarded",
  readOnly: true,
  caller: Actor,
  success: Schema.String,
});

const mixed = Action.implement(
  [Public, Guarded],
  {
    open: () => Effect.succeed("open"),
    guarded: () => Effect.succeed("guarded"),
  },
  { authorize: Effect.as(Boot, Action.allowAll) }
);

const open = Action.implement(Public, () => Effect.succeed("open"));

declare const maybe: { readonly contracts?: ReadonlyArray<typeof Public> };

declare const listing: boolean;

export const selectionTypes = () => {
  const listed = Action.client(mixed, { contracts: [Public] });

  expectTypeOf<Effect.Services<typeof listed>>().toEqualTypeOf<Scope.Scope>();

  const every = Action.client(mixed);

  expectTypeOf<Boot>().toExtend<Effect.Services<typeof every>>();

  const unsure = Action.client(mixed, maybe);

  expectTypeOf<Boot>().toExtend<Effect.Services<typeof unsure>>();
  expectTypeOf<Effect.Success<typeof unsure>>().toHaveProperty("open");
  expectTypeOf<Effect.Success<typeof unsure>>().not.toHaveProperty("guarded");

  const either = Action.client(mixed, listing ? { contracts: [Public] } : {});

  expectTypeOf<Boot>().toExtend<Effect.Services<typeof either>>();
  expectTypeOf<Effect.Success<typeof either>>().not.toHaveProperty("guarded");

  // @ts-expect-error -- The options listing contracts are not given.
  Action.client<typeof mixed, { readonly contracts: readonly [typeof Public] }>(
    mixed
  );

  // @ts-expect-error -- No option `extra`, beside a list as without one.
  Action.client(mixed, { contracts: [Public], extra: 1 });

  const stdio = ActionMcp.runStdio(mixed, {
    name: "t",
    version: "0",
    ...maybe,
  });

  expectTypeOf<Boot>().toExtend<Effect.Services<typeof stdio>>();
  expectTypeOf<Actor>().toExtend<Effect.Services<typeof stdio>>();

  const options: ActionMcp.Options<never, never, typeof Public> = {
    name: "t",
    version: "0",
  };

  const shared = ActionMcp.runStdio(mixed, options);

  expectTypeOf<Boot>().toExtend<Effect.Services<typeof shared>>();

  const cli = ActionCli.make(mixed, { name: "t", ...maybe });

  expectTypeOf<Boot>().toExtend<Command.Services<typeof cli>>();
  expectTypeOf<Command.Services<typeof cli>>().not.toBeUnknown();

  const endpoint = ActionMcp.layerHttp(open, {
    name: "t",
    version: "0",
    ...maybe,
  });

  expectTypeOf<Layer.Services<typeof endpoint>>().not.toBeUnknown();

  const tools = ActionToolkit.make(mixed, maybe);

  expectTypeOf<Boot>().toExtend<Layer.Services<typeof tools.layer>>();
  expectTypeOf<keyof typeof tools.toolkit.tools>().toEqualTypeOf<"open">();

  const reusable: ActionToolkit.Options<typeof Public | typeof Guarded> = {};
  ActionToolkit.make(mixed, reusable);
  const narrower: ActionToolkit.Options<typeof Public> = {};
  // @ts-expect-error -- Its approval reads only the public action's calls.
  ActionToolkit.make(mixed, narrower);

  // @ts-expect-error -- An action none of the implementations holds.
  Action.client(open, { contracts: [Guarded] });

  ActionMcp.runStdio(
    mixed,
    // @ts-expect-error -- No option `instrucions`, beside a list as without one.
    { name: "t", version: "0", contracts: [Public], instrucions: "" }
  );
  ActionMcp.layerHttp(
    open,
    // @ts-expect-error -- No option `allowedOrigin`.
    { name: "t", version: "0", contracts: [Public], allowedOrigin: [] }
  );
  // @ts-expect-error -- No option `descriptoin`.
  ActionCli.make(mixed, { name: "t", contracts: [Public], descriptoin: "" });
  ActionCli.make(mixed, {
    name: "t",
    contracts: [Public],
    // @ts-expect-error -- No command `nope`.
    commands: { nope: {} },
  });

  const bare = ActionCli.make(mixed, { name: "t", contracts: [Public] });

  const unlisted = ActionCli.make(mixed, {
    name: "t",
    contracts: [Public],
    commands: { guarded: {} },
  });

  expectTypeOf<Command.Services<typeof unlisted>>().toEqualTypeOf<
    Command.Services<typeof bare>
  >();

  const commanded = listing
    ? { name: "t", contracts: [Public], commands: { guarded: {} } }
    : { name: "t", contracts: [Public] };

  const viaUnion = ActionCli.make(mixed, commanded);

  expectTypeOf<Command.Services<typeof viaUnion>>().toEqualTypeOf<
    Command.Services<typeof bare>
  >();

  const renamed = listing
    ? { name: "t", contracts: [Public], commands: { open: { nmae: "o" } } }
    : { name: "t", contracts: [Public] };

  // @ts-expect-error -- No command option `nmae`.
  ActionCli.make(mixed, renamed);

  const origins = listing
    ? {
        name: "t",
        version: "0",
        contracts: [Public],
        allowedOrigins: ["https://app"],
      }
    : {
        name: "t",
        version: "0",
        contracts: [Public],
        allowedOrigin: ["https://app"],
      };

  // @ts-expect-error -- No option `allowedOrigin`, in one member of the union.
  ActionMcp.layerHttp(open, origins);

  ActionCli.make(mixed, {
    name: "t",
    contracts: [Public],
    // @ts-expect-error -- No command option `nmae`.
    commands: { open: { nmae: "o" } },
  });
};

class Login extends Context.Service<Login, { readonly id: string }>()(
  "selection/Login"
) {
  static principal(login: typeof Login.Service) {
    return login.id;
  }
}

const Auth = Authentication.make("selection.Auth", Login);

export const explicitTypes = () => {
  // @ts-expect-error -- The options listing contracts are not given.
  ActionToolkit.make<
    typeof mixed,
    { readonly contracts: readonly [typeof Public] }
  >(mixed);

  ActionMcp.layerHttp<typeof open>(open, {
    name: "t",
    version: "0",
    // @ts-expect-error -- Its provider would be owed by no type.
    authentication: Auth,
  });
  ActionMcp.layerHttp(open, { name: "t", version: "0", authentication: Auth });
};
