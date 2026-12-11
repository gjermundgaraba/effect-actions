import { describe, expect, it } from "@effect/vitest";
import { HashMap, Predicate } from "effect";

import { withEvents } from "../../src/mcp/bridge.js";
import { httpProtocol } from "../../src/mcp/protocol.js";

const serving = {
  entries: [],
  actions: [],
  events: [],
  eventSchemas: HashMap.empty(),
  authentication: undefined,
};

const groups = ["clientRpcs", "handlerRpcs", "serverNotificationRpcs"] as const;

const requestsOf = (
  adapter: typeof httpProtocol,
  key: string
): readonly string[] => {
  const group: unknown = Predicate.hasProperty(adapter, key)
    ? adapter[key]
    : undefined;

  return Predicate.hasProperty(group, "requests") &&
    group.requests instanceof Map
    ? [...group.requests.keys()].filter(Predicate.isString)
    : [];
};

describe("the MCP events bridge, over Effect's 2026-07-28 adapter", () => {
  it.each(groups)("finds the adapter's %s as a group of requests", (key) => {
    expect(requestsOf(httpProtocol, key).length).toBeGreaterThan(0);
  });

  it("admits, decodes and announces the events methods beside the adapter's own", () => {
    const extended = withEvents(httpProtocol, serving);
    const methods = ["events/list", "events/poll", "events/stream"];

    expect(requestsOf(extended, "handlerRpcs")).toStrictEqual(
      expect.arrayContaining([
        ...requestsOf(httpProtocol, "handlerRpcs"),
        ...methods,
      ])
    );
    expect(requestsOf(extended, "clientRpcs")).toStrictEqual(
      expect.arrayContaining(methods)
    );
    expect(requestsOf(extended, "serverNotificationRpcs")).toStrictEqual(
      expect.arrayContaining([
        "notifications/events/active",
        "notifications/events/event",
        "notifications/events/heartbeat",
        "notifications/events/error",
        "notifications/events/terminated",
      ])
    );
  });

  it("names the effect line it supports where the adapter's groups moved", () => {
    const moved = Object.defineProperty({ ...httpProtocol }, "handlerRpcs", {
      value: undefined,
    });

    expect(() => withEvents(moved, serving)).toThrow(
      "Effect's MCP 2026-07-28 adapter holds no handlerRpcs group: effect-actions supports MCP events on the effect version its peer range names (install that version)"
    );
  });
});
