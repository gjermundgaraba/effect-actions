import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { renderSkill, skillDirectory } from "../scripts/skill.ts";

const sorted = (names: readonly string[]) =>
  names.toSorted((left, right) => left.localeCompare(right));

describe("the effect-actions skill", () => {
  it("keeps skills/effect-actions equal to docs/ (run `vp run docs:sync`)", () => {
    const expected = renderSkill();

    expect(sorted(readdirSync(skillDirectory))).toStrictEqual(
      sorted(expected.map((file) => file.path))
    );

    for (const file of expected) {
      expect(
        readFileSync(path.join(skillDirectory, file.path), "utf-8"),
        file.path
      ).toBe(file.content);
    }
  });
});
