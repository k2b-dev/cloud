import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../ui/test/browser";
import { createScreenBrowser, phone, wide } from "../../test/v2-screen-browser";
import { spaceScreenProps } from "./[id]/_components/workspace/space-screen.fixture";
import { OVERVIEW_NOW, overviewActivity, overviewWorkFor } from "./overview.fixture";

const overview = createScreenBrowser(resolve(import.meta.dir, "overview.browser-harness.tsx"));
const sections = createScreenBrowser(resolve(import.meta.dir, "read-recovery.browser-harness.tsx"));
beforeAll(async () => {
  await overview.start();
  await sections.start();
}, launchHookMs * 2);
afterAll(async () => {
  await overview.stop();
  await sections.stop();
});

const invalidate = (tab: Page, domains: string[]) =>
  tab.evaluate((domains) => {
    window.dispatchEvent(
      new CustomEvent("spaces-data-invalidated", {
        detail: {
          domains,
          itemId: "Item01",
          cursor: null,
          cover: (promise: Promise<void>) => {
            void promise.catch(() => undefined);
          },
        },
      }),
    );
  }, domains);
const screenshot = async (tab: Page, name: string, width: number) => {
  if (!process.env.SPACES_RECOVERY_SHOTS) return;
  const directory = resolve(import.meta.dir, "../../../..", process.env.SPACES_RECOVERY_SHOTS);
  await mkdir(directory, { recursive: true });
  await tab.screenshot({ path: resolve(directory, `${name}-light-${width}.png`) });
};

