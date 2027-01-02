import { expect, test } from "bun:test";
import { FACT_KINDS, readMember, readValue, showValue } from "./values";

const ID = "11111111-1111-4111-8111-111111111111";
const en = { locale: "en" };

test("a person is an account, a tag its normal name, and a link a note or a web address", () => {
  for (const [kind, typed, stored] of [
    ["person", ID.toUpperCase(), `user:${ID}`],
    ["person", `user:${ID}`, `user:${ID}`],
    ["person", "Ada Renz", null],
    ["tags", "Garden", "#garden"],
    ["tags", "#garden", "#garden"],
    ["tags", "two words", null],
    ["link", "note://abc123", "note://abc123"],
    ["link", "note://abc123#part", "note://abc123#part"],
    ["link", "example.com/plan", "https://example.com/plan"],
    ["link", "https://example.com", "https://example.com"],
    ["link", "javascript:alert(1)", null],
    ["link", "mara@example.com", null],
    ["link", "two words", null],
  ] as const)
    expect(readMember(kind, typed), `${kind} ${typed}`).toBe(stored);
});

test("several stand one after the other, each once, and one that does not fit marks the value", () => {
  expect(readValue("tags", "Garden, #harvest, garden", en)).toBe("#garden, #harvest");
  expect(readValue("link", "note://abc123, example.com", en)).toBe("note://abc123, https://example.com");
  expect(readValue("person", `user:${ID}, Ada`, en)).toBeNull();
  expect(readValue("tags", 12, en)).toBeNull();
});

test("people read names and plain addresses, and the stored form where nobody knows a name", () => {
  const nameOf = (member: string) => ({ [`user:${ID}`]: "Ada Renz", "note://abc123": "Seed list" })[member];
  expect(showValue("person", `user:${ID}`, { ...en, nameOf })).toBe("Ada Renz");
  expect(showValue("link", "note://abc123, https://www.example.com/", { ...en, nameOf })).toBe("Seed list, example.com");
  expect(showValue("person", `user:${ID}`, en)).toBe(`user:${ID}`);
});

test("what fills itself takes no value", () => {
  for (const kind of FACT_KINDS) for (const value of ["2027-01-15", 3, true]) expect(readValue(kind, value, en)).toBeNull();
});
