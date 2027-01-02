import { expect, test } from "bun:test";
import { resolve } from "node:path";
import type axeCore from "axe-core";
import type { Page } from "playwright";
import { browserName, settled } from "../../test/browser";
import { scroll, scroller, server, withPage } from "../../test/virtual-list.browser-harness";
import { checkVirtualScrollBudget } from "../../test/virtual-list-scroll.browser-harness";
import { heights } from "./tokens";

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}

for (const mode of ["list", "table"] as const)
  for (const lines of [1, 2] as const)
    for (const width of mode === "list" ? [1440, 390] : [390])
      test(`virtual title: ${mode}, ${lines} lines, ${width}: one line with ellipsis stays inside its slot`, async () => {
        await withPage(
          { mode, lines, initial: 50, total: 50 },
          async (page) => {
            await page.route("https://virtual.test/assets/**", (route) => {
              const asset = new URL(route.request().url()).pathname.slice("/assets/".length);
              return route.fulfill({ path: resolve(import.meta.dir, "../../dist", asset) });
            });
            await page.addStyleTag({ url: "https://virtual.test/assets/onest.css" });
            await page.evaluate(() => document.fonts.ready);
            await page.addStyleTag({ content: ".k2-ui .k2-virtual { width: 300px; max-width: 100%; }" });
            const full = "A long entry title with complete words that must remain available when its visible line ends ".repeat(4).trim();
            await page.evaluate((name) => window.__virtual.update(0, name), full);
            const slot = page.locator('.k2-virtual-item[data-virtual-index="0"]');
            const title = slot.locator(".k2-row-title");
            await slot.getByRole("button", { name: full, exact: true }).waitFor();
            // The pending ordinary-Row rule allows two title lines; the virtual slot must override it even if loaded later.
            for (const wrapping of [false, true]) {
              if (wrapping)
                await page.addStyleTag({
                  content:
                    ".k2-ui .k2-row-title { overflow-wrap: break-word; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }",
                });
              await settled(page);
              const geometry = await title.evaluate((title) => {
                const slot = title.closest(".k2-virtual-item")!.getBoundingClientRect();
                const box = title.getBoundingClientRect();
                const style = getComputedStyle(title);
                return {
                  top: box.top - slot.top,
                  bottom: slot.bottom - box.bottom,
                  slot: slot.height,
                  height: box.height,
                  line: Number.parseFloat(style.lineHeight),
                  cut: title.scrollWidth > title.clientWidth,
                  whiteSpace: style.whiteSpace,
                  overflow: style.overflow,
                  ellipsis: style.textOverflow,
                  text: title.textContent,
                  hint: title.getAttribute("title"),
                };
              });
              expect(geometry.slot).toBe(mode === "table" ? 56 : lines === 2 ? 53 : 40);
              expect(geometry.top).toBeGreaterThanOrEqual(0);
              expect(geometry.bottom).toBeGreaterThanOrEqual(0);
              expect(geometry.height).toBe(geometry.line);
              expect(geometry.cut).toBe(true);
              expect(geometry.whiteSpace).toBe("nowrap");
              expect(geometry.overflow).toBe("hidden");
              expect(geometry.ellipsis).toBe("ellipsis");
              expect(geometry.text).toBe(full);
              // Row's forthcoming full-title hint is preserved alongside its existing full accessible name.
              if (geometry.hint !== null) expect(geometry.hint).toBe(full);
              expect(await slot.getByRole("button", { name: full, exact: true }).count()).toBe(1);
            }
          },
          width,
        );
      });

/** What `reveal` left: the row that holds the focus (its name), whether it stands whole in view, and the scroll offsets. */
const revealed = (page: Page) =>
  page.evaluate(() => {
    const row = document.activeElement?.closest<HTMLElement>("[data-virtual-index], .k2-row, tr");
    const box = row?.getBoundingClientRect();
    // whole in view, and not under something else (a sticky head) at its middle
    const atMiddle = box && document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    // and its top edge free too: a sticky group head stands over a row's top first
    const atTop = box && document.elementFromPoint(box.left + box.width / 2, box.top + 2);
    return {
      name: /(?:Entry|New) \d+/.exec(row?.textContent ?? "")?.[0] ?? null,
      inView:
        !!box && box.top >= 0 && box.bottom <= innerHeight && !!atMiddle && row!.contains(atMiddle) && !!atTop && row!.contains(atTop),
      offsets: [...document.querySelectorAll<HTMLElement>(".k2-scroll, .k2-table-scroll")].map((element) => element.scrollTop),
    };
  });

for (const [mode, width] of [
  ["list", 1440],
  ["table", 1440],
  ["table", 390],
] as const)
  test(`virtual reveal: ${mode} at ${width}: a row far outside the window comes into view with the focus; a key of no loaded row changes nothing`, async () => {
    await withPage(
      { mode, initial: 1000, total: 1000 },
      async (page) => {
        const before = await revealed(page);
        expect(await page.evaluate(() => window.__virtual.reveal("row-5000"))).toBe(false);
        expect(await revealed(page)).toEqual(before);
        expect(await page.evaluate(() => window.__virtual.reveal("row-800"))).toBe(true);
        await settled(page);
        const far = await revealed(page);
        expect(far.name).toBe("Entry 800");
        expect(far.inView).toBe(true);
        // and back up to one the window left long ago
        expect(await page.evaluate(() => window.__virtual.reveal("row-3"))).toBe(true);
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 3", inView: true });
        // the window still holds only the rows in view
        expect(await page.locator("[data-virtual-index]").count()).toBeLessThan(80);
      },
      width,
    );
  });

// A reveal in the same batch as the change of the rows (a refetch lands and the app moves on in that update): the row
// is drawn only after the call, and a new key is no item of the table until its places are read again.
for (const [mode, width] of [
  ["list", 1440],
  ["table", 1440],
  ["table", 390],
] as const)
  test(`virtual reveal: ${mode} at ${width}: inside a batch with a change of the rows, the neighbour of a row taken away and a row just come take the focus`, async () => {
    await withPage(
      { mode, initial: 1000, total: 1000 },
      async (page) => {
        expect(await page.evaluate(() => window.__virtual.changeAndReveal(["row-500"], 0, "row-501"))).toBe(true);
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 501", inView: true });
        expect(await page.evaluate(() => window.__virtual.changeAndReveal([], 1, "new-0"))).toBe(true);
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "New 0", inView: true });
      },
      width,
    );
  });

// A table that draws all its rows, and lists and tables whose group heads stick over the rows below them.
for (const [label, scene, width] of [
  ["a table without virtual", { mode: "table", nonVirtual: true, initial: 300, total: 300 }, 1440],
  ["a grouped list", { mode: "group", initial: 1000, total: 1000 }, 1440],
  ["a grouped table", { mode: "table", grouped: true, initial: 1000, total: 1000 }, 1440],
  ["a grouped table on the phone", { mode: "table", grouped: true, initial: 1000, total: 1000 }, 390],
] as const)
  test(`virtual reveal: ${label}: the row comes whole into view, free of a sticky head, with the focus`, async () => {
    await withPage(
      scene,
      async (page) => {
        expect(await page.evaluate(() => window.__virtual.reveal("row-5000"))).toBe(false);
        expect(await page.evaluate(() => window.__virtual.reveal("row-251"))).toBe(true);
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 251", inView: true });
        expect(await page.evaluate(() => window.__virtual.reveal("row-12"))).toBe(true);
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 12", inView: true });
      },
      width,
    );
  });

// Closing a detail and revealing its row in the same event must not paint an empty or stale window.
for (const [mode, width] of [
  ["list", 390],
  ["table", 390],
  ["table", 1440],
] as const)
  test(`virtual reveal: ${mode} at ${width}: the first frame back focuses a row outside the old window`, async () => {
    await withPage(
      { mode, hideable: true, initial: 1000, total: 1000 },
      async (page) => {
        await page.evaluate(() => window.__virtual.hide(true, 400));
        await settled(page);
        const first = await page.evaluate(async () => {
          window.__virtual.hide(false);
          window.__virtual.reveal("row-800");
          await new Promise((done) => requestAnimationFrame(done));
          return document.activeElement?.closest("[data-virtual-index], .k2-row, tr")?.textContent;
        });
        expect(first).toContain("Entry 800");
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 800", inView: true });
      },
      width,
    );
  });

// A phone detail takes over the scrollport, but the next row can still exist in the window kept behind it.
test("virtual reveal: returning to a nearby row in a scrolled phone table keeps the focus", async () => {
  await withPage(
    { mode: "table", hideable: true, initial: 100, total: 100 },
    async (page) => {
      await page.evaluate(() => window.__virtual.reveal("row-49"));
      await settled(page);
      await page.evaluate(() => window.__virtual.hide(true, 400));
      await settled(page);
      await page.evaluate(() => {
        window.__virtual.hide(false);
        window.__virtual.reveal("row-50");
      });
      await settled(page);
      expect(await revealed(page)).toMatchObject({ name: "Entry 50", inView: true });
    },
    390,
  );
});

// A reveal while the list is hidden, as a phone's list stands behind an open entry: the row comes into view with the
// focus once the list shows, unless the focus went to a control in view meanwhile.
for (const [mode, width] of [
  ["list", 1440],
  ["table", 1440],
  ["table", 390],
] as const)
  test(`virtual reveal: ${mode} at ${width}: a reveal while the list is hidden waits until it shows`, async () => {
    await withPage(
      { mode, hideable: true, initial: 1000, total: 1000 },
      async (page) => {
        await page.evaluate(() => window.__virtual.hide(true, 400));
        await settled(page);
        expect(await page.evaluate(() => window.__virtual.reveal("row-800"))).toBe(true);
        await settled(page);
        // hidden, it takes no focus
        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        await page.evaluate(() => window.__virtual.hide(false));
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 800", inView: true });
        // a control in view that took the focus while the list was hidden keeps it
        await page.evaluate(() => {
          const other = Object.assign(document.createElement("button"), { textContent: "Other" });
          document.body.append(other);
        });
        await page.evaluate(() => window.__virtual.hide(true, 400));
        await settled(page);
        expect(await page.evaluate(() => window.__virtual.reveal("row-3"))).toBe(true);
        await page.getByRole("button", { name: "Other" }).focus();
        await page.evaluate(() => window.__virtual.hide(false));
        await settled(page);
        expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Other");
      },
      width,
    );
  });

test("virtual reveal: a row the server has but the list did not load yet is no row: false, and nothing loads", async () => {
  await withPage({ mode: "list", initial: 30, total: 60, paging: true }, async (page) => {
    const calls = await page.evaluate(() => window.__virtual.calls);
    const before = await revealed(page);
    expect(await page.evaluate(() => window.__virtual.reveal("row-45"))).toBe(false);
    await settled(page);
    expect(await revealed(page)).toEqual(before);
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(calls);
  });
});

test("server markup contains the authorized first page and its placeholders, without fetching", () => {
  const markup = server({ mode: "list", initial: 30, total: 60, paging: true }).html;
  expect(markup.match(/data-virtual-key=/g)).toHaveLength(30);
  expect(markup).toContain("Entry 29");
  expect(markup).not.toContain("Entry 30");
  expect(markup).toContain('data-k2-part="Loading"');
  expect(markup).toContain('aria-posinset="30"');
});

test("server markup of a first page taller than the first view holds the rows of that view", () => {
  // 60 rows of 40 px: those that start within the first view's 1,600 px (VIRTUAL_FIRST_VIEW_PX), as the first client
  // render draws them
  const markup = server({ mode: "list", initial: 60, total: 120, paging: true }).html;
  expect(markup.match(/data-virtual-key=/g)).toHaveLength(40);
  expect(markup).toContain("Entry 39");
  expect(markup).not.toContain("Entry 40");
});

// A first page within the first view and one taller than it (60 rows of 40 px, 53 or more on the phone).
for (const mode of ["list", "table"] as const)
  for (const width of [1440, 390])
    for (const initial of [30, 60])
      test(`${mode} at ${width}, a first page of ${initial}: hydration keeps the first visible server row and its box`, async () => {
        await withPage(
          { mode, initial, total: initial * 2, paging: true },
          async (page) => {
            const found = await page.evaluate(() => {
              // the first row in sight: on the phone a table shows its phone form, and its desktop rows are hidden
              const current = [...document.querySelectorAll("[data-virtual-index]")].find((row) => row.getClientRects().length > 0);
              const box = current!.getBoundingClientRect();
              return {
                same: current === window.__virtualSSRFirst,
                before: window.__virtualSSRBox,
                after: { top: box.top, height: box.height },
              };
            });
            expect(found.same).toBe(true);
            expect(found.before).toBeDefined();
            expect(found.after).toEqual(found.before!);
            if (width === 1440) expect(found.before).toEqual({ top: mode === "table" ? 37 : 1, height: 40 });
          },
          width,
          true,
        );
      });

// The end row's Retry goes while the page loads again: the focus waits on the end row and comes back to Retry when the
// page fails again, never falling to the page.
for (const [mode, width] of [
  ["list", 1440],
  ["table", 1440],
  ["table", 390],
] as const)
  test(`${mode} at ${width}: a retry from the end row keeps the focus on it, and on Retry when the page fails again`, async () => {
    await withPage(
      { mode, initial: 30, total: 80, paging: true },
      async (page) => {
        const focused = () =>
          page.evaluate(() => {
            const active = document.activeElement;
            return active?.matches("button")
              ? active.textContent
              : active?.matches(".k2-virtual-end, tr[data-more]")
                ? "end"
                : active?.tagName;
          });
        await scroll(page, 100000, mode === "table" && width > 390);
        await page.waitForFunction(() => window.__virtual.calls === 1);
        await page.evaluate(() => {
          window.__virtual.fail = true;
          window.__virtual.release();
        });
        const retry = page.getByRole("button", { name: "Retry" });
        await retry.focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => window.__virtual.calls === 2);
        await settled(page);
        expect(await focused()).toBe("end");
        await page.evaluate(() => {
          window.__virtual.fail = true;
          window.__virtual.release();
        });
        await retry.waitFor();
        await settled(page);
        expect(await focused()).toBe("Retry");
      },
      width,
    );
  });

// A retry that brings the page gives the focus to the first row it brought, whether more pages follow or not, and the
// end row gives up its tabindex.
for (const [mode, width] of [
  ["list", 1440],
  ["table", 1440],
  ["table", 390],
] as const)
  for (const total of [90, 60])
    test(`${mode} at ${width}: a retry that brings the page focuses its first row (${total === 60 ? "the last page" : "more pages follow"})`, async () => {
      await withPage(
        { mode, initial: 30, total, paging: true },
        async (page) => {
          await scroll(page, 100000, mode === "table" && width > 390);
          await page.waitForFunction(() => window.__virtual.calls === 1);
          await page.evaluate(() => {
            window.__virtual.fail = true;
            window.__virtual.release();
          });
          await page.getByRole("button", { name: "Retry" }).focus();
          await page.keyboard.press("Enter");
          await page.waitForFunction(() => window.__virtual.calls === 2);
          await page.evaluate(() => window.__virtual.release());
          await page.waitForFunction(() =>
            /Entry 30(?!\d)/.test(document.activeElement?.closest("[data-virtual-index], tr")?.textContent ?? ""),
          );
          await settled(page);
          expect(await revealed(page)).toMatchObject({ name: "Entry 30", inView: true });
          expect(await page.locator(".k2-virtual-end[tabindex], tr[data-more][tabindex]").count()).toBe(0);
          expect(await page.locator(".k2-virtual-end:visible, tr[data-more]:visible").count()).toBe(total === 60 ? 0 : 1);
        },
        width,
      );
    });

test("a short final page keeps the bottom visible when a focused row stays above the window", async () => {
  await withPage({ mode: "table", lines: 2, initial: 100, total: 103, paging: true }, async (page) => {
    // The existing rows are taller than estimated. The last three are shorter, so measuring them
    // updates the window again while it is still replacing the loading row.
    await page.addStyleTag({
      content: `
        .k2-table tr[data-virtual-index]:not([data-more]) > td { height: 44px !important }
        .k2-table tr:is([data-virtual-index="100"], [data-virtual-index="101"], [data-virtual-index="102"]):not([data-more]) > td { height: 43px !important }
      `,
    });
    await scroll(page, 2050, true);
    const link = page.locator('tr[data-virtual-index="50"] .k2-row-open');
    await link.focus();
    await settled(page);
    await scroll(page, 100000, true);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    const viewport = scroller(page, true);
    const position = () => viewport.evaluate((el) => el.scrollTop);
    const before = await position();
    await page.evaluate(() => window.__virtual.release());
    await page.waitForFunction(() => !document.querySelector("tr[data-more]"));
    await settled(page);
    expect(await position()).toBeGreaterThanOrEqual(before - 5);
    expect(await page.locator('tr[data-virtual-index="102"]').count()).toBe(1);
    expect(await link.evaluate((el) => document.activeElement === el)).toBe(true);
  });
});

// All rows fit as estimated and no longer as drawn: the view was at the start and at the end in one.
test("a table at its start stays there when its rows stand taller than estimated", async () => {
  await withPage({ mode: "table", lines: 2, initial: 10, total: 10 }, async (page) => {
    const viewport = scroller(page, true);
    expect(await viewport.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
    await page.addStyleTag({ content: ".k2-table tr[data-virtual-index] > td { height: 160px !important }" });
    // another height of the window measures the rows again
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: size.width, height: size.height - 20 });
    await settled(page);
    expect(await viewport.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect(await viewport.evaluate((el) => el.scrollTop)).toBe(0);
  });
});

