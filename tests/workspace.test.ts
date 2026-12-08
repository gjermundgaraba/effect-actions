import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";

const workspace = readFileSync(
  new URL("../pnpm-workspace.yaml", import.meta.url),
  "utf-8"
);

describe("pnpm-workspace.yaml", () => {
  it("names the directories pnpm links Ultracite's skill into, since pnpm otherwise detects an agent and fails the install where none is, as in a Docker build", () => {
    expect(workspace).toMatch(/^skills:\n {2}dirs:\n {4}- \S/mu);
  });

  it("releases every public package at the root's version, which the release tag names", () => {
    const Package = Schema.Struct({
      name: Schema.String,
      private: Schema.optional(Schema.Boolean),
      version: Schema.String,
    });

    const { version } = Schema.decodeSync(Schema.fromJsonString(Package))(
      readFileSync(new URL("../package.json", import.meta.url), "utf-8")
    );

    const published = Schema.decodeSync(
      Schema.fromJsonString(Schema.Array(Package))
    )(
      execFileSync("vp", ["exec", "pnpm", "ls", "-r", "--depth=-1", "--json"], {
        cwd: new URL("..", import.meta.url),
        encoding: "utf-8",
      })
    ).filter((pkg) => pkg.private !== true);

    expect(published.length).toBeGreaterThan(1);
    expect(
      Object.fromEntries(published.map((pkg) => [pkg.name, pkg.version]))
    ).toStrictEqual(
      Object.fromEntries(published.map((pkg) => [pkg.name, version]))
    );
  });
});
