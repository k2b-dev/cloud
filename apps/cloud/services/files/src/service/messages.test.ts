import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { refusalMessages, refuse } from "./messages";

test("every refusal has a text in each language", () => {
  expect(refusalMessages.check()).toEqual([]);
  expect(refuse("de-DE", "NAME_LONG", { bytes: 300, limit: 255 })).toMatchObject({
    ok: false,
    error: { code: "NAME_LONG", status: 400, message: expect.stringContaining("weil er 300 Bytes hat und höchstens 255 erlaubt sind") },
  });
  expect(refuse("en", "TOO_MANY_TO_MOVE", { limit: 50_000 })).toMatchObject({
    error: { status: 409, message: expect.stringContaining("more than 50,000 files and folders") },
  });
});

// `err.notFound("Storage")` answers in English, whatever the language of the request. Only what can never happen may use it.
test("the application refuses with a text of its own, never with an English one of a library", async () => {
  const foreign: string[] = [];
  for await (const path of new Bun.Glob("**/*.{ts,tsx}").scan(resolve(import.meta.dir, ".."))) {
    if (/\.(test|fixture|test-fixture)\.tsx?$/.test(path)) continue;
    const source = await Bun.file(resolve(import.meta.dir, "..", path)).text();
    for (const [use] of source.matchAll(/\berr\.(?!internal\b)\w+/g)) foreign.push(`${path}: ${use}`);
  }
  expect(foreign).toEqual([]);
});