// An app that draws its own rows (57 px, `rowHeight`) gives its loading rows the same shape (`loadingRow`): they stand
// on the rows' edge, at the rows' height.
test("virtual loadingRow: the end draws the app's loading rows with the edge and the height of a real row", async () => {
  await withPage({ mode: "list", own: true, initial: 30, total: 80, paging: true }, async (page) => {
    await scroll(page, 100000);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await settled(page);
    const shape = await page.evaluate(() => {
      const box = (element: Element | null | undefined) => {
        const rect = element!.getBoundingClientRect();
        return { left: rect.left, height: rect.height };
      };
      const items = document.querySelectorAll(".k2-virtual-item");
      const real = items[items.length - 1]!;
      const slots = document.querySelectorAll(".k2-virtual-end .k2-virtual-slot");
      return {
        slots: slots.length,
        real: box(real),
        realRow: box(real.querySelector(".own-row")),
        realLead: box(real.querySelector(".own-lead")),
        slot: box(slots[0]),
        slotRow: box(slots[0]?.querySelector(".own-row")),
        slotLead: box(slots[0]?.querySelector(".own-lead")),
        hidden: slots[0]?.getAttribute("aria-hidden"),
        inert: slots[0]?.hasAttribute("inert"),
        status: document.querySelector(".k2-virtual-end [role=status]")?.textContent ?? null,
        // all-forms: no generic loading row may exist at all, drawn or hidden
        generic: document.querySelectorAll(".k2-virtual-end .k2-loading .k2-row").length,
      };
    });
    expect(shape.slots).toBe(3);
    expect(shape.real.height).toBe(57);
    expect(shape.slot).toEqual(shape.real);
    expect(shape.slotRow).toEqual(shape.realRow);
    expect(shape.slotLead).toEqual(shape.realLead);
    expect(shape.hidden).toBe("true");
    // the app's loading row may hold links or buttons: none of them takes the focus
    expect(shape.inert).toBe(true);
    expect(shape.status).toBeTruthy();
    expect(shape.generic).toBe(0);
  });
});

// Rows of a person with a time (`loadingShape`): the generic loading rows at the end reserve the avatar and the time, so
// their title stands where a real row's title stands. Without the shape they had no lead and their bars began where the
// avatar stands.
for (const width of [1440, 390])
  test(`virtual loadingShape at ${width}: the end's loading rows have the avatar and the title place of a real row`, async () => {
    await withPage(
      { mode: "list", rows: true, people: true, lines: 2, initial: 30, total: 80, paging: true },
      async (page) => {
        await scroll(page, 100000);
        await page.waitForFunction(() => window.__virtual.calls === 1);
        await settled(page);
        const shape = await page.evaluate(() => {
          const box = (element: Element | null | undefined) => {
            const rect = element!.getBoundingClientRect();
            return { left: rect.left, width: rect.width, height: rect.height };
          };
          const items = document.querySelectorAll(".k2-virtual-item .k2-row");
          const real = items[items.length - 1]!;
          const loading = document.querySelector(".k2-virtual-end .k2-loading .k2-row");
          return {
            real: box(real),
            realLead: box(real.querySelector(".k2-row-lead")),
            realTitle: box(real.querySelector(".k2-row-title"))?.left,
            loading: box(loading),
            loadingLead: box(loading?.querySelector(".k2-row-lead")),
            loadingTitle: box(loading?.querySelector(".k2-row-title"))?.left,
            avatar: loading?.hasAttribute("data-avatar"),
            time: loading?.hasAttribute("data-time"),
          };
        });
        expect(shape.avatar).toBe(true);
        expect(shape.time).toBe(true);
        expect(shape.loading.height).toBe(shape.real.height);
        expect(shape.loadingLead).toEqual(shape.realLead);
        expect(shape.loadingTitle).toBe(shape.realTitle);
      },
      width,
    );
  });

for (const [width, lines] of [
  [1440, 1],
  [1440, 2],
  [390, 1],
] as const)
  test(`virtual loadingShape at ${width}, ${lines} lines: the table keeps the person's face and name in place`, async () => {
    await withPage(
      { mode: "table", grid: true, lines, people: true, initial: 30, total: 80, paging: true },
      async (page) => {
        await scroll(page, 100000, width === 1440);
        await page.waitForFunction(() => window.__virtual.calls === 1);
        await settled(page);
        const table = page.locator(width === 1440 ? ".k2-table-scroll" : ".k2-table-phone");
        const shape = (row: Element) => {
          const face = row.querySelector(".k2-av")!.getBoundingClientRect();
          const name = row.querySelector(".k2-row-title .k2-skel") ?? row.querySelector(".k2-inline .k2-text, .k2-row-title")!;
          return {
            face: { left: face.left, width: face.width, height: face.height },
            name: name.getBoundingClientRect().left,
            height: row.getBoundingClientRect().height,
          };
        };
        const real = await table.locator("tr[data-virtual-index]:not([data-more]), .k2-virtual-item .k2-row").last().evaluate(shape);
        const loading = table.locator(".k2-loading .k2-row");
        expect(await loading.filter({ visible: true }).count()).toBe(3);
        for (let index = 0; index < 3; index++) expect(await loading.nth(index).evaluate(shape)).toEqual(real);
      },
      width,
    );
  });

for (const lead of ["mark", "avatar", "plain"])
  test(`virtual phone table selection keeps the ${lead} row aligned while the next page loads`, async () => {
    await withPage(
      { mode: "table", selectable: true, marks: lead === "mark", people: lead === "avatar", initial: 30, total: 80, paging: true },
      async (page) => {
        await scroll(page, 100000);
        await page.waitForFunction(() => window.__virtual.calls === 1);
        await settled(page);
        const table = page.locator(".k2-table-phone");
        const loading = table.locator(".k2-virtual-end .k2-row");
        const positions = (row: Element) => {
          const x = (selector: string) => row.querySelector(selector)?.getBoundingClientRect().left;
          return [x(".k2-row-lead > .k2-mark"), x(".k2-row-lead > .k2-mk"), x(".k2-row-l1")];
        };
        const result = await table.locator(".k2-virtual-item .k2-row").last().evaluate(positions);
        expect(result[0]).toBeDefined();
        expect(result[1] !== undefined).toBe(lead === "mark");
        expect(await loading.filter({ visible: true }).count()).toBe(3);
        for (let index = 0; index < 3; index++) expect(await loading.nth(index).evaluate(positions)).toEqual(result);
        expect(await loading.locator("input, button, a, [tabindex]").count()).toBe(0);
      },
      390,
    );
  });

for (const width of [1440, 390])
  test(`virtual full dividers preserve both text positions of List cut at ${width}`, async () => {
    await withPage(
      { mode: "list", rows: true, people: true, menus: true, fullDividers: true, lines: 2, initial: 3, total: 3 },
      async (page) => {
        const result = await page
          .locator(".k2-virtual-item .k2-row")
          .first()
          .evaluate((row) => {
            const virtual = row.closest(".k2-virtual")!;
            const ordinary = document.createElement("div");
            ordinary.className = "k2-list";
            ordinary.dataset.cut = "";
            ordinary.style.width = `${virtual.getBoundingClientRect().width}px`;
            ordinary.append(row.cloneNode(true), row.cloneNode(true));
            virtual.after(ordinary);
            const box = (el: Element) => {
              const rect = el.getBoundingClientRect();
              const top = (line: string) => el.querySelector(line)!.getBoundingClientRect().top - rect.top;
              return [
                top(".k2-row-l1"),
                top(".k2-row-l2"),
                getComputedStyle(el).borderBottomWidth,
                getComputedStyle(el, "::after").content,
              ];
            };
            const comparison = { actual: box(row), expected: box(ordinary.firstElementChild!) };
            ordinary.remove();
            return comparison;
          });
        expect(result.actual).toEqual(result.expected);
        expect(result.actual[2]).toBe("1px");
        expect(result.actual[3]).toBe("none");
      },
      width,
    );
  });

// The reason for `rowHeight`: rows of their own markup at 57 px in a list of two lines (53 px by its lines) made the
// list jump once the client measured its first row. With `rowHeight` the server's list is as tall as the measured one.
test("virtual rowHeight: the list is as tall in the server markup as after the first measured row", async () => {
  await withPage(
    { mode: "list", own: true, lines: 2, initial: 60, total: 60 },
    async (page) => {
      await settled(page);
      const heights = await page.evaluate(() => ({
        server: window.__virtualSSRScroll,
        client: document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!.scrollHeight,
        slot: document.querySelector(".k2-virtual-item")!.getBoundingClientRect().height,
      }));
      expect(heights.slot).toBe(57);
      // 60 slots of 57 px, where the height of two lines (53 px) gave 60 × 53 before
      expect(heights.server).toBe(60 * 57);
      expect(heights.client).toBe(heights.server!);
    },
    1440,
    true,
  );
});

// A retry whose page comes after the person scrolled away from the end: the first new row takes the focus only where
// it is drawn, without scrolling the list back.
for (const [mode, width] of [
  ["list", 1440],
  ["table", 1440],
  ["table", 390],
] as const)
  test(`${mode} at ${width}: a retry whose page comes after a scroll away from the end leaves the scroll where it is`, async () => {
    await withPage(
      { mode, initial: 30, total: 90, paging: true },
      async (page) => {
        const table = mode === "table" && width > 390;
        await scroll(page, 100000, table);
        await page.waitForFunction(() => window.__virtual.calls === 1);
        await page.evaluate(() => {
          window.__virtual.fail = true;
          window.__virtual.release();
        });
        await page.getByRole("button", { name: "Retry" }).focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => window.__virtual.calls === 2);
        await scroll(page, 0, table);
        await settled(page);
        await page.evaluate(() => window.__virtual.release());
        await page.waitForFunction(() => !document.querySelector(".k2-virtual-end[tabindex], tr[data-more][tabindex]"));
        await settled(page);
        expect(await scroller(page, table).evaluate((element) => element.scrollTop)).toBe(0);
      },
      width,
    );
  });

// A scroll in the moment the retried page comes, before the frame that focuses its first row: the person's scroll
// stands (#6026). The row took the focus a frame later by where the end row stood when the page came, and scrolled
// the list back to itself, so a list scrolled to its end in that moment never showed its last rows.
for (const [mode, width] of [
  ["list", 1440],
  ["table", 1440],
  ["table", 390],
] as const)
  test(`${mode} at ${width}: a scroll as the retried page comes stays where the person scrolled`, async () => {
    await withPage(
      { mode, initial: 30, total: 90, paging: true },
      async (page) => {
        const table = mode === "table" && width > 390;
        await scroll(page, 100000, table);
        await page.waitForFunction(() => window.__virtual.calls === 1);
        await page.evaluate(() => {
          window.__virtual.fail = true;
          window.__virtual.release();
        });
        await page.getByRole("button", { name: "Retry" }).focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(() => window.__virtual.calls === 2);
        // the page comes, and in the same task the person scrolls to the top
        await scroller(page, table).evaluate((element) => {
          window.__virtual.release();
          element.scrollTop = 0;
        });
        await page.waitForFunction(() => !document.querySelector(".k2-virtual-end[tabindex], tr[data-more][tabindex]"));
        await settled(page);
        expect(await scroller(page, table).evaluate((element) => element.scrollTop)).toBe(0);
      },
      width,
    );
  });

// Rows replaced while a retried page loads (another source): the page that comes belongs to no row the end row held,
// so no row takes the focus from it, and the end row gives up its tabindex.
test("a retry whose rows are replaced while its page loads moves no focus", async () => {
  await withPage({ mode: "list", initial: 30, total: 90, paging: true }, async (page) => {
    await scroll(page, 100000);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => {
      window.__virtual.fail = true;
      window.__virtual.release();
    });
    await page.getByRole("button", { name: "Retry" }).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__virtual.calls === 2);
    await page.evaluate(() => window.__virtual.show(500, 60));
    await settled(page);
    expect(await page.locator(".k2-virtual-end[tabindex]").count()).toBe(0);
    await page.evaluate(() => window.__virtual.release());
    await settled(page);
    await page.waitForTimeout(100);
    expect((await revealed(page)).name).not.toBe("Entry 530");
    expect(await page.locator(".k2-virtual-end[tabindex]").count()).toBe(0);
  });
});

// A retried page that fails again gives the focus back to Retry and the end row its tabindex up.
test("a retry that fails again leaves no tabindex on the end row", async () => {
  await withPage({ mode: "list", initial: 30, total: 90, paging: true }, async (page) => {
    await scroll(page, 100000);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => {
      window.__virtual.fail = true;
      window.__virtual.release();
    });
    const retry = page.getByRole("button", { name: "Retry" });
    await retry.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__virtual.calls === 2);
    await page.evaluate(() => {
      window.__virtual.fail = true;
      window.__virtual.release();
    });
    await retry.waitFor();
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Retry");
    expect(await page.locator(".k2-virtual-end[tabindex]").count()).toBe(0);
  });
});

for (const width of [1440, 390])
  for (const total of [10, 38])
    test(`table group handoff: retry of a folded group reaches ${total === 10 ? "its toggle" : "the next row"} at ${width}`, async () => {
      await withPage(
        { mode: "table", initial: 8, total, paging: true, grouped: true, selectable: true },
        async (page) => {
          await page.waitForFunction(() => window.__virtual.calls === 1);
          await page.evaluate(() => {
            window.__virtual.fail = true;
            window.__virtual.release();
          });
          const retry = page.getByRole("button", { name: "Retry" });
          await retry.waitFor();
          const group = page.getByRole("button", { name: "Group 0", exact: true });
          await group.press("Enter");
          await retry.press("Enter");
          await page.waitForFunction(() => window.__virtual.calls === 2);
          await page.evaluate(() => window.__virtual.release());
          await retry.waitFor({ state: "detached" });
          await settled(page);
          expect(await group.getAttribute("aria-expanded")).toBe("false");
          expect(await page.getByRole("button", { name: "Entry 8", exact: true }).count()).toBe(0);
          if (total === 10) expect(await group.evaluate((el) => el === document.activeElement)).toBe(true);
          else expect(await revealed(page)).toMatchObject({ name: "Entry 10", inView: true });
        },
        width,
      );
    });

for (const width of [1440, 390])
  test(`retry gives the new row focus while the following page is still loading at ${width}`, async () => {
    await withPage(
      { mode: "table", initial: 8, total: 68, paging: true, grouped: true, selectable: true },
      async (page) => {
        await page.setViewportSize({ width, height: 1700 });
        await page.waitForFunction(() => window.__virtual.calls === 1);
        await page.evaluate(() => {
          window.__virtual.fail = true;
          window.__virtual.release();
        });
        const retry = page.getByRole("button", { name: "Retry" });
        await retry.waitFor();
        await page.getByRole("button", { name: "Group 0", exact: true }).press("Enter");
        await retry.press("Enter");
        await page.waitForFunction(() => window.__virtual.calls === 2);
        await page.evaluate(() => window.__virtual.release());
        // Hold the automatic continuation. Its outcome must not decide where the retry leaves focus.
        await page.waitForFunction(() => window.__virtual.calls === 3);
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 10", inView: true });
        await page.evaluate(() => {
          window.__virtual.fail = true;
          window.__virtual.release();
        });
        await retry.waitFor();
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 10", inView: true });
      },
      width,
    );
  });

test("table group handoff: a reverse scroll over mounted rows never drops the previous group", async () => {
  await withPage({ mode: "table", initial: 65, total: 65, grouped: true }, async (page) => {
    const table = scroller(page, true);
    const boundary = await table.evaluate((el) => {
      const second = el.querySelectorAll("tr[data-group] > td")[1]!;
      return second.getBoundingClientRect().top - el.querySelector("thead")!.getBoundingClientRect().bottom;
    });
    await scroll(page, boundary + 72, true);
    expect(await table.getByRole("button", { name: "Entry 9", exact: true }).count()).toBe(1);
    // Inspect the same scroll step. A later animation frame has already filled a missing title.
    const titles = await table.evaluate((el) => {
      const head = el.querySelector("thead")!.getBoundingClientRect();
      const title = () => document.elementFromPoint(head.left + 45, head.bottom + 5)?.closest("tr[data-group]")?.textContent;
      const before = title();
      el.scrollBy(0, -140);
      return [before, title()];
    });
    expect(titles).toEqual(["Group 1", "Group 0"]);
  });
});

for (const width of [1440, 390])
  for (const nonVirtual of [false, true])
    test(`table group handoff: the incoming band pushes the whole title at ${width}, nonVirtual=${nonVirtual}`, async () => {
      await withPage(
        { mode: "table", initial: 65, total: 65, grouped: true, nonVirtual },
        async (page) => {
          const first = page.getByRole("button", { name: "Group 0", exact: true });
          const next = page.getByRole("button", { name: "Group 1", exact: true });
          const band = (el: Element) => el.closest("td, .k2-bar")!.getBoundingClientRect().toJSON();
          const origin = await first.evaluate(band);
          const distance = (await next.evaluate(band)).top - origin.top;
          const offset = (el: Element) => el.getBoundingClientRect().top - el.closest("td, .k2-bar")!.getBoundingClientRect().top;
          const position = await first.evaluate(offset);
          for (const overlap of [10, 22, 6, 0]) {
            await scroll(page, distance - origin.height + overlap, !nonVirtual && width === 1440);
            expect(await first.evaluate(offset)).toBeCloseTo(position - overlap, 0);
            expect((await next.evaluate(band)).top).toBeCloseTo(origin.bottom - overlap, 0);
          }
        },
        width,
      );
    });

