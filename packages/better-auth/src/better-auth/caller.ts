import {
  getCurrentDBAdapterAsyncLocalStorage,
  runWithAdapter,
} from "@better-auth/core/context";
import type { DBAdapter } from "@better-auth/core/db/adapter";
import type { Context } from "effect";

const callers = new WeakMap<object, Context.Context<never>>();

/** Runs `evaluate` with `context` on a copy of `adapter` in Better Auth's store, where `callerOf` finds it. */
export const calling = async <A>(
  adapter: unknown,
  context: Context.Context<never>,
  evaluate: () => Promise<A>
): Promise<A> => {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const called: DBAdapter = { ...(adapter as DBAdapter) };

  callers.set(called, context);

  return await runWithAdapter(called, evaluate);
};

/** The context of the package's call Better Auth is serving, if any. */
export const callerOf = async <R>(): Promise<
  Context.Context<R> | undefined
> => {
  const adapter = await getCurrentDBAdapterAsyncLocalStorage()
    .then((storage) => storage.getStore()?.adapter)
    .catch(() => undefined);

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (adapter === undefined ? undefined : callers.get(adapter)) as
    | Context.Context<R>
    | undefined;
};