for (const view of [wide, phone]) {
  for (const laterPage of [false, true])
    test(`${view.name}: overview ${laterPage ? "page" : "refresh"} failures retain their strips and rows through retry`, async () => {
      let phase: "fail" | "hold" | "ok" = "fail";
      const answers: Array<() => void> = [];
      const { context, tab, errors } = await overview.open(view, "/app/spaces?view=today", {
        pages: ["/app/spaces"],
        state: "worst",
        now: OVERVIEW_NOW,
        api: async (url) => {
          if (!url.pathname.startsWith("/api/spaces/overview/")) return undefined;
          if (phase === "hold") await new Promise<void>((resolve) => answers.push(resolve));
          if (phase === "fail") return Response.json({ message: "Read refused" }, { status: 500 });
          if (url.pathname.endsWith("/activity")) return { data: overviewActivity, nextCursor: null };
          const first = overviewWorkFor("today", true);
          return url.searchParams.has("offset")
            ? {
                ...first,
                items: first.items.map((item) => ({ ...item, shortId: `${item.shortId}b`, title: `Later ${item.title}` })),
                nextOffset: null,
              }
            : first;
        },
      });
      try {
        const work = tab.locator(".xp-lpane");
        const activity = tab.locator(".xp-aside");
        const loadedRows = await work.locator(".xp-it").count();
        await work
          .locator(".xp-it")
          .first()
          .evaluate((element) => {
            element.dataset.retained = "true";
          });
        await activity
          .locator('[data-timeline] [data-k2-part="Digest.Entry"]')
          .first()
          .evaluate((element) => {
            element.dataset.retained = "true";
          });
        if (laterPage) {
          await work.getByRole("button", { name: "Load more", exact: true }).click();
          if (view === wide) await activity.getByRole("button", { name: "Show more", exact: true }).click();
        } else await invalidate(tab, ["view"]);
        const selector = "[data-k2-part=Notice][data-tone=bad]";
        const strip = work.locator(selector);
        await strip.waitFor();
        if (view === wide) await activity.locator(selector).waitFor();
        await screenshot(tab, laterPage ? "02-overview-page" : "01-overview-refresh", view.width);
        const box = await strip.boundingBox();
        expect(await strip.getAttribute("data-title")).toBeNull();
        expect(await strip.getByText("Could not load work", { exact: true }).count()).toBe(1);
        await strip.evaluate((element) => {
          element.dataset.retained = "true";
        });
        const activityBox = view === wide ? await activity.locator(selector).boundingBox() : null;
        if (view === wide) {
          const activityStrip = activity.locator(selector);
          const heading = await activity.locator("h3").boundingBox();
          expect(await activityStrip.getAttribute("data-title")).toBeNull();
          expect(activityBox?.x).toBe(heading?.x);
          expect(activityBox?.width).toBe(heading?.width);
        }
        const rows = await work.locator(".xp-it[data-retained]").boundingBox();
        const activityRow =
          view === wide ? await activity.locator('[data-timeline] [data-k2-part="Digest.Entry"][data-retained]').boundingBox() : null;
        phase = "hold";
        await strip.getByRole("button", { name: "Retry", exact: true }).click();
        if (view === wide) await activity.locator(selector).getByRole("button", { name: "Retry", exact: true }).click();
        await settled(tab);
        expect(await strip.boundingBox()).toEqual(box);
        expect(await strip.getAttribute("data-retained")).toBe("true");
        expect(await work.locator(".xp-it[data-retained]").boundingBox()).toEqual(rows);
        expect(await activity.locator('[data-timeline] [data-k2-part="Digest.Entry"][data-retained]').count()).toBe(1);
        if (view === wide) {
          expect(await activity.locator(selector).boundingBox()).toEqual(activityBox);
          expect(await activity.locator('[data-timeline] [data-k2-part="Digest.Entry"][data-retained]').boundingBox()).toEqual(activityRow);
          expect(await activity.locator("[data-k2-part=Loading]").count()).toBe(laterPage ? 1 : 0);
        }
        expect(await work.locator('.xp-tm > [data-k2-part="Loading.Text"]').count()).toBe(laterPage ? loadedRows : 0);
        console.info("overview strip geometry", view.width, laterPage, {
          work: box,
          activity: activityBox,
        });
        phase = "ok";
        for (const answer of answers) answer();
        await strip.waitFor({ state: "detached" });
        expect(errors).toEqual([]);
      } finally {
        phase = "ok";
        for (const answer of answers) answer();
        await context.close();
      }
    }, 60_000);

  for (const kind of ["history", "wormholes", "comments", "calendar"] as const)
    test(`${view.name}: ${kind} keeps the failed read strip and content mounted during retry`, async () => {
      let phase: "initial" | "fail" | "hold" | "ok" = "initial";
      let answer = () => {};
      const pending = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const history = {
        data: [
          {
            actor: { kind: "user", displayName: "Robin", id: null, avatarHash: null },
            row: {
              id: "Hist01",
              at: "2026-10-15T07:00:00.000Z",
              icon: "ti ti-check",
              sentence: "Robin completed the task",
              summary: "Completed task",
              details: [],
              by: "Robin",
              count: 2,
            },
          },
        ],
        nextCursor: null,
      };
      const { context, tab, errors } = await sections.open(view, "/app/spaces/Space1?view=calendar&cv=day&cd=2026-10-15", {
        pages: ["/app/spaces/Space1"],
        state: kind,
        now: OVERVIEW_NOW,
        api: async (url) => {
          if (url.pathname.endsWith("/activity") && phase === "initial") return history;
          if (url.pathname.endsWith("/wormhole-destinations")) return [];
          if (url.pathname.includes("/live")) return undefined;
          if (phase === "hold") await pending;
          if (phase === "ok") {
            if (kind === "history") return history;
            if (kind === "wormholes") return [];
            if (kind === "comments") return { items: [], page: 1, perPage: 20, total: 0, hasNext: false };
            const state = spaceScreenProps("/app/spaces/Space1?view=calendar&cv=day&cd=2026-10-15").state;
            if (state.kind !== "ok") throw new Error("Expected calendar fixture");
            return {
              kind: "calendar",
              view: state.calendarView,
              date: state.calendarDate,
              filter: state.calendarFilter,
              range: state.calendarRange,
              items: state.calendarItems,
              tray: state.calendarTray,
            };
          }
          return Response.json({ message: "Read refused" }, { status: 500 });
        },
      });
      try {
        const content = tab
          .locator(
            kind === "history"
              ? '.it-sec [data-k2-part="Digest.Entry"]'
              : kind === "comments"
                ? ".it-cmt"
                : kind === "wormholes"
                  ? "[data-k2-part=Row]"
                  : ".sp-cal",
          )
          .first();
        if (kind === "history") await tab.getByRole("button", { name: "History", exact: true }).click();
        await content.waitFor();
        if (kind === "history") {
          expect(await content.locator("time").evaluate((time) => time.parentElement?.textContent)).toContain("Robin");
          expect(await content.innerText()).toContain("Completed task");
          expect(await content.innerText()).toContain("×2");
        }
        await content.evaluate((element) => {
          element.dataset.retained = "true";
        });
        phase = "fail";
        await invalidate(tab, [kind === "history" || kind === "comments" ? "detail" : kind === "wormholes" ? "wormholes" : "view"]);
        const selector = "[data-k2-part=Notice][data-tone=bad]";
        const strip = tab.locator(selector).first();
        await strip.waitFor();
        await screenshot(tab, `0${["history", "wormholes", "comments", "calendar"].indexOf(kind) + 3}-${kind}`, view.width);
        const box = await strip.boundingBox();
        expect(await strip.getAttribute("data-title")).toBeNull();
        if (kind !== "calendar") {
          // a band across its column
          const column = await tab
            .locator(
              kind === "wormholes"
                ? ".sp-content"
                : kind === "history"
                  ? '.it-sec[aria-label="History"]'
                  : '.it-sec[aria-label="Comments"]',
            )
            .boundingBox();
          expect(box?.x).toBe(column?.x);
          expect(box?.width).toBe(column?.width);
        }
        await strip.evaluate((element) => {
          element.dataset.retained = "true";
        });
        const before = await content.boundingBox();
        phase = "hold";
        await strip.getByRole("button", { name: "Retry", exact: true }).click();
        await settled(tab);
        expect(await strip.boundingBox()).toEqual(box);
        expect(await strip.getAttribute("data-retained")).toBe("true");
        expect(await content.getAttribute("data-retained")).toBe("true");
        expect(await content.boundingBox()).toEqual(before);
        expect(await tab.locator("[data-k2-part^=Loading]").count()).toBe(0);
        console.info("retained read geometry", kind, view.width, box);
        phase = "ok";
        answer();
        await strip.waitFor({ state: "detached" });
        expect(errors).toEqual([]);
      } finally {
        phase = "ok";
        answer();
        await context.close();
      }
    }, 60_000);
}
