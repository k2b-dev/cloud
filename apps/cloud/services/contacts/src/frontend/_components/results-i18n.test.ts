import { describe, expect, test } from "bun:test";
import "./ssr-test-plugin";
import { detailMessages } from "./detail-messages";
import { resultsMessages } from "./results-messages";

const { liveEventsMessages } = await import("./ContactsLiveEvents.island.tsx");
const { sidebarMessages } = await import("./ContactsSidebar.tsx");
const { spotlightMessages } = await import("./ContactsSpotlightButton.island.tsx");

describe("Contacts results i18n", () => {
  test("German is complete for every catalog", () => {
    const catalogs = { resultsMessages, detailMessages, sidebarMessages, spotlightMessages, liveEventsMessages };
    for (const [name, catalog] of Object.entries(catalogs)) {
      const report = catalog.check().find((entry) => entry.locale === "de");
      expect({ name, missing: report?.missing ?? [], extra: report?.extra ?? [] }).toEqual({ name, missing: [], extra: [] });
    }
  });

  test("resolves representative German messages", () => {
    const { t } = resultsMessages.resolve(["de"]);
    expect(t.loadingContacts).toBe("Kontakte werden geladen…");
    expect(t.emptyFavoritesHint).toBe("Markiere einen Kontakt als Favorit, um ihn hier zu finden.");
    expect(t.clearSearch).toBe("Suche zurücksetzen");
    expect(t.resultCount({ total: 1, search: "Ada" })).toBe("1 Ergebnis für „Ada“");
    expect(t.resultCount({ total: 2, search: "Ada" })).toBe("2 Ergebnisse für „Ada“");
    expect(t.contactCount({ total: 1 })).toBe("1 Kontakt");
    expect(t.contactCount({ total: 2 })).toBe("2 Kontakte");
    expect(t.moveContactsTitle({ count: 1 })).toBe("1 Kontakt verschieben");
    expect(t.moveContactsTitle({ count: 3 })).toBe("3 Kontakte verschieben");
    expect(t.tagsAddedToContacts({ count: 1 })).toBe("1 Kontakt aktualisiert");
    expect(t.tagsAddedToContacts({ count: 3 })).toBe("3 Kontakte aktualisiert");
    expect(t.deleteContactsConfirm({ count: 1 })).toBe(
      "1 ausgewählten Kontakt endgültig löschen? Kommentare und Kontaktdaten werden ebenfalls gelöscht.",
    );
    expect(t.deleteContactsConfirm({ count: 2 })).toBe(
      "2 ausgewählte Kontakte endgültig löschen? Kommentare und Kontaktdaten werden ebenfalls gelöscht.",
    );
    expect(t.selectContact({ name: "Ada Lovelace" })).toBe("Ada Lovelace auswählen");
    expect(t.openContact({ name: "Ada Lovelace" })).toBe("Ada Lovelace öffnen");
    expect(t.callContact({ name: "Ada Lovelace" })).toBe("Ada Lovelace anrufen");
    expect(detailMessages.resolve(["de"]).t.contactUpdated).toBe("Kontakt aktualisiert");
  });

  test("keeps the English base wording", () => {
    const { t } = resultsMessages.resolve(["en"]);
    expect(t.resultCount({ total: 1, search: "Ada" })).toBe("1 result for “Ada”");
    expect(t.resultCount({ total: 2, search: "Ada" })).toBe("2 results for “Ada”");
    expect(t.contactCount({ total: 1 })).toBe("1 contact");
    expect(t.selectContact({ name: "Ada Lovelace" })).toBe("Select Ada Lovelace");
  });

  test("empty-state catalogs describe the same scopes and actions in both languages", () => {
    const en = resultsMessages.resolve(["en"]).t;
    const de = resultsMessages.resolve(["de"]).t;
    expect(en).toMatchObject({
      emptyAllHint: "Your address books have no contacts. Select “New contact” to add the first one.",
      emptyFavoritesHint: "Mark a contact as a favorite to find it here.",
      emptyBookHint: "Select “New contact” to add the first contact to this book.",
      emptyReadOnlyHint: "Contacts appear here when a person with edit access adds them.",
      emptyNoBooksHint: "Create an address book first. Then add contacts to it.",
      noMatchingFiltersHint: "No contact matches these filters. Change or remove them to see more.",
    });
    expect(de).toMatchObject({
      emptyAllHint: "Deine Adressbücher enthalten noch keine Kontakte. Wähle „Neuer Kontakt“, um den ersten Kontakt hinzuzufügen.",
      emptyFavoritesHint: "Markiere einen Kontakt als Favorit, um ihn hier zu finden.",
      emptyBookHint: "Wähle „Neuer Kontakt“, um den ersten Kontakt zu diesem Adressbuch hinzuzufügen.",
      emptyReadOnlyHint: "Kontakte erscheinen hier, wenn eine Person mit Bearbeitungsrecht sie hinzufügt.",
      emptyNoBooksHint: "Erstelle zuerst ein Adressbuch. Füge dann Kontakte hinzu.",
      noMatchingFiltersHint: "Kein Kontakt passt zu diesen Filtern. Ändere oder entferne sie, um mehr zu sehen.",
    });
    expect(en.emptyAllHint).toContain(`“${en.newContact}”`);
    expect(en.emptyBookHint).toContain(`“${en.newContact}”`);
    expect(de.emptyAllHint).toContain(`„${de.newContact}“`);
    expect(de.emptyBookHint).toContain(`„${de.newContact}“`);
    expect(de.emptyFavoritesHint).not.toContain("dieses Adressbuch zu füllen");
  });

  test("de-CH resolves to German", () => {
    const { locale, t } = resultsMessages.resolve(["de-CH"]);
    expect(locale).toBe("de");
    expect(t.contactCount({ total: 2 })).toBe("2 Kontakte");
    expect(sidebarMessages.resolve(["de-CH"]).t.allContacts).toBe("Alle Kontakte");
    expect(detailMessages.resolve(["de-CH"]).t.pickParentContact).toBe("Übergeordneten Kontakt auswählen");
  });
});
