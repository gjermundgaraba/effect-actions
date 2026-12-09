import { Context, Effect, Layer } from "effect";
import type { Scope } from "effect";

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

export const projected = <B, S>(
  built: Memoized<B, unknown, unknown>,
  project: (value: B) => Effect.Effect<S, unknown, unknown>
): Memoized<S, unknown, unknown> => {
  const one = memoized(Effect.flatMap(Effect.service(built.key), project));

  return { key: one.key, layer: Layer.provide(one.layer, built.layer) };
};
