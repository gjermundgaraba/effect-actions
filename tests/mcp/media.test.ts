import { Buffer } from "node:buffer";

import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { McpServer, Tool, Toolkit } from "effect/ai";
import { Base64 } from "effect/encoding";

import * as Action from "../../src/contract/Action.js";
import * as ActionMcp from "../../src/mcp/ActionMcp.js";
import * as Testing from "../../src/testing/Testing.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";
import { mcpRequest, send } from "../support/requests.js";
import { converse } from "../support/stdio-host.js";
import type { HostRequest } from "../support/stdio-host.js";

const options = { name: "media", version: "0" };

const read = {
  description: "Reads",
  readOnly: true,
  caller: Action.Anyone,
} as const;

const png = new Uint8Array([137, 80, 78, 71]);

const jpeg = new Uint8Array([255, 216, 255]);

const image = { data: png, mimeType: "image/png" };

const photo = { data: jpeg, mimeType: "image/jpeg" };

const imageBlockAsSent = (
  { data, mimeType }: typeof Action.Image.Type,
  field?: string
) => ({
  type: "image",
  data: Base64.encode(data),
  mimeType,
  ...(field === undefined
    ? {}
    : { _meta: { "io.github.gjermundgaraba.effect-actions/field": field } }),
});

const Screen = Schema.Struct({ id: Schema.Finite, title: Schema.String });

const screen = { id: 1, title: "Home" };

const Shot = Action.make("shot", {
  ...read,
  success: { screen: Screen, image: Action.Image },
});

const JsonRpcReply = Schema.fromJsonString(
  Schema.Struct({
    result: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
    error: Schema.optionalKey(Schema.Json),
  })
);

const replyOf = (line: string) => {
  const { result, error } = Schema.decodeSync(JsonRpcReply)(line);

  if (result === undefined) {
    return { error };
  }

  const { _meta: _sent, resultType: _type, ...rest } = result;

  return { result: rest };
};

const answersOverHttp = (requests: readonly HostRequest[]) =>
  Effect.forEach(requests, ({ method, params = {} }) =>
    Effect.flatMap(
      send(mcpRequest({ method, params })),
      (response) => response.text
    )
  );

const call = (name: string, args: Schema.Json = {}): HostRequest => ({
  method: "tools/call",
  params: { name, arguments: args },
});

