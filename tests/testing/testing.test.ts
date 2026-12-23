import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NodeFileSystem } from "@effect/platform-node";
import { describe, expect, it, vi } from "@effect/vitest";
import {
  Cause,
  Context,
  Effect,
  FileSystem,
  Layer,
  Schema,
  Stream,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as Action from "../../src/contract/Action.js";
import * as ActionHttp from "../../src/http/ActionHttp.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as Testing from "../../src/testing/Testing.js";
import { layer as host } from "../support/app/app.js";
import { Http } from "../support/app/binding.js";
import { GetUser } from "../support/app/contracts.js";
import { as } from "../support/requests.js";

const textOf = (url: string) =>
  Effect.flatMap(HttpClient.get(url), (response) => response.text);

const text = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.flatMap(HttpClient.execute(request), (response) => response.text);

const network: typeof globalThis.fetch = async () => new Response("network");

describe("layer", () => {
  it.effect(
    "runs requests in the program's context, middleware and handlers alike",
    () =>
      Effect.gen(function* () {
        const Stage = Context.Reference<string>("testing-test/Stage", {
          defaultValue: () => "real",
        });

        const stamped = HttpRouter.middleware((route) =>
          Effect.zipWith(Effect.service(Stage), route, (stage, response) =>
            HttpServerResponse.setHeader(response, "x-stage", stage)
          )
        ).layer;

        const routes = HttpRouter.add(
          "GET",
          "/stage",
          Effect.map(Effect.service(Stage), HttpServerResponse.text)
        ).pipe(Layer.provide(stamped));

        const [header, body] = yield* Effect.gen(function* () {
          const response = yield* HttpClient.get("/stage");

          return [response.headers["x-stage"], yield* response.text] as const;
        }).pipe(
          Effect.provide(Testing.layer(routes)),
          Effect.provideService(Stage, "test")
        );

        expect([header, body]).toStrictEqual(["test", "test"]);
      })
  );

  class Visits extends Context.Service<Visits, { count: number }>()(
    "testing/Visits"
  ) {}

  it("answers through a web handler the test serves, which it neither builds nor disposes", async () => {
    const web = HttpRouter.toWebHandler(
      host.pipe(Layer.provide(HttpServer.layerServices)),
      {
        disableLogger: true,
      }
    );

    const run = async <A, E>(
      program: Effect.Effect<A, E, HttpClient.HttpClient>
    ) =>
      await program.pipe(
        Effect.provide(Testing.layer(web.handler)),
        Effect.runPromise
      );

    try {
      const renamed = await run(
        Effect.flatMap(ActionHttp.client(Http, as("alice")), (client) =>
          client.renameUser({ id: "1", name: "Grace" })
        )
      );

      const answeredBySecondLayer = await run(
        Effect.gen(function* () {
          const client = yield* ActionHttp.client(Http, as("alice"));

          const listed = yield* HttpClient.execute(
            ActionMcp.request(
              "tools/list",
              {},
              { headers: { authorization: "Bearer alice" } }
            )
          );

          return [
            yield* client.getUser({ id: "1" }),
            yield* (yield* ActionMcp.client([GetUser], as("alice"))).getUser({
              id: "1",
            }),
            listed.status,
          ];
        })
      );

      expect(renamed).toStrictEqual({ id: "1", name: "Grace" });
      expect(answeredBySecondLayer).toStrictEqual([
        { id: "1", name: "Grace" },
        { id: "1", name: "Grace" },
        200,
      ]);
    } finally {
      await web.dispose();
    }
  });

  it.effect(
    "resolves a relative URL against http://localhost, and answers any origin in memory",
    () =>
      Effect.gen(function* () {
        const routes = HttpRouter.add(
          "GET",
          "/where",
          Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
            HttpServerResponse.text(request.originalUrl)
          )
        );

        const relativeAfterClientBaseUrl = textOf("/where").pipe(
          Effect.provideServiceEffect(
            HttpClient.HttpClient,
            Effect.map(
              HttpClient.HttpClient,
              HttpClient.mapRequest(
                HttpClientRequest.prependUrl("https://api.example")
              )
            )
          )
        );

        const urls = yield* Effect.all([
          ...[
            "/where",
            "where",
            "./where?x=1",
            "http://localhost/where",
            "https://api.example/where",
          ].map(textOf),
          relativeAfterClientBaseUrl,
        ]).pipe(Effect.provide(Testing.layer(routes)));

        expect(urls).toStrictEqual([
          "http://localhost/where",
          "http://localhost/where",
          "http://localhost/where?x=1",
          "http://localhost/where",
          "https://api.example/where",
          "https://api.example/where",
        ]);

        const unresolvableUrlFailures = yield* Effect.forEach(
          ["http://", "http://[invalid"],
          (url) => Effect.flip(textOf(url))
        ).pipe(Effect.provide(Testing.layer(routes)));

        expect(
          unresolvableUrlFailures.map(
            (error) =>
              HttpClientError.isHttpClientError(error) && error.reason._tag
          )
        ).toStrictEqual(["InvalidUrlError", "InvalidUrlError"]);
      })
  );

  it.effect(
    "sends the Host header of the request's URL, as the network does",
    () =>
      Effect.gen(function* () {
        const routes = HttpRouter.add(
          "GET",
          "/host",
          Effect.map(HttpServerRequest.HttpServerRequest, ({ headers }) =>
            HttpServerResponse.text(headers["host"] ?? "none")
          )
        );

        const hosts = yield* Effect.all([
          text(HttpClientRequest.get("/host")),
          text(HttpClientRequest.get("https://api.example.com:8443/host")),
          text(
            HttpClientRequest.get("/host").pipe(
              HttpClientRequest.setHeader("host", "given")
            )
          ),
        ]).pipe(Effect.provide(Testing.layer(routes)));

        expect(hosts).toStrictEqual([
          "localhost",
          "api.example.com:8443",
          "given",
        ]);
      })
  );

  class OtherFetchClient extends Context.Service<
    OtherFetchClient,
    Effect.Effect<string, HttpClientError.HttpClientError>
  >()("testing/OtherFetchClient") {}

  const otherFetchClient = Layer.effect(
    OtherFetchClient,
    Effect.map(HttpClient.HttpClient, (client) =>
      textOf("https://elsewhere.example/").pipe(
        Effect.provideService(HttpClient.HttpClient, client)
      )
    )
  ).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, network))
  );

  const postWhereAfterReadingBody = HttpRouter.add(
    "POST",
    "/where",
    Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
      Effect.as(request.text, HttpServerResponse.text("routes"))
    )
  );

  const where = Layer.merge(
    HttpRouter.add("GET", "/where", HttpServerResponse.text("routes")),
    postWhereAfterReadingBody
  );

  const routesAndOtherClient = Effect.all([
    textOf("/where"),
    Effect.flatten(OtherFetchClient),
  ]);

  const insideAndOutsideLayer = Effect.all([
    textOf("/where").pipe(Effect.provide(Testing.layer(where))),
    textOf("https://elsewhere.example/"),
  ]);

  const requestMappingCallsOtherClient = Effect.gen(function* () {
    const answers: string[] = [];
    const call = yield* OtherFetchClient;

    const client = HttpClient.mapRequestEffect(
      yield* HttpClient.HttpClient,
      (request) =>
        call.pipe(
          Effect.tap((answer) => Effect.sync(() => answers.push(answer))),
          Effect.as(request)
        )
    );

    const answer = yield* textOf("/where").pipe(
      Effect.provideService(HttpClient.HttpClient, client)
    );

    return [answer, ...answers];
  });

  const streamedBodyCallsOtherClient = Effect.gen(function* () {
    const answers: string[] = [];
    const call = yield* OtherFetchClient;

    const body = Stream.fromEffect(
      call.pipe(Effect.tap((answer) => Effect.sync(() => answers.push(answer))))
    ).pipe(Stream.encodeText);

    const answer = yield* HttpClient.execute(
      HttpClientRequest.post("/where").pipe(HttpClientRequest.bodyStream(body))
    ).pipe(Effect.flatMap((response) => response.text));

    return [answer, ...answers];
  });

  it.effect.each([
    [
      "a FetchHttpClient merged after it",
      routesAndOtherClient.pipe(
        Effect.provide(Layer.mergeAll(Testing.layer(where), otherFetchClient))
      ),
    ],
    [
      "a FetchHttpClient merged before it",
      routesAndOtherClient.pipe(
        Effect.provide(Layer.mergeAll(otherFetchClient, Testing.layer(where)))
      ),
    ],
    [
      "FetchHttpClient.layer provided around the program",
      insideAndOutsideLayer.pipe(
        Effect.provide(
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, network))
          )
        )
      ),
    ],
    [
      "FetchHttpClient.Fetch provided around the program",
      insideAndOutsideLayer.pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.Fetch, network)
      ),
    ],
    [
      "a FetchHttpClient called while mapping its request",
      requestMappingCallsOtherClient.pipe(
        Effect.provide(Layer.mergeAll(otherFetchClient, Testing.layer(where)))
      ),
    ],
    [
      "a FetchHttpClient called while its streamed body is read",
      streamedBodyCallsOtherClient.pipe(
        Effect.provide(Layer.mergeAll(otherFetchClient, Testing.layer(where)))
      ),
    ],
  ] as const)("keeps its client apart from %s", ([, program]) =>
    Effect.gen(function* () {
      expect(yield* program).toStrictEqual(["routes", "network"]);
    })
  );

  it.effect(
    "answers a route's defect as an empty 500, logging the cause on the process console, which it.effect's TestConsole would keep, and logs no SchemaError or NoSuchElementError the server answers 400 or 404",
    () =>
      Effect.gen(function* () {
        const printed: string[] = [];

        const print = (...args: readonly unknown[]) => {
          printed.push(args.map(String).join(" "));
        };

        const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "error")];

        for (const spy of spies) {
          spy.mockImplementation(print);
        }

        const answers = yield* Effect.forEach(
          ["/crash", "/undecoded", "/missing"],
          (path) =>
            Effect.flatMap(HttpClient.get(path), (response) =>
              Effect.map(response.text, (body) => ({
                status: response.status,
                body,
              }))
            )
        ).pipe(
          Effect.provide(
            Testing.layer(
              Layer.mergeAll(
                HttpRouter.add(
                  "GET",
                  "/crash",
                  Effect.die(new Error("printed defect"))
                ),
                HttpRouter.add(
                  "GET",
                  "/undecoded",
                  Effect.as(
                    Schema.decodeUnknownEffect(Schema.Finite)("x"),
                    HttpServerResponse.empty()
                  )
                ),
                HttpRouter.add(
                  "GET",
                  "/missing",
                  Effect.fail(new Cause.NoSuchElementError())
                )
              )
            )
          ),
          Effect.ensuring(
            Effect.sync(() => {
              for (const spy of spies) {
                spy.mockRestore();
              }
            })
          )
        );

        expect(answers.map(({ status }) => status)).toStrictEqual([
          500, 400, 404,
        ]);
        expect(answers[0]?.body).toBe("");
        expect(printed).toStrictEqual([
          expect.stringContaining("printed defect"),
        ]);
      })
  );

  it.effect(
    "leaves the routes' startup services to the program, which shares them",
    () =>
      Effect.gen(function* () {
        let built = 0;

        const Visit = Action.make("visit", {
          description: "Count a visit.",
          readOnly: false,
          caller: Action.Anyone,
          success: Schema.Finite,
        });

        const visit = Action.implement(
          Visit,
          Effect.map(
            Visits,
            (seen) => () =>
              Effect.sync(() => {
                seen.count += 1;

                return seen.count;
              })
          )
        );

        const VisitHttp = ActionHttp.make([Visit]);

        const answered = yield* Effect.gen(function* () {
          const client = yield* ActionHttp.client(VisitHttp);

          return [yield* client.visit(), (yield* Visits).count];
        }).pipe(
          Effect.provide(
            Testing.layer(ActionHttp.layer(VisitHttp, visit)).pipe(
              Layer.provideMerge(
                Layer.sync(Visits, () => {
                  built += 1;

                  return { count: 0 };
                })
              )
            )
          )
        );

        expect(answered).toStrictEqual([1, 1]);
        expect(built).toBe(1);
      })
  );

  const packageJson = fileURLToPath(
    new URL("../../package.json", import.meta.url)
  );

  const fileRoute = HttpRouter.add(
    "GET",
    "/package.json",
    HttpServerResponse.file(packageJson)
  );

  const getFile = Effect.flatMap(HttpClient.get("/package.json"), (response) =>
    Effect.map(response.text, (body) => [response.status, body])
  );

  it.effect(
    "reads files through the FileSystem provided around it, or else a no-op one",
    () =>
      Effect.gen(function* () {
        const Exists = Action.make("exists", {
          description:
            "Whether a file exists, to its builder's file system and to its request's.",
          readOnly: true,
          caller: Action.Anyone,
          input: { path: Schema.String },
          success: Schema.Array(Schema.Boolean),
        });

        const exists = Action.implement(
          Exists,
          Effect.map(
            FileSystem.FileSystem,
            (fs) =>
              ({ path }) =>
                Effect.flatMap(FileSystem.FileSystem, (perRequest) =>
                  Effect.all([fs.exists(path), perRequest.exists(path)])
                ).pipe(Effect.orDie)
          )
        );

        const ExistsHttp = ActionHttp.make([Exists]);

        const routes = Layer.mergeAll(
          ActionHttp.layer(ExistsHttp, exists),
          fileRoute
        );

        const program = Effect.gen(function* () {
          const client = yield* ActionHttp.client(ExistsHttp);

          return [yield* client.exists({ path: packageJson }), yield* getFile];
        });

        const real = yield* program.pipe(
          Effect.provide(
            Testing.layer(routes).pipe(Layer.provide(NodeFileSystem.layer))
          )
        );

        expect(real).toStrictEqual([
          [true, true],
          [200, readFileSync(packageJson, "utf-8")],
        ]);

        const withNothingProvided = yield* program.pipe(
          Effect.provide(Testing.layer(routes))
        );

        expect(withNothingProvided).toStrictEqual([
          [false, false],
          [500, expect.any(String)],
        ]);
      })
  );
});
