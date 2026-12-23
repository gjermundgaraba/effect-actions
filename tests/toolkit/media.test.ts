import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema, Stream } from "effect";
import { Base64 } from "effect/encoding";

import * as Action from "../../src/contract/Action.js";
import * as ActionToolkit from "../../src/toolkit/ActionToolkit.js";

const read = {
  description: "Looks",
  readOnly: true,
  caller: Action.Anyone,
} as const;

const png = new Uint8Array([137, 80, 78, 71]);

const jpeg = new Uint8Array([255, 216, 255]);

const image = { data: png, mimeType: "image/png" };

const photo = { data: jpeg, mimeType: "image/jpeg" };

const filePartOf = ({ data, mimeType }: typeof Action.Image.Type) => ({
  type: "file",
  mediaType: mimeType,
  data,
});

const textPartOf = (json: Schema.Json) => ({
  type: "text",
  text: JSON.stringify(json),
});

const Shot = Action.make("shot", {
  ...read,
  success: { caption: Schema.String, image: Action.Image },
});

const Album = Action.make("album", {
  ...read,
  success: Schema.Array(Action.Image),
});

const Framed = Action.make("framed", {
  ...read,
  success: { image: Action.Image },
});

const Caption = Action.make("caption", {
  ...read,
  success: { caption: Schema.String },
});

const Nested = Action.make("nested", {
  ...read,
  success: { screen: Schema.Struct({ image: Action.Image }) },
});

const Render = Action.make("render", {
  ...read,
  success: { caption: Schema.String, image: Action.Image },
  progress: { percent: Schema.Finite },
});

const Note = Action.make("note", {
  ...read,
  success: Schema.Union([Schema.String, Action.Image]),
});

const Seen = Action.make("seen", {
  ...read,
  success: Schema.Union([Schema.String, Action.Image]),
});

const Card = Action.make("card", {
  ...read,
  success: Schema.Union([
    Schema.Struct({ title: Schema.String }),
    Action.Image,
  ]),
});

const Strip = Action.make("strip", {
  ...read,
  success: Schema.Union([Schema.String, Schema.Array(Action.Image)]),
});

const tools = ActionToolkit.make(
  Action.implement(
    [Shot, Album, Framed, Caption, Nested, Render, Note, Seen, Card, Strip],
    {
      card: () => Effect.succeed({ title: "bed" }),
      strip: () => Effect.succeed([]),
      note: () => Effect.succeed("bed"),
      seen: () => Effect.succeed(image),
      shot: () => Effect.succeed({ caption: "bed", image }),
      album: () => Effect.succeed([image, photo]),
      framed: () => Effect.succeed({ image }),
      caption: () => Effect.succeed({ caption: "bed" }),
      nested: () => Effect.succeed({ screen: { image } }),
      render: (_input, { progress }) =>
        Effect.as(progress({ percent: 50 }), { caption: "bed", image }),
    }
  )
);

const resultsOf = (name: keyof typeof tools.toolkit.tools) =>
  Effect.flatMap(tools.toolkit, (toolkit) =>
    Effect.flatMap(toolkit.handle(name, {}), Stream.runCollect)
  ).pipe(Effect.provide(tools.layer));

describe("a toolkit tool of an action answering media", () => {
  it.effect(
    "sends the model a struct success's other fields as one JSON text part, then its image as a file part, and the application the typed success",
    () =>
      Effect.gen(function* () {
        const [returned] = yield* resultsOf("shot");

        expect(returned?.modelOutput).toMatchObject([
          textPartOf({ caption: "bed" }),
          filePartOf(image),
        ]);
        expect(returned?.result).toStrictEqual({ caption: "bed", image });
        expect(returned?.encodedResult).toStrictEqual({
          caption: "bed",
          image: { data: Base64.encode(png), mimeType: "image/png" },
        });
      })
  );

  it.effect(
    "sends a union of text and an image as its text, or as its image alone",
    () =>
      Effect.gen(function* () {
        const [note] = yield* resultsOf("note");
        const [seen] = yield* resultsOf("seen");

        expect(note?.modelOutput).toMatchObject([
          { type: "text", text: "bed" },
        ]);
        expect(seen?.modelOutput).toMatchObject([filePartOf(image)]);
      })
  );
});
