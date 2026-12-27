import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { createScreenBrowser, layoutProblems, narrow, ORIGIN, phone, type View, wide } from "../../test/v2-screen-browser";
import type { OverviewWork } from "../overview-contracts";
import { OVERVIEW_NOW, overviewSpaces, overviewWorkFor } from "./overview.fixture";

// The Spaces home on v2: the work of a view, what changed lately, the Spaces in the sidebar and a new Space. The test
// stands in for the server: the page renders invented data, and the overview API answers from the same sample.
const screen = createScreenBrowser(resolve(import.meta.dir, "overview.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

const work = (view: "mine" | "today" | "upcoming") => {
  const answer = overviewWorkFor(view);
  return { ...answer, items: answer.items.map((item) => ({ ...item, title: `${item.title} (${view})` })) };
};
const created: unknown[] = [];
const completions: string[] = [];
const open = (view: View, address = "/app/spaces", state = "") =>
  screen.open(view, address, {
    pages: ["/app/spaces", "/app/spaces/SpaceN1"],
    now: OVERVIEW_NOW,
    state,
    api: (url, route) => {
      if (url.pathname === "/api/spaces/overview/work") {
        const view = url.searchParams.get("view");
        return work(view === "today" || view === "upcoming" ? view : "mine");
      }
      if (url.pathname === "/api/spaces/overview/activity") return { data: [], nextCursor: null };
      if (url.pathname.endsWith("/completed") && route.request().method() === "POST") {
        completions.push(`${url.pathname} ${JSON.stringify(route.request().postDataJSON())}`);
        return {};
      }
      if (url.pathname === "/api/spaces" && route.request().method() === "POST") {
        created.push(route.request().postDataJSON());
        return Response.json(
          {
            id: "SpaceN1",
            name: "Night shift",
            description: null,
            color: "#3b82f6",
            icalToken: null,
            createdAt: "2026-10-15T07:00:00.000Z",
            updatedAt: "2026-10-15T07:00:00.000Z",
          },
          { status: 201 },
        );
      }
      return undefined;
    },
  });

describe("the Spaces home on v2", () => {
  for (const view of [wide, narrow, phone])
    for (const state of ["", "worst"])
      test(`${view.name}${state ? " worst case" : ""}: keeps the v2 rules`, async () => {
        const { context, tab, errors } = await open(view, "/app/spaces", state);
        try {
          expect(await layoutProblems(tab)).toEqual([]);
          expect(await tab.locator('[data-k2-part^="Loading"]').count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  // Nothing to do (the shared rule of 06.12.): the check alone in the middle of the free list, its sentence for
  // assistive technology only, no Empty with words beside it. Where the list and the activity stack (a content width
  // of 601 to 960 px, such as 1024 px beside the sidebar) the activity stands under the list, or is gone without any,
  // so the free list is the height above it; at 768 px beside the sidebar the list is the page, as on the phone.
  const tablet: View = { width: 768, height: 1024, touch: true, name: "768" };
  for (const [view, state] of [
    [wide, "empty"],
    [narrow, "empty"],
    [narrow, "empty-quiet"],
    [tablet, "empty"],
    [phone, "empty"],
  ] as const)
    test(`${view.name} ${state}: a view with nothing left to do shows the check alone in the middle of the free list`, async () => {
      const { context, tab, errors } = await open(view, "/app/spaces", state);
      try {
        if (process.env.SPACES_SCREENSHOTS) {
          const directory = resolve(import.meta.dir, "../../../../../..", process.env.SPACES_SCREENSHOTS!);
          await mkdir(directory, { recursive: true });
          await tab.screenshot({ path: resolve(directory, `overview-done-${view.width}-${state}.png`) });
        }
        const found = await tab.evaluate(() => {
          const done = document.querySelector<HTMLElement>('[data-k2-part="Done"]')!;
          const room = done.parentElement!.getBoundingClientRect();
          const sign = done.querySelector('.k2-ill[data-name="done"]')!.getBoundingClientRect();
          const split = done.closest<HTMLElement>(".xp-split")!;
          const stacked = getComputedStyle(split).flexDirection === "column";
          const under = [...split.children].filter((part) => part !== done.parentElement && part.getBoundingClientRect().height > 0);
          const limit =
            stacked && under.length
              ? Math.min(...under.map((part) => part.getBoundingClientRect().top))
              : split.getBoundingClientRect().bottom;
          return {
            place: done.parentElement!.className,
            role: done.getAttribute("role"),
            words: done.textContent,
            across: sign.left + sign.width / 2 - (room.left + room.width / 2),
            height: sign.top + sign.height / 2 - (room.top + room.height / 2),
            empties: document.querySelectorAll('.xp-lpane [data-k2-part="Empty"]').length,
            // the list pane reaches the activity under it, or the split's bottom: a pane that shrank to the check
            // would centre it trivially
            reach: room.bottom - limit,
            stacked,
            content: Math.round(split.getBoundingClientRect().width),
          };
        });
        expect(found.place).toContain("xp-lpane");
        expect(found.role).toBe("status");
        expect(found.words).toEndWith("You are all caught up.");
        expect(Math.abs(found.across)).toBeLessThanOrEqual(1);
        expect(Math.abs(found.height)).toBeLessThanOrEqual(1);
        expect(found.empties).toBe(0);
        expect(Math.abs(found.reach)).toBeLessThanOrEqual(1);
        // 1024 px is a stacked width between the phone and the side-by-side split
        if (view === narrow)
          expect({ stacked: found.stacked, inRange: found.content > 600 && found.content <= 960 }).toEqual({
            stacked: true,
            inRange: true,
          });
        expect(await layoutProblems(tab)).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // Every word the time column can hold, in both languages: it stands on one line, clear of the circle beside it and of
  // the now line's own time.
  for (const locale of ["de", "en"])
    test(`1440 ${locale}: the time column holds its longest words on one line`, async () => {
      const row = (shortId: string, title: string, extra: Partial<OverviewWork["items"][number]>): OverviewWork["items"][number] => ({
        shortId,
        title,
        spaceShortId: "Space1",
        spaceName: "Planning",
        spaceColor: "#6366f1",
        priority: null,
        startsAt: null,
        endsAt: null,
        deadline: null,
        deadlineAllDay: false,
        canWrite: true,
        ...extra,
      });
      const { context, tab } = await screen.open(wide, "/app/spaces", {
        pages: ["/app/spaces"],
        now: OVERVIEW_NOW,
        locale,
        api: (url) =>
          url.pathname === "/api/spaces/overview/work"
            ? {
                view: "upcoming",
                nextOffset: null,
                counts: { mine: 0, today: 0, upcoming: 5 },
                day: { at: "2026-10-15T07:00:00.000Z", overdue: 0 },
                items: [
                  row("Item31", "Whole day", { deadline: "2026-10-15", deadlineAllDay: true }),
                  row("Item32", "Night shift", { startsAt: "2026-10-14T22:00:00+02:00", endsAt: "2026-10-15T09:30:00+02:00" }),
                  row("Item33", "Next shift", { startsAt: "2026-10-15T22:00:00+02:00", endsAt: "2026-10-16T06:00:00+02:00" }),
                  row("Item34", "September", { deadline: "2027-09-30", deadlineAllDay: true }),
                  row("Item35", "Undated", {}),
                ],
              }
            : { data: [], nextCursor: null },
      });
      try {
        await tab.locator('[data-k2-part="Tabs"] .k2-tab[href*="view=upcoming"]').click();
        await tab.getByText("Undated").waitFor();
        // the widths count only in the typeface the page has
        await tab.addStyleTag({ url: `${ORIGIN}/onest.css` });
        await tab.evaluate(async () => {
          await Promise.all(["400", "600"].map((weight) => document.fonts.load(`${weight} 12.5px Onest`)));
          await document.fonts.ready;
        });
        const rows = await tab.evaluate(() => {
          const wordsOf = (element: Element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getBoundingClientRect();
          };
          const now = wordsOf(document.querySelector(".xp-now b")!);
          return [...document.querySelectorAll(".xp-it")].map((entry) => {
            const when = entry.querySelector(".xp-when")!;
            const words = wordsOf(when);
            const mark = entry.querySelector(".xp-tick, .xp-evm")!.getBoundingClientRect();
            return {
              text: when.textContent,
              width: Math.round(words.width),
              oneLine: words.height < 24,
              clear: mark.left - words.right >= 8,
              offNow: words.bottom <= now.top || words.top >= now.bottom,
            };
          });
        });
        if (process.env.SPACES_SCREENSHOTS) {
          const directory = resolve(import.meta.dir, "../../../../../..", process.env.SPACES_SCREENSHOTS);
          await mkdir(directory, { recursive: true });
          await tab.screenshot({ path: resolve(directory, `overview-times-${locale}.png`) });
        }
        expect(rows).toHaveLength(5);
        expect(rows.filter((entry) => !entry.oneLine || !entry.clear || !entry.offNow)).toEqual([]);
        expect(rows.at(-1)?.text).toBe("–");
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a view opens in place, keeps its address, and Back returns", async () => {
    const { context, tab, errors, visited } = await open(wide);
    try {
      await tab.getByRole("link", { name: /^Today/ }).click();
      await tab.waitForURL(/view=today/);
      await tab.getByText("Stand-up at ramp 1 (today)").waitFor();
      await tab.goBack();
      await tab.waitForFunction(() => !location.search.includes("view="));
      // Back shows "For me" again, freshly loaded (the API marks the rows with their view).
      await tab.getByText("Clear out shelf B (mine)", { exact: true }).waitFor();
      expect(await tab.getByText("Stand-up at ramp 1 (today)").count()).toBe(0);
      // the page itself never loaded again
      expect(visited).toEqual(["/app/spaces"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Each view lists its own rows, and its count says how many; the rows stand in groups by when, each row once.
  for (const view of ["mine", "today", "upcoming"] as const)
    test(`the address ?view=${view} shows the rows of that view and a count that matches them`, async () => {
      const { context, tab, errors } = await open(wide, view === "mine" ? "/app/spaces" : `/app/spaces?view=${view}`);
      try {
        // every row of the view once (For me on the web lists the reader's tasks and events), by the title its link carries
        const titles = await tab.locator(".xp-lpane .xp-it .xp-t").allTextContents();
        const expected = overviewWorkFor(view).items.map((item) => item.title);
        expect([...titles].sort()).toEqual([...expected].sort());
        const current = tab.locator('[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count');
        expect(await current.first().textContent()).toBe(String(expected.length));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // Approved mockup v6 (frame "home"): no figure above the work, its groups in the order of time, every row full width.
  for (const view of [wide, phone])
    test(`${view.name}: For me stands in groups by when, without a figure, each row full width and once`, async () => {
      const { context, tab, errors } = await open(view);
      try {
        const pane = tab.locator(".xp-lpane");
        expect(await pane.locator('[data-k2-part="Cells"], [data-k2-part="Tiles"], [data-k2-part="Spark"]').count()).toBe(0);
        // a group is named by its head's first words (the count and the day follow)
        const groups = await pane
          .locator(".xp-grp > .xp-gh")
          .evaluateAll((all) => all.map((each) => each.firstChild?.textContent?.trim() ?? ""));
        const order = ["Overdue", "Today", "This week", "Later"];
        expect(groups.length).toBeGreaterThan(1);
        expect(groups).toEqual(order.filter((name) => groups.includes(name)));
        for (const item of overviewWorkFor("mine").items) expect(await pane.getByText(item.title, { exact: true }).count()).toBe(1);
        const widths = await pane.locator(".xp-it").evaluateAll((all) => all.map((row) => Math.round(row.getBoundingClientRect().width)));
        expect(new Set(widths).size).toBe(1);
        expect(widths[0]).toBe(Math.round((await pane.boundingBox())?.width ?? 0));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // A count above one page is not a dead end: "Load more" adds the next page below the rows, and the bar leaves once the
  // server says no page follows. Every row stays once.
  test("worst case: Load more adds the view's next page until the list holds every row", async () => {
    const offsets: string[] = [];
    const { context, tab, errors } = await screen.open(wide, "/app/spaces?view=today", {
      pages: ["/app/spaces"],
      now: OVERVIEW_NOW,
      state: "worst",
      api: (url) => {
        if (url.pathname === "/api/spaces/overview/activity") return { data: [], nextCursor: null };
        if (url.pathname !== "/api/spaces/overview/work") return undefined;
        offsets.push(url.searchParams.get("offset") ?? "");
        const first = overviewWorkFor("today", true);
        return {
          ...first,
          day: undefined,
          items: first.items.map((item) => ({ ...item, shortId: `${item.shortId}b`, title: `Later ${item.title}` })),
          nextOffset: null,
        };
      },
    });
    try {
      const workPane = tab.locator(".xp-lpane");
      // the rows of entries, each a link to its item; the work's last line offers the next page
      const rows = workPane.locator(".xp-it:has(a[href*='item='])");
      expect(await workPane.locator(".xp-more-w").textContent()).toContain("5 of 2,468 shown");
      const firstCount = overviewWorkFor("today", true).items.length;
      expect(await rows.count()).toBe(firstCount);
      await workPane.getByRole("button", { name: "Load more" }).click();
      await tab.getByText("Later Ü", { exact: true }).waitFor();
      expect(await rows.count()).toBe(firstCount * 2);
      expect(offsets).toEqual([String(firstCount)]);
      expect(await workPane.getByRole("button", { name: "Load more" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a Space's menu pins it to the top, and Undo takes it back", async () => {
    const { context, tab, errors } = await open(wide);
    try {
      const nav = tab.locator('[data-k2-part="Nav"]');
      const spaceNames = () => nav.locator('a[href^="/app/spaces/Space"]').allTextContents();
      expect((await spaceNames())[0]).toContain("Planning");
      await nav.locator('a[href="/app/spaces/Space3"]').hover();
      await tab.getByRole("button", { name: /Trade fair 2026/ }).click();
      await tab.getByRole("menuitem", { name: "Pin Trade fair 2026" }).click();
      await tab.getByText("Pinned Trade fair 2026").waitFor();
      expect((await spaceNames())[0]).toContain("Trade fair 2026");
      await tab.getByRole("button", { name: "Undo" }).click();
      await settled(tab);
      expect((await spaceNames())[0]).toContain("Planning");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("New space asks for the name, creates the Space and opens it", async () => {
    const { context, tab, errors, visited } = await open(wide);
    try {
      await tab.getByRole("button", { name: "New space" }).click();
      const dialog = tab.getByRole("dialog", { name: "New space" });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Create" }).click();
      await dialog.getByText("Enter a name for the space.").waitFor();
      expect(created).toEqual([]);
      await dialog.getByRole("textbox", { name: "Name" }).fill("Night shift");
      await dialog.getByRole("button", { name: "Create" }).click();
      await tab.waitForURL(/\/app\/spaces\/SpaceN1$/);
      expect(created).toEqual([{ name: "Night shift", color: "#3b82f6", starter: "blank" }]);
      expect(visited.at(-1)).toBe("/app/spaces/SpaceN1");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Head rule (maintainer, 29.11.): no search field in a head. The Cloud shell's phone bar has the one search; the head
  // offers none, neither a field nor a button.
  test("on the phone under the shell the head offers no search of its own", async () => {
    const { context, tab, errors } = await open(phone, "/app/spaces", "worst");
    try {
      await tab.evaluate(() => document.body.setAttribute("data-k2-host-search", ""));
      const searches = await tab.evaluate(() => {
        const head = document.querySelector('[data-k2-workspace] > div[data-k2-column] > [data-slot="head"]')!;
        const shown = (element: Element) => {
          const box = element.getBoundingClientRect();
          return box.width > 2 && box.height > 2;
        };
        return {
          shown: [...head.querySelectorAll('button:has(.ti-search), [data-k2-part="Input"][data-search]')].filter(shown).length,
          // what the shell's bar focuses (`@k2b/cloud/browser/page-search`)
          field: head.querySelectorAll('[data-k2-part="Input"][data-search] > input').length,
        };
      });
      expect(searches).toEqual({ shown: 0, field: 0 });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Head rule (29.11.): the search of Spaces stands at the top of the sidebar, beside New task; it opens the Cloud search
  // scoped to Spaces (it finds Spaces by name first, then tasks and events).
  test("the sidebar's Search Spaces opens the search of Spaces", async () => {
    const { context, tab, errors } = await open(wide);
    try {
      const opened: unknown[] = [];
      await tab.exposeFunction("recordSearch", (detail: unknown) => void opened.push(detail));
      await tab.evaluate(() =>
        window.addEventListener("cloud.search.open", (event) => {
          const request = (event as CustomEvent<{ options: unknown; accepted: boolean }>).detail;
          request.accepted = true;
          // the flag stands once the test's side holds the request
          void (window as unknown as { recordSearch: (detail: unknown) => Promise<void> }).recordSearch(request.options).then(() => {
            (window as unknown as { searchOpened?: boolean }).searchOpened = true;
          });
        }),
      );
      // exactly one search, in the sidebar's title row beside New task, and none among its entries (#5191)
      const nav = tab.locator('[data-k2-part="Nav"]');
      expect(await nav.locator(".k2-nav-title").getByRole("button", { name: "Search Spaces", exact: true }).count()).toBe(1);
      expect(await nav.locator(".k2-nav-groups").getByText("Search Spaces", { exact: true }).count()).toBe(0);
      expect(await nav.getByRole("button", { name: "Search Spaces", exact: true }).count()).toBe(1);
      await nav.locator(".k2-nav-title").getByRole("button", { name: "Search Spaces", exact: true }).click();
      await tab.waitForFunction(() => (window as unknown as { searchOpened?: boolean }).searchOpened === true);
      expect(opened).toEqual([{ scope: { appId: "spaces", label: "Spaces", icon: "ti ti-layout-kanban" } }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the work stands alone and the activity leaves, as the approved mockup shows", async () => {
    const { context, tab, errors } = await open(phone);
    try {
      await tab.locator(".xp-lpane .xp-it").first().waitFor({ state: "visible" });
      await tab.locator(".xp-aside").waitFor({ state: "hidden" });
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the keyboard reaches a row's tick, title and menu; Space ticks the task off, Enter opens the menu", async () => {
    const { context, tab, errors } = await open(wide);
    try {
      const row = tab.locator(".xp-it", { hasText: "Agree on the route plan for week 43" });
      const tick = row.getByRole("button", { name: "Complete “Agree on the route plan for week 43”" });
      await tick.focus();
      await tab.keyboard.press("Space");
      await row.locator('.xp-tick[aria-pressed="true"]').waitFor();
      expect(completions).toEqual(['/api/spaces/Space1/items/Item03/completed {"completed":true}']);
      // the row's actions show while the row holds the focus
      await tab.keyboard.press("Tab");
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("href"))).toBe("/app/spaces/Space1?item=Item03");
      await tab.waitForFunction(
        (element) => element !== null && getComputedStyle(element).opacity === "1",
        await row.locator(".xp-acts").elementHandle(),
      );
      await tab.keyboard.press("Tab");
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
        "More actions for “Agree on the route plan for week 43”",
      );
      await tab.keyboard.press("Enter");
      await tab.getByRole("menuitem", { name: "Reopen" }).waitFor();
      await tab.keyboard.press("Escape");
      await tab.getByRole("menu").waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

// A later source has no matching result yet. Keep the existing group and row rhythm until it arrives.
for (const view of [wide, phone]) {
  test(`${view.name}: a view change uses the loaded row count while the request waits`, async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const reads: string[] = [];
    const { context, tab, errors } = await screen.open(view, "/app/spaces", {
      pages: ["/app/spaces"],
      now: OVERVIEW_NOW,
      api: (url) => {
        reads.push(url.pathname);
        if (url.pathname === "/api/spaces/overview/work") return pending;
        return undefined;
      },
    });
    try {
      expect(reads).toEqual([]);
      const before = await tab.locator(".xp-lpane .xp-it").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
      await tab.getByRole("link", { name: /^Today/ }).click();
      await tab.locator('.xp-lpane .xp-it .xp-tm > [data-k2-part="Loading.Text"]').first().waitFor();
      expect(await tab.locator("html[data-nav-pending]").count()).toBe(1);
      const during = await tab.locator(".xp-lpane .xp-it").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
      expect(during.length).toBe(before.length);
      if (view === wide) expect(during).toEqual(before);
      expect(await tab.locator(".xp-lpane .xp-t").count()).toBe(0);
      if (process.env.SPACES_SCREENSHOTS) {
        const directory = resolve(import.meta.dir, "../../../../../..", process.env.SPACES_SCREENSHOTS!);
        await mkdir(directory, { recursive: true });
        await tab.screenshot({ path: resolve(directory, `overview-later-load-${view.width}.png`) });
        console.info(
          "Spaces loading geometry",
          view.width,
          { before, during },
          await tab
            .locator('.xp-lpane .xp-it .xp-tm > [data-k2-part="Loading.Text"]')
            .first()
            .evaluate((element) => ({
              width: element.getBoundingClientRect().width,
              height: element.getBoundingClientRect().height,
              rowHeight: element.closest(".xp-it")?.getBoundingClientRect().height,
            })),
        );
      }
      finish(Response.json(work("today")));
      await tab.getByText("Stand-up at ramp 1 (today)").waitFor();
      expect(await tab.locator("html[data-nav-pending]").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      finish(Response.json(work("today")));
      await context.close();
    }
  }, 60_000);

  test(`${view.name}: a row's completion stays busy and an independent row runs beside it; a failure offers retry`, async () => {
    const answers: Array<(value: Response) => void> = [];
    const { context, tab, errors } = await screen.open(view, "/app/spaces", {
      pages: ["/app/spaces"],
      now: OVERVIEW_NOW,
      api: (url) => {
        if (url.pathname.endsWith("/completed")) return new Promise<Response>((resolve) => answers.push(resolve));
        return undefined;
      },
    });
    try {
      const ticks = tab.locator(".xp-tick");
      const first = ticks.nth(0);
      const second = ticks.nth(1);
      await first.click();
      expect(await first.isEnabled()).toBe(true);
      expect(await first.evaluate((element) => document.activeElement === element)).toBe(true);
      await second.click();
      await tab.waitForFunction(() => document.querySelectorAll('.xp-tick[aria-busy="true"]').length === 2);
      expect(answers.length).toBe(2);
      if (process.env.SPACES_SCREENSHOTS) {
        const directory = resolve(import.meta.dir, "../../../../../..", process.env.SPACES_SCREENSHOTS!);
        await mkdir(directory, { recursive: true });
        await tab.screenshot({ path: resolve(directory, `overview-busy-${view.width}.png`) });
      }
      answers[0]!(Response.json({ message: "Completion refused" }, { status: 500 }));
      answers[1]!(Response.json({}));
      await tab.getByText("Completion refused", { exact: true }).waitFor();
      expect(await tab.getByText("Completion refused", { exact: true }).count()).toBe(1);
      if (process.env.SPACES_SCREENSHOTS) {
        await tab.screenshot({
          path: resolve(import.meta.dir, "../../../../../..", process.env.SPACES_SCREENSHOTS!, `overview-failure-${view.width}.png`),
        });
      }
      await tab.getByRole("button", { name: "Try again", exact: true }).click();
      await tab.waitForFunction(() => document.querySelectorAll('.xp-tick[aria-busy="true"]').length === 1);
      expect(answers.length).toBe(3);
      answers[2]!(Response.json({}));
      await first.locator("xpath=self::*[not(@aria-busy)]").waitFor();
      expect(errors).toEqual([]);
    } finally {
      for (const answer of answers) answer(Response.json({}));
      await context.close();
    }
  }, 60_000);
}

// A failed first read occupies the same free space. A failed refresh over real rows keeps those rows and a notice.
for (const view of [wide, phone])
  test(`${view.name}: a failed read after nothing to do centres the illustration and its inline retry`, async () => {
    let phase: "empty" | "failed" = "empty";
    const { context, tab, errors } = await screen.open(view, "/app/spaces", {
      pages: ["/app/spaces"],
      now: OVERVIEW_NOW,
      api: (url) => {
        if (url.pathname === "/api/spaces/overview/activity") return { data: [], nextCursor: null };
        if (url.pathname !== "/api/spaces/overview/work") return undefined;
        if (phase === "failed") return Response.json({ message: "Read refused" }, { status: 500 });
        const selected = url.searchParams.get("view") === "upcoming" ? "upcoming" : "mine";
        return { ...overviewWorkFor(selected), counts: { mine: 0, today: 0, upcoming: 0 }, items: [], nextOffset: null };
      },
    });
    try {
      const pane = tab.locator(".xp-lpane");
      const change = () =>
        tab.evaluate(() => {
          window.dispatchEvent(
            new CustomEvent("spaces-data-invalidated", {
              detail: { domains: ["view"], itemId: null, cursor: null, cover: () => undefined },
            }),
          );
        });
      await change();
      await pane.locator("[data-k2-part=Done]").waitFor();
      phase = "failed";
      await tab
        .getByRole("link", { name: /^Upcoming/ })
        .first()
        .click();
      const failed = pane.locator('[data-k2-part="Failed"]');
      await failed.locator('svg[data-name="error"]').waitFor();
      await settled(tab);
      const offsets = await failed.evaluate((state) => {
        const room = state.parentElement!.getBoundingClientRect();
        const picture = state.querySelector("svg")!.getBoundingClientRect();
        const text = state.querySelector(".k2-state-text")!.getBoundingClientRect();
        // On the phone the bottom inset also clears the floating New task.
        const style = getComputedStyle(state);
        const middle = (room.top + parseFloat(style.paddingTop) + room.bottom - parseFloat(style.paddingBottom)) / 2;
        return {
          x: picture.left + picture.width / 2 - (room.left + room.width / 2),
          y: (picture.top + text.bottom) / 2 - middle,
          overflow: state.scrollWidth - state.clientWidth,
        };
      });
      expect(Math.abs(offsets.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(offsets.y)).toBeLessThanOrEqual(1);
      expect(offsets.overflow).toBe(0);
      phase = "empty";
      await failed.locator(".k2-state-text button").click();
      await pane.locator("[data-k2-part=Done]").waitFor();
      expect(new URL(tab.url()).searchParams.get("view")).toBe("upcoming");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

test("retrying a failed server activity read keeps its side column and shows a loading row", async () => {
  let finish!: (response: Response) => void;
  let reads = 0;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const { context, tab, errors } = await screen.open(wide, "/app/spaces", {
    pages: ["/app/spaces"],
    state: "failed-activity",
    now: OVERVIEW_NOW,
    api: (url) => {
      if (url.pathname === "/api/spaces/overview/activity") {
        reads++;
        return pending;
      }
      return undefined;
    },
  });
  try {
    const aside = tab.locator(".xp-aside");
    await aside.locator("[data-k2-part=Failed]").waitFor();
    expect(reads).toBe(0);
    await aside.getByRole("button", { name: "Retry", exact: true }).click();
    await aside.locator("[data-k2-part=Loading]").waitFor();
    expect(await aside.locator("[data-k2-part=Failed]").count()).toBe(0);
    expect(await aside.count()).toBe(1);
    expect(reads).toBe(1);
    finish(Response.json({ data: [], nextCursor: null }));
    await aside.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    finish(Response.json({ data: [], nextCursor: null }));
    await context.close();
  }
}, 60_000);

for (const view of [wide, phone])
  test(`${view.name}: Loading keeps the work row height: each place of the row holds a bar as high as its words`, async () => {
    let finish!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { context, tab } = await screen.open(view, "/app/spaces", {
      pages: ["/app/spaces"],
      now: OVERVIEW_NOW,
      api: (url) => (url.pathname === "/api/spaces/overview/work" ? pending : undefined),
    });
    try {
      // each row's height; a row after the "now" mark draws that mark's line on its top (1 px more on the phone), which
      // a loading list cannot know: that row may differ by its line and no more
      const rows = () =>
        tab.locator(".xp-lpane .xp-it").evaluateAll((items) =>
          items.map((row) => ({
            line: row.previousElementSibling?.classList.contains("xp-now") ? Number.parseFloat(getComputedStyle(row).borderTopWidth) : 0,
            height: row.getBoundingClientRect().height,
          })),
        );
      const before = await rows();
      // the loading rows' heights, each taken as the loaded row's where it differs by no more than that row's line
      const boxes = async () =>
        (await rows()).map((row, index) => {
          const loaded = before[index];
          return loaded && Math.abs(loaded.height - row.height) <= loaded.line ? loaded.height : row.height;
        });
      const expected = before.map((row) => row.height);
      // each row's lead: where it stands in its row, its size, and round (a task's tick) or the event's sign
      const leads = (selector: string) =>
        tab.locator(".xp-lpane .xp-it").evaluateAll(
          (items, lead) =>
            items.map((row) => {
              const box = row.querySelector(lead);
              if (!box) return null;
              const at = box.getBoundingClientRect();
              const of = row.getBoundingClientRect();
              return {
                left: Math.round(at.left - of.left),
                top: Math.round(at.top - of.top),
                width: at.width,
                height: at.height,
                round: getComputedStyle(box).borderTopLeftRadius === "50%" || box.matches(".xp-tick"),
              };
            }),
          selector,
        );
      const realLeads = await leads(":scope > :is(.xp-tick, .xp-evm)");
      expect(realLeads.some((lead) => lead?.round)).toBe(true);
      expect(realLeads.some((lead) => lead && !lead.round)).toBe(true);
      await tab.getByRole("link", { name: /^Today/ }).click();
      const loading = tab.locator('.xp-lpane .xp-it .xp-tm [data-k2-part="Loading.Text"]').first();
      await loading.waitFor();
      expect(await tab.locator(".xp-lpane .xp-gh").allTextContents()).toEqual(expect.arrayContaining([""]));
      const size = await loading.evaluate((element) => ({
        loading: element.getBoundingClientRect().height,
        row: element.closest(".xp-it")!.getBoundingClientRect().height,
      }));
      expect(size.loading).toBeLessThanOrEqual(size.row);
      expect(await boxes()).toEqual(expected);
      // each loading row holds its lead in the real row's place and shape (#5101); the top may move by the row's line
      const loadingLeads = await leads(':scope > .xp-lead > [data-k2-part="Loading.Lead"]');
      expect(
        loadingLeads.map((lead, index) =>
          lead && realLeads[index] && Math.abs(lead.top - realLeads[index].top) <= before[index]!.line
            ? { ...lead, top: realLeads[index].top }
            : lead,
        ),
      ).toEqual(realLeads);
      // the bars stand in the row's own places, hidden from assistive technology, and the load is said once
      expect(await tab.locator('.xp-lpane [data-k2-part="Loading.Text"]:not([aria-hidden="true"])').count()).toBe(0);
      expect(await tab.locator(".xp-lpane .xp-load [role=status]").count()).toBe(1);
    } finally {
      finish(Response.json(work("today")));
      await context.close();
    }
  });

test("a quiet refresh keeps the focused row mounted and a failed refresh says so beside the retained work", async () => {
  let refuse = false;
  const { context, tab, errors } = await screen.open(wide, "/app/spaces", {
    pages: ["/app/spaces"],
    now: OVERVIEW_NOW,
    api: (url) => {
      if (url.pathname === "/api/spaces/overview/work")
        return refuse ? Response.json({ message: "Refresh refused" }, { status: 500 }) : overviewWorkFor("mine");
      if (url.pathname === "/api/spaces/overview/activity") return { data: [], nextCursor: null };
      return undefined;
    },
  });
  const refresh = () =>
    tab.evaluate(
      () =>
        new Promise<void>((resolve) => {
          window.dispatchEvent(
            new CustomEvent("spaces-data-invalidated", {
              detail: {
                domains: ["view"],
                cursor: null,
                itemId: null,
                cover: (promise: Promise<void>) => {
                  void promise.then(() => resolve());
                },
              },
            }),
          );
        }),
    );
  try {
    const pending = await tab.evaluateHandle(() => {
      const changes: MutationRecord[] = [];
      const observer = new MutationObserver((records) => changes.push(...records));
      observer.observe(document.documentElement, { attributeFilter: ["data-nav-pending"] });
      return () => {
        observer.disconnect();
        return changes.length;
      };
    });
    const tick = tab.locator(".xp-tick:not([disabled])").first();
    await tick.focus();
    await tick.evaluate((element) => {
      element.dataset.retained = "true";
    });
    await refresh();
    expect(await tick.getAttribute("data-retained")).toBe("true");
    expect(await tick.evaluate((element) => element === document.activeElement)).toBe(true);
    expect(await tab.locator(".xp-lpane [data-k2-part^=Loading]").count()).toBe(0);
    refuse = true;
    await refresh();
    await tab.getByText("Could not load work", { exact: true }).waitFor();
    expect(await pending.evaluate((stop) => stop())).toBe(0);
    expect(await tab.locator(".xp-lpane .xp-t").count()).toBe(overviewWorkFor("mine").items.length);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

// #1528: the sidebar's counts follow a change made in place. The numbers on screen stay while they are read again,
// and the read that arrives last stands.
test("a task ticked off in For me lowers its Space's count and My work in the sidebar once they are read again", async () => {
  const reads: (string | null)[] = [];
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  let readAgain!: () => void;
  const readingAgain = new Promise<void>((resolve) => {
    readAgain = resolve;
  });
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const { context, tab, errors } = await screen.open(wide, "/app/spaces", {
    pages: ["/app/spaces"],
    now: OVERVIEW_NOW,
    api: async (url, route) => {
      if (url.pathname === "/api/spaces/overview/work") return overviewWorkFor("mine");
      if (url.pathname === "/api/spaces/overview/activity") return { data: [], nextCursor: null };
      if (url.pathname.endsWith("/completed") && route.request().method() === "POST") return {};
      if (url.pathname === "/api/spaces/overview/sidebar") {
        reads.push(url.searchParams.get("open"));
        if (reads.length === 1) started();
        else readAgain();
        await answered;
        return {
          spaces: overviewSpaces.map((space) => (space.id === "Space1" ? { ...space, openItemCount: 8 } : space)),
          unlistedSpaceCount: 0,
          myWorkCount: 2,
        };
      }
      return undefined;
    },
  });
  try {
    const nav = tab.locator('[data-k2-part="Nav"]');
    const countOf = (href: string) => nav.locator(`a[href="${href}"] .k2-ni-count`).textContent();
    expect(await countOf("/app/spaces/Space1")).toBe("9");
    expect(await countOf("/app/spaces")).toBe("3");
    await tab.getByRole("button", { name: "Complete “Agree on the route plan for week 43”" }).click();
    await tab.waitForFunction(() => document.querySelector('.xp-tick[aria-pressed="true"]') !== null);
    await Promise.race([reading, Bun.sleep(10_000)]);
    expect(reads).toEqual([null]);
    // while the read waits, the sidebar keeps the numbers it shows
    expect(await countOf("/app/spaces/Space1")).toBe("9");
    answer();
    await tab.waitForFunction(
      () => document.querySelector('[data-k2-part="Nav"] a[href="/app/spaces/Space1"] .k2-ni-count')?.textContent === "8",
    );
    expect(await countOf("/app/spaces")).toBe("2");
    // a change that reads the view again, as in a Space or from live events, reads the counts too
    await tab.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent("spaces-data-invalidated", { detail: { domains: ["view"], cursor: null, itemId: null, cover: () => undefined } }),
      ),
    );
    await Promise.race([readingAgain, Bun.sleep(10_000)]);
    expect(reads).toEqual([null, null]);
    expect(errors).toEqual([]);
  } finally {
    answer();
    await context.close();
  }
}, 60_000);

for (const view of [wide, phone])
  test(`${view.width}: the ring reaches the row edge without invisible actions intercepting a tap`, async () => {
    const { tab, context } = await open(view);
    try {
      const tick = tab.locator(".xp-tick").first();
      await tick.scrollIntoViewIfNeeded();
      const result = await tick.evaluate((ring) => {
        const row = ring.closest(".xp-it")!;
        const actions = getComputedStyle(row.querySelector(".xp-acts")!);
        const box = ring.getBoundingClientRect();
        return {
          intercepts: actions.opacity === "0" && actions.pointerEvents !== "none" && actions.display !== "none",
          hits: document.elementFromPoint(box.x + box.width / 2, row.getBoundingClientRect().top + 4)?.closest(".xp-tick") === ring,
        };
      });
      expect(result).toEqual({ intercepts: false, hits: true });
    } finally {
      await context.close();
    }
  });