for (const nonVirtual of [false, true])
  test(`table group handoff: Tab reaches a visible toggle, nonVirtual=${nonVirtual}`, async () => {
    await withPage({ mode: "table", initial: 65, total: 65, grouped: true, selectable: true, nonVirtual }, async (page) => {
      await page.getByRole("checkbox", { name: "All entries" }).focus();
      const next = page.getByRole("button", { name: "Group 1", exact: true });
      await settled(page);
      const distance = await next.evaluate((button) => {
        const head = button.closest("table")!.querySelector("thead")!;
        return button.closest("td")!.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
      });
      await page.mouse.move(640, 610);
      await page.mouse.wheel(0, distance + 5);
      await page.waitForFunction((y) => document.querySelector(".k2-table-scroll")!.scrollTop >= y, distance);
      await settled(page);
      const visible = (el: Element) => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      };
      expect(await next.evaluate(visible)).toBe(true);
      await page.keyboard.press("Tab");
      await settled(page);
      const focused = page.locator("tr[data-group] button:focus-visible");
      expect(await focused.evaluate(visible)).toBe(true);
      const name = await focused.innerText();
      await page.keyboard.press("Enter");
      expect(await page.getByRole("button", { name, exact: true }).getAttribute("aria-expanded")).toBe("false");
      expect(
        await page.getByRole("button", { name: name === "Group 0" ? "Group 1" : "Group 0", exact: true }).getAttribute("aria-expanded"),
      ).toBe("true");
    });
  });

for (const [width, nonVirtual] of [
  [1440, false],
  [390, false],
  [1440, true],
  [390, true],
] as const)
  test(`table group handoff: reveal and virtual arrow keys clear the sticky group at ${width}, nonVirtual=${nonVirtual}`, async () => {
    await withPage(
      { mode: "table", grouped: true, initial: 65, total: 65, nonVirtual },
      async (page) => {
        await scroll(page, 1600, !nonVirtual && width === 1440);
        expect(await page.evaluate(() => window.__virtual.reveal("row-10"))).toBe(true);
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 10", inView: true });
        if (nonVirtual) return;
        await page.keyboard.press("ArrowUp");
        await settled(page);
        expect(await revealed(page)).toMatchObject({ name: "Entry 9", inView: true });
      },
      width,
    );
  });

// ArrowUp from a group's first row to the last row of the group above it: the row comes whole into view below the
// group head that now sticks, not under it.
test("virtual keys: ArrowUp across a sticky group head brings the row whole into view below the head", async () => {
  await withPage({ mode: "group", initial: 1000, total: 1000 }, async (page) => {
    expect(await page.evaluate(() => window.__virtual.reveal("row-800"))).toBe(true);
    await settled(page);
    expect(await page.evaluate(() => window.__virtual.reveal("row-500"))).toBe(true);
    await settled(page);
    expect(await revealed(page)).toMatchObject({ name: "Entry 500", inView: true });
    for (const name of ["Entry 499", "Entry 498"]) {
      await page.keyboard.press("ArrowUp");
      await settled(page);
      expect(await revealed(page)).toMatchObject({ name, inView: true });
    }
  });
});

test("near the end loads one page; placeholders, failure/retry, announcement and end are visible", async () => {
  await withPage({ mode: "list", initial: 50, total: 80, paging: true }, async (page) => {
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(0);
    await scroll(page, 1000);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await scroll(page, 1200);
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
    expect(await page.locator('.k2-virtual-end [data-k2-part="Loading"] .k2-row:visible').count()).toBe(3);
    expect(
      await page.locator(".k2-virtual-end .k2-skel").evaluateAll((bars) => bars.every((bar) => bar.getBoundingClientRect().width > 0)),
    ).toBe(true);
    await page.evaluate(() => {
      window.__virtual.fail = true;
      window.__virtual.release();
    });
    await page.getByRole("button", { name: "Retry" }).waitFor();
    await page.getByRole("button", { name: "Retry" }).click();
    await page.waitForFunction(() => window.__virtual.calls === 2);
    await page.evaluate(() => window.__virtual.release());
    await page.waitForFunction(() => !document.querySelector(".k2-virtual-end"));
    await scroll(page, 100000);
    // The end state, waited for on its own: the list stands at its end with the last entry drawn. On the test VM it
    // stood there 5 to 26 ms after the scroll settled (53 WebKit runs under load); the whole test took 1.2 to 1.7 s.
    // When it never gets there, the failure says where the list stood instead of running into the test's timeout (#6053).
    const ended = await page
      .waitForFunction(
        () => {
          const list = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll");
          const atEnd = list !== null && list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
          return atEnd && document.querySelector('[aria-posinset="80"]') !== null;
        },
        undefined,
        { timeout: 2500 },
      )
      .then(
        () => true,
        () => false,
      );
    const where = ended
      ? undefined
      : await page.evaluate(() => {
          const list = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll");
          const drawn = [...document.querySelectorAll("[aria-posinset]")].map((row) => Number(row.getAttribute("aria-posinset")));
          const focused = document.activeElement;
          return {
            scrollTop: list?.scrollTop,
            scrollHeight: list?.scrollHeight,
            clientHeight: list?.clientHeight,
            drawn: drawn.length ? `${Math.min(...drawn)}..${Math.max(...drawn)}` : "none",
            focused: focused ? `${focused.tagName.toLowerCase()} ${focused.getAttribute("aria-posinset") ?? ""}`.trim() : null,
            endRow: document.querySelector(".k2-virtual-end") !== null,
            calls: window.__virtual.calls,
          };
        });
    expect(ended, where && `the list never stood at its end with entry 80:\n${JSON.stringify(where, null, 2)}`).toBe(true);
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(2);
    expect(await page.locator('[aria-posinset="80"]').getAttribute("aria-setsize")).toBe("80");
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[role="status"]')].some((element) => element.textContent?.includes("30 more entries loaded")),
    );
  });
});

// #6053: a revealed row stands in view when it takes the focus, and WebKit brings a focused element into view only at
// its next rendering update. A focus that could scroll pulled a scroll made before that update back to the row (a
// retried page's first row, as the test above scrolled to the end). The reveal and the scroll come in two callbacks of
// one frame, as a frame's work and a person's scroll can: the scroll stays where it went.
test("a reveal keeps a scroll made right after it", async () => {
  await withPage({ mode: "list", initial: 80, total: 80 }, async (page) => {
    const went = await scroller(page).evaluate(
      (list) =>
        new Promise<number>((done) => {
          requestAnimationFrame(() => {
            if (!window.__virtual.reveal("row-3")) done(-1);
          });
          requestAnimationFrame(() => {
            list.scrollTop = 100000;
            done(list.scrollTop);
          });
        }),
    );
    expect(went).toBeGreaterThan(1000);
    await settled(page);
    await page.waitForTimeout(100);
    // the row kept the focus, out of view now
    expect(await scroller(page).evaluate((list) => [list.scrollTop, list.contains(document.activeElement)])).toEqual([went, true]);
  });
});

// The published phone failure had a separator through its text and a Retry outside its slot.
for (const mode of ["list", "table", "tree"] as const)
  for (const [width, touch] of [
    [1440, false],
    [390, false],
    [390, true],
  ] as const)
    test(`failure geometry: ${mode} at ${width}, ${touch ? "touch" : "pointer"}`, async () => {
      await withPage(
        { mode, initial: 50, total: 80, paging: true },
        async (page) => {
          await page.route("https://virtual.test/assets/**", (route) => {
            const asset = new URL(route.request().url()).pathname.slice("/assets/".length);
            return route.fulfill({ path: resolve(import.meta.dir, "../../dist", asset) });
          });
          await page.addStyleTag({ url: "https://virtual.test/assets/onest.css" });
          await page.addStyleTag({ url: "https://virtual.test/assets/tabler.css" });
          await page.evaluate(() => document.fonts.ready);
          await scroll(page, 1800, mode !== "list" && width === 1440);
          await page.waitForFunction(() => window.__virtual.calls === 1);
          await scroll(page, 100000, mode !== "list" && width === 1440);
          const root = page.locator(mode === "list" ? ".k2-virtual" : width === 390 ? ".k2-table-phone" : "tbody");
          // the end of a list holds what is under way: an entry, so the list owns nothing but entries
          if (mode === "list") expect(await root.locator(".k2-virtual-end").getAttribute("role")).toBe("listitem");
          const placeholders = root.locator(".k2-loading .k2-row");
          expect(await placeholders.count()).toBe(3);
          const loading = await placeholders.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
          expect(loading).toEqual(Array(3).fill(mode !== "list" && width === 390 ? heights.head : heights.row));
          await page.evaluate(() => {
            window.__virtual.fail = true;
            window.__virtual.release();
          });
          const failed = root.locator("[data-k2-part=Failed]");
          await failed.waitFor();
          await scroll(page, 100000, mode !== "list" && width === 1440);
          const geometry = await failed.evaluate((state) => {
            const slot = state.closest<HTMLElement>(".k2-virtual-end, tr[data-more]")!;
            const row = slot.getBoundingClientRect();
            const previous = slot.parentElement!.querySelector<HTMLElement>('[data-virtual-index="49"]')!;
            const box = (element: Element) => {
              const rect = element.getBoundingClientRect();
              return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, height: rect.height };
            };
            const button = state.querySelector<HTMLButtonElement>("button")!;
            const hit = getComputedStyle(button, "::after");
            const rect = button.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;
            return {
              row: box(slot),
              state: box(state),
              text: box(state.querySelector(".k2-state-text")!),
              button: box(button),
              underline: getComputedStyle(button).textDecorationLine,
              touchTarget: [-21, 21].every(
                (offset) =>
                  button.contains(document.elementFromPoint(centerX, centerY + offset)) &&
                  button.contains(document.elementFromPoint(centerX + offset, centerY)),
              ),
              motif: state.querySelector(".k2-ill")!.getBoundingClientRect().height,
              hitTop: button.getBoundingClientRect().top + (Number.parseFloat(hit.top) || 0),
              hitBottom: button.getBoundingClientRect().bottom - (Number.parseFloat(hit.bottom) || 0),
              previous: box(previous),
              previousContent: box(previous.querySelector(".k2-row") ?? previous),
              totalHeight: (slot.closest("tbody, .k2-list") ?? slot.parentElement!).getBoundingClientRect().height,
              border: getComputedStyle(state).borderBottomWidth,
              hitHeight: button.getBoundingClientRect().height - (Number.parseFloat(hit.top) || 0) - (Number.parseFloat(hit.bottom) || 0),
              // The slot renders its inline height (a least height on a list's end, #6131) from the SDK snapshot (including
              // tree itemHeight), not the data-row estimate.
              size: Number.parseFloat(slot.matches("tr") ? slot.querySelector("td")!.style.height : slot.style.minHeight),
              index: slot.dataset.virtualIndex,
              top: row.top,
            };
          });
          expect(geometry.row.height).toBe(heights.status);
          expect(geometry.row.height).toBe(geometry.size);
          expect(geometry.state.height).toBe(geometry.row.height);
          expect(geometry.index).toBe("50");
          expect(geometry.previous.bottom).toBe(geometry.row.top);
          expect(geometry.previousContent.bottom).toBeLessThanOrEqual(geometry.row.top);
          expect(geometry.totalHeight).toBe(50 * (mode !== "list" && width === 390 ? heights.head : heights.row) + heights.status);
          for (const box of [geometry.text, geometry.button]) {
            expect(box.top).toBeGreaterThanOrEqual(geometry.row.top);
            expect(box.bottom).toBeLessThanOrEqual(geometry.row.bottom - 1);
            expect(box.left).toBeGreaterThanOrEqual(geometry.row.left);
            expect(box.right).toBeLessThanOrEqual(geometry.row.right);
          }
          expect(geometry.border).toBe("1px");
          expect(geometry.button.height).toBe(heights.controlSmall);
          expect(geometry.underline).toBe("underline");
          expect(geometry.motif).toBe(0);
          if (touch) {
            expect(geometry.touchTarget).toBe(true);
            expect(geometry.hitHeight).toBeGreaterThanOrEqual(44);
            expect(geometry.hitTop).toBeGreaterThanOrEqual(geometry.row.top);
            expect(geometry.hitBottom).toBeLessThanOrEqual(geometry.row.bottom - 1);
          }
        },
        width,
        false,
        touch,
      );
    });

test("unmount aborts a pending page", async () => {
  await withPage({ mode: "list", initial: 20, total: 80, paging: true }, async (page) => {
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => window.__virtual.remove());
    await page.waitForFunction(() => window.__virtual.aborted === 1);
  });
});

test("permission-filtered empty pages continue when their keyset cursor advances", async () => {
  await withPage({ mode: "list", initial: 50, total: 110, paging: true }, async (page) => {
    await scroll(page, 1000);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => {
      window.__virtual.emptyPage = true;
      window.__virtual.release();
    });
    await page.waitForFunction(() => window.__virtual.calls === 2);
    expect(await page.getByRole("button", { name: "Retry" }).count()).toBe(0);
    await page.evaluate(() => window.__virtual.release());
    await page.waitForFunction(() => !document.querySelector(".k2-virtual-end"));
    await scroll(page, 100000);
    expect(await page.getByText("Entry 109", { exact: true }).count()).toBe(1);
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(2);
  });
});

test("a query-owned paging error shows retry and never retries automatically", async () => {
  await withPage({ mode: "list", initial: 50, total: 80, paging: true }, async (page) => {
    await page.evaluate(() => {
      window.__virtual.invalid = true;
    });
    await scroll(page, 1000);
    await page.getByRole("button", { name: "Retry" }).waitFor();
    await scroll(page, 1200);
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
    await page.getByRole("button", { name: "Retry" }).click();
    await page.waitForFunction(() => window.__virtual.calls === 2);
    await page.evaluate(() => window.__virtual.release());
    await page.waitForFunction(() => !document.querySelector(".k2-virtual-end"));
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(2);
  });
});

test("the focused row stays mounted; arrows and End reach recycled rows", async () => {
  await withPage({ mode: "list", initial: 50, total: 10000 }, async (page) => {
    await page.evaluate(() => window.__virtual.replace(10000));
    const first = page.getByRole("button", { name: "Entry 0", exact: true });
    await first.focus();
    await scroll(page, 200000);
    expect(await first.evaluate((element) => document.activeElement === element)).toBe(true);
    await page.keyboard.press("ArrowDown");
    expect(await page.getByRole("button", { name: "Entry 1", exact: true }).evaluate((element) => document.activeElement === element)).toBe(
      true,
    );
    await page.keyboard.press("End");
    expect(
      await page.getByRole("button", { name: "Entry 9999", exact: true }).evaluate((element) => document.activeElement === element),
    ).toBe(true);
    // all-forms: the virtualization budget includes every mounted row, including focus pins.
    expect(await page.locator(".k2-virtual-item").count()).toBeLessThanOrEqual(31);
  });
});

// Rows are mounted by their identity, not their place: rows that come before a row (a live list's new entries) move it
// down without making it anew, so its focus and its open menu stay.
// `row` makes a row once for its key, as Solid's `Index` does; `children` makes it from its object and its place.
test("a row made with `row` keeps its focus and its open menu while rows come before it", async () => {
  await withPage({ mode: "list", initial: 50, total: 50, menus: true, rows: true }, async (page) => {
    const row = page.getByRole("button", { name: "Entry 5", exact: true });
    await row.focus();
    await page.evaluate(() => Object.assign(window, { __focused: document.activeElement }));
    await page.evaluate(() => window.__virtual.prepend(3));
    await page.getByRole("button", { name: "New 0", exact: true }).waitFor();
    await settled(page);
    expect(await page.evaluate(() => document.activeElement === Reflect.get(window, "__focused"))).toBe(true);
    // the row's menu stays open, at the same row, while three more come before it
    await page.getByRole("button", { name: "Entry 6 actions", exact: true }).click();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await page.evaluate(() => Object.assign(window, { __trigger: document.querySelector('[aria-label="Entry 6 actions"]') }));
    await page.evaluate(() => window.__virtual.prepend(6));
    await page.getByRole("button", { name: "New 8", exact: true }).waitFor();
    await settled(page);
    await menu.waitFor({ state: "visible" });
    expect(await page.evaluate(() => Reflect.get(window, "__trigger").isConnected)).toBe(true);
    // where it stands now: three, then six rows came before it
    expect(await page.locator('[data-virtual-key="row-6"]').getAttribute("data-virtual-index")).toBe("15");
  });
});

