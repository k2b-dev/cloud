import { expect, test } from "bun:test";
import { formFieldError } from "./form-input-validation";

const context = { locale: "de", dateConfig: { timeZone: "Europe/Berlin" } };
test("local scalar checks reuse field constraints and form-required overrides", () => {
  const date = { type: "date", config: {}, required: false };
  expect(formFieldError(date, { required: true }, null, context)).toBe("Bitte einen Wert eingeben.");
  expect(formFieldError(date, {}, null, context)).toBeUndefined();
  expect(formFieldError(date, {}, "2026-02-30", context)).toBeDefined();
  const number = { type: "number", config: { min: "0.0001", decimalPlaces: 4 }, required: true };
  expect(formFieldError(number, {}, "1.5", context)).toBeUndefined();
  expect(formFieldError(number, {}, "9007199254740993.1234", context)).toBeUndefined();
  for (const input of ["0", "bad", "1.23456"]) expect(formFieldError(number, {}, input, context)).toBeDefined();
  expect(formFieldError({ type: "text", config: { maxLength: 3 }, required: false }, {}, "long", context)).toBeDefined();
  expect(formFieldError({ type: "relation", config: {}, required: true }, {}, [], context)).toBeDefined();
  expect(formFieldError({ type: "relation", config: {}, required: true }, {}, ["REC001"], context)).toBeUndefined();
  expect(formFieldError({ type: "relation", config: {}, required: true }, {}, ["tmp_new"], context)).toBeUndefined();
});

for (const requirement of [{ required: "entry" }, { required: "field" }, { required: "both" }]) {
  for (const value of [undefined, null, false, true]) {
    test(`required checkbox (${requirement.required}) accepts only true: ${String(value)}`, () => {
      const field = { type: "boolean", config: {}, required: requirement.required !== "entry" };
      const entry = { required: requirement.required !== "field" };
      expect(formFieldError(field, entry, value, context)).toBe(value === true ? undefined : "Bitte bestätige das.");
    });
  }
}

for (const value of [undefined, null, false, true]) {
  test(`optional checkbox accepts ${String(value)}`, () => {
    expect(formFieldError({ type: "boolean", config: {}, required: false }, {}, value, context)).toBeUndefined();
  });
}

test("the e-mail patterns Grids offers say so, any other pattern stays a pattern", () => {
  for (const regex of ["^[^ @]+@[^ @]+\\.[^ @]{2,}$", "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$"]) {
    const address = { type: "text", config: { regex }, required: true };
    expect(formFieldError(address, {}, "mia.lindqvist@", context)).toBe("Bitte eine vollständige E-Mail-Adresse.");
    expect(formFieldError(address, {}, "mia.lindqvist@example.org", context)).toBeUndefined();
  }
  // a code of eight signs takes an address and no bare word, and is no address
  for (const regex of ["^.{8,}$", "^[0-9]{5}$", "^@[a-z]+$", "^[A-Z]{2}-[0-9]+$"])
    expect(formFieldError({ type: "text", config: { regex }, required: true }, {}, "!", context)).toBe(
      "Der Text entspricht nicht dem vorgegebenen Muster.",
    );
});

test("required object-list boolean columns still accept false", () => {
  const field = {
    type: "object_list",
    required: true,
    config: { fields: [{ id: "Agreed", name: "Agreed", type: "boolean", required: true }] },
  };
  expect(formFieldError(field, {}, [{ Agreed: false }], context)).toBeUndefined();
});
