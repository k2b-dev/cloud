import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { buildSplitPage, type OpenOptions, openSplitPage, type SplitPage, wakeAll } from "../../test/v2-split-islands/open";
import type { PageProps, Place } from "../../test/v2-split-islands/page.server";
import { readWidthCookie } from "./width-cookie";

// #7547: a split of the server's page whose columns each stand in an island or a client component of their own. Every
// line moves as in the same split inside one island, to the pixel: before its columns are alive, while they come, and
// after they were drawn anew.

let browser: Browser;
let built: SplitPage;
// the same page with its script in files, as a page loads it
let inFiles: SplitPage;
beforeAll(async () => {
  built = await buildSplitPage();
  inFiles = await buildSplitPage({ files: true });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const list = { label: "List", width: { min: 280, default: 360 }, persistIndex: 0 };
const main = { label: "Main" };
const wide = { label: "Main", width: { min: 320, default: 420 }, persistIndex: 1 };
const info = { label: "Info", width: { min: 240, default: 300 }, persistIndex: 1 };
const layouts = {
  "the column before its line": [list, main],
  "the column after its line": [main, info],
  "both columns of a line": [list, wide, { label: "Rest" }],
  "the columns on both sides": [list, main, info],
};
type Columns = (typeof layouts)[keyof typeof layouts];
const persist = { key: "split-islands", max: 560 };

const withPage = async (props: PageProps, run: (page: Page) => Promise<void>, options?: OpenOptions) => {
  const { page, errors } = await openSplitPage(
    browser,
    options?.until ? inFiles : built,
    (cookie) => ({ ...props, persist: props.persist && { ...props.persist, widths: readWidthCookie(cookie, props.persist.key) } }),
    options,
  );
  try {
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const attach = (page: Page) => page.evaluate(() => window.__attach());
const change = (page: Page, detail: Parameters<typeof window.__change>[0]) => page.evaluate((to) => window.__change(to), detail);

/** The columns and lines as they stand, and what each grip says of its column. */
const standing = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element) => {
      const { x, width } = element.getBoundingClientRect();
      return { x, width };
    };
    return {
      columns: [...document.querySelectorAll(".k2-ws-side, .k2-split .k2-pane")].map((pane) => ({
        label: pane.getAttribute("aria-label"),
        ...box(pane),
      })),
      lines: [...document.querySelectorAll(".k2-seam")]
        .filter((seam) => seam.getClientRects().length > 0)
        .map((seam) => {
          const grip = seam.querySelector(".k2-grip");
          const says = (name: string) => grip?.getAttribute(name) ?? null;
          return {
            ...box(seam),
            hidden: seam.getAttribute("aria-hidden"),
            grip: grip && [says("aria-label"), says("aria-valuemin"), says("aria-valuenow"), says("aria-valuetext"), says("tabindex")],
          };
        }),
    };
  });
const grips = (page: Page) => page.locator(".k2-split > .k2-seam > .k2-grip");
const center = async (page: Page, index: number) => {
  const box = await grips(page).nth(index).boundingBox();
  if (!box) throw new Error(`grip ${index} does not show`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const drag = async (page: Page, index: number, by: number) => {
  const { x, y } = await center(page, index);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by / 2, y);
  await page.mouse.move(x + by, y);
  await page.mouse.up();
  await settled(page);
};

/** Everything a person does to the lines, and how the page stands after each step. */
const walk = async (page: Page, script: string) => {
  const steps: Record<string, unknown> = {};
  const note = async (name: string) => (steps[name] = await standing(page));
  await note("alive");
  const count = await grips(page).count();
  for (let index = 0; index < count; index++) {
    const grip = grips(page).nth(index);
    const most = async (name: string) => (steps[name] = [await grip.getAttribute("aria-valuemax"), await standing(page)]);
    await drag(page, index, 40);
    await most(`${index} dragged right`);
    await drag(page, index, -70);
    await most(`${index} dragged left`);
    await grip.focus();
    for (const key of ["ArrowRight", "Shift+ArrowLeft", "Home", "ArrowRight", "End", "ArrowLeft"]) {
      await page.keyboard.press(key);
      await settled(page);
      await most(`${index} ${key}`);
    }
    await page.keyboard.press("Enter");
    await settled(page);
    await most(`${index} Enter`);
    await drag(page, index, 24);
    await grip.dblclick();
    await settled(page);
    await most(`${index} double click`);
    await drag(page, index, 20);
  }
  // the sidebar's line, whose column no island draws, keeps every column its minimum
  const side = page.locator(".k2-ws-side + .k2-seam > .k2-grip");
  await side.focus();
  for (const key of ["End", "Enter", "ArrowLeft"]) {
    await page.keyboard.press(key);
    await settled(page);
    await note(`sidebar ${key}`);
  }
  await note("before the reload");
  await page.reload();
  await page.addScriptTag({ content: script });
  await settled(page);
  return steps;
};

for (const [name, columns] of Object.entries(layouts)) {
  const placed = (as: (index: number) => Place["as"]): Place[] =>
    (columns as Columns).map((column, index) => ({ ...column, as: as(index) }));
  const shapes: Record<string, (index: number) => Place["as"]> = {
    islands: () => "island",
    "client components": () => "client",
    "an island beside a column of the page": (index) => (index === 0 ? "plain" : "island"),
    "a column of the page beside a client component": (index) => (index === 0 ? "client" : "plain"),
  };
  test(`${name}: every line moves by mouse and keys as in one island, and its width comes back after a reload`, async () => {
    const run = async (props: PageProps) => {
      let steps: Record<string, unknown> = {};
      await withPage({ ...props, sidebar: true, persist }, async (page) => {
        await attach(page);
        await wakeAll(page);
        steps = await walk(page, built.script);
        // what the server draws after the reload, and what it is once alive
        const sent = await standing(page);
        await attach(page);
        await wakeAll(page);
        steps.reloaded = await standing(page);
        if (!props.columns.some(({ as }) => as === "client")) expect(sent.columns).toEqual((await standing(page)).columns);
      });
      return steps;
    };
    const one = await run({ columns: placed(() => "plain"), whole: true });
    for (const as of Object.values(shapes)) expect(await run({ columns: placed(as) })).toEqual(one);
  }, 60_000);
}

const widths = async (page: Page) => (await standing(page)).columns.map(({ width }) => width);
/** Records in every frame which columns stand, how wide, and which lines have a grip, each state once. */
const record = (page: Page) =>
  page.evaluate(() => {
    const seen: string[] = [];
    Reflect.set(window, "__seen", seen);
    const look = () => {
      const state = [...document.querySelectorAll(".k2-split .k2-pane, .k2-split > .k2-seam > .k2-grip")]
        .map((part) => `${part.getAttribute("aria-label")} ${part.matches(".k2-grip") ? "grip" : part.getBoundingClientRect().width}`)
        .join(", ");
      if (seen.at(-1) !== state) seen.push(state);
      requestAnimationFrame(look);
    };
    look();
  });
const recorded = (page: Page) => page.evaluate((): unknown => Reflect.get(window, "__seen"));
const island = (columns: Columns, as: Place["as"] = "island") => columns.map((column): Place => ({ ...column, as }));

test("a line moves before its columns are alive, while they come and after, and no width jumps", async () => {
  await withPage({ columns: island([list, main, info]), persist }, async (page) => {
    await attach(page);
    await settled(page);
    await drag(page, 0, 40);
    await drag(page, 1, -30);
    expect(await widths(page)).toEqual([400, 707, 329]);
    await record(page);
    for (const index of [2, 0, 1]) {
      await page.evaluate((at) => window.__wake(at), index);
      await settled(page);
    }
    // three islands took over, and not one frame showed another width or a line without its grip
    expect(await recorded(page)).toEqual(["List 400, List grip, Main 707, Info grip, Info 329"]);
    await drag(page, 0, -50);
    await drag(page, 1, 20);
    expect(await widths(page)).toEqual([350, 777, 309]);
    await page.reload();
    await page.addScriptTag({ content: built.script });
    await settled(page);
    expect(await widths(page)).toEqual([350, 777, 309]);
    // islands that come before the page's frame stand the same
    await wakeAll(page);
    await settled(page);
    expect(await widths(page)).toEqual([350, 777, 309]);
    await attach(page);
    await settled(page);
    await drag(page, 0, 10);
    expect(await widths(page)).toEqual([360, 767, 309]);
  });
}, 20_000);

test("client components bring their lines' grips in the frame they come, each as soon as it can move", async () => {
  await withPage({ columns: island([list, main, info], "client") }, async (page) => {
    expect(await grips(page).count()).toBe(0);
    await attach(page);
    await settled(page);
    expect(await grips(page).count()).toBe(0);
    await record(page);
    for (const index of [0, 1, 2]) {
      await page.evaluate((at) => window.__wake(at), index);
      await settled(page);
    }
    expect(await recorded(page)).toEqual([
      "",
      "List 360",
      "List 360, List grip, Main 1076",
      "List 360, List grip, Main 777, Info grip, Info 299",
    ]);
  });
}, 20_000);

test("a column that its island draws anew or later: the grip holds on to it, and a line with nothing to move has none", async () => {
  await withPage(
    {
      columns: [
        { ...list, as: "island" },
        { ...main, as: "plain" },
      ],
      persist,
    },
    async (page) => {
      await attach(page);
      await wakeAll(page);
      await drag(page, 0, 40);
      const grip = grips(page).first();
      const seam = page.locator(".k2-split > .k2-seam").first();
      // drawn anew during a drag: the drag ends there, and the width stays
      const { x, y } = await center(page, 0);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 30, y);
      await settled(page);
      expect(await grip.getAttribute("data-dragging")).toBe("");
      await change(page, { label: "List", again: true });
      await settled(page);
      expect(await grip.getAttribute("data-dragging")).toBeNull();
      await page.mouse.move(x + 90, y);
      await settled(page);
      expect((await widths(page))[0]).toBe(430);
      await page.mouse.up();
      await settled(page);
      await drag(page, 0, 10);
      expect((await widths(page))[0]).toBe(440);
      // while it loads, while it is empty and while it has no width of its own there is nothing to move
      for (const state of ["loading", "empty", "no-width"] as const) {
        await grip.focus();
        await settled(page);
        await record(page);
        await change(page, { label: "List", state });
        await settled(page);
        expect(await grips(page).count()).toBe(0);
        expect(await seam.getAttribute("aria-hidden")).toBe("true");
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => document.activeElement?.matches(".k2-grip"))).toBe(false);
        await change(page, { label: "List", state: "column" });
        await settled(page);
        expect((await widths(page))[0]).toBe(440);
        expect(await seam.getAttribute("aria-hidden")).toBeNull();
        const seen = await recorded(page);
        expect(Array.isArray(seen) ? seen.filter((state) => /List 440/.test(state) !== /grip/.test(state)) : seen).toEqual([]);
        await grip.focus();
        await page.keyboard.press("ArrowRight");
        await settled(page);
        await page.keyboard.press("ArrowLeft");
        await settled(page);
        expect((await widths(page))[0]).toBe(440);
        expect(await grip.getAttribute("aria-valuenow")).toBe("440");
      }
      // back to its default, and a new drawing keeps that as well
      await grip.dblclick();
      await change(page, { label: "List", again: true });
      await settled(page);
      expect((await widths(page))[0]).toBe(360);
    },
  );
}, 30_000);