test("a row made with `row` keeps its focus and its open menu when a fresh response brings new objects", async () => {
  await withPage({ mode: "list", initial: 50, total: 50, menus: true, rows: true }, async (page) => {
    await page.getByRole("button", { name: "Entry 5", exact: true }).focus();
    await page.evaluate(() => Object.assign(window, { __focused: document.activeElement }));
    // the same keys, each row a new object, as a live snapshot brings them
    await page.evaluate(() => window.__virtual.refresh());
    await settled(page);
    expect(await page.evaluate(() => document.activeElement === Reflect.get(window, "__focused"))).toBe(true);
    // a new object with new words shows them in the same row
    await page.evaluate(() => window.__virtual.update(5, "Entry 5 renamed"));
    await page.getByRole("button", { name: "Entry 5 renamed", exact: true }).waitFor();
    expect(await page.evaluate(() => document.activeElement === Reflect.get(window, "__focused"))).toBe(true);
    await page.getByRole("button", { name: "Entry 6 actions", exact: true }).click();
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await page.evaluate(() => Object.assign(window, { __trigger: document.querySelector('[aria-label="Entry 6 actions"]') }));
    await page.evaluate(() => window.__virtual.refresh());
    await settled(page);
    await menu.waitFor({ state: "visible" });
    expect(await page.evaluate(() => Reflect.get(window, "__trigger").isConnected)).toBe(true);
  });
});

// `children` keeps what it always did: a row is made again for a new object or another place, and `index` is its place.
test("a row made with `children` is made again for a new object or another place, and only then", async () => {
  await withPage({ mode: "list", initial: 50, total: 50, lines: 2, showIndex: true }, async (page) => {
    const mark = () =>
      page.evaluate(() =>
        Object.assign(window, {
          __made: [...document.querySelectorAll(".k2-row")].find((row) => row.textContent?.includes("Entry 5")),
        }),
      );
    const kept = () => page.evaluate(() => Reflect.get(window, "__made").isConnected);
    const entry5 = page.locator(".k2-row", { hasText: "Entry 5" });
    await entry5.getByText("Place 5", { exact: true }).waitFor();
    await mark();
    // another row's change leaves it as it is
    await page.evaluate(() => window.__virtual.update(9, "Entry 9 renamed"));
    await page.getByText("Entry 9 renamed", { exact: true }).waitFor();
    expect(await kept()).toBe(true);
    // a new object with the same key makes it again
    await page.evaluate(() => window.__virtual.refresh());
    await settled(page);
    expect(await kept()).toBe(false);
    await entry5.getByText("Place 5", { exact: true }).waitFor();
    await mark();
    // so does another place: two rows came before it
    await page.evaluate(() => window.__virtual.prepend(2));
    await entry5.getByText("Place 7", { exact: true }).waitFor();
    expect(await kept()).toBe(false);
  });
});

// A row's context menu stands at the page's end, outside the list: the row it belongs to stays while it holds the focus.
test("a row whose context menu holds the focus stays while the list scrolls it out of sight", async () => {
  await withPage({ mode: "list", initial: 200, total: 200, contextMenus: true }, async (page) => {
    await page.getByRole("button", { name: "Entry 3", exact: true }).click({ button: "right" });
    const menu = page.getByRole("menu");
    await menu.waitFor();
    await page.waitForFunction(() => document.activeElement?.closest("[role=menu]") !== null);
    await scroll(page, 4000);
    await settled(page);
    expect(await page.locator('[data-virtual-key="row-3"]').count()).toBe(1);
    await menu.waitFor({ state: "visible" });
    // with the menu closed, the row goes like any other out of sight
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    await scroll(page, 4400);
    await page.locator('[data-virtual-key="row-3"]').waitFor({ state: "detached" });
  });
});

/**
 * Where the row with `key` stands below the top of the list's view: once before `change` (a call of the fixture), then in
 * each of the next frames, both at its animation frame and after its resize observers ran and it was painted.
 */
type Change = { call: "prepend" | "moveToTop" | "prune"; arg: number } | { call: "drop"; arg: string[] };
const placesThrough = (page: Page, key: string, change: Change) =>
  page.evaluate(
    async ({ key, change }) => {
      const view = document.querySelector(".k2-pane > .k2-scroll")!;
      const top = () => {
        const row = document.querySelector(`[data-virtual-key="${key}"]`);
        return row ? row.getBoundingClientRect().top - view.getBoundingClientRect().top : null;
      };
      const tops = [top()];
      if (change.call === "drop") window.__virtual.drop(change.arg);
      else window.__virtual[change.call](change.arg);
      for (let frame = 0; frame < 6; frame++) {
        await new Promise((done) => requestAnimationFrame(done));
        tops.push(top());
        // and once the frame's resize observers have run and it is painted
        await new Promise((done) => setTimeout(done, 0));
        tops.push(top());
      }
      return tops;
    },
    { key, change },
  );
/** The key of the first row whose top is in the list's view. */
const firstInView = (page: Page) =>
  page.evaluate(() => {
    const view = document.querySelector(".k2-pane > .k2-scroll")!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>(".k2-virtual-item[data-virtual-key]")].find(
      (row) => row.getBoundingClientRect().top >= view.top,
    )!.dataset.virtualKey!;
  });

// As List does: rows that come, go or move above the place someone works on leave it where it was, in every frame; the
// list switches the browser's own scroll anchoring off (`overflow-anchor: none`), so it holds the place itself.
for (const mode of ["list", "group"] as const)
  test(`${mode}: rows that come, go or move above the view leave the first row in view where it was`, async () => {
    await withPage({ mode, initial: 200, total: 200 }, async (page) => {
      await scroll(page, 1500);
      // (a group's rows stand together, so in groups no row moves away from its own)
      const changes: Change[] = [
        { call: "prepend", arg: 3 },
        ...(mode === "list" ? [{ call: "moveToTop", arg: 150 } as const] : []),
        { call: "prune", arg: 10 },
      ];
      for (const change of changes) {
        const key = await firstInView(page);
        const tops = await placesThrough(page, key, change);
        expect({ change: change.call, tops }).toEqual({ change: change.call, tops: tops.map(() => tops[0]!) });
        await settled(page);
      }
    });
  });

// (made with `row`, so the focused row stays the same element while it moves)
test("rows that come above leave the focused row where it was; when it goes itself, the row after it takes its place", async () => {
  await withPage({ mode: "list", initial: 200, total: 200, rows: true }, async (page) => {
    await scroll(page, 1500);
    await page.getByRole("button", { name: "Entry 45", exact: true }).focus();
    await settled(page);
    const tops = await placesThrough(page, "row-45", { call: "prepend", arg: 2 });
    expect(tops).toEqual(tops.map(() => tops[0]!));
    await settled(page);
    // a row above goes, and the focused one itself: the row after it (40 px lower) takes its place, in every frame
    const next = await placesThrough(page, "row-46", { call: "drop", arg: ["row-44", "row-45"] });
    expect(next.slice(1)).toEqual(next.slice(1).map(() => next[0]! - 40));
  });
});

// A script that scrolls and adds rows above in one task: no scroll event has come yet, and the scroll still counts.
test("a scroll and rows above in the same task: the rows keep the scroll's place", async () => {
  await withPage({ mode: "list", initial: 200, total: 200 }, async (page) => {
    await scroll(page, 1500);
    const key = await firstInView(page);
    const top = () =>
      page.evaluate(
        (key) => Math.round(document.querySelector(`.k2-virtual-item[data-virtual-key="${key}"]`)!.getBoundingClientRect().top),
        key,
      );
    const before = await top();
    await page.evaluate(() => {
      document.querySelector(".k2-pane > .k2-scroll")!.scrollTop += 100;
      window.__virtual.prepend(3);
    });
    await settled(page);
    expect(await top()).toBe(before - 100);
  });
});

test("at the list's top nothing is held: a new row shows up first", async () => {
  await withPage({ mode: "list", initial: 200, total: 200 }, async (page) => {
    await page.evaluate(() => window.__virtual.prepend(1));
    await page.getByRole("button", { name: "New 0", exact: true }).waitFor();
    await settled(page);
    expect(await firstInView(page)).toBe("new-0");
    expect(await scroller(page).evaluate((element) => element.scrollTop)).toBe(0);
  });
});

test("a list keeps the same rows behind a detail when a header takes part of the viewport", async () => {
  await withPage({ mode: "list", initial: 200, total: 200, hideable: true }, async (page) => {
    await page.addStyleTag({ content: "#root .k2-virtual { margin-top: 96px }" });
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    await settled(page);
    const rows = () =>
      page.evaluate(() =>
        // all-forms: the window behind the detail must keep exactly the rows drawn while visible.
        [...document.querySelectorAll(".k2-virtual-item")].map((row) => row.getAttribute("data-virtual-index")),
      );
    const before = await rows();
    expect(before.length).toBeGreaterThan(0);
    await page.evaluate(() => window.__virtual.hide(true, 4000));
    await settled(page);
    expect(await rows()).toEqual(before);
    await page.evaluate(() => window.__virtual.hide(false));
    await settled(page);
    expect(await rows()).toEqual(before);
  });
});

test("a hidden pane does not redirect page scrolls to the virtual list", async () => {
  await withPage({ mode: "list", initial: 200, total: 200 }, async (page) => {
    await scroll(page, 1200);
    const pane = scroller(page);
    const rule = await page.addStyleTag({ content: "#root .k2-pane > .k2-scroll { display: none; overflow: visible }" });
    await settled(page);
    await pane.waitFor({ state: "hidden" });
    const forwarded = await page.evaluate(() => {
      let count = 0;
      const record = () => count++;
      document.documentElement.addEventListener("scroll", record);
      window.dispatchEvent(new Event("scroll"));
      document.documentElement.removeEventListener("scroll", record);
      return count;
    });
    expect(forwarded).toBe(0);
    await rule.evaluate((node) => {
      node.parentNode?.removeChild(node);
    });
    await settled(page);
    expect(await pane.evaluate((node) => node.scrollTop)).toBe(1200);
    await scroll(page, 0);
    await page.locator('[data-virtual-index="0"]').waitFor({ state: "visible" });
  });
});

// A list out of sight holds no place: its scroller shows other content now, such as a record's details beside its
// members, and a live change of the list must not move that content.
test("a list out of sight leaves its scroller alone when rows come above its old place", async () => {
  await withPage({ mode: "list", initial: 200, total: 200, hideable: true }, async (page) => {
    await scroll(page, 1500);
    await page.evaluate(() => window.__virtual.hide(true, 4000));
    await settled(page);
    await scroll(page, 1000);
    const offsets = await page.evaluate(async () => {
      const view = document.querySelector(".k2-pane > .k2-scroll")!;
      const seen = [view.scrollTop];
      window.__virtual.prepend(3);
      for (let frame = 0; frame < 6; frame++) {
        await new Promise((done) => requestAnimationFrame(done));
        seen.push(view.scrollTop);
        await new Promise((done) => setTimeout(done, 0));
        seen.push(view.scrollTop);
      }
      return seen;
    });
    expect(offsets).toEqual(offsets.map(() => 1000));
  });
});

test("a repeated key shows its first row only and warns while developing", async () => {
  await withPage({ mode: "list", initial: 50, total: 50 }, async (page) => {
    const warnings: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "warning" && message.text().startsWith("VirtualList:")) warnings.push(message.text());
    });
    await page.evaluate(() => window.__virtual.duplicate());
    await settled(page);
    await page.evaluate(() => window.__virtual.refresh());
    await settled(page);
    expect(await page.locator('[data-virtual-key="row-0"]').count()).toBe(1);
    expect(await page.getByRole("button", { name: "Entry 0", exact: true }).count()).toBe(1);
    expect(warnings).toEqual(
      (await page.evaluate(() => window.__virtualDev)) ? ['VirtualList: duplicate rowKey "row-0". Row keys must be unique.'] : [],
    );
  });
});

// The place is kept under `restoreKey`, the name of what the list shows: an address that changed in place does not move
// it, and a reload finds the list where the person left it.
test("a list keeps its place under its restoreKey, also after its address changed in place and a reload", async () => {
  await withPage({ mode: "list", initial: 100, total: 100 }, async (page) => {
    await scroll(page, 1500);
    await page.evaluate(() => history.pushState(null, "", "/list?chat=2"));
    await scroll(page, 2000);
    await page.reload();
    await page.waitForFunction(() => window.__virtualHydrated);
    await page.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll")!.scrollTop === 2000);
  });
});

// On a phone a row is seldom a whole number of pixels high, and the browser rounds the offset of a scroller. A list that
// comes back with fewer rows, after a search or a deletion, stands at its end and does not try again and again.
test("a place beyond the end of a list with fewer rows comes back to its end, also with rows of 40.37 px", async () => {
  await withPage(
    { mode: "list", initial: 40, total: 40 },
    async (page) => {
      await page.addInitScript(() =>
        document.addEventListener(
          "readystatechange",
          () => {
            const style = document.createElement("style");
            style.textContent = "[data-virtual-index] { box-sizing: content-box !important; padding-bottom: 0.37px !important; }";
            document.head.append(style);
          },
          { once: true },
        ),
      );
      await page.evaluate(() =>
        addEventListener("pagehide", () => sessionStorage.setItem("k2-virtual:entries", JSON.stringify({ offset: 50_000, count: 500 }))),
      );
      await page.reload();
      await page.waitForFunction(() => window.__virtualHydrated);
      await settled(page);
      const { top, end } = await scroller(page).evaluate((element) => ({
        top: element.scrollTop,
        end: element.scrollHeight - element.clientHeight,
      }));
      expect(top).toBeGreaterThan(0);
      expect(Math.abs(end - top)).toBeLessThanOrEqual(1);
      expect(await page.getByRole("button", { name: "Entry 39", exact: true }).count()).toBe(1);
    },
    390,
  );
});

// Rows that exist only in the browser (a visitor's uploads) start anew on a reload: a list without `restoreKey` neither
// stores its place nor takes one that session storage holds, also under the names a keyed list would use.
for (const [mode, width] of [
  ["list", 1440],
  ["table", 1440],
  ["table", 390],
] as const)
  test(`${mode} at ${width} without a restoreKey: no place is stored, and a reload over stored places stays at the start`, async () => {
    await withPage(
      { mode, initial: 100, total: 100, noKey: true },
      async (page) => {
        const table = mode === "table" && width > 390;
        await page.evaluate(() => {
          const place = JSON.stringify({ offset: 2000, count: 100 });
          for (const key of ["entries", "entries:phone", "undefined", "undefined:phone", "", ":phone"])
            sessionStorage.setItem(`k2-virtual:${key}`, place);
        });
        const seeded = await places(page);
        await scroll(page, 1500, table);
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
        expect(await places(page)).toEqual(seeded);
        await page.reload();
        await page.waitForFunction(() => window.__virtualHydrated);
        await settled(page);
        await settled(page);
        expect(await scroller(page, table).evaluate((element) => element.scrollTop)).toBe(0);
        expect(await places(page)).toEqual(seeded);
      },
      width,
    );
  });

/** What session storage holds of the places: each `restoreKey` with its offset. */
const places = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      Object.keys(sessionStorage)
        .filter((key) => key.startsWith("k2-virtual:"))
        .map((key) => [key.slice("k2-virtual:".length), JSON.parse(sessionStorage.getItem(key) ?? "null")?.offset]),
    ),
  );

for (const mode of ["list", "table"] as const)
  test(`${mode}: when its restoreKey changes, it keeps its last look under the old one and comes back under the new one`, async () => {
    await withPage({ mode, initial: 100, total: 100 }, async (page) => {
      const table = mode === "table";
      const top = () => scroller(page, table).evaluate((element) => element.scrollTop);
      await scroll(page, 1500, table);
      // the app shows another folder in the same list, and names it
      await page.evaluate(() => {
        window.__virtual.name("folder-2");
        window.__virtual.show(1000, 100);
      });
      await settled(page);
      await scroll(page, 900, table);
      await page.locator("body").click({ position: { x: 1, y: 1 } });
      expect(await places(page)).toEqual({ entries: 1500, "folder-2": 900 });
      // back to the first folder: the list comes back to its place
      await page.evaluate(() => {
        window.__virtual.name("entries");
        window.__virtual.show(0, 100);
      });
      await page.waitForFunction(
        (selector) => document.querySelector(selector)?.scrollTop === 1500,
        table ? ".k2-table-scroll" : ".k2-pane > .k2-scroll",
      );
      expect(await top()).toBe(1500);
      expect((await places(page))["folder-2"]).toBe(900);
    });
  });

// Both places lie within the loaded rows, so each restore only waits one frame to finish. A second new name before that
// frame must still finish its own restore, and the list keeps its places again afterwards.
for (const mode of ["list", "table"] as const)
  test(`${mode}: a restoreKey that changes twice before a restore finishes comes back under the last one, and keeps places again`, async () => {
    await withPage({ mode, initial: 100, total: 100 }, async (page) => {
      const table = mode === "table";
      const selector = table ? ".k2-table-scroll" : ".k2-pane > .k2-scroll";
      await page.evaluate(() => {
        sessionStorage.setItem("k2-virtual:folder-a", JSON.stringify({ offset: 600, count: 100 }));
        sessionStorage.setItem("k2-virtual:folder-b", JSON.stringify({ offset: 900, count: 100 }));
      });
      await scroll(page, 1500, table);
      // two names in one task: the first restore's finishing frame is still pending when the second name comes
      await page.evaluate(() => {
        window.__virtual.name("folder-a");
        window.__virtual.name("folder-b");
      });
      await page.waitForFunction((selector) => document.querySelector(selector)?.scrollTop === 900, selector);
      // The restore confirms its end over a few frames, and a script's scroll before that is no person's: the restore
      // writes its place again. Once it is over, a scroll is kept under the new name (bounded by the test's deadline;
      // a restore that never ends never keeps one).
      while ((await places(page))["folder-b"] !== 1200) {
        await scroll(page, 1200, table);
        await page.locator("body").click({ position: { x: 1, y: 1 } });
      }
    });
  });

