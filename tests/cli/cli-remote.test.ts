import { expect, it } from "@effect/vitest";
import { Config, ConfigProvider, Effect, Schema } from "effect";
import { CliError, Command } from "effect/cli";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";

import * as ActionCli from "../../src/cli/ActionCli.js";
import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as Testing from "../../src/testing/Testing.js";
import { causeOf, exec, logged, printed } from "../support/cli-services.js";
import { serve } from "../support/serve.js";

const Remote = Action.make("remote", {
  description: "Doubles an encoded finite number",
  readOnly: false,
  caller: Action.Anyone,
  input: Schema.Struct({ value: Schema.FiniteFromString }),
  success: Schema.FiniteFromString,
});

const Http = ActionHttp.make([Remote]);

const freshRecordingImplementation = () => {
  const decoded: number[] = [];

  const app = Action.implement([Remote], {
    remote: ({ value }) =>
      Effect.andThen(
        Effect.sync(() => decoded.push(value)),
        () => Effect.succeed(value * 2)
      ),
  });

  return { app, decoded };
};

it.effect("projects commands through the HTTP client", () =>
  Effect.gen(function* () {
    const { app, decoded } = freshRecordingImplementation();
    const web = serve(ActionHttp.layer(Http, app));

    const requests: Array<{
      url: string;
      authorization: string | null;
      body: unknown;
    }> = [];

    const command = ActionCli.remote(Http, { name: "cli" });

    const host = Effect.updateService(
      HttpClient.HttpClient,
      HttpClient.mapRequest(
        HttpClientRequest.setHeader("authorization", "Bearer host")
      )
    );

    const fetchLayer = Testing.layer(async (request) => {
      requests.push({
        url: request.url,
        authorization: request.headers.get("authorization"),
        body: await request.clone().json(),
      });

      return await web.handler(request);
    });

    const [, output] = yield* logged(
      exec(command, ["remote", "--value", "21"])
    ).pipe(host, Effect.provide(fetchLayer));

    expect(requests).toStrictEqual([
      {
        url: "http://localhost/api/remote",
        authorization: "Bearer host",
        body: { value: "21" },
      },
    ]);
    expect(decoded).toStrictEqual([21]);
    expect(output).toStrictEqual(['"42"']);

    const Lookalike = Action.make("remote", {
      description: "Not the bound contract",
      readOnly: false,
      caller: Action.Anyone,
      input: Schema.Struct({ value: Schema.FiniteFromString }),
      success: Schema.FiniteFromString,
    });

    expect(() => ActionCli.remoteCommand(Http, Lookalike)).toThrow(
      `Action "remote" is not in this HTTP binding (pass it to the binding's ActionHttp.make, and select with the contract value it received)`
    );
  })
);

const offline = async () => {
  throw new Error("fetch failed", {
    cause: new Error("connect ECONNREFUSED 127.0.0.1:1"),
  });
};