test("the column of a place is the first its island shows, whatever else stands beside it there", async () => {
  await withPage(
    {
      columns: [
        { ...list, as: "island", state: "after-hidden" },
        { ...main, as: "island", state: "after-note" },
      ],
    },
    async (page) => {
      await attach(page);
      await wakeAll(page);
      await drag(page, 0, 40);
      expect(await page.locator('.k2-pane[aria-label="List"]:visible').evaluate((pane) => pane.getBoundingClientRect().width)).toBe(400);
    },
  );
}, 20_000);

test("touch moves the line between two islands", async () => {
  await withPage(
    { columns: island([list, main]) },
    async (page) => {
      await attach(page);
      await wakeAll(page);
      await settled(page);
      await grips(page)
        .first()
        .evaluate((grip) => {
          const { x, y, width, height } = grip.getBoundingClientRect();
          const send = (type: string, by: number) =>
            grip.dispatchEvent(
              new PointerEvent(type, {
                bubbles: true,
                cancelable: true,
                pointerId: 7,
                pointerType: "touch",
                isPrimary: true,
                button: type === "pointermove" ? -1 : 0,
                buttons: type === "pointerup" ? 0 : 1,
                clientX: x + width / 2 + by,
                clientY: y + height / 2,
              }),
            );
          // the grip is asleep until a pointer reaches it
          send("pointerenter", 0);
          Reflect.set(window, "__send", send);
        });
      await settled(page);
      await page.evaluate(() => {
        const send: unknown = Reflect.get(window, "__send");
        if (typeof send !== "function") return;
        send("pointerdown", 0);
        send("pointermove", 20);
        send("pointermove", 50);
        send("pointerup", 50);
      });
      await settled(page);
      expect((await widths(page))[0]).toBe(410);
    },
    { touch: true },
  );
}, 20_000);