// After Back the address names the next page while the list shown is still the old one; it may still be clicked, and
// live rows may still come. Its place stays under its own name, for a list, a grouped list and a table alike.
for (const mode of ["list", "group", "table"] as const)
  test(`${mode}: a list left by Back keeps its place under its own restoreKey, also with live rows meanwhile`, async () => {
    await withPage({ mode, initial: 100, total: 100 }, async (page) => {
      const table = mode === "table";
      await page.evaluate(() => {
        sessionStorage.setItem("k2-virtual:folder-b", JSON.stringify({ offset: 600, count: 100 }));
        history.pushState(null, "", "/list?folder=a");
      });
      await scroll(page, 1500, table);
      await page.evaluate(async () => {
        const back = new Promise((done) => addEventListener("popstate", done, { once: true }));
        history.back();
        await back;
      });
      // a live entry comes while the next page loads, and the person clicks the list still shown
      await page.evaluate(() => window.__virtual.prepend(1));
      await settled(page);
      await page.locator("body").click({ position: { x: 1, y: 1 } });
      await page.evaluate(() => window.__virtual.remove());
      const stored = await places(page);
      expect(Object.keys(stored).sort()).toEqual(["entries", "folder-b"]);
      expect(stored["folder-b"]).toBe(600);
      expect(stored.entries).toBeGreaterThan(1000);
    });
  });

// The page swap of @k2b/ssr/nav takes Back for itself (it stops the popstate) and passes it on as `ssr:nav-popstate`;
// here it has no shell to swap, so it loads the page anew, and the list goes as the page goes.
test("a list left by a Back that the page swap takes keeps its place under its own restoreKey", async () => {
  await withPage({ mode: "list", initial: 100, total: 100, pageSwap: true }, async (page) => {
    // Once, before the page's scripts: an entry of another page (not one the swap made, so the swap takes Back to it).
    await page.addInitScript(() => {
      if (sessionStorage.getItem("probe:seeded")) return;
      sessionStorage.setItem("probe:seeded", "1");
      // The first load of the list kept its place, at the start, as the reload below left it. The list would restore that
      // place over a few frames and write it over a scroll of this test that comes before the restore is over.
      sessionStorage.removeItem("k2-virtual:entries");
      sessionStorage.setItem("k2-virtual:folder-b", JSON.stringify({ offset: 600, count: 100 }));
      history.replaceState(null, "", "/list?folder=b");
      history.pushState(null, "", "/list?folder=a");
    });
    await page.reload();
    await page.waitForFunction(() => window.__virtualHydrated);
    await scroll(page, 1500);
    const reloaded = page.waitForEvent("load");
    await page.evaluate(() => {
      addEventListener("popstate", () => sessionStorage.setItem("probe:raw", "1"), { once: true });
      addEventListener(
        "ssr:nav-popstate",
        () => {
          sessionStorage.setItem("probe:taken", "1");
          // while the next page loads, the person clicks the list still shown
          document.body.click();
        },
        { once: true },
      );
      history.back();
    });
    await reloaded;
    await page.waitForFunction(() => window.__virtualHydrated);
    const stored = (key: string) => page.evaluate((name) => sessionStorage.getItem(name), key);
    // the page swap took Back: no ordinary popstate listener heard it
    expect(await stored("probe:taken")).toBe("1");
    expect(await stored("probe:raw")).toBeNull();
    const kept = await places(page);
    expect(kept.entries).toBe(1500);
    expect(kept["folder-b"]).toBe(600);
  });
});

test("a table that leaves in the same frame as a scroll remembers the last position", async () => {
  await withPage({ mode: "table", initial: 100, total: 100 }, async (page) => {
    await scroller(page, true).evaluate((element) => {
      element.scrollTop = 740;
      window.__virtual.renameAndRemove("other");
    });
    expect(await places(page)).toEqual({ entries: 740 });
  });
});

// A search can end the list (a parent's `Show`) in the same batch that gives it a new key; its cleanup then already reads
// the new key, while its last look belongs to the old one.
test("a new restoreKey and the list's end in one batch keep each place under its own key", async () => {
  await withPage({ mode: "list", initial: 100, total: 100 }, async (page) => {
    await page.evaluate(() => sessionStorage.setItem("k2-virtual:search-2", JSON.stringify({ offset: 600, count: 100 })));
    await scroll(page, 1500);
    await page.evaluate(() => window.__virtual.renameAndRemove("search-2"));
    expect(await places(page)).toEqual({ entries: 1500, "search-2": 600 });
  });
});

// The app names the list by the source of the pages it shows, not the one it asked for: while the next source's first
// page is late, the list still shows the old rows under the old name, and the place of the old source, with more pages
// than the first, comes back only when its rows do.
test("a restoreKey from the source of the pages shown keeps each source's place, also while a first page is late", async () => {
  await withPage({ mode: "list", initial: 50, total: 1000, paging: true, sources: true }, async (page) => {
    await scroll(page, 1600);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => window.__virtual.release());
    await settled(page);
    await scroll(page, 2400);
    await page.getByRole("button", { name: "Entry 79", exact: true }).waitFor();
    // another source, its first page late: the rows and the name stay the first source's
    await page.evaluate(() => {
      window.__virtual.holdFirst = true;
      window.__virtual.setSource(200);
    });
    await settled(page);
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    expect(await places(page)).toEqual({ "entries:0": 2400 });
    // its first page comes: the list stands on its name
    await page.evaluate(() => window.__virtual.release());
    await settled(page);
    await scroll(page, 400);
    await page.getByRole("button", { name: "Entry 210", exact: true }).waitFor();
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    expect(await places(page)).toEqual({ "entries:0": 2400, "entries:200": 400 });
    // back to the first source, late again: nothing moves until its rows come, then the list replays its pages
    await page.evaluate(() => {
      window.__virtual.holdFirst = true;
      window.__virtual.setSource(0);
    });
    await settled(page);
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    expect(await places(page)).toEqual({ "entries:0": 2400, "entries:200": 400 });
    const calls = await page.evaluate(() => window.__virtual.calls);
    await page.evaluate(() => window.__virtual.release());
    await page.waitForFunction((before) => window.__virtual.calls === before + 1, calls);
    await page.evaluate(() => window.__virtual.release());
    await page.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll")?.scrollTop === 2400);
  });
});

// A reload left the list past its first page: the list replays its pages and waits for their rows with its place.
// Typing in a field of a row and Space on a row's button leave the place; an arrow on a row gives it up and moves to
// the next row, and the view stays where that took it.
test("a place waiting for its rows stays while someone types in a row, and gives way to an arrow on a row", async () => {
  await withPage({ mode: "list", initial: 50, total: 1000, paging: true }, async (page) => {
    await page.addInitScript(() => {
      const place = sessionStorage.getItem("test-place");
      if (place) sessionStorage.setItem("k2-virtual:entries", place);
      sessionStorage.removeItem("test-place");
    });
    /** Reloads with the place 1,600 px down after 80 rows; the page after the first one waits for `release`. */
    const reloadWaiting = async () => {
      await page.evaluate(() => sessionStorage.setItem("test-place", JSON.stringify({ offset: 1600, count: 80 })));
      await page.reload();
      await page.waitForFunction(() => window.__virtualHydrated && window.__virtual.calls === 1);
      await settled(page);
    };
    const top = () => scroller(page).evaluate((element) => element.scrollTop);
    /** The first row in the page now, by its place. */
    const firstRow = () =>
      page.evaluate(() => Number(document.querySelector<HTMLElement>(".k2-virtual-item[data-virtual-index]")!.dataset.virtualIndex));

    await reloadWaiting();
    const row = await firstRow();
    await page.evaluate((index) => {
      const field = document.createElement("input");
      field.setAttribute("aria-label", "Note");
      field.style.cssText = "position:absolute;left:0;top:0;width:80px";
      document.querySelector(`[data-virtual-index="${index}"]`)!.append(field);
      field.focus({ preventScroll: true });
    }, row);
    await page.keyboard.type("a b");
    for (const key of ["Home", "End", "ArrowDown", "PageDown", "Space"]) await page.keyboard.press(key);
    expect(await page.getByRole("textbox", { name: "Note" }).inputValue()).toBe("a b ");
    await page
      .locator(`[data-virtual-index="${row + 1}"] button`)
      .first()
      .evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
    await page.keyboard.press("Space");
    await page.evaluate(() => window.__virtual.release());
    await page.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll")?.scrollTop === 1600);

    await reloadWaiting();
    const from = await firstRow();
    await page
      .locator(`[data-virtual-index="${from}"] button`)
      .first()
      .evaluate((button: HTMLElement) => button.focus({ preventScroll: true }));
    await page.keyboard.press("ArrowDown");
    await settled(page);
    expect(await page.evaluate(() => document.activeElement?.closest<HTMLElement>("[data-virtual-index]")?.dataset.virtualIndex)).toBe(
      String(from + 1),
    );
    await page.evaluate(() => window.__virtual.release());
    await settled(page);
    expect(Math.abs((await top()) - 1600)).toBeGreaterThan(100);
  });
});

// A key read from the rows is read again on each change of them, with the same value: that is no new name, so the list
// does not replay a place, also when the change comes in the frame of a scroll, before the list has read it.
test("a restoreKey read again with the same value replays nothing", async () => {
  await withPage({ mode: "list", initial: 200, total: 200, keyFromRows: true }, async (page) => {
    await scroll(page, 1500);
    // a scroll and a live update of the rows in one frame; the key is read again: "entries" as before
    await scroller(page).evaluate((element) => {
      element.scrollTop = 3000;
      window.__virtual.update(5, "Entry 5 renamed");
    });
    await settled(page);
    expect(await scroller(page).evaluate((element) => element.scrollTop)).toBe(3000);
  });
});

test("session storage keeps the latest 50 places", async () => {
  await withPage({ mode: "list", initial: 100, total: 100 }, async (page) => {
    await page.evaluate(() => {
      const keys = Array.from({ length: 50 }, (_, index) => `old-${index}`);
      for (const key of keys) sessionStorage.setItem(`k2-virtual:${key}`, JSON.stringify({ offset: 40, count: 50 }));
      sessionStorage.setItem("k2-virtual", JSON.stringify(keys));
    });
    await scroll(page, 800);
    // a click saves the place, as before a link leaves the page
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    const stored = await page.evaluate(() => ({
      order: JSON.parse(sessionStorage.getItem("k2-virtual") ?? "[]"),
      oldest: sessionStorage.getItem("k2-virtual:old-0"),
      next: sessionStorage.getItem("k2-virtual:old-1"),
    }));
    expect(stored.order).toHaveLength(50);
    expect(stored.order.at(-1)).toBe("entries");
    expect(stored.oldest).toBeNull();
    expect(stored.next).not.toBeNull();
    expect((await places(page)).entries).toBe(800);
  });
});

test("group heads stay at the top while their rows recycle", async () => {
  await withPage({ mode: "group", initial: 200, total: 200 }, async (page) => {
    await scroll(page, 1200);
    const before = await scroller(page).boundingBox();
    const top = await page
      .locator(".k2-virtual-item[data-group]")
      .evaluateAll((heads) => Math.min(...heads.map((head) => head.getBoundingClientRect().top)));
    expect(top).toBe(before!.y);
    // a focusable head keeps no presentation role, and the list would own it beside its items
    expect(
      await page
        .locator(".k2-virtual-item[data-group]")
        .evaluateAll((heads) => heads.filter((head) => head.hasAttribute("tabindex")).length),
    ).toBe(0);
    // all-forms: the virtualization budget includes every mounted row, including focus pins.
    expect(await page.locator(".k2-virtual-item").count()).toBeLessThanOrEqual(31);
  });
});

// The list counts with the heads' height and the styles draw it. Where the two differ, every row below a head stands
// elsewhere than it was counted, and rows jump while they come into the window.
for (const width of [1440, 390])
  test(`${width} px: 3000 rows in groups stand where the list counted them, from the first picture on, scrolled and after a reload`, async () => {
    const height = 3000 * heights.row + 300 * heights.columns;
    await withPage(
      { mode: "group", initial: 3000, total: 3000 },
      async (page) => {
        const list = page.getByRole("list", { name: "Entries" });
        const size = () => list.evaluate((element) => element.getBoundingClientRect().height);
        expect(await size()).toBe(height);
        // the server's page, before it came alive, was as high
        expect(await page.evaluate(() => window.__virtualSSRScroll)).toBe(await scroller(page).evaluate((element) => element.scrollHeight));
        /** Scrolls in steps, two frames each, and says every row that does not stand at its counted place, and every wrong head. */
        const walk = (from: number, step: number) =>
          page.evaluate(
            async ({ from, step, row, head }) => {
              const view = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
              const list = document.querySelector<HTMLElement>(".k2-virtual")!;
              const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
              const wrong: string[] = [];
              view.scrollTop = from;
              await frames();
              for (let turn = 0; turn < 40; turn++) {
                const start = list.getBoundingClientRect().top;
                const top = view.getBoundingClientRect().top;
                let drawn = 0;
                for (const item of list.querySelectorAll<HTMLElement>(":scope > .k2-virtual-item[data-virtual-key]")) {
                  const index = Number(item.dataset.virtualKey!.slice("row-".length));
                  const counted = index * row + (Math.floor(index / 10) + 1) * head;
                  const box = item.getBoundingClientRect();
                  if (Math.abs(box.top - start - counted) > 0.5) wrong.push(`row ${index}: ${box.top - start} instead of ${counted}`);
                  drawn++;
                }
                if (drawn * row < view.clientHeight) wrong.push(`only ${drawn} rows at ${view.scrollTop}`);
                // the group that holds the row under the view's upper edge keeps its head there, unless the next one pushes in
                const at = Math.floor(Math.max(0, view.scrollTop) / (10 * row + head));
                const held = [...list.querySelectorAll<HTMLElement>(":scope > .k2-virtual-item[data-group]")].find(
                  (item) => item.textContent === `Group ${at}`,
                );
                const box = held?.getBoundingClientRect();
                if (box?.top !== top || box.height !== head) wrong.push(`head ${at} at ${box?.top}, ${box?.height} px high`);
                view.scrollTop += step;
                await frames();
              }
              return wrong;
            },
            { from, step, row: heights.row, head: heights.columns },
          );
        expect(await walk(0, 130)).toEqual([]);
        expect(await walk(70_000, -130)).toEqual([]);
        await scroll(page, 50_123);
        const first = () =>
          page.evaluate(() => {
            const row = [...document.querySelectorAll<HTMLElement>(".k2-virtual-item[data-virtual-key]")].find(
              (item) => item.getBoundingClientRect().top > 100,
            )!;
            return [row.dataset.virtualKey, row.getBoundingClientRect().top];
          });
        const before = await first();
        await page.reload();
        await page.waitForFunction(() => window.__virtualHydrated);
        await page.waitForFunction(() => document.querySelector(".k2-pane > .k2-scroll")!.scrollTop === 50_123);
        await settled(page);
        expect(await first()).toEqual(before);
        expect(await size()).toBe(height);
      },
      width,
      true,
    );
  }, 30_000);

test("a group's head carries its one action", async () => {
  await withPage({ mode: "group", groupAction: true, initial: 200, total: 200 }, async (page) => {
    const action = page.getByRole("link", { name: "Show group 0" });
    expect(await action.getAttribute("href")).toBe("#show-group-0");
    // at the end of the head's line
    const gap = await action.evaluate((link) => {
      const head = link.closest(".k2-list-group")!;
      return (
        head.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(head).paddingRight) - link.getBoundingClientRect().right
      );
    });
    expect(Math.abs(gap)).toBeLessThanOrEqual(1);
  });
});

test("a group's action follows what the app says, and every entry counts in one sequence", async () => {
  await withPage({ mode: "group", groupAction: true, initial: 20, total: 20 }, async (page) => {
    await page.evaluate(() => (Reflect.get(window, "__virtualActionWord") as (word: string) => void)("Open group"));
    const action = page.getByRole("link", { name: "Open group 0" });
    await action.waitFor();
    expect(await action.getAttribute("href")).toBe("#open-group-0");
    // two heads and twenty rows: 22 entries, each saying where it stands among them
    const items = await page
      .getByRole("list", { name: "Entries" })
      .getByRole("listitem")
      .evaluateAll((entries) => entries.map((entry) => [entry.getAttribute("aria-posinset"), entry.getAttribute("aria-setsize")]));
    expect(items.length).toBeGreaterThan(2);
    expect(items.every(([, size]) => size === "22")).toBe(true);
    expect(items.map(([position]) => Number(position))).toEqual(items.map((_, index) => index + 1));
  });
});

test("a group's action follows a changed menu, also when only its entries change", async () => {
  await withPage({ mode: "group", groupMenu: true, initial: 20, total: 20 }, async (page) => {
    const open = async () => {
      await page.getByRole("button", { name: "Group 0 actions" }).click();
      const menu = page.getByRole("menu");
      await menu.waitFor();
      const entries = await menu.getByRole("menuitem").allInnerTexts();
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      return entries;
    };
    expect(await open()).toEqual(["Show group 0"]);
    // the action keeps its words; only its menu's entries change
    await page.evaluate(() => (Reflect.get(window, "__virtualActionWord") as (word: string) => void)("Open group"));
    expect(await open()).toEqual(["Open group 0"]);
  });
});