it.effect(
  "fails a command of its own as a derived one fails, through toUserError, and leaves its own message alone",
  () =>
    Effect.gen(function* () {
      class TooLarge extends Schema.TaggedError<
        TooLarge,
        { readonly brand: unique symbol }
      >()("TooLarge", { limit: Schema.Finite }, { httpApiStatus: 413 }) {}

      const Bounded = Action.make("bounded", {
        description: "Refuses a value over its limit",
        readOnly: true,
        caller: Action.Anyone,
        input: { value: Schema.Finite },
        error: [TooLarge],
      });

      class Throttled extends Schema.TaggedError<
        Throttled,
        { readonly brand: unique symbol }
      >()("Throttled", { retryAfter: Schema.Finite }, { httpApiStatus: 429 }) {}

      const BoundedHttp = ActionHttp.make([Bounded], { error: [Throttled] });

      const web = serve(
        ActionHttp.layer(
          BoundedHttp,
          Action.implement(Bounded, () =>
            Effect.fail(new TooLarge({ limit: 10 }))
          )
        )
      );

      const twice = Command.make("twice", {}, () =>
        Effect.gen(function* () {
          const client = yield* ActionHttp.client(BoundedHttp);

          yield* client.bounded({ value: 11 });
          yield* client.bounded({ value: 12 });
        }).pipe(ActionCli.toUserError(BoundedHttp))
      );

      const worded = Command.make("worded", {}, () =>
        Effect.fail(
          new CliError.UserError({
            cause: "no file",
            userMessage: "No such file.",
          })
        ).pipe(ActionCli.toUserError(BoundedHttp))
      );

      const command = ActionCli.remote(BoundedHttp, {
        name: "cli",
        subcommands: [twice, worded],
      });

      const stderrOf = (
        args: readonly string[],
        answer: (request: Request) => Promise<Response> = web.handler
      ) =>
        exec(command, args).pipe(
          printed,
          Effect.provide(Testing.layer(answer))
        );

      const { exit: derived, stderr: derivedErr } = yield* stderrOf([
        "bounded",
        "--value",
        "11",
      ]);

      const { exit: own, stderr: ownErr } = yield* stderrOf(["twice"]);

      expect(causeOf(own)).toStrictEqual(new TooLarge({ limit: 10 }));
      expect(causeOf(own)).toStrictEqual(causeOf(derived));
      expect(ownErr).toStrictEqual(derivedErr);
      expect(ownErr).toStrictEqual([
        expect.stringContaining('{"_tag":"TooLarge","limit":10}'),
      ]);

      const { stderr: wordedErr } = yield* stderrOf(["worded"]);

      expect(wordedErr).toStrictEqual([
        expect.stringContaining("No such file."),
      ]);
      expect(wordedErr).toStrictEqual([
        expect.not.stringContaining("UserError"),
      ]);

      const throttling = async () =>
        Response.json(
          Schema.encodeSync(Throttled)(new Throttled({ retryAfter: 5 })),
          {
            status: 429,
          }
        );

      const { stderr: throttledErr } = yield* stderrOf(["twice"], throttling);

      expect(throttledErr).toStrictEqual([
        expect.stringContaining('{"_tag":"Throttled","retryAfter":5}'),
      ]);
      expect(throttledErr).toStrictEqual(
        (yield* stderrOf(["bounded", "--value", "11"], throttling)).stderr
      );

      let attempts = 0;

      const countingOffline = async () => {
        attempts += 1;

        return await offline();
      };

      const { exit: refused, stderr: refusedErr } = yield* stderrOf(
        ["twice"],
        countingOffline
      );

      expect(HttpClientError.isHttpClientError(causeOf(refused))).toBe(true);
      expect(attempts).toBe(1);
      expect(refusedErr).toStrictEqual(
        (yield* stderrOf(["bounded", "--value", "11"], offline)).stderr
      );
      expect(refusedErr).toStrictEqual([
        expect.stringMatching(
          /HttpClientError: .*POST http:\/\/localhost\/api\/bounded.*: Error: fetch failed: Error: connect ECONNREFUSED 127\.0\.0\.1:1/u
        ),
      ]);
    })
);