// a main column and its context column, which gives way where the split has no room (`Pane side`)
const context = (opens: boolean): Omit<Place, "as">[] => [
  { ...main, opens },
  { label: "Info", width: { min: 240, default: 300 }, side: { from: 1200 } },
];
for (const width of [1440, 1100, 390])
  test(`${width} px: a context column in an island stands, gives way and opens as in a split inside one island`, async () => {
    for (const opens of [false, true]) {
      const seen: unknown[] = [];
      for (const shape of ["whole", "island", "mixed"]) {
        const columns = context(opens).map(
          (column, index): Place => ({ ...column, as: shape === "island" || index === 1 ? "island" : "plain" }),
        );
        await withPage(
          { columns, whole: shape === "whole" },
          async (page) => {
            const look = () =>
              page.evaluate(() =>
                [...document.querySelectorAll(".k2-split .k2-pane, .k2-split > .k2-seam, .k2-split .k2-row, [data-opens-side]")].map(
                  (part) => {
                    const { x, y, width: wide, height } = part.getBoundingClientRect();
                    return [
                      part.getAttribute("aria-label") ?? part.textContent,
                      x,
                      y,
                      wide,
                      height,
                      getComputedStyle(part).borderBottomWidth,
                    ];
                  },
                ),
              );
            const sent = await look();
            await attach(page);
            await wakeAll(page);
            // the page that comes alive moves nothing
            expect(await look()).toEqual(sent);
            seen.push(sent);
            if (!opens || width === 1440) return;
            await page.getByRole("button", { name: "Details" }).click();
            const drawer = page.getByRole("dialog", { name: "Info" });
            await drawer.waitFor();
            await settled(page);
            expect(await drawer.getByText("Info 1").count()).toBe(1);
            await page.keyboard.press("Escape");
            await drawer.waitFor({ state: "detached" });
            await settled(page);
            expect(await look()).toEqual(sent);
          },
          { width },
        );
      }
      expect(seen[1]).toEqual(seen[0]);
      expect(seen[2]).toEqual(seen[0]);
    }
  }, 30_000);

