import { expect, test } from "bun:test";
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
