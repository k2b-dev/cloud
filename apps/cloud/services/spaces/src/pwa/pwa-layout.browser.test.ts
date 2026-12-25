import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { createScreenBrowser, phone, type View } from "../../test/v2-screen-browser";
import { colleague, inbox, row, summerFair, task } from "./pwa-layout.browser-fixture";

// Spaces in the Cloud app keeps a place for every state: the head, the list's area and the bottom bar stay where they
// are while a Space's list loads, while more rows load, while a new task is added, while an opened task
// loads and while a title save meets a change made elsewhere (#2695).
// Each transition records the browser's layout shifts and the places of those parts before and after it.
const screen = createScreenBrowser(resolve(import.meta.dir, "pwa-layout.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const tablet: View = { width: 834, height: 1194, touch: true, name: "834" };

/**
 * Answers the part's reads; a read of the whole Space waits for `gates.space`, a new task for `gates.create`, and a
 * task's own read for `gates.task`.
 */
const answers =
  (gates: { space?: () => Promise<void>; create?: () => Promise<void>; task?: () => Promise<void> } = {}) =>
  async (url: URL, route: { request: () => { method: () => string } }) => {
    // the live channel stays open and quiet
    if (url.pathname === "/api/spaces/live") return new Promise(() => {});
    if (url.pathname === "/api/spaces/Space1/items" && route.request().method() === "POST") {
      await gates.create?.();
      return { id: "Item900", title: "Book the stage", deadline: null, deadlineAllDay: false, assignees: [] };
    }
    if (url.pathname === "/pwa/spaces/Space1/Item001") {
      await gates.task?.();
      return task(1);
    }
    if (url.pathname !== "/pwa/spaces/Space1") return undefined;
    if (url.searchParams.get("status") === "Col001")
      return { ...inbox(Number(url.searchParams.get("page"))), rows: [row(31), row(32), row(33)] };
    await gates.space?.();
    return summerFair();
  };

/** Starts recording layout shifts that no input explains, as the browser counts them for its layout-shift score. */
const recordShifts = (tab: Page) =>
  tab.evaluate(() => {
    const shifts: string[] = [];
    (window as unknown as { shifts: string[] }).shifts = shifts;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
        sources: { node?: Node }[];
      })[])
        if (!entry.hadRecentInput)
          shifts.push(
            `${entry.value.toFixed(4)} ${entry.sources.map((source) => (source.node as Element | undefined)?.className ?? "?").join(", ")}`,
          );
    }).observe({ type: "layout-shift" });
  });
const shifts = (tab: Page) => tab.evaluate(() => (window as unknown as { shifts: string[] }).shifts);
/** Where the head, the list's area and the bottom bar stand. */
const places = (tab: Page) =>
  tab.evaluate(() =>
    Object.fromEntries(
      [".k2b-app-workspace__level-head", ".spaces-pwa-pane__scroll", "[data-k2b-shell-bottom]"].map((selector) => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return [selector, box ? [box.x, box.y, box.width, box.height].map(Math.round).join(" ") : null];
      }),
    ),
  );
/** Keeps a picture under SPACES_SCREENSHOTS (a path from the repository root) when it is set. */
const shoot = async (tab: Page, name: string) => {
  if (process.env.SPACES_SCREENSHOTS)
    await tab.screenshot({ path: resolve(import.meta.dir, "../../../../../..", process.env.SPACES_SCREENSHOTS, name) });
};
/** A server answer the test lets through later than the input that asked for it, so the browser counts its shifts. */
const gated = () => {
  let release = () => {};
  const opened = new Promise<void>((done) => {
    release = done;
  });
  return { wait: () => opened, release };
};

