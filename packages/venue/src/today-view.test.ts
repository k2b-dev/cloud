import { expect, test } from "bun:test";
import { bindView, blocksText, validateBlocks } from "@k2b/cloud/blocks";
import type { DashboardWidgetSize } from "@k2b/cloud/contracts";
import { TODAY_SHIFTS_LIMIT, type VenueToday, venueTodayAnswer } from "./today-view";

const venue = (change: Partial<VenueToday> = {}): VenueToday => ({
  name: "Galerie am Hafen",
  icon: "ti ti-building-carousel",
  timezone: "Europe/Berlin",
  href: "/app/venue/vn1",
  status: { open: true, label: "Geöffnet", todayLabel: "10:00–18:00", activeWindowLabel: "10:00–18:00" },
  shifts: [],
  freeSpots: 4,
  nextShift: { startsAt: "2026-11-28T13:00:00Z" },
  ...change,
});
const shift = (index: number, assigned = 1, needed = 3) => ({
  title: `Schicht ${index}`,
  startsAt: "2026-11-25T11:00:00Z",
  endsAt: "2026-11-25T17:00:00Z",
  assigned,
  needed,
});
const sizes: DashboardWidgetSize[] = ["small", "medium", "large"];
const context = { appId: "venue", appPrefixes: ["/app/venue"] };
const draw = (change: Partial<VenueToday>, size: DashboardWidgetSize | undefined) => {
  const answer = venueTodayAnswer(venue(change), { locale: "de", size });
  return { answer, blocks: bindView(answer.view!, []).blocks };
};

test("every answer stands in its tile, in a result and in a search preview", () => {
  for (const size of sizes)
    for (const change of [
      {},
      { status: null, freeSpots: 0, nextShift: null },
      { freeSpots: null },
      { shifts: Array.from({ length: 6 }, (_, index) => shift(index, 99, 99)), name: "x".repeat(160), icon: "<b>" },
    ]) {
      const { blocks, answer } = draw(change, size);
      expect(() => validateBlocks(blocks, "widget", { ...context, widgetSize: size })).not.toThrow();
      for (const host of ["result", "preview"] as const) expect(() => validateBlocks(blocks, host, context)).not.toThrow();
      expect(answer.widget?.title?.length).toBeLessThanOrEqual(80);
    }
});

test("the status comes first, then the free spots, and in large the person's next shift", () => {
  expect(draw({}, "small").blocks.map(({ kind }) => kind)).toEqual(["Status"]);
  expect(draw({}, "medium").blocks).toEqual([
    { kind: "Status", items: [{ tone: "ok", text: "Geöffnet" }] },
    { kind: "Figure", value: "4", text: "Plätze noch frei" },
  ]);
  expect(draw({}, "large").blocks.map(({ kind }) => kind)).toEqual(["Status", "Figure", "List"]);
  expect(blocksText(draw({ nextShift: null }, "large").blocks, { locale: "de" })).toContain("Keine anstehenden Schichten.");
  // every other caller reads what the large tile shows
  expect(draw({}, undefined).blocks).toEqual(draw({}, "large").blocks);
  expect(draw({}, "medium").answer.widget).toEqual({
    title: "Galerie am Hafen",
    icon: "ti ti-building-carousel",
    note: "10:00–18:00",
  });
  expect(draw({}, "medium").answer.links).toEqual([{ rel: "open", href: "/app/venue/vn1" }]);
});

test("open wins: the hours are the window that is open, and a closed venue says today's regular hours", () => {
  const none = "Heute keine regelmäßigen Öffnungszeiten";
  const special = { open: true, label: "Geöffnet", todayLabel: none, activeWindowLabel: "14:00–18:00" };
  expect(draw({ status: special }, "medium").answer.widget?.note).toBe("14:00–18:00");
  const closed = { open: false, label: "Geschlossen", todayLabel: none, activeWindowLabel: null };
  const { answer, blocks } = draw({ status: closed }, "medium");
  expect(answer.widget?.note).toBe(none);
  expect(blocks[0]).toEqual({ kind: "Status", items: [{ tone: "neutral", text: "Geschlossen" }] });
  const unknown = draw({ status: null }, "small");
  expect(unknown.blocks[0]).toEqual({ kind: "Status", items: [{ tone: "neutral", text: "Status nicht verfügbar" }] });
  expect(unknown.answer.widget?.note).toBe("Kein öffentlicher Status");
});

test("with more than 100 shifts in two weeks the tile says so instead of a sum of some of them", () => {
  const { blocks } = draw({ freeSpots: null }, "medium");
  expect(blocks).toEqual([
    { kind: "Status", items: [{ tone: "ok", text: "Geöffnet" }] },
    {
      kind: "List",
      items: [],
      row: { id: ["id"], title: ["title"] },
      empty: "Mehr als 100 Schichten in zwei Wochen.",
    },
  ]);
  expect(draw({ freeSpots: null }, "small").blocks).toEqual(draw({}, "small").blocks);
});

test("planned shifts take the place of the status, with their staff, and the headline names the first one that is short", () => {
  const shifts = [shift(1, 2, 2), shift(2, 1, 3), ...Array.from({ length: 4 }, (_, index) => shift(index + 3))];
  const { answer, blocks } = draw({ shifts }, "medium");
  const [list] = blocks;
  if (list?.kind !== "List") throw new Error("no shifts");
  expect(list.items).toHaveLength(TODAY_SHIFTS_LIMIT.medium);
  expect(list.items[1]).toMatchObject({ title: "Schicht 2", when: "12:00–18:00", staff: { filled: 1, total: 3 }, href: "/app/venue/vn1" });
  expect(answer.widget?.note).toBe("Geöffnet");
  expect(answer.summary).toBe("im Schicht 2 fehlen 2 Personen");
  // a small tile keeps the status
  expect(draw({ shifts }, "small").blocks[0]?.kind).toBe("Status");
});
