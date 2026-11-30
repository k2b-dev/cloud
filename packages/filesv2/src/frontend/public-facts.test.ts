import { describe, expect, test } from "bun:test";
import type { PublicShare } from "../contracts";
import { publicShareFacts } from "./public-facts";
import { publicMessages } from "./public-messages";

const share: PublicShare = {
  kind: "download",
  title: "Angebot Küche",
  expiresAt: "2026-12-02T17:00:00Z",
  items: [
    { path: "Pläne", name: "Pläne", directory: true, size: 0 },
    { path: "Angebot.pdf", name: "Angebot.pdf", directory: false, size: 84_000 },
    { path: "Fotos.zip", name: "Fotos.zip", directory: false, size: 12_000_000 },
  ],
  note: null,
  path: "",
  next: null,
  maxFileSize: 0,
  maxTotalSize: 0,
  showUploadNames: false,
  uploadedNames: [],
};
const dateConfig = { locale: "de", timeZone: "Europe/Berlin" };

describe("the facts of a share's visitor page", () => {
  test("a download link says what it holds and until when it lasts, with the days left", () => {
    expect(publicShareFacts(share, { dateConfig, now: new Date("2026-11-28T09:00:00Z") })).toEqual([
      { label: "Inhalt", value: "1 Ordner · 2 Dateien", wideOnly: true },
      { label: "Link gilt bis", value: "Mi., 02.12.", left: "noch 4 Tage", endsToday: false },
    ]);
  });

  test("on its last day the time left is the hour, in the visitor's zone", () => {
    const [, until] = publicShareFacts(share, { dateConfig, now: new Date("2026-12-02T08:00:00Z") });
    expect(until).toEqual({ label: "Link gilt bis", value: "Mi., 02.12.", left: "noch bis 18:00", endsToday: true });
  });

  test("a link without an end says so, and a first page that is not all of it names no contents", () => {
    expect(publicShareFacts({ ...share, expiresAt: null, next: "cursor" }, { dateConfig, now: new Date("2026-11-28T09:00:00Z") })).toEqual([
      { label: "Link gilt bis", value: "Ohne Ablaufdatum" },
    ]);
  });

  test("an inbox says its limits", () => {
    const inbox: PublicShare = {
      ...share,
      kind: "inbox",
      items: [],
      expiresAt: null,
      maxFileSize: 100_000_000,
      maxTotalSize: 2_000_000_000,
    };
    const facts = publicShareFacts(inbox, { dateConfig: { locale: "en", timeZone: "UTC" }, now: new Date("2026-11-28T09:00:00Z") });
    expect(facts.map((fact) => fact.label)).toEqual(["Per file", "In total", "Link valid until"]);
    expect(facts[1]?.wideOnly).toBe(true);
  });

  test("German and English carry the same messages", () => {
    expect(publicMessages.check()).toEqual([]);
  });
});
