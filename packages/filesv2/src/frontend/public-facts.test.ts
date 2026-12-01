import { describe, expect, test } from "bun:test";
import type { PublicShare } from "../contracts";
import { publicShareMeta, singleFile } from "./public-facts";
import { publicMessages } from "./public-messages";

const share: PublicShare = {
  kind: "download",
  title: "Fotos Sommerfest 2026",
  sharedBy: "Jonas Kern",
  expiresAt: "2026-12-14T17:00:00Z",
  items: [
    { path: "Backstage", name: "Backstage", directory: true, size: 0 },
    { path: "Chor-Probe.jpg", name: "Chor-Probe.jpg", directory: false, size: 3_900_000 },
    { path: "Ablauf-Sommerfest.pdf", name: "Ablauf-Sommerfest.pdf", directory: false, size: 180_000 },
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

describe("the quiet line under a share's title", () => {
  test("a list says what it holds and until when the link lasts, in the visitor's zone", () => {
    expect(publicShareMeta(share, { dateConfig })).toBe("1 Ordner, 2 Dateien · verfügbar bis 14. Dezember 2026, 18:00");
  });

  test("without folders the list also says how much it holds", () => {
    const files = { ...share, items: share.items.filter((item) => !item.directory) };
    expect(publicShareMeta(files, { dateConfig })).toBe("2 Dateien · 4,08 MB · verfügbar bis 14. Dezember 2026, 18:00");
  });

  test("one file is the file itself: its name and size", () => {
    const one = { ...share, items: [share.items[2]!] };
    expect(singleFile(one)?.name).toBe("Ablauf-Sommerfest.pdf");
    expect(publicShareMeta(one, { dateConfig })).toBe("Ablauf-Sommerfest.pdf · 180 KB · verfügbar bis 14. Dezember 2026, 18:00");
    // one folder, a later page, or an open folder is never shown as a single file
    expect(singleFile({ ...share, items: [share.items[0]!] })).toBeNull();
    expect(singleFile({ ...one, next: "cursor" })).toBeNull();
    expect(singleFile({ ...one, path: "Backstage" })).toBeNull();
  });

  test("a first page that is not all of it names no contents, and a link without an end no date", () => {
    expect(publicShareMeta({ ...share, expiresAt: null, next: "cursor" }, { dateConfig })).toBe("");
  });

  test("an inbox says its limits", () => {
    const inbox: PublicShare = {
      ...share,
      kind: "inbox",
      items: [],
      expiresAt: null,
      maxFileSize: 104_857_600,
      maxTotalSize: 2_147_483_648,
    };
    expect(publicShareMeta(inbox, { dateConfig: { locale: "en", timeZone: "UTC" } })).toBe("up to 100 MiB per file · 2 GiB in total");
  });

  test("German and English carry the same messages", () => {
    expect(publicMessages.check()).toEqual([]);
  });
});
