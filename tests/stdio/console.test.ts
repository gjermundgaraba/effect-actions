import { Console as NodeConsole } from "node:console";
import { Writable } from "node:stream";

import { expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";

import { withStderrConsole } from "../../src/stdio/console.js";

const memorySink = () => {
  const chunks: string[] = [];

  const stream = new Writable({
    write: (chunk: Buffer, _encoding, done) => {
      chunks.push(chunk.toString());
      done();
    },
  });

  return { stream, written: () => chunks.join("") };
};

const writing = [
  "count",
  "debug",
  "dir",
  "dirxml",
  "error",
  "group",
  "groupCollapsed",
  "info",
  "log",
  "table",
  "timeEnd",
  "timeLog",
  "trace",
  "warn",
] as const satisfies ReadonlyArray<keyof Console.Console>;

it.effect("writes every method's output to stderr and nothing to stdout", () =>
  Effect.gen(function* () {
    const stdout = memorySink();

    const stderr = memorySink();

    const console = yield* withStderrConsole(
      Console.consoleWith(Effect.succeed)
    ).pipe(
      Effect.provideService(
        Console.Console,
        new NodeConsole({ stdout: stdout.stream, stderr: stderr.stream })
      )
    );

    console.assert(false, "assert");

    for (const method of writing) {
      console[method](method);
    }

    console.time("time");
    console.countReset("count");
    console.groupEnd();
    console.clear();

    expect(stdout.written()).toBe("");
    expect(stderr.written()).toBe(
      ["assert", ...writing].map((method) => `${method}\n`).join("")
    );
  })
);
