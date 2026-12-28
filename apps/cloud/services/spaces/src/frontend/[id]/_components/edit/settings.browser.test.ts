import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { visibleCount } from "@k2b/ui/v2/testing";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { type Api, createScreenBrowser, layoutProblems, phone, type View, wide } from "../../../../../test/v2-screen-browser";

// A Space's settings on v2 in a real browser: one head row with its four tabs, on the phone too.
const screen = createScreenBrowser(resolve(import.meta.dir, "settings.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

test("destinations stay unread on General and load when Integrations opens, in one state that keeps its place", async () => {
  let answer!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  let reads = 0;
  const { context, tab } = await open(wide, "deferred-destinations", "/app/spaces/Space1/settings", (url) => {
    if (url.pathname.endsWith("/wormhole-destinations")) {
      reads++;
      return pending;
    }
    return undefined;
  });
  try {
    expect(reads).toBe(0);
    await tab.getByRole("link", { name: "Integrations", exact: true }).click();
    const section = tab.locator("#wormholes");
    const motif = section.locator('[data-k2-part="Empty"] [data-k2-part="Illustration"]');
    await section.getByText("No wormholes yet.", { exact: true }).waitFor();
    const before = await motif.boundingBox();
    expect(reads).toBe(1);
    expect(await section.locator("[data-k2-part=Failed]").count()).toBe(0);
    answer(Response.json([]));
    // nowhere to lead to: the same place says why, with no second state or notice beside it
    await section.getByText("You administer no other Space with a status.", { exact: true }).waitFor();
    expect(await motif.boundingBox()).toEqual(before);
    expect(await section.locator('[data-k2-part="Empty"], [data-k2-part="Notice"]').count()).toBe(1);
    expect(reads).toBe(1);
  } finally {
    answer(Response.json([]));
    await context.close();
  }
}, 60_000);

const TABS = ["General", "Workflow", "Integrations", "Access"];
const open = (view: View, state = "", address = "/app/spaces/Space1/settings", api?: Api) =>
  screen.open(view, address, {
    pages: ["/app/spaces/Space1/settings"],
    state,
    api: async (url, route) => (await api?.(url, route)) ?? (url.pathname.endsWith("/wormholes") ? [] : undefined),
  });

test("an open status editor asks before Back, Forward or a link closes it, and a declined one keeps the entries around it", async () => {
  const { context, tab, visited } = await open(wide);
  try {
    for (const name of ["Workflow", "Integrations"]) await tab.getByRole("link", { name, exact: true }).click();
    await tab.waitForURL(/tab=integrations/);
    const length = await tab.evaluate(() => {
      history.back();
      return history.length;
    });
    await tab.waitForURL(/tab=workflow/);
    await tab.getByRole("button", { name: "New status", exact: true }).click();
    const name = tab.getByRole("dialog").getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Waiting");
    const question = tab.getByRole("alertdialog", { name: "Discard changes?" });
    const kept = async () => {
      await question.waitFor();
      expect(await question.count()).toBe(1);
      await question.getByRole("button", { name: "Cancel", exact: true }).click();
      await question.waitFor({ state: "detached" });
      await tab.waitForURL(/tab=workflow/);
      expect(await name.inputValue()).toBe("Waiting");
      expect(await tab.evaluate(() => history.length)).toBe(length);
    };
    await tab.evaluate(() => history.back());
    await question.waitFor();
    // A second Back while the question is open changes nothing more.
    await tab.evaluate(() => history.back());
    await kept();
    const pages = visited.length;
    await tab.evaluate(() => {
      const link = document.createElement("a");
      link.href = "/app/spaces";
      document.getElementById("root")!.append(link);
      link.click();
      link.remove();
    });
    await kept();
    expect(visited).toHaveLength(pages);
    await tab.evaluate(() => history.forward());
    await question.getByRole("button", { name: "Discard", exact: true }).click();
    await tab.waitForURL(/tab=integrations/);
    await tab.locator("#wormholes").waitFor();
    expect(await tab.getByRole("dialog").count()).toBe(0);
    expect(await tab.evaluate(() => history.length)).toBe(length);
  } finally {
    await context.close();
  }
}, 60_000);

for (const view of [wide, phone])
  test(`${view.name}: the Wormholes notice stands as a band across its column, its sign on the band's text edge`, async () => {
    const { context, tab } = await open(view, "last-wormhole", "/app/spaces/Space1/settings?tab=integrations", (url) =>
      url.pathname.endsWith("/wormhole-destinations") ? [] : undefined,
    );
    try {
      const notice = tab.locator('#wormholes .k2-notice[data-tone="note"]');
      await notice.waitFor();
      const found = await notice.evaluate((element) => {
        const column = element.closest("#wormholes")!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return {
          // a band in a ported column (the library's port contract): its tint across the column, no line, its sign
          // on its own text edge inside the tint
          left: Math.abs(box.left - column.left),
          right: Math.abs(column.right - box.right),
          line: getComputedStyle(element).borderBottomWidth,
          sign: element.querySelector(":scope > .k2-icon")!.getBoundingClientRect().left - box.left,
        };
      });
      expect(found.left).toBeLessThanOrEqual(1);
      expect(found.right).toBeLessThanOrEqual(1);
      expect(found.line).toBe("0px");
      expect(found.sign).toBeGreaterThanOrEqual(8);
      expect(await layoutProblems(tab)).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

// What stands under a setting's value (its state, its deeds) starts on the value's column and keeps its own width: the
// token's deeds stood in a Bar, 20 px in and over a line, and the column stretched every chip to a band.
for (const view of [wide, phone])
  for (const locale of ["en", "de"])
    for (const state of ["", "github-token"])
      test(`${view.name} ${locale}${state ? " with a token" : ""}: the GitHub token's field, state and deeds start on one edge`, async () => {
        const { context, tab } = await screen.open(view, "/app/spaces/Space1/settings?tab=integrations", {
          pages: ["/app/spaces/Space1/settings"],
          locale,
          state,
          api: (url) => (/\/wormhole(s|-destinations)$/.test(url.pathname) ? [] : undefined),
        });
        try {
          const found = await tab.locator("#github").evaluate((section) => {
            const box = (element: Element) => element.getBoundingClientRect();
            const column = box(section.querySelector('[data-k2-part="Field.Beside"]')!);
            const under = [...section.querySelectorAll('[data-k2-part="Chip"], [data-k2-part="Button"]')].map(box);
            return {
              label: box(section.querySelector(".k2-field-label")!).left - box(section.querySelector(".k2-sh h2")!).left,
              field: box(section.querySelector('[data-k2-part="Input"]')!).left - column.left,
              // each line under the field: its first thing's distance from the column, and whether everything fits in it
              starts: [...new Set(under.map((one) => Math.round(one.top + one.height / 2)))].map(
                (middle) =>
                  Math.min(...under.filter((one) => Math.round(one.top + one.height / 2) === middle).map((one) => one.left)) - column.left,
              ),
              whole: under.every((one) => one.left >= column.left - 1 && one.right <= column.right + 1),
              chip: box(section.querySelector('[data-k2-part="Chip"]')!).width / column.width,
              lines: [...section.querySelectorAll('[data-k2-part="Field.Beside"] *')].filter(
                (element) =>
                  element.getBoundingClientRect().width > 200 &&
                  Number.parseFloat(getComputedStyle(element).borderBottomWidth) > 0 &&
                  !element.closest('[data-k2-part="Input"]'),
              ).length,
            };
          });
          expect(Math.abs(found.label)).toBeLessThanOrEqual(1);
          expect(Math.abs(found.field)).toBeLessThanOrEqual(1);
          for (const start of found.starts) expect(Math.abs(start)).toBeLessThanOrEqual(1);
          expect(found.whole).toBe(true);
          expect(found.chip).toBeLessThan(0.6);
          expect(found.lines).toBe(0);
          expect(await layoutProblems(tab)).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

for (const view of [wide, phone])
  test(`${view.name}: what a value was before its change stays a chip under it`, async () => {
    const { context, tab } = await open(view, "", "/app/spaces/Space1/settings?tab=general");
    try {
      await tab.getByRole("textbox", { name: "Name" }).fill("Planning 2027");
      const chip = tab.locator('#identity [data-k2-part="Setting"] [data-k2-part="Chip"]');
      await chip.waitFor();
      const found = await chip.evaluate((element) => {
        const column = element.closest('[data-k2-part="Setting"]')!.querySelector('[data-k2-part="Input"]')!.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return { start: Math.abs(box.left - column.left), part: box.width / column.width };
      });
      expect(found.start).toBeLessThanOrEqual(1);
      expect(found.part).toBeLessThan(0.8);
    } finally {
      await context.close();
    }
  }, 60_000);

describe("a Space's settings on v2", () => {
  for (const view of [wide, phone])
    for (const state of ["", "worst"])
      test(`${view.name}${state ? " worst case" : ""}: the settings tabs share one head row and the v2 rules hold`, async () => {
        const { context, tab } = await open(view, state);
        try {
          const head = tab.locator('[data-slot="head"] [data-k2-part="Bar"]').first();
          const links = head.getByRole("navigation", { name: "Space settings" }).getByRole("link");
          expect(await links.first().textContent()).toContain("General");
          expect(await head.locator('a[aria-current="page"]').first().textContent()).toContain("General");
          if (view === wide) expect(await links.evaluateAll((all) => all.map((link) => link.textContent?.trim()))).toEqual(TABS);
          await head.getByRole("link", { name: "Workflow" }).waitFor();
          expect(await tab.locator('[data-k2-part="Pane"] nav').count()).toBe(0);
          expect(await layoutProblems(tab)).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  // The Space's colour is one of the Space colours (#4678 `custom={false}`): the row of swatches alone, named by its
  // field, whole on the screen; no code field and no picker of an own colour. The harness Space keeps an own colour from
  // before (#22c55e, none of the swatches): no swatch is chosen, nothing is a draft, and a key press picks one as a draft.
  for (const view of [wide, phone])
    test(`${view.name}: the Space's colour is the row of its swatches alone, picked by keys as a draft`, async () => {
      const { context, tab } = await open(view, "", "/app/spaces/Space1/settings?tab=general");
      try {
        const list = tab.getByRole("listbox", { name: "Color" });
        expect(await tab.getByText("Marks the Space, its board and its calendar entries.").count()).toBe(0);
        expect(await visibleCount(list.getByRole("option"))).toBe(10);
        expect(await tab.getByRole("textbox", { name: "Colour code" }).count()).toBe(0);
        expect(await tab.getByRole("button", { name: "Pick a colour" }).count()).toBe(0);
        for (const box of await list.getByRole("option").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON())))
          expect(box.left >= 0 && box.right <= view.width).toBe(true);
        // square swatches with a 7 px radius (#4687, spaces-v2-mockup v7), and the Space's mark in the colour before them
        // (#4687 `preview`), centred on their row
        expect(
          await list
            .getByRole("option")
            .first()
            .evaluate((option) => getComputedStyle(option).borderRadius),
        ).toBe("7px");
        const mark = tab.locator('[data-k2-part="ColorInput"] [data-k2-part="Mark"]');
        const [markBox, firstBox] = [await mark.boundingBox(), await list.getByRole("option").first().boundingBox()];
        expect(markBox && firstBox && markBox.x + markBox.width <= firstBox.x).toBe(true);
        expect(markBox && firstBox && Math.abs(markBox.y + markBox.height / 2 - (firstBox.y + firstBox.height / 2)) <= 1).toBe(true);
        const chosen = list.locator('[role="option"][aria-selected="true"]');
        expect(await chosen.count()).toBe(0);
        // nothing to save yet: no unsaved bar (#4654); a picked colour is one change in it
        const bar = tab.locator('[data-k2-part="UnsavedBar"]');
        expect(await bar.count()).toBe(0);
        await list.getByRole("option").first().focus();
        await tab.keyboard.press("ArrowRight");
        await tab.keyboard.press("Enter");
        await bar.getByText("1 change", { exact: true }).waitFor();
        expect(await bar.getByRole("button", { name: "Save" }).isEnabled()).toBe(true);
        expect(await chosen.getAttribute("aria-label")).toBe("Colour #6366f1");
        expect(await layoutProblems(tab)).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // Each person makes and renews their own calendar address, so reading the Space is enough; nothing makes one unasked.
  for (const view of [wide, phone])
    test(`${view.name}: someone who only reads the Space makes their calendar address, and renews it after a question`, async () => {
      const asked: string[] = [];
      const { context, tab } = await open(view, "reader", "/app/spaces/Space1/settings?tab=integrations", (url, route) => {
        if (route.request().method() !== "POST") return undefined;
        asked.push(url.pathname);
        if (asked.length === 1) return Response.json({}, { status: 503 });
        return { icalToken: url.pathname.endsWith("/regenerate-ical-token") ? "address-after" : "address-before" };
      });
      try {
        const section = tab.locator("#calendar");
        await section.getByText("You have no address for the calendar subscription yet.", { exact: true }).waitFor();
        await section.getByText(/The address is personal: .* do not pass it on\./).waitFor();
        expect(asked).toEqual([]);
        expect(await layoutProblems(tab)).toEqual([]);
        const create = section.getByRole("button", { name: "Create address", exact: true });
        // A failure says so and leaves the way to try again.
        await create.click();
        await tab.getByText("Creating the calendar address failed. Try again.", { exact: true }).waitFor();
        await create.click();
        await section.getByText("https://cloud.example.test/api/spaces/calendar/ical/address-before.ics").first().waitFor();
        expect(await create.count()).toBe(0);
        const renew = section.getByRole("button", { name: "Renew address", exact: true });
        const question = tab.getByRole("alertdialog");
        await renew.click();
        await question.getByText(/Your current address stops working at once/).waitFor();
        await question.getByRole("button", { name: "Cancel", exact: true }).click();
        await question.waitFor({ state: "detached" });
        expect(asked).toHaveLength(2);
        await renew.click();
        await question.getByRole("button", { name: "Renew address", exact: true }).click();
        await section.getByText("https://cloud.example.test/api/spaces/calendar/ical/address-after.ics").first().waitFor();
        expect(await section.getByText(/address-before/).count()).toBe(0);
        expect(asked).toEqual([
          "/api/spaces/Space1/ical-token",
          "/api/spaces/Space1/ical-token",
          "/api/spaces/Space1/regenerate-ical-token",
        ]);
        expect(await layoutProblems(tab)).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // The empty state leaves with its button, so the focus goes on to the copy button of the address; a person who points
  // sees no ring they did not have. Without the setting for the public address, the address is the one of the page.
  for (const view of [wide, phone])
    test(`${view.name}: the focus stays in the calendar section while an address is made and renewed, and the address copies`, async () => {
      for (const { state, key } of [
        { state: "reader", key: true },
        { state: "no-public-address", key: false },
      ]) {
        let asked = 0;
        let answer = () => {};
        const { context, tab } = await open(view, state, "/app/spaces/Space1/settings?tab=integrations", async (url, route) => {
          if (route.request().method() !== "POST") return undefined;
          asked++;
          await new Promise<void>((resolve) => {
            answer = resolve;
          });
          if (asked === 1 || asked === 3) return Response.json({}, { status: 503 });
          return { icalToken: url.pathname.endsWith("/regenerate-ical-token") ? "address-after" : "address-before" };
        });
        try {
          await tab.evaluate(() => {
            const copied: string[] = [];
            Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void copied.push(text) } });
            Object.assign(window, { copied });
          });
          const section = tab.locator("#calendar");
          const button = (name: string) => section.getByRole("button", { name, exact: true });
          const copy = button("Copy: iCal address");
          const focus = () =>
            tab.evaluate(() => {
              const at = document.activeElement;
              return { on: at?.getAttribute("aria-label") ?? at?.textContent ?? "", ring: at?.matches(":focus-visible") ?? false };
            });
          const press = async (target: ReturnType<typeof button>) => {
            if (!key) return target.click();
            await target.focus();
            await tab.keyboard.press("Enter");
          };
          // Not every browser gives a clicked button the focus, so with the mouse only the ring counts.
          const focusOn = async (name: string) =>
            expect(await focus()).toEqual(key ? { on: name, ring: true } : { on: expect.any(String), ring: false });
          /** Lets the server answer the running request, once the page has sent it. */
          const settle = async (count: number, said: string) => {
            while (asked < count) await tab.waitForTimeout(10);
            answer();
            await tab.getByText(said, { exact: true }).first().waitFor();
          };
          const url = (token: string) =>
            `${state === "reader" ? "https://cloud.example.test" : new URL(tab.url()).origin}/api/spaces/calendar/ical/${token}.ics`;
          const copies = async (token: string) => {
            await section.getByText(url(token)).first().waitFor();
            await copy.click();
            expect(await tab.evaluate(() => (window as unknown as { copied: string[] }).copied.at(-1))).toBe(url(token));
          };

          await press(button("Create address"));
          await settle(1, "Creating the calendar address failed. Try again.");
          await focusOn("Create address");
          await press(button("Create address"));
          await settle(2, "Calendar address created");
          await focusOn("Copy: iCal address");
          await copies("address-before");

          const renew = async (count: number, said: string) => {
            await press(button("Renew address"));
            await press(tab.getByRole("alertdialog").getByRole("button", { name: "Renew address", exact: true }));
            await settle(count, said);
            await focusOn("Renew address");
          };
          await renew(3, "Renewing the calendar address failed. The current one still works. Try again.");
          await renew(4, "Calendar address renewed");
          await copies("address-after");
        } finally {
          answer();
          await context.close();
        }
      }
    }, 60_000);

  // Unsaved changes of General float in the settings' one UnsavedBar (#4654, the frame's "1 change not saved"): it
  // comes with the first change, Discard brings the stored values back, Save stores them and the bar goes. Leaving the
  // page asks once. A tab change preserves the draft.
  for (const view of [wide, phone])
    test(`${view.name}: the unsaved bar counts General's changes, discards and saves them, and asks once before they go`, async () => {
      const sent: unknown[] = [];
      const { context, tab } = await open(view, "", "/app/spaces/Space1/settings?tab=general", (url, route) => {
        if (url.pathname !== "/api/spaces/Space1" || route.request().method() !== "PATCH") return undefined;
        const body = route.request().postDataJSON() as { name: string; description: string | null; color: string };
        sent.push(body);
        return { id: "Space1", icalToken: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-11-29T10:00:00.000Z", ...body };
      });
      try {
        const bar = tab.locator('[data-k2-part="UnsavedBar"]');
        const name = tab.getByRole("textbox", { name: "Name" });
        expect(await bar.count()).toBe(0);
        await name.fill("Planning 2027");
        await bar.getByText("1 change", { exact: true }).waitFor();
        expect(await layoutProblems(tab)).toEqual([]);
        // leaving the page with the change asks the browser's question
        const leaving = () =>
          tab.evaluate(() => {
            const event = new Event("beforeunload", { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
          });
        expect(await leaving()).toBe(true);
        await tab.getByRole("link", { name: "Workflow" }).click();
        await tab.getByRole("link", { name: "Access" }).click();
        await tab.locator("section#access").waitFor();
        await tab.getByRole("link", { name: "General" }).click();
        expect(await name.inputValue()).toBe("Planning 2027");
        expect(await tab.getByRole("alertdialog").count()).toBe(0);
        // Discard: the stored name again, no bar, nothing to protect
        await bar.getByRole("button", { name: "Discard" }).click();
        await bar.waitFor({ state: "detached" });
        expect(await name.inputValue()).toBe("Planning");
        expect(await leaving()).toBe(false);
        // Save: stored, the bar goes
        await name.fill("Planning 2027");
        await bar.getByRole("button", { name: "Save" }).click();
        await bar.waitFor({ state: "detached" });
        expect(sent).toEqual([{ name: "Planning 2027", description: "Team work", color: "#22c55e" }]);
        expect(await name.inputValue()).toBe("Planning 2027");
      } finally {
        await context.close();
      }
    }, 60_000);

  // The deeds that cannot be undone stand inside one danger zone (#4679 `DangerZone`) at the end of General, its section
  // still the address `#danger`: a row with its title, its sentence and its button; the button still asks first.
  for (const view of [wide, phone])
    test(`${view.name}: deleting the Space stands inside the danger zone and asks first`, async () => {
      const { context, tab } = await open(view, "", "/app/spaces/Space1/settings?tab=general#danger");
      try {
        const zone = tab.locator("#danger").getByRole("group", { name: "Danger zone" });
        expect(await zone.getAttribute("data-k2-part")).toBe("DangerZone");
        // the row names what deleting takes away, as the mockup does
        const line = "Deletes 41 open and 318 done items, 12 tags, 2 templates, and every comment. This cannot be undone.";
        expect(await zone.getByText(line).count()).toBe(1);
        const remove = zone.getByRole("button", { name: "Delete Space" });
        expect(await remove.count()).toBe(1);
        expect(await tab.getByRole("button", { name: "Delete Space" }).count()).toBe(1);
        const [frame, button] = [await zone.boundingBox(), await remove.boundingBox()];
        expect(frame && button && button.x >= frame.x && button.x + button.width <= frame.x + frame.width).toBe(true);
        expect(await layoutProblems(tab)).toEqual([]);
        await remove.click();
        const question = tab.getByRole("alertdialog").or(tab.getByRole("dialog"));
        await question
          .getByText(/Planning/)
          .first()
          .waitFor();
        await question.getByRole("button", { name: "Cancel" }).click();
        await question.waitFor({ state: "detached" });
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name}: a linked access page lines up its groups and people with the search`, async () => {
      const { context, tab } = await open(view, "sharing", "/app/spaces/Space1/settings?tab=access", (url) =>
        url.pathname.endsWith("/entities") ? { items: [], pagination: { total: 0 } } : undefined,
      );
      try {
        const panel = tab.locator("#access");
        await panel.getByText("Team Messe", { exact: true }).waitFor();
        await settled(tab);
        const geometry = await panel.evaluate((root) => {
          const field = root.querySelector(".k2-input")!;
          const left = (el: Element) => el.getBoundingClientRect().left;
          return Array.from(root.querySelectorAll(".sp-edge .k2-sh > :first-child"), (heading) => [
            heading.tagName,
            getComputedStyle(heading).fontSize,
            left(heading) - left(field),
          ]).slice(0, 2);
        });
        expect(geometry).toEqual([
          ["H3", "12px", 0],
          ["H3", "12px", 0],
        ]);
        // the editor keeps the text edge of its section on both sides
        const [title, field, frame] = [
          await panel.getByRole("heading", { name: "People and groups" }).boundingBox(),
          await panel.locator(".k2-input").first().boundingBox(),
          await panel.boundingBox(),
        ];
        expect(field!.x).toBeCloseTo(title!.x, 0);
        expect(frame!.x + frame!.width - (field!.x + field!.width)).toBeCloseTo(field!.x - frame!.x, 0);
        expect(await panel.getByText("Person", { exact: true }).count()).toBe(0);
        expect(await panel.getByText("Group", { exact: true }).count()).toBe(0);
        expect(await layoutProblems(tab)).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // Every tab, with a draft where a tab has a form, so its save bar shows: the v2 rules hold, and no two lines stand
  // close together at one edge (the line under Save stood 8 px under the section's own end line in v5). Until #4642
  // lets the layout measurement find lines close together, this test finds them itself.
  for (const view of [wide, phone])
    for (const id of ["general", "workflow", "integrations", "access"])
      test(`${view.name} ?tab=${id}: one line at each edge, also with a draft, and the v2 rules hold`, async () => {
        const { context, tab } = await open(view, "", `/app/spaces/Space1/settings?tab=${id}`);
        try {
          if (id === "general") {
            await tab.getByRole("textbox", { name: "Name" }).fill("Planning 2027");
            await tab.getByRole("button", { name: "Save" }).waitFor();
          }
          const lines = await tab.locator('[data-k2-part="Pane"]').evaluate((pane) => {
            const found: { y: number; left: number; right: number; what: string }[] = [];
            for (const element of pane.querySelectorAll<HTMLElement>("*")) {
              const style = getComputedStyle(element);
              if (style.display === "none" || style.borderBottomStyle === "none" || Number.parseFloat(style.borderBottomWidth) === 0)
                continue;
              const box = element.getBoundingClientRect();
              if (box.width < 200 || box.height === 0) continue;
              found.push({
                y: Math.round(box.bottom),
                left: box.left,
                right: box.right,
                what: `${element.tagName.toLowerCase()}.${element.className}`,
              });
            }
            return found;
          });
          const close = lines.flatMap((one, index) =>
            lines
              .slice(index + 1)
              .filter((other) => Math.abs(other.y - one.y) > 0 && Math.abs(other.y - one.y) < 16)
              .filter((other) => Math.min(one.right, other.right) - Math.max(one.left, other.left) > 100)
              .map((other) => `${one.what} at ${one.y} and ${other.what} at ${other.y}`),
          );
          expect(close).toEqual([]);
          expect(await layoutProblems(tab)).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
});

for (const view of [wide, phone])
  test(`${view.name}: a failed status save stays in the dialog with its values and a single retry toast`, async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const sent: { name: string }[] = [];
    const { context, tab } = await open(view, "", "/app/spaces/Space1/settings?tab=workflow", (url, route) => {
      if (!url.pathname.endsWith("/columns") || route.request().method() !== "POST") return undefined;
      sent.push(route.request().postDataJSON());
      return sent.length === 1 ? pending : Response.json({ message: "Refused again" }, { status: 500 });
    });
    try {
      await tab.getByRole("button", { name: "New status", exact: true }).click();
      const dialog = tab.getByRole("dialog", { name: "New status" });
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Ready to ship");
      const save = dialog.getByRole("button", { name: "Create status", exact: true });
      await save.click();
      await save.locator('xpath=self::*[@aria-busy="true"]').waitFor();
      expect(await dialog.getByRole("button", { name: "Cancel", exact: true }).isDisabled()).toBe(true);
      await tab.keyboard.press("Escape");
      expect(await dialog.count()).toBe(1);
      expect(await dialog.getByRole("textbox", { name: "Name", exact: true }).inputValue()).toBe("Ready to ship");
      finish(Response.json({ message: "Status refused" }, { status: 500 }));
      await tab.getByText("Status refused", { exact: true }).waitFor();
      expect(await tab.getByText("Status refused", { exact: true }).count()).toBe(1);
      expect(await dialog.getByRole("textbox", { name: "Name", exact: true }).inputValue()).toBe("Ready to ship");
      expect(await tab.getByRole("button", { name: "Try again", exact: true }).count()).toBe(1);
      // what the person types after the failure is what Retry sends: nothing newer is overwritten
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Shipped");
      await tab.getByRole("button", { name: "Try again", exact: true }).click();
      await tab.getByText("Refused again", { exact: true }).waitFor();
      expect(sent.map((body) => body.name)).toEqual(["Ready to ship", "Shipped"]);
      expect(await dialog.getByRole("textbox", { name: "Name", exact: true }).inputValue()).toBe("Shipped");
      // once the dialog is cancelled, its save is over: Retry sends nothing and says so
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      await tab.getByRole("button", { name: "Try again", exact: true }).click();
      await tab.getByText("This cannot be tried again here now.", { exact: true }).waitFor();
      expect(sent).toHaveLength(2);
    } finally {
      finish(Response.json({}));
      await context.close();
    }
  }, 60_000);

for (const first of ["save", "retry"] as const)
  test(`what is typed while a status is saved stays open as an edit of it (${first})`, async () => {
    const sent: { method: string; path: string; name: string }[] = [];
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const { context, tab } = await open(wide, "", "/app/spaces/Space1/settings?tab=workflow", (url, route) => {
      const method = route.request().method();
      if (!/\/columns(\/|$)/.test(url.pathname) || (method !== "POST" && method !== "PATCH")) return undefined;
      sent.push({ method, path: url.pathname, name: route.request().postDataJSON().name });
      if (first === "retry" && sent.length === 1) return Response.json({ message: "Status refused" }, { status: 500 });
      return sent.length === (first === "retry" ? 2 : 1) ? pending : Response.json({ id: "Col009" });
    });
    try {
      await tab.getByRole("button", { name: "New status", exact: true }).click();
      const dialog = tab.getByRole("dialog");
      const name = dialog.getByRole("textbox", { name: "Name", exact: true });
      await name.fill("A");
      await dialog.getByRole("button", { name: "Create status", exact: true }).click();
      if (first === "retry") {
        const retry = tab.getByRole("button", { name: "Try again", exact: true });
        await retry.waitFor();
        await name.fill("B");
        await retry.click();
      }
      await dialog.locator('[aria-busy="true"]').waitFor();
      await name.fill("C");
      finish(Response.json({ id: "Col009" }));
      // the dialog now edits the status that was made: saving again makes no second one
      const save = dialog.getByRole("button", { name: "Save", exact: true });
      await save.waitFor();
      expect(await name.inputValue()).toBe("C");
      await save.click();
      await dialog.waitFor({ state: "detached" });
      expect(sent.at(-1)).toMatchObject({ method: "PATCH", path: expect.stringMatching(/\/columns\/Col009$/), name: "C" });
      expect(sent.map((call) => call.name)).toEqual(first === "retry" ? ["A", "B", "C"] : ["A", "C"]);
    } finally {
      finish(Response.json({}));
      await context.close();
    }
  }, 60_000);

test("a colour picked while a wormhole is saved stays open as an edit of it", async () => {
  const sent: { method: string; path: string; color: string }[] = [];
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const { context, tab } = await open(wide, "wormholes", "/app/spaces/Space1/settings?tab=integrations", (url, route) => {
    const method = route.request().method();
    if (!/\/wormholes(\/|$)/.test(url.pathname) || (method !== "POST" && method !== "PATCH")) return undefined;
    sent.push({ method, path: url.pathname, color: route.request().postDataJSON().color.toLowerCase() });
    return sent.length === 1 ? pending : Response.json({ id: "Worm09" });
  });
  try {
    await tab.getByRole("button", { name: "New wormhole", exact: true }).click();
    const dialog = tab.getByRole("dialog");
    await dialog.getByRole("button", { name: "Create wormhole", exact: true }).click();
    await dialog.locator('[aria-busy="true"]').waitFor();
    await dialog.getByRole("option", { name: /#ef4444/i }).click();
    finish(Response.json({ id: "Worm09" }));
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await save.waitFor();
    await save.click();
    await dialog.waitFor({ state: "detached" });
    expect(sent).toMatchObject([
      { method: "POST", color: "#6366f1" },
      { method: "PATCH", path: expect.stringMatching(/\/wormholes\/Worm09$/), color: "#ef4444" },
    ]);
  } finally {
    finish(Response.json({}));
    await context.close();
  }
}, 60_000);

test("a wormhole save keeps its dialog through Escape, then reports a failure beside the entered values", async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const sent: { color: string }[] = [];
  const { context, tab } = await open(wide, "wormholes", "/app/spaces/Space1/settings?tab=integrations", (url, route) => {
    if (!url.pathname.endsWith("/wormholes") || route.request().method() !== "POST") return undefined;
    sent.push(route.request().postDataJSON());
    return sent.length === 1 ? pending : Response.json({ message: "Refused again" }, { status: 500 });
  });
  try {
    await tab.getByRole("button", { name: "New wormhole", exact: true }).click();
    const dialog = tab.getByRole("dialog", { name: "New wormhole" });
    const save = dialog.getByRole("button", { name: "Create wormhole", exact: true });
    await save.click();
    await save.locator('xpath=self::*[@aria-busy="true"]').waitFor();
    expect(await dialog.getByRole("button", { name: "Cancel", exact: true }).isDisabled()).toBe(true);
    await tab.keyboard.press("Escape");
    expect(await dialog.count()).toBe(1);
    finish(Response.json({ message: "Wormhole refused" }, { status: 500 }));
    await tab.getByText("Wormhole refused", { exact: true }).waitFor();
    expect(await dialog.count()).toBe(1);
    expect(await dialog.getByRole("button", { name: "Cancel", exact: true }).isEnabled()).toBe(true);
    // a colour picked after the failure is what Retry sends
    await dialog.getByRole("option", { name: /#ef4444/i }).click();
    await tab.getByRole("button", { name: "Try again", exact: true }).click();
    await tab.getByText("Refused again", { exact: true }).waitFor();
    expect(sent.map((body) => body.color.toLowerCase())).toEqual(["#6366f1", "#ef4444"]);
  } finally {
    finish(Response.json({}));
    await context.close();
  }
}, 60_000);

// #5130: the page brings the first destinations alone; the Space field finds the others on the server, and a found
// Space brings its statuses with it.
test("the destination field finds a Space beyond the first ones on the server and takes its statuses", async () => {
  const asked: string[] = [];
  const sent: { targetColumnId: string }[] = [];
  const nightShift = {
    spaceId: "Space7",
    spaceName: "Night shift",
    spaceColor: "#3b82f6",
    columns: [{ id: "Col077", spaceId: "Space7", name: "Arrivals", color: null, rank: "1024", isDone: false }],
  };
  const { context, tab } = await open(wide, "wormholes", "/app/spaces/Space1/settings?tab=integrations", (url, route) => {
    if (url.pathname.endsWith("/wormhole-destinations")) {
      asked.push(url.searchParams.get("q") ?? "");
      return url.searchParams.get("q") === "night" ? [nightShift] : [];
    }
    if (!url.pathname.endsWith("/wormholes") || route.request().method() !== "POST") return undefined;
    sent.push(route.request().postDataJSON());
    return Response.json({ id: "Worm07" });
  });
  try {
    await tab.getByRole("button", { name: "New wormhole", exact: true }).click();
    const dialog = tab.getByRole("dialog", { name: "New wormhole" });
    // The Space field is one closed line with the field edges of the status below it, as a select (#6045 review);
    // its suggestions float over the dialog, which keeps its height.
    const space = dialog.locator('[data-k2-part="Combobox"]');
    const status = dialog.locator('[data-k2-part="Select"]');
    await settled(tab);
    const [spaceBox, statusBox, before] = await Promise.all([space.boundingBox(), status.boundingBox(), dialog.boundingBox()]);
    expect(spaceBox && statusBox && [spaceBox.x, spaceBox.width, spaceBox.height]).toEqual(
      statusBox && [statusBox.x, statusBox.width, statusBox.height],
    );
    await dialog.getByRole("combobox", { name: "Destination Space" }).fill("night");
    await tab.getByRole("option", { name: /Night shift/ }).click();
    await settled(tab);
    expect(asked).toContain("night");
    expect(await dialog.boundingBox()).toEqual(before);
    await dialog.getByText("Arrivals", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Create wormhole", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    expect(sent.map((body) => body.targetColumnId)).toEqual(["Col077"]);
  } finally {
    await context.close();
  }
}, 60_000);

for (const width of [768, 1024])
  test(`settings keep legible labels at ${width}px`, async () => {
    const { tab, context } = await open({ ...wide, width });
    try {
      const labels = await tab
        .locator("#identity .k2-field-label")
        .evaluateAll((entries) => entries.map((el) => el.clientWidth >= 100 && el.scrollWidth <= el.clientWidth + 1));
      expect(labels).toEqual([true, true, true]);
      expect(await layoutProblems(tab)).toEqual([]);
    } finally {
      await context.close();
    }
  });

test("a failed refresh after adding a status offers the same read again", async () => {
  let reads = 0;
  const { tab, context } = await open(wide, "", "/app/spaces/Space1/settings?tab=workflow", (url, route) => {
    if (url.pathname.endsWith("/columns") && route.request().method() === "POST") return Response.json({ id: "Col009" });
    if (url.pathname.endsWith("/settings-context")) return Response.json({ message: "Read " + ++reads }, { status: 500 });
    return undefined;
  });
  try {
    await tab.getByRole("button", { name: "New status", exact: true }).click();
    const dialog = tab.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Proofread");
    await dialog.getByRole("button", { name: "Create status", exact: true }).click();
    const notice = tab.locator('[data-k2-part="Notice"]', { hasText: "Failed to load Space settings" });
    await notice.getByRole("button", { name: "Retry", exact: true }).click();
    await notice.waitFor();
    expect(reads).toBe(2);
  } finally {
    await context.close();
  }
}, 60000);