/** Holds the page's files that `names` name until they are released, as on a slow connection. */
const slowFiles = (...names: string[]) => {
  const held = new Map(
    names.map((name) => {
      let release = () => {};
      const arrives = new Promise<void>((resolve) => {
        release = resolve;
      });
      return [name, { arrives, release }] as const;
    }),
  );
  return {
    until: (text: string) => [...held].find(([name]) => text.includes(`// src/v2/${name}`))?.[1].arrives,
    release: (...which: string[]) => {
      for (const name of which.length > 0 ? which : names) held.get(name)?.release();
    },
  };
};
const only = (label: string) => [list, main, info].map((column): Place => ({ ...column, as: column.label === label ? "island" : "plain" }));

for (const [name, columns] of Object.entries({
  "every column in an island": island([list, main, info]),
  "List in an island": only("List"),
  "Main in an island": only("Main"),
  "Info in an island": only("Info"),
}))
  test(`${name}: a press and a key on a line that comes alive move the column once the page's files are there`, async () => {
    for (const wakes of [false, true]) {
      const slow = slowFiles("split-lines.ts", "attach-live.tsx");
      await withPage(
        { columns },
        async (page) => {
          await attach(page);
          await settled(page);
          const { x, y } = await center(page, 0);
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + 30, y);
          if (wakes) await wakeAll(page);
          slow.release();
          await page.locator(".k2-grip[data-dragging]").waitFor();
          await page.mouse.move(x + 60, y);
          await page.mouse.up();
          await settled(page);
          expect((await widths(page))[0]).toBe(420);
          expect(await page.evaluate(() => String(getSelection()))).toBe("");
        },
        { until: slow.until },
      );
      const keys = slowFiles("split-lines.ts", "attach-live.tsx");
      await withPage(
        { columns },
        async (page) => {
          await attach(page);
          await grips(page).first().focus();
          await page.keyboard.press("ArrowRight");
          if (wakes) await wakeAll(page);
          keys.release();
          await page.waitForFunction(() => document.querySelector(".k2-grip")?.getAttribute("aria-valuenow") === "368");
          await settled(page);
          expect((await widths(page))[0]).toBe(368);
        },
        { until: keys.until },
      );
    }
  }, 30_000);