describe("Spaces in the Cloud app keeps its places", () => {
  for (const view of [phone, tablet]) {
    test(`${view.name}: switching to a Space keeps the head, the list's area and the bottom bar while its list loads`, async () => {
      const gate = gated();
      const { context, tab, errors } = await screen.open(view, "/pwa/spaces", {
        pages: ["/pwa/spaces"],
        apiPaths: ["/pwa/spaces/"],
        api: answers({ space: gate.wait }),
      });
      try {
        const before = await places(tab);
        await tab.locator(".k2b-app-workspace__level-switch").click();
        await tab
          .getByRole("menuitemradio", { name: /Summer fair/ })
          .or(tab.getByRole("menuitem", { name: /Summer fair/ }))
          .or(tab.getByRole("option", { name: /Summer fair/ }))
          .first()
          .click();
        await tab.locator('.spaces-pwa-space__groups[aria-busy="true"]').waitFor();
        await settled(tab);
        await recordShifts(tab);
        const loading = await places(tab);
        // past the browser's window for input, so the arriving list counts
        await tab.waitForTimeout(600);
        gate.release();
        await tab.getByText("Task 30", { exact: true }).waitFor();
        await settled(tab);
        expect(await shifts(tab)).toEqual([]);
        expect(await places(tab)).toEqual(loading);
        // the head names another list, in the same place
        expect(loading[".k2b-app-workspace__level-head"]).toBe(before[".k2b-app-workspace__level-head"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${view.name}: more rows of a status load below the ones shown, which keep their places`, async () => {
      const { context, tab, errors } = await screen.open(view, "/pwa/spaces/Space1", {
        pages: ["/pwa/spaces/Space1"],
        apiPaths: ["/pwa/spaces/"],
        api: answers(),
      });
      try {
        await tab.getByText("Task 30", { exact: true }).waitFor();
        const more = tab.getByRole("button", { name: /^Load 3 more/ });
        await more.scrollIntoViewIfNeeded();
        await settled(tab);
        const last = tab.getByText("Task 30", { exact: true });
        const before = { places: await places(tab), last: await last.boundingBox(), more: await more.boundingBox() };
        await recordShifts(tab);
        await more.click();
        await tab.getByText("Task 33", { exact: true }).waitFor();
        await settled(tab);
        expect(await shifts(tab)).toEqual([]);
        expect(await places(tab)).toEqual(before.places);
        expect(await last.boundingBox()).toEqual(before.last);
        // the first new row takes the place of the button
        expect((await tab.getByText("Task 31", { exact: true }).boundingBox())!.y).toBeGreaterThanOrEqual(before.more!.y - 1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${view.name}: a new task keeps the list in place from the quick add's opening until the server kept it`, async () => {
      const saving = gated();
      // The page brings the list; its read after the new task waits, so the test sees the task the server kept.
      const { context, tab, errors } = await screen.open(view, "/pwa/spaces/Space1", {
        pages: ["/pwa/spaces/Space1"],
        apiPaths: ["/pwa/spaces/"],
        api: answers({ create: saving.wait, space: () => new Promise(() => {}) }),
      });
      try {
        await tab.getByText("Task 30", { exact: true }).waitFor();
        await settled(tab);
        const list = await places(tab);
        // "New task" opens the quick add, or first its "+" menu, whose first entry is a blank task
        await tab.locator(".spaces-pwa-add__trigger").first().click();
        const field = tab.getByPlaceholder("What needs doing?");
        const blank = tab.getByRole("menuitem").first();
        await field.or(blank).first().waitFor();
        if (!(await field.isVisible())) await blank.click();
        await field.waitFor();
        await settled(tab);
        // the quick add takes the bottom bar's place; the head and the list's area stay
        const open = await places(tab);
        expect(open[".k2b-app-workspace__level-head"]).toBe(list[".k2b-app-workspace__level-head"]);
        await recordShifts(tab);
        await field.fill("Book the stage");
        await field.press("Enter");
        await tab.getByText("Book the stage", { exact: true }).first().waitFor();
        await settled(tab);
        const shown = await places(tab);
        await tab.waitForTimeout(600);
        saving.release();
        // the server kept it: the row's own link names its task
        await tab.locator('a[href*="Item900"]').first().waitFor();
        await settled(tab);
        expect(await shifts(tab)).toEqual([]);
        expect(await places(tab)).toEqual(shown);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${view.name}: a task opens with its head and its fields in place while the rest of it loads`, async () => {
      const reading = gated();
      const { context, tab, errors } = await screen.open(view, "/pwa/spaces/Space1", {
        pages: ["/pwa/spaces/Space1"],
        apiPaths: ["/pwa/spaces/"],
        api: answers({ task: reading.wait }),
      });
      try {
        await tab
          .getByRole("link", { name: /^Task 1\b/ })
          .first()
          .click();
        // the row's title shows at once, the rest waits for the task's own read
        await tab.locator(".spaces-pwa-task__sk").first().waitFor();
        await settled(tab);
        await recordShifts(tab);
        const head = async () =>
          tab.evaluate(() =>
            [...document.querySelectorAll(".k2b-app-workspace__level-head")]
              .map((element) => element.getBoundingClientRect())
              .filter((box) => box.width > 0)
              .map((box) => [box.x, box.y, box.width, box.height].map(Math.round).join(" ")),
          );
        const loading = await head();
        await tab.waitForTimeout(600);
        reading.release();
        await tab.getByText("Compare the offers", { exact: true }).waitFor();
        await settled(tab);
        expect(await shifts(tab)).toEqual([]);
        expect(await head()).toEqual(loading);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test(`${view.name}: a title saved against a change elsewhere keeps the field and its hint in place`, async () => {
      const saving = gated();
      const reading = gated();
      let renamed = false;
      let saves = 0;
      const read = answers();
      const { context, tab, errors } = await screen.open(view, "/pwa/spaces/Space1", {
        pages: ["/pwa/spaces/Space1"],
        apiPaths: ["/pwa/spaces/"],
        api: async (url, route) => {
          if (url.pathname === "/api/spaces/Space1/items/Item001" && route.request().method() === "PATCH") {
            saves += 1;
            await saving.wait();
            renamed = true;
            return Response.json({ code: "TITLE_CONFLICT", message: "The title changed meanwhile." }, { status: 409 });
          }
          if (url.pathname === "/pwa/spaces/Space1/Item001" && renamed) {
            await reading.wait();
            return { ...task(1), title: "Book the band" };
          }
          return read(url, route);
        },
      });
      try {
        await tab
          .getByRole("link", { name: /^Task 1\b/ })
          .first()
          .click();
        await tab.getByText("Compare the offers", { exact: true }).waitFor();
        await tab.getByRole("button", { name: /^Change title: Task 1\b/ }).click();
        const field = tab.getByRole("textbox", { name: "Title" });
        await field.waitFor();
        await settled(tab);
        const editor = () =>
          tab.evaluate(() =>
            [".spaces-pwa-task__title-edit", ".spaces-pwa-task__title-hint", ".spaces-pwa-task__props"].map((selector) => {
              const box = document.querySelector(selector)?.getBoundingClientRect();
              return box ? [box.x, box.y, box.width, box.height].map(Math.round).join(" ") : null;
            }),
          );
        const before = await editor();
        await recordShifts(tab);
        await field.fill("Book the stage");
        await field.press("Enter");
        await tab.waitForTimeout(600);
        saving.release();
        // the server refuses: the field keeps the text, the hint says why, and names the title from elsewhere once it is read
        await tab.getByText("Someone changed it meanwhile.", { exact: true }).waitFor();
        await settled(tab);
        expect(await editor()).toEqual(before);
        await shoot(tab, `spaces-pwa-title-changed-${view.width}.png`);
        await tab.waitForTimeout(600);
        reading.release();
        await tab.getByText(/Changed meanwhile to “Book the band”/).waitFor();
        await settled(tab);
        await shoot(tab, `spaces-pwa-title-changed-named-${view.width}.png`);
        expect(await shifts(tab)).toEqual([]);
        expect(await editor()).toEqual(before);
        expect(await field.inputValue()).toBe("Book the stage");
        // Leaving the field saves nothing here, so the other title can be taken also from inside it.
        await field.click();
        await tab.getByRole("button", { name: "Use the new title" }).click();
        await settled(tab);
        expect(await field.inputValue()).toBe("Book the band");
        expect(saves).toBe(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }
});

/** Where the content of the first element matching `selector` starts and ends, inside its padding. */
const contentBox = (tab: Page, selector: string) =>
  tab.evaluate((selector) => {
    const element = [...document.querySelectorAll(selector)].find((found) => found.getBoundingClientRect().width > 0);
    if (!element) return null;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      left: Math.round(box.left + Number.parseFloat(style.paddingLeft)),
      right: Math.round(box.right - Number.parseFloat(style.paddingRight)),
    };
  }, selector);

describe("an opened task keeps the edges of the part around it (#6061)", () => {
  const wide: View = { width: 1440, height: 900, touch: false, name: "1440" };

  test("390: the task ends where the list does", async () => {
    const { context, tab, errors } = await screen.open(phone, "/pwa/spaces/Space1", {
      pages: ["/pwa/spaces/Space1"],
      apiPaths: ["/pwa/spaces/"],
      api: answers(),
    });
    try {
      await tab.getByText("Task 30", { exact: true }).waitFor();
      await settled(tab);
      const list = await contentBox(tab, ".spaces-pwa-pane__scroll");
      await tab
        .getByRole("link", { name: /^Task 1\b/ })
        .first()
        .click();
      await tab.getByText("Compare the offers", { exact: true }).waitFor();
      await settled(tab);
      const opened = await contentBox(tab, ".spaces-pwa-task");
      // the list pads its column itself; the task does the same, so both keep 16 px to the screen edge
      expect(list?.right).toBe(phone.width - 16);
      expect(opened?.right).toBe(list?.right);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1440: the task keeps a 44 rem column that starts under its head", async () => {
    const { context, tab, errors } = await screen.open(wide, "/pwa/spaces/Space1", {
      pages: ["/pwa/spaces/Space1"],
      apiPaths: ["/pwa/spaces/"],
      api: answers(),
    });
    try {
      await tab
        .getByRole("link", { name: /^Task 1\b/ })
        .first()
        .click();
      await tab.getByText("Compare the offers", { exact: true }).waitFor();
      await settled(tab);
      const opened = await contentBox(tab, ".spaces-pwa-task");
      const head = await contentBox(tab, '[data-workspace-main-region="task"] > .k2b-app-workspace__level-head');
      expect(opened && opened.right - opened.left).toBe(704);
      expect(opened?.left).toBe(head?.left);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

// A phone that loses a refused task loses the person's words, so the whole way is operated here: the template's people
// show before the task goes, the refusal stays through a reload, and the correction is a new request.
describe("a new task on the phone survives a refusal (#6359, #6360, #6361)", () => {
  test("390: a template shows whom it assigns, a refused task stays after a reload and goes again once corrected", async () => {
    type Sent = { title: string; requestKey: string; assigneeIds?: string[] };
    const sent: Sent[] = [];
    const read = answers();
    const { context, tab, errors } = await screen.open(phone, "/pwa/spaces/Space1", {
      pages: ["/pwa/spaces/Space1"],
      apiPaths: ["/pwa/spaces/"],
      state: "template",
      api: async (url, route) => {
        if (url.pathname === "/api/spaces/Space1/templates/Tem001/draft")
          return {
            templateId: "Tem001",
            kind: "task",
            proposals: [],
            date: null,
            timeZone: "Europe/Berlin",
            item: { title: "", tagIds: [], assigneeIds: [colleague.id], assignCreator: false, checklist: [] },
          };
        if (url.pathname === "/api/spaces/Space1/items" && route.request().method() === "POST") {
          sent.push(route.request().postDataJSON() as Sent);
          if (sent.length === 1) return Response.json({ message: "The stage is already booked." }, { status: 400 });
          return { id: "Item900", title: sent.at(-1)!.title, deadline: null, deadlineAllDay: false, assignees: [colleague] };
        }
        return read(url, route);
      },
    });
    try {
      await tab.getByText("Task 30", { exact: true }).waitFor();
      await tab.locator(".spaces-pwa-add__trigger").first().click();
      await tab.getByRole("menuitem", { name: /Stage/ }).click();
      const field = tab.locator(".spaces-pwa-composer__field textarea");
      await field.waitFor();
      // whom the template assigns stands in the chip before the task goes
      await tab.locator(".spaces-pwa-composer__chips").getByRole("button", { name: /Robin/ }).waitFor();
      await field.fill("Book the stage");
      await field.press("Enter");

      const refused = tab.locator(".spaces-pwa-composer__outbox > li");
      await refused.getByText("The stage is already booked.", { exact: true }).waitFor();
      expect(sent).toHaveLength(1);
      expect(sent[0]!.assigneeIds).toEqual([colleague.id]);

      await tab.reload();
      await refused.getByText("The stage is already booked.", { exact: true }).waitFor();
      await settled(tab);
      if (process.env.SPACES_SCREENSHOTS)
        await tab.screenshot({
          path: resolve(import.meta.dir, "../../../../../..", process.env.SPACES_SCREENSHOTS, "phone-refused-task.png"),
        });
      // both ways out stay on the screen and are large enough to hit
      for (const name of ["Edit", "Discard"]) {
        const box = await refused.getByRole("button", { name, exact: true }).boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(phone.width);
      }
      await refused.getByRole("button", { name: "Edit", exact: true }).click();
      await field.waitFor();
      expect(await field.inputValue()).toBe("Book the stage");
      await tab.locator(".spaces-pwa-composer__chips").getByRole("button", { name: /Robin/ }).waitFor();
      await field.fill("Book the stage for noon");
      await field.press("Enter");
      await tab.getByText("Book the stage for noon", { exact: true }).first().waitFor();
      await refused.waitFor({ state: "detached" });
      expect(sent).toHaveLength(2);
      expect(sent[1]).toMatchObject({ title: "Book the stage for noon", assigneeIds: [colleague.id] });
      expect(sent[1]!.requestKey).not.toBe(sent[0]!.requestKey);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("390: a failed search for people drops the earlier matches and runs again on request", async () => {
    let reachable = false;
    const read = answers();
    const { context, tab, errors } = await screen.open(phone, "/pwa/spaces/Space1", {
      pages: ["/pwa/spaces/Space1"],
      apiPaths: ["/pwa/spaces/"],
      api: async (url, route) => {
        if (url.pathname === "/api/spaces/Space1/assignable-users") {
          if (!url.searchParams.get("search"))
            return [{ ...colleague, displayName: "Kim Muster", id: "33333333-3333-4333-8333-333333333333" }];
          return reachable ? [colleague] : Response.json({ message: "Unavailable" }, { status: 503 });
        }
        return read(url, route);
      },
    });
    try {
      await tab.getByText("Task 30", { exact: true }).waitFor();
      await tab.locator(".spaces-pwa-add__trigger").first().click();
      const field = tab.locator(".spaces-pwa-composer__field textarea");
      const blank = tab.getByRole("menuitem").first();
      await field.or(blank).first().waitFor();
      if (!(await field.isVisible())) await blank.click();
      await field.waitFor();
      await tab.locator(".spaces-pwa-composer__chips").getByRole("button", { name: "Assigned" }).click();
      const kim = tab.getByRole("option", { name: /Kim Muster/ });
      await kim.waitFor();
      await tab.getByRole("combobox", { name: "Find person" }).fill("Rob");
      await tab.getByRole("option", { name: "People could not be loaded" }).waitFor();
      expect(await kim.count()).toBe(0);
      reachable = true;
      await tab.getByRole("option", { name: "Try again" }).click();
      await tab.getByRole("option", { name: /Robin Beispiel/ }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
