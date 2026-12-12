import { expect, test } from "bun:test";
import { GroupNameInputSchema } from "./shared";

test("group creation canonicalizes Unicode and visible whitespace before deriving identity", () => {
  for (const value of [" Büro  Leitung ", "Bu\u0308ro Leitung", "Büro\u00a0Leitung", "Büro\u2003Leitung"]) {
    expect(GroupNameInputSchema.parse(value)).toBe("Büro Leitung");
  }
});

test("group creation rejects control and format characters before trimming", () => {
  for (const character of ["\0", "\t", "\n", "\r", "\u0085", "\u200b", "\u202e", "\u2066", "\ufeff"]) {
    expect(GroupNameInputSchema.safeParse(`${character}Büro Leitung`).success).toBe(false);
  }
  expect(GroupNameInputSchema.safeParse(" ").success).toBe(false);
  expect(GroupNameInputSchema.safeParse("a".repeat(121)).success).toBe(false);
});