for (const [label, options] of [
  ["plain", {}],
  ["marked rows with menus", { marks: true, menus: true }],
  ["paged selection with marks and menus", { paging: true, nonVirtual: true, selectable: true, marks: true, menus: true }],
  ["two-line selection with menus", { lines: 2, selectable: true, menus: true }],
] as const)
  test(`table group heads stick below the column heads: ${label}`, async () => {
    await withPage({ mode: "table", grouped: true, initial: 200, total: 200, ...options }, async (page) => {
      const table = scroller(page, true);
      let previous = 0;
      for (const offset of [1200, await table.evaluate((element) => element.scrollHeight)]) {
        await scroll(page, offset, true);
        const { scrolled, ...heads } = await table.evaluate((element) => {
          const column = element.querySelector("thead th")!.getBoundingClientRect();
          const group = element.querySelector("tbody tr[data-group] > td")!.getBoundingClientRect();
          return {
            scrolled: element.scrollTop,
            top: column.top - element.getBoundingClientRect().top,
            columns: column.height,
            gap: group.top - column.bottom,
            group: group.height,
          };
        });
        expect(scrolled).toBeGreaterThan(previous);
        previous = scrolled;
        expect(heads).toEqual({ top: 0, columns: heights.columns, gap: 0, group: heights.columns });
      }
    });
  });

test("phone table group actions and selectable rows belong to one accessible list", async () => {
  await withPage(
    { mode: "table", grouped: true, groupAction: true, selectable: true, initial: 40, total: 40 },
    async (page) => {
      const list = page.getByRole("list", { name: "Entries" });
      const action = list.getByRole("link", { name: "Show group 0" });
      const toggle = list.getByRole("button", { name: "Group 0", exact: true });
      const pick = list.getByRole("checkbox", { name: "Entry 0", exact: true });
      await action.waitFor();
      await page.addScriptTag({ path: Bun.resolveSync("axe-core/axe.min.js", import.meta.dir) });
      const violations = await list.evaluate(async (root) => {
        const result = await window.axe!.run(root, {
          runOnly: ["aria-required-children", "aria-required-parent", "aria-valid-attr-value"],
        });
        return result.violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]);
      });
      expect(violations).toEqual([]);
      const entries = list.getByRole("listitem");
      const positions = () =>
        entries.evaluateAll((items) =>
          items.map((item) => [Number(item.getAttribute("aria-posinset")), Number(item.getAttribute("aria-setsize"))]),
        );
      expect(await entries.first().getByRole("link").getAttribute("href")).toBe("#group-0");
      const open = await positions();
      expect(open.length).toBeGreaterThan(2);
      expect(open.length).toBeLessThan(44);
      expect(open).toEqual(open.map((_, index) => [index + 1, 44]));
      await pick.press("Space");
      await toggle.press("Enter");
      await pick.waitFor({ state: "hidden" });
      const folded = await positions();
      expect(folded.slice(0, 3)).toEqual([
        [1, 34],
        [2, 34],
        [3, 34],
      ]);
      await toggle.press("Enter");
      await pick.waitFor();
      expect(await pick.isChecked()).toBe(true);
      expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    },
    390,
  );
});

for (const width of [1440, 390])
  for (const grid of [false, true])
    test(`virtual group action at ${width}, grid=${grid}: sticky heads retain their action, keyboard path and height`, async () => {
      await withPage(
        { mode: "table", grouped: true, groupAction: true, grid, initial: 200, total: 200 },
        async (page) => {
          await page.route("https://virtual.test/assets/**", (route) => {
            const asset = new URL(route.request().url()).pathname.slice("/assets/".length);
            return route.fulfill({ path: resolve(import.meta.dir, "../../dist", asset) });
          });
          await page.addStyleTag({ url: "https://virtual.test/assets/onest.css" });
          await page.addStyleTag({ url: "https://virtual.test/assets/tabler.css" });
          await page.evaluate(() => document.fonts.ready);
          const desktop = width === 1440;
          const heads = page.locator(desktop ? ".k2-table-scroll tr[data-group] > td" : ".k2-table-phone [data-group]");
          const before = await heads.first().evaluate((head) => head.getBoundingClientRect().height);
          expect(before).toBe(heights.columns);
          await scroll(page, 1230, desktop);
          const first = await heads.evaluateAll((heads) => {
            const top = Math.min(...heads.map((head) => head.getBoundingClientRect().top));
            return heads.findIndex((head) => head.getBoundingClientRect().top === top);
          });
          const index = await heads.nth(first).evaluate((head) => head.closest("[data-virtual-index]")!.getAttribute("data-virtual-index"));
          const head = page.locator(
            desktop ? `.k2-table-scroll tr[data-virtual-index="${index}"] > td` : `.k2-table-phone [data-virtual-index="${index}"]`,
          );
          const view = await scroller(page, desktop).boundingBox();
          const box = await head.boundingBox();
          expect(box!.y).toBe(view!.y + (desktop ? heights.columns : 0));
          expect(box!.height).toBe(before);
          const action = head.getByRole("link", { name: /^Show group / });
          expect(await action.count()).toBe(1);
          await action.waitFor({ state: "visible" });
          const button = await action.boundingBox();
          expect(button!.y).toBeGreaterThanOrEqual(box!.y);
          expect(button!.y + button!.height).toBeLessThanOrEqual(box!.y + box!.height);
          const without = await action.evaluate((action) => {
            const head = action.closest("td, .k2-bar")!;
            const display = action.style.display;
            action.style.display = "none";
            const height = head.getBoundingClientRect().height;
            action.style.display = display;
            return height;
          });
          expect(without).toBe(before);
          await action.focus();
          await page.keyboard.press("Tab");
          await settled(page);
          // Focusing the next row may mount earlier rows before it; traverse that bounded range back to this head.
          for (let step = 0; step < 31; step++) {
            await page.keyboard.press("Shift+Tab");
            await settled(page);
            if (await action.evaluate((element) => element === document.activeElement)) break;
          }
          expect(await action.evaluate((element) => element === document.activeElement)).toBe(true);
          const href = (await action.getAttribute("href")) ?? "";
          await page.keyboard.press("Enter");
          // following the link lands after the key press returns: wait for the address, then it is the head's
          await page.waitForURL((url) => url.hash === href);
          expect(new URL(page.url()).hash).toBe(href);
        },
        width,
      );
    });

for (const layout of ["section", "dialog", "document"] as const)
  test(`review: Table in ${layout} uses its vertical viewport`, async () => {
    await withPage({ mode: "table", initial: 50, total: 110, paging: true, layout }, async (page) => {
      expect(await page.locator("tbody tr[data-virtual-index]").count()).toBeLessThanOrEqual(31);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(0);
      await page.evaluate((layout) => {
        const element =
          layout === "document"
            ? document.documentElement
            : document.querySelector<HTMLElement>(layout === "dialog" ? ".k2-dialog-body" : ".k2-pane > .k2-scroll")!;
        element.scrollTop = element.scrollHeight;
      }, layout);
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.evaluate(() => window.__virtual.release());
      await settled(page);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
      expect(await page.locator("tbody tr[data-virtual-index]").count()).toBeLessThanOrEqual(31);
      await page.getByText("Entry 49", { exact: true }).waitFor({ state: "visible" });
    });
  });

for (const width of [1440, 390])
  test(`${width}: the panel of a popover has every row of a list that fits, and of a longer one those in view`, async () => {
    for (const foot of [false, true])
      for (const count of [5, 6, 8, 12, 60])
        await withPage(
          { mode: "list", initial: count, total: count, layout: "popover", foot, noKey: true },
          async (page) => {
            await page.getByRole("button", { name: "Open" }).click();
            const rows = page.locator(".k2-pop .k2-virtual-item");
            await rows.first().waitFor();
            await settled(page);
            const drawn = await rows.count();
            if (count <= 12) expect([foot, count, drawn]).toEqual([foot, count, count]);
            else expect([foot, count, drawn < count]).toEqual([foot, count, true]);
            // the last one can be reached
            await page.locator(foot ? ".k2-pop-body" : ".k2-pop").evaluate((box) => {
              box.scrollTop = box.scrollHeight;
            });
            await page.getByText(`Entry ${count - 1}`, { exact: true }).waitFor({ state: "visible" });
          },
          width,
          false,
          width === 390,
        );
  }, 60_000);

test("review: a query source replaces old pages and resets the row window", async () => {
  await withPage({ mode: "table", initial: 50, total: 1000, paging: true }, async (page) => {
    await scroll(page, 1600, true);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => window.__virtual.release());
    await page.evaluate(() => window.__virtual.resetQuery());
    await scroll(page, 1600, true);
    await page.waitForFunction(() => window.__virtual.calls >= 2);
    expect(await page.evaluate(() => window.__virtual.cursors.at(-1))).toBe("550");
    expect(await page.getByRole("table").getAttribute("aria-rowcount")).toBe("-1");
    await page.evaluate(() => window.__virtual.release());
    await settled(page);
    expect(
      await page
        .locator("tbody [data-virtual-index]")
        .evaluateAll((rows) => rows.every((row) => Number(row.getAttribute("aria-rowindex")) <= 81)),
    ).toBe(true);
    expect(await page.getByText("Entry 50", { exact: true }).count()).toBe(0);
    expect(await page.getByText("Entry 550", { exact: true }).count()).toBe(1);
  });
});

test("app-owned rows on page five update without resetting the loaded range", async () => {
  await withPage({ mode: "table", initial: 50, total: 170, paging: true }, async (page) => {
    for (let call = 1; call <= 4; call++) {
      await scroll(page, 100000, true);
      await page.waitForFunction((expected) => window.__virtual.calls === expected, call);
      await page.evaluate(() => window.__virtual.release());
      await settled(page);
    }
    await scroll(page, 140 * 40, true);
    await page.evaluate(() => window.__virtual.update(145, "Edited on page five"));
    await page.getByText("Edited on page five", { exact: true }).waitFor();
    expect(await page.getByRole("table").getAttribute("aria-rowcount")).toBe("171");
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(4);
  });
});

for (const mode of ["list", "table", "tree"] as const)
  test(`review: ${mode} restore failure leaves retry in the viewport`, async () => {
    await withPage({ mode, initial: 50, total: 110, paging: true }, async (page) => {
      await page.addInitScript(() => sessionStorage.setItem("k2-virtual:entries", JSON.stringify({ offset: 3000, count: 110 })));
      await page.reload();
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.evaluate(() => window.__virtual.release());
      await page.waitForFunction(() => window.__virtual.calls === 2);
      await page.evaluate(() => {
        window.__virtual.fail = true;
        window.__virtual.release();
      });
      const retry = page.getByRole("button", { name: "Retry" });
      await retry.waitFor();
      await settled(page);
      const box = await retry.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(800);
      expect(await (mode === "list" ? scroller(page) : scroller(page, true)).evaluate((element) => element.scrollHeight)).toBeLessThan(
        3500,
      );
    });
  });

test("review: an empty Table first page continues its cursor", async () => {
  await withPage({ mode: "table", initial: 0, total: 30, paging: true }, async (page) => {
    await page.waitForFunction(() => window.__virtual.calls === 1);
    expect(await page.getByText("No entries", { exact: true }).count()).toBe(0);
    await page.evaluate(() => window.__virtual.release());
    await page.getByText("Entry 0", { exact: true }).waitFor();
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
  });
});

test("review: a tree never pages a more row above the viewport", async () => {
  await withPage({ mode: "tree", initial: 50, total: 10000, paging: true, pastTree: true }, async (page) => {
    await scroll(page, 5200, true);
    const row = page.getByText("Entry 6030", { exact: true });
    const before = await row.boundingBox();
    expect(before).not.toBeNull();
    expect(before!.y).toBeGreaterThanOrEqual(0);
    expect(before!.y + before!.height).toBeLessThanOrEqual(800);
    expect(await page.evaluate(() => window.__virtual.calls)).toBe(0);
    await settled(page);
    expect(await row.boundingBox()).toEqual(before);
  });
});

test("review: tree paging without virtual preserves its two-line rows", async () => {
  await withPage({ mode: "tree", initial: 50, total: 80, paging: true, nonVirtual: true, lines: 2 }, async (page) => {
    expect(await page.locator(".k2-table-scroll").getAttribute("data-virtual")).toBeNull();
    expect(await page.getByRole("treegrid").getAttribute("data-lines")).toBe("2");
    expect(await page.locator("tr[data-tree-row]:not([data-more])").count()).toBe(50);
    await scroll(page, 2500);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => window.__virtual.release());
    await page.locator("tbody").getByText("Entry 79", { exact: true }).waitFor();
  });
});

test("review: select all is mixed while another page exists", async () => {
  await withPage({ mode: "table", initial: 50, total: 80, paging: true, selectable: true }, async (page) => {
    const all = page.getByRole("checkbox", { name: "All entries", exact: true });
    await all.click();
    expect(await all.getAttribute("aria-checked")).toBeNull();
    expect(await all.evaluate((input) => (input as HTMLInputElement).indeterminate)).toBe(true);
    await all.click();
    expect(
      await all.evaluate((input) => ({ checked: (input as HTMLInputElement).checked, mixed: (input as HTMLInputElement).indeterminate })),
    ).toEqual({ checked: false, mixed: false });
    expect(await page.evaluate(() => window.__virtual.selected().length)).toBe(0);
    await scroll(page, 1600, true);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => window.__virtual.release());
    await settled(page);
    await all.click();
    expect(
      await all.evaluate((input) => ({ checked: (input as HTMLInputElement).checked, mixed: (input as HTMLInputElement).indeterminate })),
    ).toEqual({ checked: true, mixed: false });
    expect(await page.evaluate(() => window.__virtual.selected().length)).toBe(80);
  });
});

test("review 3: changing paging identity resets the empty-page cap", async () => {
  await withPage({ mode: "list", initial: 0, total: 10000, paging: true, cachedEmpty: true }, async (page) => {
    await page.waitForFunction(() => window.__virtual.calls === 10);
    await page.evaluate(() => window.__virtual.swapPaging());
    await page.waitForFunction(() => window.__virtual.calls === 20);
  });
});

test("review 3: replacing rows resets the empty-page cap for the new source", async () => {
  await withPage({ mode: "list", initial: 0, total: 10000, paging: true, cachedEmpty: true }, async (page) => {
    await page.waitForFunction(() => window.__virtual.calls === 10);
    await page.evaluate(() => window.__virtual.resetQuery());
    await page.getByText("Entry 500", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Retry" }).count()).toBe(0);
    await scroll(page, 1600);
    await page.waitForFunction(() => window.__virtual.calls === 20);
    expect(await page.evaluate(() => window.__virtual.cursors[10])).toBe("550");
  });
});

test("review 3: an empty first page of a new source resets the cap", async () => {
  await withPage({ mode: "list", initial: 0, total: 10000, paging: true, cachedEmpty: true }, async (page) => {
    await page.waitForFunction(() => window.__virtual.calls === 10);
    await page.evaluate(() => {
      window.__virtual.emptySource = true;
      return window.__virtual.resetQuery();
    });
    await page.waitForFunction(() => window.__virtual.calls === 20);
    expect(await page.evaluate(() => window.__virtual.cursors[10])).toBe("550");
  });
});

test("review 3: shrinking rows resets the empty-page cap", async () => {
  await withPage({ mode: "list", initial: 20, total: 10000, paging: true, cachedEmpty: true }, async (page) => {
    await page.waitForFunction(() => window.__virtual.calls === 10);
    await page.evaluate(() => window.__virtual.replace(5));
    await page.waitForFunction(() => window.__virtual.calls === 20);
  });
});

test("review 3: a source-cancelled load does not consume an empty page", async () => {
  await withPage({ mode: "list", initial: 20, total: 10000, paging: true }, async (page) => {
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => window.__virtual.resetQuery());
    await page.getByText("Entry 500", { exact: true }).waitFor();
    expect(await page.evaluate(() => window.__virtual.aborted)).toBe(1);
    await page.evaluate(() => {
      window.__virtual.cache = true;
    });
    await scroll(page, 1600);
    await page.waitForFunction(() => window.__virtual.calls === 11);
    await page.getByRole("button", { name: "Retry" }).waitFor();
  });
});

test("review 3: a page captures one tail key without walking all loaded rows", async () => {
  await withPage({ mode: "list", initial: 50, total: 20000, paging: true }, async (page) => {
    await page.evaluate(() => window.__virtual.replace(10000));
    await settled(page);
    const before = await page.evaluate(() => window.__virtual.keyReads[""] ?? 0);
    await scroll(page, 1000000);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    const reads = await page.evaluate(() => window.__virtual.keyReads[""] ?? 0);
    expect(reads - before).toBeLessThanOrEqual(4);
  });
});

test("review 3: paging reads the current rowKey function", async () => {
  await withPage({ mode: "list", initial: 50, total: 80, paging: true }, async (page) => {
    await page.evaluate(() => window.__virtual.setKeyPrefix("new:"));
    await settled(page);
    const before = await page.evaluate(() => window.__virtual.keyReads["new:"] ?? 0);
    await scroll(page, 1600);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    expect(await page.evaluate((start) => (window.__virtual.keyReads["new:"] ?? 0) - start, before)).toBeGreaterThan(0);
  });
});

