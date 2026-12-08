import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createOwnerlessRatchet } from "./ownerless-known";

const ratchetOf = (known: string[], filtered = false, selfTests: string[] = []) => {
  const state = { file: "", lines: [] as string[] };
  const ratchet = createOwnerlessRatchet(
    new Set(known),
    () => state.file,
    () => filtered,
    (line) => state.lines.push(line),
    new Set(selfTests),
  );
  return { state, ratchet };
};

test("a listed file reports its memos outside an owner and passes; another file fails at its close", () => {
  const { state, ratchet } = ratchetOf(["packages/a/known.browser.test.ts"]);
  state.file = "packages/a/known.browser.test.ts";
  expect(ratchet.known()).toBe(true);
  ratchet.found("stack of the known one");
  expect(state.lines).toEqual([
    "known memo outside an owner in packages/a/known.browser.test.ts (packages/ui/test/ownerless-known.txt): stack of the known one",
  ]);
  expect(() => ratchet.check()).not.toThrow();
  state.file = "packages/a/new.browser.test.ts";
  expect(ratchet.known()).toBe(false);
  ratchet.found("stack of the new one");
  expect(() => ratchet.check()).toThrow("packages/a/new.browser.test.ts made 1 memo(s) outside an owner, first at:\nstack of the new one");
  // a file off the list without memos closes quietly
  state.file = "packages/a/other.browser.test.ts";
  expect(() => ratchet.check()).not.toThrow();
});

test("a listed file without memos fails at its close after a whole run, and only says so after a filtered one", () => {
  const whole = ratchetOf(["packages/a/fixed.browser.test.ts"]);
  whole.state.file = "packages/a/fixed.browser.test.ts";
  expect(() => whole.ratchet.check()).toThrow("remove it from packages/ui/test/ownerless-known.txt");
  const filtered = ratchetOf(["packages/a/fixed.browser.test.ts"], true);
  filtered.state.file = "packages/a/fixed.browser.test.ts";
  expect(() => filtered.ratchet.check()).not.toThrow();
  expect(filtered.state.lines).toEqual([
    "packages/a/fixed.browser.test.ts made no memo outside an owner: remove it from packages/ui/test/ownerless-known.txt, unless the file ran only partly (test.only) (once a run of the whole file confirms it)",
  ]);
});

test("only the guard's own tests take back the memos they make on purpose, and only as many as they name", () => {
  const guard = "packages/ui/src/v2/owner-guard.browser.test.ts";
  const { state, ratchet } = ratchetOf([], false, [guard]);
  state.file = guard;
  ratchet.found("on purpose");
  ratchet.found("by mistake");
  expect(() => ratchet.consume(3)).toThrow("made 2 memo(s) outside an owner, not 3");
  ratchet.consume(1);
  // the other one is still a finding
  expect(() => ratchet.check()).toThrow("made 1 memo(s) outside an owner");
  state.file = "packages/a/app.browser.test.ts";
  ratchet.found("in an app");
  expect(() => ratchet.consume(1)).toThrow("is no test of the guard itself");
});

test("the list names existing test files, one per line, sorted, each once", () => {
  const listed = readFileSync(resolve(import.meta.dir, "ownerless-known.txt"), "utf8")
    .split("\n")
    .filter(Boolean);
  expect(listed).toEqual([...new Set(listed)].sort());
  for (const file of listed) expect(Bun.file(resolve(import.meta.dir, "../../..", file)).size).toBeGreaterThan(0);
});
