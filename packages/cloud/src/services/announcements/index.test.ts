import { describe, expect, spyOn, test } from "bun:test";
import { Lexer } from "marked";
import type { AnnouncementEntry } from "../../contracts/announcements";
import { selectVisibleForState } from "./index";

const entry = (version: number, kind: AnnouncementEntry["kind"]): AnnouncementEntry => ({
  id: crypto.randomUUID(),
  version,
  kind,
  title: `${kind} ${version}`,
  body: `**Body ${version}**`,
  tone: "info",
  publishedAt: new Date("2026-06-09T12:00:00.000Z").toISOString(),
  expiresAt: null,
  createdAt: new Date("2026-06-09T12:00:00.000Z").toISOString(),
  updatedAt: new Date("2026-06-09T12:00:00.000Z").toISOString(),
  createdBy: null,
  updatedBy: null,
});

describe("selectVisibleForState", () => {
  test("returns unseen announcements and undismissed banners", () => {
    const result = selectVisibleForState([entry(4, "announcement"), entry(3, "announcement"), entry(2, "banner"), entry(1, "banner")], {
      seenAnnouncementVersion: 3,
      dismissedBannerVersions: [1],
    });

    expect(result.announcements.map((item) => item.version)).toEqual([4]);
    expect(result.banners.map((item) => item.version)).toEqual([2]);
    expect(result.latestAnnouncementVersion).toBe(4);
    expect(result.announcements[0]?.bodyHtml).toContain("<strong>Body 4</strong>");
  });
});

test("an announcement that cannot be read as Markdown shows as it was written", () => {
  const reader = spyOn(Lexer.prototype, "blockTokens").mockImplementation(() => {
    throw new Error("Not readable");
  });
  try {
    const body = "**Maintenance**\n\n<img src=x onerror=alert(1)>";
    const result = selectVisibleForState(
      [
        { ...entry(2, "announcement"), body },
        { ...entry(1, "banner"), body },
      ],
      {
        seenAnnouncementVersion: 0,
        dismissedBannerVersions: [],
      },
    );
    const html = "<p>**Maintenance**<br /><br />&lt;img src=x onerror=alert(1)&gt;</p>\n";
    expect([...result.announcements, ...result.banners].map((item) => item.bodyHtml)).toEqual([html, html]);
  } finally {
    reader.mockRestore();
  }
});