describe("MCP registration without media", () => {
  const Ready = Action.make("ready", {
    ...read,
    input: { verbose: Schema.optionalKey(Schema.Boolean) },
    success: { ready: Schema.Boolean },
    mcp: {
      title: "Ready",
      openWorldHint: true,
      _meta: { "io.example/ui": "panel" },
    },
  });

  const Named = Schema.Struct({ id: Schema.String }).annotate({
    identifier: "Named",
  });

  const Find = Action.make("find", { ...read, input: Named, success: Named });
  const Greeting = Action.make("greeting", { ...read, success: Schema.String });
  const Count = Action.make("count", { ...read, success: Schema.Finite });
  const Reset = Action.make("reset", { ...read, readOnly: false });

  class Missing extends Schema.TaggedError<
    Missing,
    { readonly brand: unique symbol }
  >()("Missing", {
    id: Schema.String,
  }) {}

  const Fail = Action.make("fail", {
    ...read,
    success: Schema.String,
    error: Missing,
  });

  const Boom = Action.make("boom", { ...read, success: Schema.String });
  const Broken = Action.make("broken", { ...read, success: Schema.Finite });

  const apps = Action.implement(
    [Ready, Find, Greeting, Count, Reset, Fail, Boom, Broken],
    {
      ready: () => Effect.succeed({ ready: true }),
      find: ({ id }) => Effect.succeed({ id }),
      greeting: () => Effect.succeed('say "hi"'),
      count: () => Effect.succeed(42),
      reset: () => Effect.void,
      fail: () => Effect.fail(new Missing({ id: "1" })),
      boom: () => Effect.die(new Error("secret database password")),
      broken: () => Effect.succeed(Infinity),
    }
  );

  const tools = ActionToolkit.make(apps);

  const nativeRegistrationOfSameTools = McpServer.toolkit(
    Toolkit.make(
      ...Object.values(tools.toolkit.tools).map((tool) =>
        tool.annotate(Tool.Strict, true)
      )
    )
  ).pipe(Layer.provide(tools.layer));

  const invalidArgumentCalls = [
    call("ready", { invented: true }),
    call("find", { id: 1 }),
  ];

  const resetCall = call("reset");
  const failCall = call("fail");

  const requests = [
    { method: "tools/list" },
    call("ready"),
    call("ready", { verbose: true }),
    call("find", { id: "n1" }),
    call("greeting"),
    call("count"),
    resetCall,
    failCall,
    call("boom"),
    call("broken"),
    ...invalidArgumentCalls,
  ];

  const voidAnswer = requests.indexOf(resetCall);
  const failAnswer = requests.indexOf(failCall);

  const besidesDepartures = (answers: readonly string[]) =>
    answers.filter((_, index) => index !== voidAnswer && index !== failAnswer);

  const expectDepartures = (
    ours: readonly string[],
    theirs: readonly string[]
  ) => {
    expect(replyOf(theirs[failAnswer] ?? "")).toStrictEqual({
      result: {
        isError: true,
        content: [{ type: "text", text: '{"_tag":"Missing","id":"1"}' }],
      },
    });
    expect(replyOf(ours[failAnswer] ?? "")).toStrictEqual({
      result: {
        isError: true,
        content: [{ type: "text", text: '{"_tag":"Missing","id":"1"}' }],
      },
    });
    expect(ours[failAnswer]).toContain(
      '"io.github.gjermundgaraba.effect-actions/error":{"_tag":"Missing","id":"1"}'
    );

    const classified =
      '"website.effect/toolError":{"kind":"failure","tag":"Missing"}';

    expect(theirs[failAnswer]).toContain(classified);
    expect(ours[failAnswer]).toContain(classified);
  };

  it.effect(
    "lists and answers as Effect's registerToolkit does, over HTTP",
    () =>
      Effect.gen(function* () {
        const ours = yield* answersOverHttp(requests).pipe(
          Effect.provide(Testing.layer(ActionMcp.layerHttp(apps, options)))
        );

        const theirs = yield* answersOverHttp(requests).pipe(
          Effect.provide(
            Testing.layer(
              ActionMcp.layerHttp([], {
                ...options,
                features: nativeRegistrationOfSameTools,
              })
            )
          )
        );

        expect(besidesDepartures(ours)).toStrictEqual(
          besidesDepartures(theirs)
        );

        expectDepartures(ours, theirs);

        expect(replyOf(ours[voidAnswer] ?? "")).toStrictEqual({
          result: {
            isError: false,
            structuredContent: null,
            content: [{ type: "text", text: "null" }],
          },
        });
        expect(replyOf(ours[1] ?? "")).toStrictEqual({
          result: {
            isError: false,
            structuredContent: { ready: true },
            content: [{ type: "text", text: '{"ready":true}' }],
          },
        });
        expect(ours[8]).toContain("internal server error");
        expect(ours[8]).not.toContain("secret");
        expect(ours[10]).toContain("Invalid parameters for tool 'ready'");
      })
  );

  it.effect.each(["2026-07-28", "2025-11-25", "2025-06-18"])(
    "lists and answers as Effect's registerToolkit does, over stdio to a %s host",
    (revision) =>
      Effect.gen(function* () {
        const ours = yield* converse(
          ActionMcp.runStdio(apps, options),
          revision,
          requests
        );

        const theirs = yield* converse(
          ActionMcp.runStdio([], {
            ...options,
            features: nativeRegistrationOfSameTools,
          }),
          revision,
          requests
        );

        expect(besidesDepartures(ours)).toStrictEqual(
          besidesDepartures(theirs)
        );

        expectDepartures(ours, theirs);

        expect(replyOf(ours[voidAnswer] ?? "")).toStrictEqual({
          result: {
            isError: false,
            ...(revision === "2026-07-28" ? { structuredContent: null } : {}),
            content: [{ type: "text", text: "null" }],
          },
        });
      })
  );
});

