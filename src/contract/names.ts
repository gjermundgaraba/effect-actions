import { Array, pipe } from "effect";

import type * as Action from "./Action.js";

const namePattern = "[A-Za-z0-9_-]{1,128}";

const validName = new globalThis.RegExp(`^${namePattern}$`, "u");

const reserved = [
  ["then", "which would make a client a thenable, awaited as a promise"],
  ["watch", "every client's method for events"],
] as const;

export const reservedNames: readonly string[] = Array.map(
  reserved,
  ([name]) => name
);

export const reservedList = pipe(
  reservedNames,
  Array.map((name) => `"${name}"`),
  Array.join(" or ")
);

export const assertName = (name: string): void => {
  if (!validName.test(name) || reservedNames.includes(name)) {
    throw new Error(
      `Invalid action name: ${name} (use ${namePattern}, other than ${pipe(
        reserved,
        Array.map(([reservedName, why]) => `"${reservedName}", ${why}`),
        Array.join(", and ")
      )})`
    );
  }
};

const eventNamePattern = "[a-z0-9_-]+(\\.[a-z0-9_-]+)*";

const validEventName = new globalThis.RegExp(`^${eventNamePattern}$`, "u");

export const assertEventName = (name: string): void => {
  if (name.length > 128 || !validEventName.test(name)) {
    throw new Error(
      `Invalid event name: ${name} (use lowercase dot-separated segments of [a-z0-9_-], at most 128 characters)`
    );
  }
};

export const assertDistinct = <T>(
  what: string,
  items: readonly T[],
  nameOf: (item: T) => string,
  {
    claimantOf = nameOf,
    labelOf = nameOf,
    fix,
  }: {
    readonly claimantOf?: (item: T) => string;
    readonly labelOf?: (item: T) => string;
    readonly fix: string;
  }
): void => {
  const seen = new Map<string, T>();

  for (const item of items) {
    const name = nameOf(item);
    const other = seen.get(name);

    if (other !== undefined) {
      const claimants = [claimantOf(other), claimantOf(item)];

      const by =
        claimants[0] === claimants[1]
          ? ""
          : `, claimed by ${Array.join(claimants, " and ")}`;

      throw new Error(`Duplicate ${what}: ${labelOf(other)}${by} (${fix})`);
    }

    seen.set(name, item);
  }
};

export const heldOnce = "pass one implementation of it, or rename one";

export const assertOnce = (
  what: string,
  actions: ReadonlyArray<Pick<Action.Any, "name">>,
  fix = "list it once, or rename one"
): void => {
  assertDistinct(what, actions, (action) => action.name, { fix });
};

export const assertKnown = (
  what: string,
  keys: readonly string[],
  names: readonly string[],
  fix: string
): void => {
  const unknown = Array.filter(keys, (key) => !names.includes(key));

  if (Array.isArrayNonEmpty(unknown)) {
    throw new Error(`Unknown ${what}: ${Array.join(unknown, ", ")} (${fix})`);
  }
};
