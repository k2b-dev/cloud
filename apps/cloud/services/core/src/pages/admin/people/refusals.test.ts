import { expect, test } from "bun:test";
import { peopleMessages } from "./messages";
import { askPeopleApi } from "./people-api.test-fixture";
import { refusalOf } from "./refusals";

// What the real route answers to a wrong body: each reason stands at its own field, in the words of the page.
const person = "0193f2a4-71c8-7000-8000-000000000501";
const refused = async (method: string, path: string, body: object) => {
  const response = await askPeopleApi(method, path, JSON.stringify(body));
  expect(response.status).toBe(400);
  const { message } = (await response.json()) as { message: string };
  return refusalOf({ status: response.status, message }, peopleMessages.resolve(["de"]).t);
};
const names = { givenname: "Jana", sn: "Berg" };

test("every wrong field of a new person is named, and nothing stands beside the buttons", async () => {
  expect(
    await refused("POST", "", {
      kind: "guest",
      givenname: "a".repeat(101),
      sn: "b".repeat(101),
      email: "jana.berg",
      groupIds: Array.from({ length: 21 }, () => person),
      lastDay: "2027-02-30",
    }),
  ).toEqual({
    givenname: "Höchstens 100 Zeichen.",
    sn: "Höchstens 100 Zeichen.",
    email: "Keine gültige E-Mail-Adresse.",
    groupIds: "Höchstens 20 Gruppen.",
    lastDay: "Kein gültiger Tag.",
  });
});

test("one wrong field leaves the others alone", async () => {
  expect(await refused("POST", "", { kind: "person", ...names, givenname: "a".repeat(101) })).toEqual({
    givenname: "Höchstens 100 Zeichen.",
  });
  expect(await refused("POST", "", { kind: "person", ...names, sn: " " })).toEqual({ sn: "Bitte ausfüllen." });
  expect(await refused("POST", "", { kind: "person", ...names, groupIds: ["aushilfen"] })).toEqual({
    groupIds: "Nur bestehende Gruppen von Core lassen sich wählen.",
  });
});

test("a changed person, and a last day of its own", async () => {
  expect(await refused("PATCH", `/${person}`, { ...names, displayName: "c".repeat(201), email: "jana.berg" })).toEqual({
    displayName: "Höchstens 200 Zeichen.",
    email: "Keine gültige E-Mail-Adresse.",
  });
  expect(await refused("PUT", `/${person}/last-day`, { lastDay: "2027-02-30" })).toEqual({ lastDay: "Kein gültiger Tag." });
});

test("what belongs to no field of a dialog stands beside the buttons, also next to a field", async () => {
  const both = await refused("POST", "", { kind: "robot", ...names, email: "jana.berg" });
  expect(both.email).toBe("Keine gültige E-Mail-Adresse.");
  expect(both.words).toStartWith("kind: ");
});