// A list in its pane's flow that shows again (a record's tab back to its members) must not draw anything new inside the
// resize observer's delivery that reports it: that would grow its part, which the delivery already reported (WebKit:
// "ResizeObserver loop completed with undelivered notifications", which pageErrors() fails on). Out of sight it keeps
// its last window, rows and spacers, so it shows again as it was in every painted frame; it places itself in the next.
for (const [details, renamed] of [
  [100, true],
  [4000, false],
] as const)
  test(`a list in its pane's flow shows again as it was, in every frame, without a ResizeObserver loop (details ${details} px)`, async () => {
    await withPage({ mode: "list", initial: 200, total: 200, hideable: true }, async (page) => {
      await scroll(page, 600);
      /** What the list's scroller shows: the rows drawn, the first one and where it stands, the offset and the height. */
      const look = () =>
        page.evaluate(() => {
          const view = document.querySelector(".k2-pane > .k2-scroll")!;
          const first = document.querySelector<HTMLElement>(".k2-virtual-item");
          return {
            // all-forms: the rows the list has drawn, seen or not yet
            rows: document.querySelectorAll(".k2-virtual-item").length,
            first: first ? [first.dataset.virtualKey, first.getBoundingClientRect().top - view.getBoundingClientRect().top] : null,
            offset: view.scrollTop,
            height: view.scrollHeight,
          };
        });
      const before = await look();
      expect(before.rows).toBeGreaterThan(0);
      for (let round = 0; round < 3; round++) {
        // as a record's tabs do: details take the list's place, and its place may have another name meanwhile
        await page.evaluate(
          ({ details, renamed }) => {
            if (renamed) window.__virtual.name("entries:hidden");
            window.__virtual.hide(true, details);
          },
          { details, renamed },
        );
        await settled(page);
        // short details leave the scroller nothing to keep the list's offset with
        if (renamed) expect((await look()).offset).toBeLessThan(600);
        const frames = await page.evaluate(async (renamed) => {
          const view = document.querySelector(".k2-pane > .k2-scroll")!;
          const look = () => {
            const first = document.querySelector<HTMLElement>(".k2-virtual-item");
            return {
              // all-forms: the rows the list has drawn, seen or not yet
              rows: document.querySelectorAll(".k2-virtual-item").length,
              first: first ? [first.dataset.virtualKey, first.getBoundingClientRect().top - view.getBoundingClientRect().top] : null,
              offset: view.scrollTop,
              height: view.scrollHeight,
            };
          };
          if (renamed) window.__virtual.name("entries");
          window.__virtual.hide(false);
          const early = [];
          const painted = [];
          for (let frame = 0; frame < 6; frame++) {
            await new Promise((done) => requestAnimationFrame(done));
            // at the frame's start, so a late timer cannot skip a frame
            early.push(look());
            // once the frame's resize observers have run and it is painted
            await new Promise((done) => setTimeout(done, 0));
            painted.push(look());
          }
          return { early, painted };
        }, renamed);
        await settled(page);
        // the first frame starts before its observer brought the scroller back to the list's place, with the rows drawn
        expect(frames.early[0]!.rows).toBe(before.rows);
        expect(frames.early.slice(1)).toEqual(frames.early.slice(1).map(() => before));
        expect(frames.painted).toEqual(frames.painted.map(() => before));
        expect(await look()).toEqual(before);
      }
    });
  });

// Rows can arrive inside the delivery of another resize observer: WebKit runs the microtasks of a read there. The list
// mounts then, below the delivered box, and must not start to watch its scroller and the page above that box (#6543).
for (const mode of ["list", "table"] as const)
  for (const reveal of [false, true])
    test(`a ${mode} whose rows arrive in another observer's delivery fills its view at once, without a ResizeObserver loop, reveal=${reveal}`, async () => {
      await withPage({ mode, initial: 200, total: 200, arriving: true }, async (page) => {
        const frames = await page.evaluate(async (reveal) => {
          const view = document.querySelector<HTMLElement>(".k2-pane > .k2-scroll")!;
          const probe = document.querySelector<HTMLElement>("[data-probe]")!;
          const loops: string[] = [];
          window.addEventListener("error", (event) => loops.push(event.message));
          const frame = () => new Promise((done) => requestAnimationFrame(done));
          const observer = new ResizeObserver(() => {
            if (probe.offsetHeight === 20) queueMicrotask(() => window.__virtual.arrive());
          });
          observer.observe(probe);
          await frame();
          await frame();
          probe.style.height = "20px";
          await frame();
          await new Promise((done) => setTimeout(done, 0));
          // all-forms: the rows the list has drawn, seen or not yet
          const rows = [document.querySelectorAll("[data-virtual-index]").length];
          // before the list's first frame, as an app that shows the open row as soon as the rows are there
          const found = reveal ? window.__virtual.reveal("row-150") : true;
          for (let index = 0; index < 4; index++) {
            await frame();
            await new Promise((done) => setTimeout(done, 0));
          }
          rows.push(document.querySelectorAll("[data-virtual-index]").length);
          return { loops, rows, found, offset: view.scrollTop };
        }, reveal);
        expect(frames.loops).toEqual([]);
        expect(frames.rows[0]!).toBeGreaterThan(10);
        expect(frames.found).toBe(true);
        if (reveal) expect(await revealed(page)).toMatchObject({ name: "Entry 150", inView: true });
        // from then on it follows its scroller and its size
        await scroll(page, 4000);
        // all-forms: the rows the list has drawn, seen or not yet
        const drawn = () => page.locator("[data-virtual-index]").count();
        const before = await drawn();
        await page.setViewportSize({ width: 1440, height: 1600 });
        await settled(page);
        // 800 px more hold at least ten more rows
        expect(await drawn()).toBeGreaterThan(before + 10);
      });
    });

// Rows that change while the list is out of sight: it keeps a window of rows that exist, and shows again with them.
test("a list whose rows changed while it was out of sight shows again with rows in its first frame", async () => {
  await withPage({ mode: "list", initial: 200, total: 200, hideable: true }, async (page) => {
    await scroll(page, 600);
    await page.evaluate(() => window.__virtual.hide(true, 4000));
    await settled(page);
    await page.evaluate(() => window.__virtual.replace(5));
    await settled(page);
    const frames = await page.evaluate(async () => {
      // all-forms: the rows the list has drawn, seen or not yet
      const rows = () => document.querySelectorAll(".k2-virtual-item").length;
      window.__virtual.hide(false);
      const seen = [];
      for (let frame = 0; frame < 6; frame++) {
        await new Promise((done) => requestAnimationFrame(done));
        seen.push(rows());
        await new Promise((done) => setTimeout(done, 0));
        seen.push(rows());
      }
      return seen;
    });
    expect(frames).toEqual(frames.map(() => 5));
  });
});

for (const grouped of [false, true])
  test(`a virtual phone table follows the scrolling split instead of mounting the entire page, grouped=${grouped}`, async () => {
    await withPage(
      { mode: "table", initial: grouped ? 33 : 3, total: grouped ? 99 : 33, paging: true, layout: "split", grouped },
      async (page) => {
        await page.setViewportSize({ width: 390, height: 900 });
        await settled(page);
        const rows = page.locator(".k2-table-phone .k2-virtual-item[data-virtual-index]");
        const split = page.locator(".k2-split");
        // A short first page fills automatically. The split only starts to overflow after this load.
        if (!grouped) {
          await page.waitForFunction(() => window.__virtual.calls === 1);
          await page.evaluate(() => window.__virtual.release());
          await rows.getByText("Entry 3", { exact: true }).waitFor();
          await settled(page);
        }
        const before = await split.evaluate((view) => ({
          height: view.clientHeight,
          content: view.scrollHeight,
          pane: view.querySelector(".k2-scroll")!.clientHeight,
        }));
        expect(before.content).toBeGreaterThan(before.height);
        expect(before.pane).toBeGreaterThan(before.height);
        expect(await rows.count()).toBeGreaterThan(0);
        // The intersecting rows, one partly visible row and four overscan rows on either side.
        const limit = Math.ceil(before.height / heights.head) + 1 + 2 * 4;
        expect(await rows.count()).toBeLessThanOrEqual(limit);
        expect(await page.evaluate(() => window.__virtual.calls)).toBe(grouped ? 0 : 1);
        await split.evaluate((view) => {
          view.scrollTop = view.scrollHeight;
        });
        await rows.getByText("Entry 32", { exact: true }).waitFor();
        if (grouped) {
          await page.waitForFunction(() => window.__virtual.calls === 1);
          await page.evaluate(() => window.__virtual.release());
        }
        await settled(page);
        expect(await rows.count()).toBeLessThanOrEqual(limit);
        expect(await rows.first().getAttribute("data-virtual-index")).not.toBe("0");
        expect(await rows.getByText("Entry 32", { exact: true }).count()).toBe(1);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.locator("tbody tr[data-virtual-index]").first().waitFor();
        await page.setViewportSize({ width: 390, height: 900 });
        await rows.first().waitFor();
        await settled(page);
        expect(await rows.count()).toBeLessThanOrEqual(limit);
        expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
      },
      390,
    );
  });

test("review 2: stacked contextual splits reselect their scrollport after resize", async () => {
  await withPage(
    { mode: "table", initial: 50, total: 10000, paging: true, layout: "split" },
    async (page) => {
      const rows = page.locator("tbody tr[data-virtual-index]");
      expect(await rows.count()).toBeLessThanOrEqual(31);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(0);
      await page.locator(".k2-split").evaluate((element) => {
        element.scrollTop = 1600;
      });
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.evaluate(() => window.__virtual.release());
      await settled(page);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
      expect(await rows.count()).toBeLessThanOrEqual(31);
      await page.setViewportSize({ width: 1440, height: 800 });
      await settled(page);
      await scroll(page, 1800, true);
      expect(await rows.count()).toBeLessThanOrEqual(31);
      expect(await rows.first().getAttribute("data-virtual-index")).not.toBe("0");
      await page.setViewportSize({ width: 1024, height: 800 });
      await settled(page);
      expect(await rows.count()).toBeLessThanOrEqual(31);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
    },
    // the narrowest desktop: its context column (`side` from 1200 px) stands under the entries, the split scrolls
    1024,
  );
});

for (const mode of ["list", "table", "tree"] as const)
  test(`review 2: ${mode} cached empty pages yield and stop after ten`, async () => {
    await withPage({ mode, initial: 0, total: 10000, paging: true, cachedEmpty: true }, async (page) => {
      await page.getByRole("button", { name: "Retry" }).waitFor();
      const state = await page.evaluate(() => ({
        calls: window.__virtual.calls,
        frames: window.__virtual.cacheFrames,
      }));
      expect(state.calls).toBe(10);
      // Each continuation must yield, including the first pass before Retry.
      // A runner pause can delay a frame; it cannot substitute for a missing yield.
      expect(state.frames).toHaveLength(10);
      expect(state.frames.every((frame, index) => index === 0 || frame > state.frames[index - 1]!)).toBe(true);
      await settled(page);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(10);
      await page.getByRole("button", { name: "Retry" }).click();
      await page.waitForFunction(() => window.__virtual.calls === 20);
    });
  });

test("review 2: an immediate retry cancels the previous empty-page frame", async () => {
  await withPage({ mode: "list", initial: 0, total: 10000, paging: true, cachedEmpty: true, cachedRetry: true }, async (page) => {
    await page.waitForFunction(() => window.__virtual.calls === 20);
    const frames = await page.evaluate(() => window.__virtual.cacheFrames.slice(10));
    // The press itself is immediate; each subsequent automatic request needs its own frame.
    expect(frames.every((frame, index) => index === 0 || frame > frames[index - 1]!)).toBe(true);
  });
});

for (const width of [1440, 390])
  test(`review 2: a partly visible tree tail loads at ${width}`, async () => {
    await withPage(
      { mode: "tree", initial: 50, total: 80, paging: true },
      async (page) => {
        await page.evaluate((phone) => {
          const scroller = document.querySelector<HTMLElement>(phone ? ".k2-scroll" : ".k2-table-scroll")!;
          scroller.style.paddingBottom = "800px";
          // Bypass intermediate scroll events, just as a virtualizer scrollToIndex jumps past the tail top.
          scroller.scrollTop = phone ? 50 * 56 + 40 : 36 + 50 * 40 + 40;
          scroller.dispatchEvent(new Event("scroll"));
        }, width === 390);
        await page.waitForFunction(() => window.__virtual.calls === 1);
      },
      width,
    );
  });

for (const mode of ["list", "table"] as const)
  test(`review 2: ${mode} announces appended rows despite deletions and stays silent during restore`, async () => {
    await withPage({ mode, initial: 50, total: 110, paging: true }, async (page) => {
      await scroll(page, 1600, mode === "table");
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.evaluate(() => {
        window.__virtual.prune(10);
        window.__virtual.release();
      });
      await page.getByText("30 more entries loaded.", { exact: true }).waitFor();
      await page.addInitScript(() => sessionStorage.setItem("k2-virtual:entries", JSON.stringify({ offset: 3000, count: 110 })));
      await page.reload();
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.clock.install();
      await page.evaluate(() => window.__virtual.release());
      await page.waitForFunction(() => window.__virtual.calls === 2);
      await page.evaluate(() => window.__virtual.release());
      await settled(page);
      await page.clock.runFor(300);
      expect(await page.locator("[data-k2-news=polite]").textContent()).toBe("");
    });
  });

for (const width of [1440, 390])
  test(`Table endless loading and the phone form at ${width}`, async () => {
    await withPage(
      { mode: "table", initial: 50, total: 80, paging: true },
      async (page) => {
        await scroll(page, 1800, width === 1440);
        await page.waitForFunction(() => window.__virtual.calls === 1);
        await page.evaluate(() => window.__virtual.release());
        await scroll(page, 100000, width === 1440);
        const rows = width === 1440 ? page.locator("tbody tr[data-virtual-index]") : page.locator(".k2-table-phone .k2-row");
        expect(await rows.count()).toBeLessThanOrEqual(31);
        expect(await rows.last().textContent()).toContain("Entry 79");
      },
      width,
    );
  });

for (const width of [1440, 390])
  test(`Table ${width}: focus and keys survive recycling`, async () => {
    await withPage(
      { mode: "table", initial: 50, total: 10000 },
      async (page) => {
        await page.evaluate(() => window.__virtual.replace(10000));
        const root = width === 390 ? ".k2-table-phone" : "tbody";
        const first = page.locator(`${root} [data-virtual-index="0"] .k2-row-open`);
        await first.focus();
        await page.locator(width === 390 ? ".k2-scroll" : ".k2-table-scroll").evaluate((e) => {
          e.scrollTop = 200000;
        });
        await settled(page);
        expect(await first.evaluate((e) => document.activeElement === e)).toBe(true);
        await page.keyboard.press("End");
        expect(await page.locator(`${root} [data-virtual-index="9999"] .k2-row-open`).evaluate((e) => document.activeElement === e)).toBe(
          true,
        );
      },
      width,
    );
  });

test("a focused checkbox in the second phone row stays in place while scrolling to the next batch", async () => {
  await withPage(
    { mode: "table", initial: 50, total: 80, paging: true, selectable: true },
    async (page) => {
      const box = page.locator('.k2-table-phone [data-virtual-index="1"] input[type="checkbox"]');
      await box.check();
      await box.focus();
      await settled(page);
      await box.evaluate((input) => input.addEventListener("blur", () => input.setAttribute("data-blurred", "")));
      await scroll(page, 100000);
      expect(await scroller(page).evaluate((element) => element.scrollTop)).toBeGreaterThan(1500);
      expect(await box.getAttribute("data-blurred")).toBeNull();
      expect(await box.evaluate((element) => document.activeElement === element)).toBe(true);
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.evaluate(() => window.__virtual.release());
      await scroll(page, 100000);
      await page.locator(".k2-table-phone").getByText("Entry 79", { exact: true }).waitFor();
      expect(await box.isChecked()).toBe(true);
    },
    390,
    false,
    true,
  );
});

test("tree root paging uses the query slice on the phone", async () => {
  await withPage(
    { mode: "tree", initial: 50, total: 80, paging: true },
    async (page) => {
      await scroll(page, 1800);
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.evaluate(() => window.__virtual.release());
      await scroll(page, 100000);
      await page.locator(".k2-table-phone").getByText("Entry 79", { exact: true }).waitFor();
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
    },
    390,
  );
});

test("a virtual Table becomes bounded when rows replace its empty state", async () => {
  await withPage({ mode: "table", initial: 0, total: 10000 }, async (page) => {
    await page.getByText("No entries", { exact: true }).waitFor();
    await page.evaluate(() => window.__virtual.replace(10000));
    await page.locator("tbody tr[data-virtual-index]").first().waitFor();
    await settled(page);
    expect(await page.locator("tbody tr[data-virtual-index]").count()).toBeLessThanOrEqual(31);
    expect(await page.evaluate(() => window.__virtual.renderedCells)).toBeLessThanOrEqual(31);
  });
});

