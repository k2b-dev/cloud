import { expect, test } from "bun:test";
import type { Field } from "../../engine/model";
import { optionColor } from "./bases/identity";
import { choiceColor } from "./record-values";

// An option's colour is its own entry in `colors`: an option named like a property every object inherits finds none.

test("an option named like an inherited property has no colour; one it was given is its own", () => {
  const field: Field = { name: "art", type: "select", options: ["constructor", "toString", "Karte"], colors: { Karte: "blue" } };
  expect(choiceColor(field, "constructor")).toBeUndefined();
  expect(choiceColor(field, "toString")).toBeUndefined();
  expect(choiceColor(field, "hasOwnProperty")).toBeUndefined();
  expect(choiceColor(field, "Karte")).toBe(optionColor("blue"));
  const own: Field = { ...field, colors: { constructor: "red" as const } };
  expect(choiceColor(own, "constructor")).toBe(optionColor("red"));
  // a field without colours, and a value that is no word
  expect(choiceColor({ name: "art", type: "select", options: ["constructor"] }, "constructor")).toBeUndefined();
  expect(choiceColor(field, 3)).toBeUndefined();
});
