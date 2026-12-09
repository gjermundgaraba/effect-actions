import { Context, Layer } from "effect";
import type { Effect, Scope } from "effect";

export const uniqueKey = (): string => Math.random().toString(36).slice(2);

export interface Memoized<S, E, R> {
  readonly key: Context.Key<S, S>;
  readonly layer: Layer.Layer<S, E, R>;
}

export const memoized = <S, E, R>(
  build: Effect.Effect<S, E, R>
): Memoized<S, E, Exclude<R, Scope.Scope>> => {
  const key = Context.Service<S>(
    `effect-actions/Implementation/${uniqueKey()}`
  );

  return { key, layer: Layer.effect(key, build) };
};