test("a drag that runs when the file that follows the columns arrives goes on", async () => {
  const slow = slowFiles("split-lines.ts");
  await withPage(
    { columns: island([list, main, info]) },
    async (page) => {
      await attach(page);
      await settled(page);
      const { x, y } = await center(page, 0);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.locator(".k2-grip[data-dragging]").waitFor();
      await page.mouse.move(x + 20, y);
      const arrived = page.waitForResponse(async (response) => (await response.text()).includes("// src/v2/split-lines.ts"));
      slow.release();
      await arrived;
      await settled(page);
      expect(await page.locator(".k2-grip[data-dragging]").count()).toBe(1);
      await page.mouse.move(x + 60, y);
      await page.mouse.up();
      await settled(page);
      expect((await widths(page))[0]).toBe(420);
    },
    { until: slow.until },
  );
}, 20_000);

const fixed = { label: "Fixed", width: { fixed: 200 } };
const firsts: Record<string, Place> = {
  "a client component": { ...list, as: "client" },
  "an island that is empty at first": { ...list, as: "island", state: "empty" },
};
for (const [name, first] of Object.entries(firsts))
  test(`the server's first picture has the grips on the right lines after ${name}`, async () => {
    for (const rest of [
      [main, info],
      [fixed, main, info],
      [main, { ...info, persistIndex: undefined }, wide],
    ]) {
      const after = rest.map((column): Place => ({ ...column, as: "plain" }));
      /** What the grip of each line after the first two columns says; the first line depends on the column before it. */
      const lines = (page: Page) =>
        page.evaluate(() =>
          [...document.querySelectorAll(".k2-split > .k2-seam")].slice(1, -1).map((seam) => {
            const grip = seam.querySelector(".k2-grip");
            return grip && ["aria-label", "aria-valuemin", "tabindex"].map((says) => grip.getAttribute(says));
          }),
        );
      let drawn: Awaited<ReturnType<typeof lines>> = [];
      await withPage({ columns: [{ ...list, as: "plain" }, ...after] }, async (page) => {
        drawn = await lines(page);
      });
      await withPage({ columns: [first, ...after] }, async (page) => {
        expect(await lines(page)).toEqual(drawn);
        expect(await page.locator(".k2-split > .k2-seam").first().locator(".k2-grip").count()).toBe(0);
        await attach(page);
        await settled(page);
        expect(await lines(page)).toEqual(drawn);
      });
    }
  }, 20_000);

