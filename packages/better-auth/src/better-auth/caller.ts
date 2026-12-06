import {
  defineRequestState,
  hasRequestState,
  runWithRequestState,
} from "@better-auth/core/context";
import { Context } from "effect";

const callerContext = defineRequestState(() => Context.empty());

export const withCaller = async <A>(
  context: Context.Context<never>,
  call: () => Promise<A>
) =>
  await runWithRequestState(new WeakMap([[callerContext.ref, context]]), call);

export const callerOf = async (): Promise<Context.Context<never>> =>
  (await hasRequestState()) ? await callerContext.get() : Context.empty();

export const setCaller = async (context: Context.Context<never>) => {
  if (await hasRequestState()) {
    await callerContext.set(context);
  }
};
