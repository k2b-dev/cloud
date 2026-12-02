import { expect, test } from "bun:test";
import type { RequestActor } from "../contracts";
import { aiPrefsUserId } from "./prefs";

// Gustav's settings, "Über dich" among them, are read and written under the person's own user id only: the routes take
// no user from the request, they take it from the actor.

test("a person's settings are keyed by themselves; an account acting for nobody has none", () => {
  const person = { kind: "user", user: { id: "u-mira" } } as unknown as RequestActor;
  const forMira = { kind: "service_account", delegatedUser: { id: "u-mira" } } as unknown as RequestActor;
  const forNobody = { kind: "service_account", delegatedUser: null } as unknown as RequestActor;
  expect(aiPrefsUserId(person)).toBe("u-mira");
  expect(aiPrefsUserId(forMira)).toBe("u-mira");
  expect(aiPrefsUserId(forNobody)).toBeNull();
  expect(aiPrefsUserId(undefined)).toBeNull();
});
