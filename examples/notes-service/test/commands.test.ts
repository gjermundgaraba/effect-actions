import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Action from "@gjermundgaraba/effect-actions/Action";
import * as ActionHttp from "@gjermundgaraba/effect-actions/ActionHttp";
import * as Testing from "@gjermundgaraba/effect-actions/Testing";
import {
  Arbitrary,
  ConfigProvider,
  Effect,
  FileSystem,
  Layer,
  Schema,
  Stdio,
  Stream,
} from "effect";
import { Command } from "effect/cli";
import { HttpClient, HttpClientRequest } from "effect/http";
import { TestConsole } from "effect/testing";

import { Http } from "../src/Api.js";
import { commands } from "../src/commands.js";
import { ImportNotes, Note } from "../src/notes/Notes.js";
import { NoteStore } from "../src/notes/store.js";
import { routes } from "../src/routes.js";

const served = Testing.layer(routes).pipe(
  Layer.provide([NoteStore.layerMemory, Action.layerIdempotency])
);

const connected = (
  environment: Record<string, string>,
  args: readonly string[],
  stdin = ""
) =>
  Effect.gen(function* () {
    const before = (yield* TestConsole.logLines).length;

    yield* Command.runWith(commands, { version: "0" })(args).pipe(
      Effect.provide(
        Layer.merge(
          ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment)),
          Stdio.layerTest({
            stdin: Stream.make(new TextEncoder().encode(stdin)),
          })
        ).pipe(Layer.provideMerge(NodeServices.layer))
      )
    );

    return (yield* TestConsole.logLines).slice(before);
  });

const run = (token: string, args: readonly string[], stdin = "") =>
  connected({ NOTES_TOKEN: token }, args, stdin);

const fitsAFile = (text: string) =>
  new TextDecoder().decode(new TextEncoder().encode(text)) === text;

const trickyLines = Arbitrary.array(
  Arbitrary.schema(
    Schema.Literals([
      "",
      "# A heading",
      "\\# Escaped",
      "\\\\# Twice",
      "#tag",
      "\r# After a carriage return",
      "\u2028# After a line separator",
    ])
  )
);

const importable = Arbitrary.all([
  Arbitrary.schema(ImportNotes.input),
  Arbitrary.array(trickyLines),
]).pipe(
  Arbitrary.map(([{ notes }, extra]) =>
    notes.map(({ title, body }, place) => ({
      title,
      body: [body, ...(extra[place] ?? [])].join("\n"),
    }))
  ),
  Arbitrary.filter((notes) =>
    notes.every(({ title, body }) => fitsAFile(title) && fitsAFile(body))
  )
);

const as = (token: string) =>
  ActionHttp.client(Http).pipe(
    Effect.updateService(
      HttpClient.HttpClient,
      HttpClient.mapRequest(HttpClientRequest.bearerToken(token))
    )
  );

describe("the commands", () => {
  it.effect(
    "take an argument, a flag and stdin, and print what `render` returns",
    () =>
      Effect.gen(function* () {
        const [created] = yield* run(
          "ada",
          ["create-note", "--title", "Plan"],
          "First draft\n"
        );

        const { id } = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Note)
        )(created);

        expect(yield* run("ada", ["get-note", id])).toStrictEqual([
          "# Plan\n\nFirst draft",
        ]);

        yield* run(
          "ada",
          ["update-note", id, "--revision", "1"],
          "Second draft\n"
        );

        expect(yield* run("ada", ["get-note", id])).toStrictEqual([
          "# Plan\n\nSecond draft",
        ]);
      }).pipe(Effect.provide(served))
  );

  it.effect("run a command of their own beside the derived ones", () =>
    Effect.gen(function* () {
      yield* run("ada", ["create-note", "--title", "Plan"], "First draft\n");
      yield* run("ada", ["create-note", "--title", "Budget"], "Too small\n");

      const files = yield* FileSystem.FileSystem;
      const file = `${yield* files.makeTempDirectoryScoped()}/notes.md`;

      expect(yield* run("ada", ["export", file])).toStrictEqual([
        `Wrote 2 notes to ${file}`,
      ]);
      expect(yield* files.readFileString(file)).toBe(
        "# Plan\n\nFirst draft\n\n# Budget\n\nToo small"
      );
    }).pipe(Effect.provide(Layer.merge(served, NodeServices.layer)))
  );

  it.effect.prop(
    "import every note `export` wrote as it was, whatever its body holds",
    [importable],
    ([notes]) =>
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const file = `${yield* files.makeTempDirectoryScoped()}/notes.md`;

        const [ada, grace] = [yield* as("ada"), yield* as("grace")];

        yield* ada.importNotes({ notes });
        yield* run("ada", ["export", file]);
        yield* run("grace", ["import", file]);

        const { notes: listed } = yield* grace.listNotes();

        const read = yield* Effect.forEach(listed, ({ id }) =>
          grace.getNote({ id })
        );

        expect(read.map(({ title, body }) => ({ title, body }))).toStrictEqual(
          notes
        );
      }).pipe(Effect.provide(Layer.merge(served, NodeServices.layer))),
    { arbitrary: { runs: 50 } }
  );
});
