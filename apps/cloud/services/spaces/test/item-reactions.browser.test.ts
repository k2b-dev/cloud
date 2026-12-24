import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { hoverInPlace, launchHookMs, settled } from "../../../../../packages/ui/test/browser";
import type { SpaceItemReaction } from "../src/contracts";
import { SPACE_NOW, spaceScreenProps } from "../src/frontend/[id]/_components/workspace/space-screen.fixture";
import { initialReactions } from "./reactions-browser-data";
import { createScreenBrowser, phone, type View, wide } from "./v2-screen-browser";

const screen = createScreenBrowser(resolve(import.meta.dir, "reactions-browser-fixture.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const address = "/app/spaces/Space1?view=list&item=Item05";
const open = (view: View, locale = "en") => {
  let reactions = structuredClone(initialReactions);
  let fail = false;
  let limit = false;
  const writes: string[] = [];
  return screen
    .open(view, address, {
      pages: ["/app/spaces/Space1"],
      locale,
      now: SPACE_NOW,
      api: (url, route) => {
        const method = route.request().method();
        if (url.pathname.includes("/reactions/")) {
          const emoji = decodeURIComponent(url.pathname.split("/").at(-1)!);
          writes.push(`${method} ${emoji}`);
          if (limit) return Response.json({ code: "REACTION_LIMIT_REACHED", message: "limit" }, { status: 409 });
          if (fail) return Response.json({ message: "unavailable" }, { status: 503 });
          const old = reactions.find((entry) => entry.emoji === emoji);
          const next: SpaceItemReaction = {
            emoji,
            count: (old?.count ?? 0) + (method === "PUT" ? 1 : -1),
            own: method === "PUT",
            people: old?.people ?? [],
          };
          reactions = (old ? reactions.map((entry) => (entry.emoji === emoji ? next : entry)) : [...reactions, next]).filter(
            (entry) => entry.count > 0,
          );
          return { reactions };
        }
        const props = spaceScreenProps(address).state;
        if (props.kind !== "ok") throw new Error("Expected fixture");
        if (url.pathname.endsWith("/detail")) {
          const detail = props.selectedItemDetail!;
          return { ...detail, item: { ...detail.item, reactions } };
        }
        if (url.pathname.endsWith("/view")) return { kind: "list", currentView: "list", itemsResult: props.itemsResult };
        if (url.pathname.endsWith("/activity")) return { data: [], nextCursor: null };
        if (url.pathname.endsWith("/wormholes")) return [];
        return undefined;
      },
    })
    .then((page) => ({
      ...page,
      writes,
      fail: (value: boolean) => {
        fail = value;
      },
      limit: () => {
        limit = true;
      },
    }));
};
const group = (page: Page) => page.locator('[data-k2-part="Reactions"]');
const chip = (page: Page, emoji: string) => group(page).getByRole("button").filter({ hasText: emoji });
const add = (page: Page, locale = "en") =>
  group(page).getByRole("button", { name: locale === "de" ? "Reaktion hinzufügen" : "Add reaction", exact: true });

for (const view of [wide, phone]) {
  for (const locale of ["en", "de"])
    test(`${view.name} ${locale}: who works on a task stands with its properties, below the reactions`, async () => {
      const { context, tab, errors } = await open(view, locale);
      try {
        await chip(tab, "👍").waitFor();
        expect(await tab.locator(".it-dfacts dt").allTextContents()).toEqual(
          locale === "de"
            ? ["Status", "Zugewiesen", "Fällig", "Priorität", "Schätzung", "Tags", "Reaktionen", "Übernommen", "Hängt ab von"]
            : ["Status", "Assigned", "Due", "Priority", "Estimate", "Tags", "Reactions", "Claimed", "Depends on"],
        );
        const claimed = await tab.locator(".it-dfacts dd").last().boundingBox();
        const reactions = await group(tab).boundingBox();
        expect(claimed).not.toBeNull();
        expect(reactions).not.toBeNull();
        expect(reactions!.y + reactions!.height).toBeLessThanOrEqual(claimed!.y);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);

  test(`${view.name}: keyboard toggles, people names, picker and focus return keep the detail stable`, async () => {
    const { context, tab, errors, writes } = await open(view);
    try {
      await chip(tab, "👍").waitFor();
      expect(await group(tab).getByRole("button", { name: /👍.*3/ }).count()).toBe(1);
      await hoverInPlace(chip(tab, "👍"));
      await tab.getByRole("tooltip").filter({ hasText: "You, Kim Example and Sam Example" }).waitFor();
      expect(await group(tab).getByRole("button", { name: /👍.*3/ }).count()).toBe(1);
      await chip(tab, "👍").focus();
      await tab.keyboard.press("Enter");
      await tab.waitForFunction(() => document.querySelector('[data-reaction-key="👍"]')?.getAttribute("aria-pressed") === "false");
      expect(writes).toEqual(["DELETE 👍"]);
      await add(tab).focus();
      await settled(tab);
      const section = tab.locator(".it-dfacts");
      const before = await section.boundingBox();
      await tab.keyboard.press("Enter");
      const search = tab.getByRole("searchbox", { name: "Search emoji" });
      await search.fill("folded_hands");
      await tab.getByRole("gridcell").first().waitFor();
      await settled(tab);
      expect(await section.boundingBox()).toEqual(before);
      await search.press("ArrowDown");
      await tab.keyboard.press("Enter");
      await search.waitFor({ state: "hidden" });
      await chip(tab, "🙏").waitFor();
      await settled(tab);
      // A third chip can wrap on a phone. Opening the picker and wrapping must leave the preceding facts in place.
      const after = await section.boundingBox();
      expect(after).toEqual({ ...before!, height: view.touch ? after!.height : before!.height });
      expect(await add(tab).evaluate((element) => element === document.activeElement)).toBe(true);
      expect(writes).toEqual(["DELETE 👍", "PUT 🙏"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test(`${view.name}: failed PUT rolls back and Retry sends PUT again`, async () => {
    const page = await open(view);
    try {
      page.fail(true);
      await chip(page.tab, "🎉").click();
      await page.tab.getByRole("alert").filter({ hasText: "The reaction could not be saved." }).waitFor();
      expect(await chip(page.tab, "🎉").getAttribute("aria-pressed")).toBe("false");
      page.fail(false);
      await page.tab.getByRole("button", { name: "Try again", exact: true }).click();
      await page.tab.waitForFunction(() => document.querySelector('[data-reaction-key="🎉"]')?.getAttribute("aria-pressed") === "true");
      expect(page.writes).toEqual(["PUT 🎉", "PUT 🎉"]);
      expect(page.errors).toEqual([]);
    } finally {
      await page.context.close();
    }
  }, 30_000);

  for (const locale of ["en", "de"])
    test(`${view.name} ${locale}: the coded 21st-emoji conflict explains the limit without Retry`, async () => {
      const page = await open(view, locale);
      try {
        page.limit();
        await add(page.tab, locale).click();
        const search = page.tab.getByRole("searchbox", { name: locale === "de" ? "Emoji suchen" : "Search emoji" });
        await search.fill("four_leaf_clover");
        await page.tab.getByRole("gridcell").first().click();
        const alert = page.tab
          .getByRole("alert")
          .filter({ hasText: locale === "de" ? "bis zu 20 verschiedene Reaktionen" : "up to 20 different reactions" });
        await alert.waitFor();
        expect(await chip(page.tab, "🍀").count()).toBe(0);
        expect(await alert.getByRole("button").count()).toBe(0);
        expect(page.writes).toEqual(["PUT 🍀"]);
        expect(page.errors).toEqual([]);
      } finally {
        await page.context.close();
      }
    }, 30_000);

  test(`${view.name}: Plex detail and the open picker (invented fixtures)`, async () => {
    const { context, tab, errors } = await open(view);
    try {
      await chip(tab, "👍").waitFor();
      const font = await group(tab).evaluate(async (element) => {
        await document.fonts.load('13px "Onest"');
        return {
          family: getComputedStyle(element).fontFamily,
          loaded: document.fonts.check('13px "Onest"'),
          faces: [...document.fonts].filter((face) => face.family.includes("Onest") && face.status === "loaded").map((face) => face.weight),
        };
      });
      expect(font.family).toContain("Onest");
      expect(font.loaded).toBe(true);
      expect(font.faces).toContain("400");
      if (process.env.SPACES_REACTIONS_SHOTS) {
        await mkdir("reaction-shots", { recursive: true });
        await Bun.write(`reaction-shots/font-${view.name}.json`, JSON.stringify(font, null, 2));
        await settled(tab);
        await tab.screenshot({ path: `reaction-shots/task-chips-light-${view.name}.png` });
        if (process.env.SPACES_REACTIONS_SHOTS === "1") {
          await hoverInPlace(chip(tab, "👍"));
          await tab.getByRole("tooltip").filter({ hasText: "You, Kim Example and Sam Example" }).waitFor();
          await settled(tab);
          await tab.screenshot({ path: `reaction-shots/task-people-light-${view.name}.png` });
          await tab.mouse.move(0, 0);
        }
      }
      await add(tab).click();
      await tab.getByRole("searchbox", { name: "Search emoji" }).fill("tada");
      await tab.getByRole("gridcell").first().waitFor();
      await settled(tab);
      if (process.env.SPACES_REACTIONS_SHOTS === "1") await tab.screenshot({ path: `reaction-shots/task-picker-light-${view.name}.png` });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
}
