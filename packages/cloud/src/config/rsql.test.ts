import { expect, test } from "bun:test";
import { RSQL_SETTINGS } from "./rsql";

test("The platform owns the RSQL connection and keeps the token secret without an environment override", () => {
  expect(RSQL_SETTINGS["rsql.api_token"].kind).toBe("secret");
  expect(Object.values(RSQL_SETTINGS).every((setting) => !("envVariable" in setting))).toBe(true);
  const validate = RSQL_SETTINGS["rsql.url"].validate;
  for (const value of ["", "http://rsql:8080", "https://database.example/rsql"]) expect(validate(value)).toBeUndefined();
  for (const value of [
    123,
    "file:///data/database",
    "https://user:password@database.example",
    "https://database.example?token=secret",
    "https://database.example#fragment",
  ])
    expect(validate(value)).toBeDefined();
});