test("1100 px: a context column beside two others stays beside them, also when a client component draws the first", async () => {
  const [reader, side] = context(false);
  const columns = island([{ ...list, width: { min: 200, default: 240 } }], "client");
  for (const column of [reader, side]) if (column) columns.push({ ...column, as: "plain" });
  await withPage(
    { columns },
    async (page) => {
      const tops = () =>
        page.evaluate(() => [...document.querySelectorAll(".k2-split .k2-pane")].map((pane) => pane.getBoundingClientRect().y));
      const [first, ...others] = await tops();
      expect(others).toEqual([first!]);
      await attach(page);
      await wakeAll(page);
      expect(new Set(await tops()).size).toBe(1);
    },
    { width: 1100 },
  );
}, 20_000);

for (const width of [390, 1024])
  test(`${width} px: the context column that is open stays open while its island, or the one around the split, comes alive`, async () => {
    const places = context(true).map((column, index): Place => ({ ...column, as: "island", field: index === 1 ? "Note" : undefined }));
    const drawer = (page: Page) => page.getByRole("dialog", { name: "Info" });
    const note = (page: Page) => drawer(page).getByRole("textbox", { name: "Note" });
    for (const shape of ["both", "reverse", "whole", "late"]) {
      const slow = slowFiles("attach-live.tsx");
      if (shape !== "late") slow.release();
      await withPage(
        { columns: places, whole: shape === "whole" },
        async (page) => {
          await attach(page);
          await settled(page);
          await page.getByRole("button", { name: "Details" }).click();
          if (shape === "late") {
            // the islands come alive while the drawer's own file is still on its way
            await wakeAll(page);
            slow.release();
          }
          await drawer(page).waitFor();
          await settled(page);
          await note(page).fill("Paid");
          await note(page).evaluate((field) => field instanceof HTMLInputElement && field.setSelectionRange(1, 3));
          if (shape !== "late")
            for (const index of shape === "whole" ? [0] : shape === "both" ? [0, 1] : [1, 0]) {
              await page.evaluate((at) => window.__wake(at), index);
              await settled(page);
              expect(await drawer(page).count()).toBe(1);
              expect(await drawer(page).getByText("Info 1").count()).toBe(1);
              // what the person typed and the focus are where they were
              expect(await note(page).inputValue()).toBe("Paid");
              expect(
                await note(page).evaluate(
                  (field) =>
                    field instanceof HTMLInputElement && field === document.activeElement && [field.selectionStart, field.selectionEnd],
                ),
              ).toEqual([1, 3]);
            }
          // it is the island's own column now: what the island draws shows in it, and drawn anew it stays open as well
          await change(page, { label: "Info", again: true });
          await settled(page);
          expect(await drawer(page).getByText("Info 1").count()).toBe(1);
          expect(await drawer(page).evaluate((popup) => popup.contains(document.activeElement))).toBe(true);
          await page.keyboard.press("Escape");
          await drawer(page).waitFor({ state: "detached" });
          await settled(page);
          expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("Details");
          await page.getByRole("button", { name: "Details" }).click();
          await drawer(page).waitFor();
          expect(await drawer(page).getByText("Info 1").count()).toBe(1);
          // the split has room again, and the island's column holds its content
          await page.setViewportSize({ width: 1600, height: 800 });
          await drawer(page).waitFor({ state: "detached" });
          await settled(page);
          expect(await page.locator('.k2-split .k2-pane[aria-label="Info"]').getByText("Info 1").isVisible()).toBe(true);
        },
        { width, until: slow.until },
      );
    }
  }, 60_000);