for (const mode of ["list", "table"] as const)
  test(`${mode}: Shift+Arrow extends selection across recycled rows`, async () => {
    await withPage(
      { mode, initial: 50, total: 10000, selectable: true },
      async (page) => {
        await page.evaluate(() => window.__virtual.replace(10000));
        const root = mode === "table" ? ".k2-table-phone" : ".k2-virtual";
        await page.locator(`${root} .k2-row-open`).first().focus();
        await page.keyboard.press("End");
        await page.keyboard.press("Shift+ArrowUp");
        expect(await page.evaluate(() => [...window.__virtual.selected()].sort())).toEqual(["row-9998", "row-9999"]);
        expect(
          await page.locator(`${root} [data-virtual-index="9998"] .k2-row-open`).evaluate((element) => document.activeElement === element),
        ).toBe(true);
      },
      390,
    );
  });

test("tree levels load endlessly without a load-more action", async () => {
  await withPage({ mode: "tree", initial: 50, total: 80, paging: true }, async (page) => {
    await scroll(page, 1800, true);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    expect(await page.getByRole("button", { name: /Load more/ }).count()).toBe(0);
    await page.evaluate(() => window.__virtual.release());
    await page.locator("tr[data-more]").waitFor({ state: "detached" });
    expect(await page.getByRole("treegrid").getAttribute("aria-rowcount")).toBe("81");
    await page.locator("tr[data-tree-row]").last().focus();
    await page.keyboard.press("Home");
    expect(await page.locator('tr[aria-rowindex="2"]').evaluate((element) => document.activeElement === element)).toBe(true);
  });
});

for (const mode of ["list", "table"] as const)
  test(`${mode}: page arrival keeps visible boxes and Chromium CLS at zero`, async () => {
    await withPage({ mode, initial: 50, total: 80, paging: true }, async (page) => {
      await scroll(page, 1300, mode === "table");
      await page.waitForFunction(() => window.__virtual.calls === 1);
      const selector = mode === "table" ? 'tbody tr[aria-rowindex="39"]' : '[data-virtual-key="row-37"]';
      const row = page.locator(selector);
      const before = await row.boundingBox();
      await page.evaluate(() => {
        Reflect.set(window, "__virtualCLS", 0);
        if (PerformanceObserver.supportedEntryTypes.includes("layout-shift")) {
          new PerformanceObserver((entries) => {
            for (const entry of entries.getEntries())
              Reflect.set(window, "__virtualCLS", Number(Reflect.get(window, "__virtualCLS")) + Number(Reflect.get(entry, "value")));
          }).observe({ type: "layout-shift" });
        }
        window.__virtual.release();
      });
      await page.waitForFunction(() => window.__virtual.calls === 1 && !document.querySelector('[aria-busy="true"]'));
      await settled(page);
      expect(await row.boundingBox()).toEqual(before);
      if (browserName === "chromium") expect(await page.evaluate(() => Reflect.get(window, "__virtualCLS"))).toBe(0);
    });
  });

for (const mode of ["list", "table", "tree"] as const)
  test(`${mode}: reload and back replay the loaded range and restore the offset`, async () => {
    await withPage({ mode, initial: 50, total: 80, paging: true }, async (page) => {
      const table = mode !== "list";
      await scroll(page, 1600, table);
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.evaluate(() => window.__virtual.release());
      await scroll(page, 2200, table);
      await page.goto("https://virtual.test/other");
      await page.goBack();
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.evaluate(() => window.__virtual.release());
      await page.waitForFunction((table) => document.querySelector(table ? ".k2-table-scroll" : ".k2-scroll")!.scrollTop === 2200, table);
      await page.reload();
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await page.evaluate(() => window.__virtual.release());
      await page.waitForFunction((table) => document.querySelector(table ? ".k2-table-scroll" : ".k2-scroll")!.scrollTop === 2200, table);
    });
  });

test.each([
  ["wider than its frame", "auto"],
  ["that fits its frame", "clip"],
])("a small overhang in a full-height table %s keeps the window on the surrounding pane", async (_, overflow) => {
  await withPage({ mode: "table", initial: 100, total: 100 }, async (page) => {
    const frame = scroller(page, true);
    // As in the Files admin screen, a section wraps the table; the frame of a wide one can scroll sideways.
    await frame.evaluate((element) => {
      const section = document.createElement("section");
      element.before(section);
      section.append(element);
    });
    await page.addStyleTag({
      content: `
      .k2-table-scroll { position: relative }
      ${overflow === "auto" ? ".k2-table { min-width: calc(100% + 40px) !important }" : ""}
      .k2-table-scroll::after { content: ""; position: absolute; bottom: -3px; height: 3px; width: 1px }
    `,
    });
    await settled(page);
    expect(await frame.evaluate((element) => getComputedStyle(element).overflowY)).toBe(overflow);
    expect(await frame.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(3);
    await scroll(page, 100000);
    const rows = page.locator("tbody tr[data-virtual-index]");
    expect(await rows.last().getAttribute("data-virtual-index")).toBe("99");
    expect(await rows.count()).toBeLessThan(40);
    // A real height constraint on that same frame moves the scroll back inside.
    await scroll(page, 0);
    await frame.evaluate((element) => {
      element.style.maxHeight = "360px";
    });
    await settled(page);
    await scroll(page, 100000, true);
    expect(await rows.last().getAttribute("data-virtual-index")).toBe("99");
    expect(await rows.count()).toBeLessThan(20);
  });
});

test("a Table whose scroller changes draws every frame's window and keeps its saved offset", async () => {
  await withPage({ mode: "table", initial: 100, total: 100 }, async (page) => {
    await page.evaluate(() => {
      const frames: string[] = [];
      Object.assign(window, { __gaps: frames });
      const look = () => {
        const rows = [...document.querySelectorAll("tbody tr[data-virtual-index]")];
        const last = rows.at(-1)?.getBoundingClientRect().bottom ?? 0;
        // every row of the table is there, or the rows reach the end of what shows
        const all = rows.at(-1)?.getAttribute("data-virtual-index") === String(Number(document.querySelector("table")!.ariaRowCount) - 2);
        const end = Math.min(innerHeight, document.querySelector(".k2-table-scroll")!.getBoundingClientRect().bottom);
        if (rows.length === 0 || !(all || last >= end - 1)) frames.push(`${rows.length} rows to ${last} of ${end}`);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    // two rows no longer fill the pane, so the pane scrolls instead of the table, and back
    for (const count of [2, 100, 2, 100]) {
      await page.evaluate((count) => window.__virtual.replace(count), count);
      await settled(page);
    }
    expect(await page.evaluate(() => Reflect.get(window, "__gaps"))).toEqual([]);
    await scroll(page, 1000, true);
    await page.locator('tbody tr[data-virtual-index="30"]').waitFor();
    await page.goto("https://virtual.test/other");
    await page.goBack();
    await page.waitForFunction(() => document.querySelector(".k2-table-scroll")!.scrollTop === 1000);
  });
});

for (const width of [1440, 390])
  for (const mode of ["list", "table"] as const)
    test(`${mode} ${width}: 10,000 rows keep bounded DOM, scroll work and memory`, async () => {
      await withPage({ mode, initial: 50, total: 10000 }, (page) => checkVirtualScrollBudget(page, mode, width, "controlled"), width);
    }, 120_000);

// A next page that fails shows its message and Retry at the list's end. In a pane of 320 px (Notebooks' version
// history beside its document) the German words wrap, Retry stands under them, and the end grows with them: the
// whole message and its button stay in view at the end of the scroll, nothing stands past the end's box, and the end
// stays no taller than the three loading rows it replaces (#6131). Where the words fit one line, the end keeps the status
// height. The scene is test/v2-virtual.fixture.tsx.

/** Every scroller on the page scrolled to its end. */
const toEnd = async (page: Page) => {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>("*"))
      if (/^(auto|scroll)$/.test(getComputedStyle(element).overflowY)) element.scrollTop = element.scrollHeight;
  });
  await settled(page);
};

/** The end that shows (a list's end, a phone table's, or a table's row of more) and its height. */
const endHeight = (page: Page) =>
  page.evaluate(() => {
    const end = [...document.querySelectorAll<HTMLElement>(".k2-virtual-end, tr[data-more]")].find(
      (each) => each.getClientRects().length > 0,
    );
    return Math.round(end?.getBoundingClientRect().height ?? 0);
  });

/** Where the failure stands in its end and in the scroller's view. */
const failure = (page: Page) =>
  page.evaluate(() => {
    const state = [...document.querySelectorAll<HTMLElement>('[data-k2-part="Failed"]')].find((each) => each.getClientRects().length > 0);
    if (!state) return undefined;
    const end = state.closest<HTMLElement>(".k2-virtual-end, tr[data-more]");
    let view: HTMLElement | null = state.parentElement;
    while (view && !/^(auto|scroll)$/.test(getComputedStyle(view).overflowY)) view = view.parentElement;
    const box = state.getBoundingClientRect();
    const text = state.querySelector(".k2-state-text")?.getBoundingClientRect();
    const retry = state.querySelector("button")?.getBoundingClientRect();
    const room = end?.getBoundingClientRect();
    const seen = view?.getBoundingClientRect();
    if (!text || !retry || !room || !seen) return undefined;
    const within = (inner: DOMRect, outer: DOMRect) => inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
    // the text's last line is the text there, not something drawn over it
    const last = document.elementFromPoint(text.left + 4, text.bottom - 4);
    return {
      lines: Math.round(text.height / Number.parseFloat(getComputedStyle(state.querySelector(".k2-state-text")!).lineHeight)),
      height: Math.round(box.height),
      textInState: within(text, box),
      retryInState: within(retry, box),
      stateInEnd: within(box, room),
      inView: within(box, seen),
      lastLineShown: last !== null && state.contains(last),
    };
  });

for (const mode of ["list", "table"] as const)
  test(`${mode} in a pane of 320 px: a failed next page shows its whole message and Retry at the end`, async () => {
    await withPage({ mode, initial: 30, total: 80, paging: true, locale: "de" }, async (page) => {
      await page.addStyleTag({ content: "#root { right: auto; width: 320px; }" });
      await settled(page);
      await toEnd(page);
      await page.waitForFunction(() => window.__virtual.calls === 1);
      const loading = await endHeight(page);
      await page.evaluate(() => {
        window.__virtual.fail = true;
        window.__virtual.release();
      });
      await page.getByRole("button", { name: "Erneut versuchen" }).locator("visible=true").waitFor();
      await toEnd(page);
      const shown = await failure(page);
      expect([mode, shown]).toEqual([
        mode,
        {
          lines: shown?.lines ?? 0,
          height: shown?.height ?? 0,
          textInState: true,
          retryInState: true,
          stateInEnd: true,
          inView: true,
          lastLineShown: true,
        },
      ]);
      // the words wrap here, so the end grows past the status height, and still no taller than the loading rows were
      expect([mode, (shown?.lines ?? 0) > 1, (shown?.height ?? 0) > heights.status, (await endHeight(page)) <= loading]).toEqual([
        mode,
        true,
        true,
        true,
      ]);
    });
  }, 30_000);

test("list at 1440: where the words fit one line, the failed end keeps the status height", async () => {
  await withPage({ mode: "list", initial: 30, total: 80, paging: true, locale: "de" }, async (page) => {
    await toEnd(page);
    await page.waitForFunction(() => window.__virtual.calls === 1);
    await page.evaluate(() => {
      window.__virtual.fail = true;
      window.__virtual.release();
    });
    await page.getByRole("button", { name: "Erneut versuchen" }).waitFor();
    await toEnd(page);
    expect([(await failure(page))?.lines, await endHeight(page)]).toEqual([1, heights.status]);
  });
}, 30_000);

for (const [mode, width] of [
  ["group", 390],
  ["table", 390],
  ["table", 1440],
] as const)
  test(`initialKey shows a loaded row while the next page is still pending: ${mode} at ${width}`, async () => {
    await withPage(
      { mode, initial: 150, total: 180, paging: true, grouped: true, initialDuringLoad: "row-64" },
      async (page) => {
        expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
        const area = scroller(page, mode === "table" && width === 1440);
        const offset = await area.evaluate((el) => el.scrollTop);
        expect(offset).toBeGreaterThan(600);
        const label = page.getByText("Entry 64", { exact: true }).filter({ visible: true });
        await label.waitFor();
        const height = await area.evaluate((el) => el.scrollHeight);
        await page.evaluate(() => window.__virtual.release());
        await settled(page);
        expect(await area.evaluate((el) => el.scrollHeight)).toBeGreaterThan(height);
        expect(await area.evaluate((el) => el.scrollTop)).toBe(offset);
        await label.waitFor();
      },
      width,
    );
  });

for (const [mode, width, grouped] of [
  ["table", 1440, false],
  ["table", 1440, true],
  ["table", 390, true],
  ["group", 390, true],
] as const)
  test(`initialKey puts the requested row below sticky headings: ${mode} at ${width}, grouped=${grouped}`, async () => {
    await withPage(
      { mode, initial: 150, total: 150, backwards: true, grouped, selectable: true },
      async (page) => {
        const label = page.getByText("Entry 60", { exact: true }).filter({ visible: true });
        await label.waitFor();
        await settled(page);
        const visible = await label.evaluate((text) => {
          const row = text.closest("[data-virtual-index]")!;
          const box = row.getBoundingClientRect();
          return [box.top + 1, box.bottom - 1].map((y) => row.contains(document.elementFromPoint(box.left + box.width / 2, y)));
        });
        expect(visible).toEqual([true, true]);
      },
      width,
    );
  });

for (const mode of ["list", "table"] as const) {
  test(`virtual ${mode} retries a failed previous page only on request`, async () => {
    await withPage({ mode, initial: 150, total: 150, backwards: true }, async (page) => {
      await page.getByText("Entry 60", { exact: true }).first().waitFor();
      await settled(page);
      await page.evaluate(() => {
        window.__virtual.fail = true;
      });
      await scroll(page, 0, mode === "table");
      const retry = page.getByRole("button", { name: "Retry" });
      await retry.waitFor();
      await settled(page);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
      await retry.click();
      await retry.waitFor({ state: "hidden" });
      await settled(page);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(2);
      expect(await scroller(page, mode === "table").evaluate((el) => el.scrollTop)).toBeGreaterThan(600);
    });
  });
  test(`virtual ${mode} opens at a loaded key and holds the top row while older entries load`, async () => {
    await withPage({ mode, initial: 150, total: 150, backwards: true }, async (page) => {
      await page.getByText("Entry 60", { exact: true }).first().waitFor();
      await settled(page);
      const area = scroller(page, mode === "table");
      expect(await area.evaluate((el) => el.scrollTop)).toBeGreaterThan(600);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(0);
      await scroll(page, 0, mode === "table");
      await page.waitForFunction(() => window.__virtual.calls === 1);
      await settled(page);
      await page.getByText("Entry 0", { exact: true }).first().waitFor();
      expect(await area.evaluate((el) => el.scrollTop)).toBeGreaterThan(600);
      expect(await page.evaluate(() => window.__virtual.calls)).toBe(1);
    });
  });
}

for (const mode of ["list", "group"] as const)
  test(`filtering a ${mode} at the top of a dialog uses the observed viewport without measuring while typing`, async () => {
    await withPage({ mode, layout: "dialog", rows: true, noKey: true, initial: 1_000, total: 1_000 }, async (page) => {
      // The dialog otherwise puts focus on the first row. Filtering starts with focus in its search field.
      await page.locator(".k2-virtual").evaluate((list) => {
        const filter = document.createElement("input");
        filter.type = "search";
        list.before(filter);
        filter.focus();
      });
      await settled(page);
      const probe = await page.evaluate(() => {
        const list = document.querySelector<HTMLElement>(".k2-virtual")!;
        const body = list.closest<HTMLElement>(".k2-dialog-body")!;
        const rects = list.getClientRects.bind(list);
        const reads = { rects: 0, scrollTop: 0, clientHeight: 0 };
        list.getClientRects = () => {
          reads.rects++;
          return rects();
        };
        for (const key of ["scrollTop", "clientHeight"] as const) {
          const property = Object.getOwnPropertyDescriptor(Element.prototype, key)!;
          Object.defineProperty(body, key, {
            ...property,
            get() {
              reads[key]++;
              return property.get!.call(body);
            },
          });
        }
        try {
          const seen = [];
          for (const [first, count] of [
            [10, 500],
            [20, 500],
            [30, 3],
            [40, 1000],
          ] as const) {
            window.__virtual.show(first, count);
            const rows = list.querySelectorAll(".k2-virtual-item:not([data-group])");
            seen.push({ count: rows.length, first: rows[0]?.getAttribute("data-virtual-key") });
          }
          return { reads, seen };
        } finally {
          list.getClientRects = rects;
          Reflect.deleteProperty(body, "scrollTop");
          Reflect.deleteProperty(body, "clientHeight");
        }
      });
      expect(await page.getByRole("searchbox").evaluate((input) => input === document.activeElement)).toBe(true);
      expect(probe.seen.map((step) => step.first)).toEqual(["row-10", "row-20", "row-30", "row-40"]);
      expect(probe.seen[2]?.count).toBe(3);
      expect(probe.seen.every(({ count }) => count > 0 && count < 50)).toBe(true);
      expect(probe.reads).toEqual({ rects: 0, scrollTop: 0, clientHeight: 0 });
      await settled(page);
      await page.locator(".k2-dialog-body").evaluate((body) => {
        body.scrollTop = body.scrollHeight;
      });
      await page.getByText("Entry 1039", { exact: true }).waitFor();
    });
  });