it.effect(
  "nests under a host's own tree, with a connection of its own that no other command's requests take, failing as a command when it cannot be read",
  () =>
    Effect.gen(function* () {
      const web = serve(
        ActionHttp.layer(Http, freshRecordingImplementation().app)
      );

      const requests: Array<{ url: string; authorization: string | null }> = [];

      const fetchLayer = Testing.layer(async (request) => {
        requests.push({
          url: request.url,
          authorization: request.headers.get("authorization"),
        });

        return request.url.startsWith("https://auth.example.com/")
          ? Response.json({ code: "device" })
          : await web.handler(request);
      });

      const api = ActionCli.remote(Http, {
        name: "api",
        connection: Effect.gen(function* () {
          const baseUrl = yield* Config.String("ACME_URL");
          const token = yield* Config.Redacted("ACME_TOKEN");

          return {
            baseUrl,
            transformClient: HttpClient.mapRequest(
              HttpClientRequest.bearerToken(token)
            ),
          };
        }),
      });

      const hostsOwnLogin = Command.make("login", {}, () =>
        Effect.asVoid(
          Effect.flatMap(HttpClient.HttpClient, (client) =>
            client.get("https://auth.example.com/device/code")
          )
        )
      );

      const cli = Command.make("acme").pipe(
        Command.withSubcommands([api, hostsOwnLogin])
      );

      const runWith = (env: Record<string, string>, args: readonly string[]) =>
        logged(exec(cli, args)).pipe(
          Effect.provide(fetchLayer),
          Effect.provideService(
            ConfigProvider.ConfigProvider,
            ConfigProvider.fromEnv({ env })
          )
        );

      const env = { ACME_URL: "http://api.example.com", ACME_TOKEN: "secret" };

      const [, output] = yield* runWith(env, [
        "api",
        "remote",
        "--value",
        "21",
      ]);

      yield* runWith(env, ["login"]);

      expect(output).toStrictEqual(['"42"']);
      expect(requests).toStrictEqual([
        {
          url: "http://api.example.com/api/remote",
          authorization: "Bearer secret",
        },
        { url: "https://auth.example.com/device/code", authorization: null },
      ]);

      yield* runWith({}, ["api", "--help"]);
      yield* runWith({}, ["api", "remote", "--help"]);

      expect(requests).toHaveLength(2);

      const { exit: unset, stderr } = yield* printed(
        exec(cli, ["api", "remote", "--value", "21"])
      ).pipe(
        Effect.provide(fetchLayer),
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnv({ env: {} })
        )
      );

      expect(causeOf(unset)).toHaveProperty("_tag", "ConfigError");
      expect(stderr).toStrictEqual([expect.stringContaining("ConfigError: ")]);
      expect(requests).toHaveLength(2);
    })
);

it.effect(
  "connects through its client, which no other command's requests take",
  () =>
    Effect.gen(function* () {
      const web = serve(
        ActionHttp.layer(Http, freshRecordingImplementation().app)
      );

      const requests: Array<{ url: string; authorization: string | null }> = [];

      const fetchLayer = Testing.layer(async (request) => {
        requests.push({
          url: request.url,
          authorization: request.headers.get("authorization"),
        });

        return request.url.startsWith("https://auth.example.com/")
          ? Response.json({ code: "device" })
          : await web.handler(request);
      });

      const connection = {
        baseUrl: "http://api.example.com",
        transformClient: HttpClient.mapRequest(
          HttpClientRequest.bearerToken("secret")
        ),
      };

      const hostsOwnLogin = Command.make("login", {}, () =>
        Effect.asVoid(
          Effect.flatMap(HttpClient.HttpClient, (http) =>
            http.get("https://auth.example.com/device/code")
          )
        )
      );

      const cli = Command.make("acme").pipe(
        Command.withSubcommands([
          ActionCli.remote(Http, { name: "api", connection }),
          ActionCli.remoteCommand(Http, Remote, { name: "double", connection }),
          hostsOwnLogin,
        ])
      );

      const run = (args: readonly string[]) =>
        logged(exec(cli, args)).pipe(Effect.provide(fetchLayer));

      const [, aggregated] = yield* run(["api", "remote", "--value", "21"]);
      const [, selected] = yield* run(["double", "--value", "4"]);
      yield* run(["login"]);

      expect([aggregated, selected]).toStrictEqual([['"42"'], ['"8"']]);
      expect(requests).toStrictEqual([
        {
          url: "http://api.example.com/api/remote",
          authorization: "Bearer secret",
        },
        {
          url: "http://api.example.com/api/remote",
          authorization: "Bearer secret",
        },
        { url: "https://auth.example.com/device/code", authorization: null },
      ]);
    })
);
