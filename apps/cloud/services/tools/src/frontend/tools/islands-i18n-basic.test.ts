import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "tools-islands-i18n-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { uuidMessages } = await import("./UuidGenerator.island.tsx");
const { hashMessages } = await import("./HashGenerator.island.tsx");
const { loremMessages } = await import("./LoremIpsumGenerator.island.tsx");
const { colorMessages, contrast, luminance } = await import("./ColorConverter.island.tsx");
const { encodingMessages } = await import("./EncodingTool.island.tsx");
const { mailtoMessages } = await import("./MailtoGenerator.island.tsx");

const catalogs = {
  uuid: uuidMessages,
  hash: hashMessages,
  lorem: loremMessages,
  color: colorMessages,
  encoding: encodingMessages,
  mailto: mailtoMessages,
} as const;

describe("tool island catalogs", () => {
  test.each(Object.entries(catalogs))("%s has a complete German catalog", (_name, catalog) => {
    expect(catalog.check()).toEqual([]);
  });

  test("German messages resolve for every island", () => {
    expect(uuidMessages.resolve(["de"]).t.copyAll).toBe("Alle kopieren");
    expect(hashMessages.resolve(["de"]).t.inputPlaceholder).toBe("Text zum Hashen...");
    expect(loremMessages.resolve(["de"]).t.countDescriptionParagraphs).toBe("Absätze pro Durchlauf");
    expect(colorMessages.resolve(["de"]).t.invalidHex).toBe("Gib einen gültigen HEX-Wert an.");
    expect(encodingMessages.resolve(["de"]).t.formatInputLabel({ format: "Base64" })).toBe("Base64-Eingabe");
    expect(mailtoMessages.resolve(["de"]).t.emailLinkLabel({ to: "maria@example.com" })).toBe("E-Mail an maria@example.com");
  });

  test("English base stays intact", () => {
    expect(uuidMessages.resolve(["en"]).t.copyAll).toBe("Copy all");
    expect(encodingMessages.resolve(["en"]).t.formatOutputLabel({ format: "Base32" })).toBe("Base32 Output");
  });

  test("de-CH falls back to de", () => {
    const { locale, t } = uuidMessages.resolve(["de-CH"]);
    expect(locale).toBe("de");
    expect(t.count).toBe("Anzahl");
  });
});

describe("colour contrast", () => {
  test("follows WCAG: black on white is 21 : 1, a mid blue reaches AA on white only", () => {
    expect(contrast(luminance([0, 0, 0]), 1).ratio).toBeCloseTo(21, 5);
    expect(contrast(luminance([255, 255, 255]), 1)).toEqual({ ratio: 1, grade: "–" });
    // #2563eb: 5.17 : 1 on white (AA), 4.06 : 1 on black (below AA)
    expect(contrast(luminance([37, 99, 235]), 1).grade).toBe("AA");
    expect(contrast(luminance([37, 99, 235]), 0).grade).toBe("–");
  });
});