describe("media fields over MCP", () => {
  const ShotWithoutMedia = Action.make("plain", {
    ...read,
    success: { screen: Screen },
  });

  const MaybeWithoutMedia = Action.make("title", {
    ...read,
    success: { title: Schema.String },
  });

  const PagesWithoutMedia = Action.make("total", {
    ...read,
    success: { total: Schema.Finite },
  });

  const Maybe = Action.make("maybe", {
    ...read,
    input: { present: Schema.Boolean },
    success: { title: Schema.String, image: Schema.optional(Action.Image) },
  });

  const Pages = Action.make("pages", {
    ...read,
    success: {
      cover: Action.Image,
      total: Schema.Finite,
      pages: Schema.Array(Action.Image),
      back: Schema.optionalKey(Action.Image),
    },
  });

  const Picture = Action.make("picture", { ...read, success: Action.Image });

  const Album = Action.make("album", {
    ...read,
    success: Schema.Array(Action.Image),
  });

  const Pair = Action.make("pair", {
    ...read,
    success: { front: Action.Image, back: Schema.optional(Action.Image) },
  });

  const pngInNodeBuffer: Uint8Array = Buffer.from(png);

  const actions = [
    Shot,
    ShotWithoutMedia,
    MaybeWithoutMedia,
    PagesWithoutMedia,
    Maybe,
    Pages,
    Picture,
    Album,
    Pair,
  ] as const;

  const apps = Action.implement(actions, {
    shot: () => Effect.succeed({ screen, image }),
    plain: () => Effect.succeed({ screen }),
    title: () => Effect.succeed({ title: "Home" }),
    total: () => Effect.succeed({ total: 2 }),
    maybe: ({ present }) =>
      Effect.succeed(present ? { title: "Home", image } : { title: "Home" }),
    pages: () =>
      Effect.succeed({
        cover: photo,
        total: 2,
        pages: [image, photo],
        back: image,
      }),
    picture: () =>
      Effect.succeed({ data: pngInNodeBuffer, mimeType: "image/png" }),
    album: () => Effect.succeed([photo, image]),
    pair: () => Effect.succeed({ front: image }),
  });

  const calls = [
    call("shot"),
    call("maybe", { present: true }),
    call("maybe", { present: false }),
    call("pages"),
    call("picture"),
    call("album"),
    call("pair"),
  ];

  const expectedResults = [
    {
      isError: false,
      structuredContent: { screen },
      content: [
        { type: "text", text: JSON.stringify({ screen }) },
        imageBlockAsSent(image, "image"),
      ],
    },
    {
      isError: false,
      structuredContent: { title: "Home" },
      content: [
        { type: "text", text: '{"title":"Home"}' },
        imageBlockAsSent(image, "image"),
      ],
    },
    {
      isError: false,
      structuredContent: { title: "Home" },
      content: [{ type: "text", text: '{"title":"Home"}' }],
    },
    {
      isError: false,
      structuredContent: { total: 2 },
      content: [
        { type: "text", text: '{"total":2}' },
        imageBlockAsSent(photo, "cover"),
        imageBlockAsSent(image, "pages"),
        imageBlockAsSent(photo, "pages"),
        imageBlockAsSent(image, "back"),
      ],
    },
    { isError: false, content: [imageBlockAsSent(image)] },
    {
      isError: false,
      content: [imageBlockAsSent(photo), imageBlockAsSent(image)],
    },
    { isError: false, content: [imageBlockAsSent(image, "front")] },
  ];

  const Listed = Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({
        tools: Schema.Array(
          Schema.Struct({
            name: Schema.String,
            outputSchema: Schema.optionalKey(Schema.Json),
          })
        ),
      }),
    })
  );

  const outputSchemas = (line: string) =>
    Object.fromEntries(
      Schema.decodeSync(Listed)(line).result.tools.map(
        ({ name, outputSchema }) => [name, outputSchema]
      )
    );

  it.effect("lifts each media field into an image block, over HTTP", () =>
    Effect.gen(function* () {
      const [listed = "", ...answered] = yield* answersOverHttp([
        { method: "tools/list" },
        ...calls,
      ]).pipe(
        Effect.provide(Testing.layer(ActionMcp.layerHttp(apps, options)))
      );

      expect(answered.map(replyOf)).toStrictEqual(
        expectedResults.map((result) => ({ result }))
      );

      const schemas = outputSchemas(listed);

      expect(schemas["shot"]).toStrictEqual(schemas["plain"]);
      expect(schemas["maybe"]).toStrictEqual(schemas["title"]);
      expect(schemas["pages"]).toStrictEqual(schemas["total"]);

      expect(Object.keys(schemas)).toStrictEqual(
        actions.map(({ name }) => name)
      );

      for (const name of ["picture", "album", "pair"]) {
        expect(schemas[name]).toBeUndefined();
      }
    })
  );

  it.effect(
    "decodes each media success in ActionMcp.client as the handler returned it",
    () =>
      Effect.gen(function* () {
        const client = yield* ActionMcp.client(actions);

        expect(yield* client.shot()).toStrictEqual({ screen, image });
        expect(
          yield* ActionMcp.decodeResult(Shot, expectedResults[0])
        ).toStrictEqual({ screen, image });
        expect(yield* client.maybe({ present: true })).toStrictEqual({
          title: "Home",
          image,
        });
        expect(yield* client.maybe({ present: false })).toStrictEqual({
          title: "Home",
        });

        expect(yield* client.pages()).toStrictEqual({
          cover: photo,
          total: 2,
          pages: [image, photo],
          back: image,
        });

        expect(yield* client.picture()).toStrictEqual(image);
        expect(yield* client.album()).toStrictEqual([photo, image]);
        expect(yield* client.pair()).toStrictEqual({ front: image });
      }).pipe(Effect.provide(Testing.layer(ActionMcp.layerHttp(apps, options))))
  );
});

describe("a union of text and media", () => {
  const View = Action.make("view", {
    ...read,
    input: { picture: Schema.Boolean },
    success: Schema.Union([Schema.String, Action.Image]),
  });

  const viewing = Action.implement(View, ({ picture }) =>
    Effect.succeed(picture ? image : 'say "hi"')
  );

  it.effect(
    "answers its text as the raw text block and its image as the image block alone, and ActionMcp.client decodes both",
    () =>
      Effect.gen(function* () {
        const [listed = "", ...answered] = yield* answersOverHttp([
          { method: "tools/list" },
          call("view", { picture: false }),
          call("view", { picture: true }),
        ]);

        expect(answered.map(replyOf)).toStrictEqual([
          {
            result: {
              isError: false,
              content: [{ type: "text", text: 'say "hi"' }],
            },
          },
          { result: { isError: false, content: [imageBlockAsSent(image)] } },
        ]);
        expect(listed).not.toContain("outputSchema");

        const client = yield* ActionMcp.client([View]);

        expect(yield* client.view({ picture: false })).toBe('say "hi"');
        expect(yield* client.view({ picture: true })).toStrictEqual(image);
      }).pipe(
        Effect.provide(Testing.layer(ActionMcp.layerHttp(viewing, options)))
      )
  );
});
