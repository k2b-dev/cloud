import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createOwnerlessRatchet, ownerlessMessage } from "./ownerless-known";

const memo = `Solid: ${ownerlessMessage} or render will never be disposed`;

test("a listed file reports its memos outside an owner; another file fails on them", () => {
  let file = "packages/a/known.browser.test.ts";
  const lines: string[] = [];
  const ratchet = createOwnerlessRatchet(
    new Set([file]),
    () => file,
    (line) => lines.push(line),
  );
  expect(ratchet.known(memo, "stack")).toBe(true);
  expect(lines).toEqual([`known memo outside an owner in ${file} (packages/ui/test/ownerless-known.txt): stack`]);
  expect(ratchet.known("TypeError: other", "stack")).toBe(false);
  file = "packages/a/new.browser.test.ts";
  expect(ratchet.known(memo)).toBe(false);
});

test("a listed file that makes no memo outside an owner fails at the close until it leaves the list", () => {
  let file = "packages/a/fixed.browser.test.ts";
  const ratchet = createOwnerlessRatchet(
    new Set([file, "packages/a/known.browser.test.ts"]),
    () => file,
    () => {},
  );
  expect(() => ratchet.check()).toThrow("remove it from packages/ui/test/ownerless-known.txt");
  file = "packages/a/known.browser.test.ts";
  ratchet.note(memo);
  expect(() => ratchet.check()).not.toThrow();
  // a file off the list closes quietly
  file = "packages/a/other.browser.test.ts";
  expect(() => ratchet.check()).not.toThrow();
});

test("the list names existing test files, one per line, sorted, each once", () => {
  const listed = readFileSync(resolve(import.meta.dir, "ownerless-known.txt"), "utf8")
    .split("\n")
    .filter(Boolean);
  expect(listed).toEqual([...new Set(listed)].sort());
  for (const file of listed) expect(Bun.file(resolve(import.meta.dir, "../../..", file)).size).toBeGreaterThan(0);
});
