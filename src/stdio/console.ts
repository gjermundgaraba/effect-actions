import { Console, Effect, Function } from "effect";

const stderrOnlyConsole = (console: Console.Console): Console.Console => {
  const write = (...args: readonly unknown[]) => {
    console.error(...args);
  };

  return {
    assert: (condition, ...args: readonly unknown[]) => {
      if (!condition) {
        write(...args);
      }
    },
    clear: Function.constVoid,
    count: write,
    countReset: Function.constVoid,
    debug: write,
    dir: write,
    dirxml: write,
    error: write,
    group: write,
    groupCollapsed: write,
    groupEnd: Function.constVoid,
    info: write,
    log: write,
    table: write,
    time: Function.constVoid,
    timeEnd: write,
    timeLog: write,
    trace: write,
    warn: write,
  };
};

export const withStderrConsole = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.provideServiceEffect(
    effect,
    Console.Console,
    Effect.map(Effect.service(Console.Console), stderrOnlyConsole)
  );
