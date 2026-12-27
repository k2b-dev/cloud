import { expect, test } from "bun:test";
import { type HistoryActorNames, historyActorFace, historyActorLabel, historyMessages } from "./history-actor";

const anna = { id: "p-1", name: "Anna", avatarHash: "h1" };
const backup = { id: "a-1", name: "Backup script" };

test("the sentence follows the language and names the person only beside an account of theirs", () => {
  const said = (actor: HistoryActorNames) => ["en", "de"].map((locale) => historyActorLabel(actor, locale));
  expect(said({ person: anna, account: null })).toEqual(["Anna", "Anna"]);
  expect(said({ person: anna, account: backup })).toEqual(["Anna via Backup script", "Anna über Backup script"]);
  expect(said({ person: null, account: { id: "a-2", name: "Invoices" } })).toEqual(["Invoices", "Invoices"]);
  // nobody of this id is known anymore
  expect(said({ person: { id: "p-2" }, account: null })).toEqual(["Unknown person", "Unbekannte Person"]);
  expect(historyActorLabel({ person: null, account: { id: "a-3", deleted: true } }, "en")).not.toContain("a-3");
  // an unknown language reads as English, and a second key of the same name is no problem
  expect(historyActorLabel({ person: anna, account: { ...backup, id: "a-4" } }, "xx")).toBe("Anna via Backup script");
});

test("a name that contains the words of the message stays whole", () => {
  expect(historyActorLabel({ person: { id: "p-3", name: "Via ${person}" }, account: { id: "a-5", name: "$& via" } }, "en")).toBe(
    "Via ${person} via $& via",
  );
});

test("every language has both sentences, and both name the person and the account", () => {
  for (const locale of ["en", "de"]) {
    const { t } = historyMessages.resolve([locale]);
    for (const sentence of [t.via({ person: "P1", account: "A1" }), t.viaShown({ person: "P1", account: "A1" })]) {
      expect(sentence).toContain("P1");
      expect(sentence).toContain("A1");
    }
  }
});

test("the picture is the person's with a key, the account's own without a person, and none once the account is deleted", () => {
  expect(historyActorFace({ person: anna, account: backup }, "en")).toEqual({
    name: "Anna",
    image: "/api/accounts/users/p-1/avatar?rev=h1",
    badge: "key",
  });
  expect(historyActorFace({ person: anna, account: null }, "en")).not.toHaveProperty("badge");
  expect(historyActorFace({ person: null, account: backup }, "en")).toEqual({
    name: "Backup script",
    image: "/api/accounts/users/a-1/avatar",
  });
  expect(historyActorFace({ person: null, account: { ...backup, deleted: true } }, "en")).toEqual({ name: "Backup script" });
});
