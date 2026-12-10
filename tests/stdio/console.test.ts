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

it.effect("writes nothing to stdout, whichever method is called", () =>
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

    const methods: ReadonlyArray<(written: string) => void> =
      Object.values(console);

    for (const method of methods) {
      method("written");
    }

    expect(stdout.written()).toBe("");
    expect(stderr.written()).toContain("written");
  })
);
