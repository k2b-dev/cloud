import { describe, expect, test } from "bun:test";
import { err } from "@k2b/stdlib";
import { checkSpacesMessages, localizeSpacesError, spacesApiErrorMessage, spacesMessages } from "./messages";
import { UNTRANSLATED_REFUSALS } from "./refusals.test-fixture";

describe("Spaces messages", () => {
  test("keeps catalogs complete and falls back from regional German locales", () => {
    expect(checkSpacesMessages()).toEqual([]);
    expect(spacesMessages("de-CH").widgetToday).toBe("heute");
    expect(spacesMessages("de-CH").starterInProgress).toBe("In Arbeit");
    expect(spacesMessages("fr").widgetToday).toBe("today");
  });

  test("localizes errors from stable codes and statuses", () => {
    expect(localizeSpacesError(err.notFound("Item"), "de-CH")).toEqual({
      code: "NOT_FOUND",
      status: 404,
      message: "Die angeforderte Spaces-Ressource wurde nicht gefunden",
    });
    expect(spacesApiErrorMessage(409, "de-CH")).toBe("Die Spaces-Änderung steht im Konflikt mit dem aktuellen Stand");
    expect(spacesApiErrorMessage(500, "en")).toBe("The Spaces operation failed");
    expect(spacesApiErrorMessage(400, "de", "Pass either a date or no date, not both")).toBe(
      "Gib entweder ein Datum oder kein Datum an, nicht beides.",
    );
  });

  test("every new refusal of the service has a German text", async () => {
    const refusals = new Set<string>();
    for await (const file of new Bun.Glob("*.ts").scan(import.meta.dir)) {
      if (file.includes(".test")) continue;
      const source = await Bun.file(`${import.meta.dir}/${file}`).text();
      for (const match of source.matchAll(/(?:\berror:|\berr\.\w+\(|\bfail\()\s*(?:"([^"\n]+)"|`([^`\n]+)`)/g))
        refusals.add((match[1] ?? match[2])!.replace("${MAX_SERIES_EXCLUSIONS}", "1000"));
    }
    expect(refusals.size).toBeGreaterThan(100);
    const general = spacesApiErrorMessage(400, "de");
    const missing = [...refusals].filter((refusal) => spacesApiErrorMessage(400, "de", refusal) === general);
    expect(missing.sort()).toEqual([...UNTRANSLATED_REFUSALS].sort());
  });

  test("keeps concurrent locale resolution isolated", async () => {
    const [english, german] = await Promise.all([
      Promise.resolve().then(() => spacesApiErrorMessage(404, "en")),
      Promise.resolve().then(() => spacesApiErrorMessage(404, "de-CH")),
    ]);
    expect(english).toBe("The requested Spaces resource was not found");
    expect(german).toBe("Die angeforderte Spaces-Ressource wurde nicht gefunden");
  });

  test("names an unsupported invitation time zone instead of hiding the parser failure", () => {
    expect(spacesApiErrorMessage(400, "de-CH", "Unsupported calendar time zone: Custom Partner Time")).toBe(
      "Die Kalender-Zeitzone wird nicht unterstützt: Custom Partner Time",
    );
    expect(spacesApiErrorMessage(400, "en", "Unsupported calendar time zone: Custom Partner Time")).toBe(
      "Unsupported calendar time zone: Custom Partner Time",
    );
  });
});
