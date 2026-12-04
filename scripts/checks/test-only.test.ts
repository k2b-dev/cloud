import { expect, test } from "bun:test";
import { focusedTests } from "./test-only";

test("a focused test is found by its line; .only in a string or a comment is not", () => {
  const source = [
    "test.only('a', () => {});",
    "it.only.each([1])('b %i', () => {});",
    "describe.only('c', () => {});",
    "const text = `test.only(...)`; // it.only",
    "test('d', () => {});",
  ].join("\n");
  expect(focusedTests(source)).toEqual([1, 2, 3]);
});
