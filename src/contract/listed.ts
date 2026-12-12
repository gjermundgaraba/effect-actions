import { Array as Arr, Filter } from "effect";

import * as Event from "./Event.js";
import type { Contract } from "./implementation.js";
import { assertOnce } from "./names.js";

export type Only<T extends readonly unknown[], U> = [
  Exclude<T[number], U>,
] extends [never]
  ? Extract<T, readonly U[]>
  : [Extract<T[number], U>] extends [never]
    ? readonly []
    : ReadonlyArray<Extract<T[number], U>>;

export const split = (contracts: readonly Contract[]) => {
  const [events, actions] = Arr.partition(
    contracts,
    Filter.fromPredicate<Contract, Event.Any>(Event.isEvent)
  );

  return { actions, events };
};

export const listed = (contracts: readonly Contract[]) => {
  assertOnce("action or event", contracts);

  return split(contracts);
};
