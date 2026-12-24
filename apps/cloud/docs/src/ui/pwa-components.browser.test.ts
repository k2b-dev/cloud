import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { describeV2Page, measureV2Layout, visibleCount } from "../../../../../packages/ui/src/v2/testing";
import { settled } from "../../../../../packages/ui/test/browser";
import directory from "../../assets/pwa/catalog.json" with { type: "json" };
import { button, type Page, pwaFixture } from "./pwa-fixture";

const open = pwaFixture();
declare const axe: {
  run: (root: Document, options: { runOnly: string[] }) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }>;
};
const tap = (page: Page, name: string) => button(page, name).tap();
type Target = ReturnType<typeof button>;
async function sample(page: Page, slug: string) {
  const entry = directory.catalog.find((item) => item.slug === slug);
  if (!entry) throw new Error("Missing component " + slug);
  await page.evaluate((value) => {
    location.hash = value;
  }, slug);
  await page.locator("#demo-" + entry.id + " #pageTitle").waitFor();
  expect(await page.locator("#pageTitle").innerText()).toBe(entry.title);
  await settled(page);
}

// A 48 px button in a clipped 36 px toolbar is still only a 36 px target. Include
// transparent inputs, stretched sort buttons and the native labels of checkboxes.
async function hitArea(control: Target) {
  const missed = await control.evaluate((el) => {
    const label = el.closest("label");
    const rect = (label ?? el).getBoundingClientRect();
    const cx = rect.left + rect.width / 2,
      cy = rect.top + rect.height / 2;
    return [
      [-23, 0],
      [23, 0],
      [0, -23],
      [0, 23],
    ].filter(([dx, dy]) => {
      const hit = document.elementFromPoint(cx + dx, cy + dy);
      return !el.contains(hit) && !label?.contains(hit);
    });
  });
  expect(missed).toEqual([]);
}

for (const [width, height] of [
  [320, 660],
  [820, 1180],
]) {
  test(
    "Each iPad catalog target uses a real workspace and fits at " + width + " px",
    () =>
      open("showcase.html#list", width, height, async (page) => {
        for (const entry of directory.catalog) {
          await sample(page, entry.slug);
          expect(await describeV2Page(page, "#view")).toContain("Workspace");
          const layout = await measureV2Layout(page, { root: "#view", columns: "[data-k2-column],.k2-dialog,.k2-pop" });
          expect(layout.problems.map((note) => entry.slug + " " + note)).toEqual([]);
          await hitArea(button(page, "Open menu"));
          switch (entry.slug) {
            case "list":
              await hitArea(button(page, "Filter"));
              await hitArea(page.getByRole("searchbox"));
              break;
            case "table":
              if (width >= 480) {
                await hitArea(page.getByRole("checkbox", { name: "Select all available items" }));
                await hitArea(page.getByRole("button", { name: "Item", exact: true }));
              }
              break;
            case "qrscanner":
              await hitArea(button(page, "Admit Ada Kern"));
              break;
            case "choice":
              await hitArea(page.getByRole("radio", { name: "Clear", exact: true }));
              break;
            case "segmentedcontrol":
              await hitArea(page.getByRole("radio", { name: "All" }));
              break;
            case "empty-loading":
              await hitArea(button(page, "Retry"));
              break;
            case "disclosure":
              await hitArea(button(page, "History"));
              break;
          }
        }
      }),
    120_000,
  );
}

test("the menu keeps the pane accessible and Escape returns to its trigger without clearing the selection", async () => {
  await open("showcase.html#list", 390, 844, async (page) => {
    const row = page.getByRole("checkbox", { name: "Lina Vogt", exact: true });
    await row.check();
    const menu = button(page, "Open menu");
    await menu.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Menu" });
    await dialog.waitFor();
    await settled(page);
    await page.addScriptTag({ path: Bun.resolveSync("axe-core/axe.min.js", resolve(import.meta.dir, "../../../../../packages/ui")) });
    const issues = await page.evaluate(async () => {
      const { violations } = await axe.run(document, { runOnly: ["scrollable-region-focusable", "aria-dialog-name"] });
      return violations.map(({ id, nodes }) => [id, nodes.map((node) => node.target)]);
    });
    expect(issues).toEqual([]);
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await settled(page);
    expect(await menu.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await row.isChecked()).toBe(true);
  });
}, 35_000);

test(
  "A list has no decoder or signing imports at startup and keeps the selected person on Back",
  () =>
    open("showcase.html#list", 390, 844, async (page) => {
      const row = page.getByRole("checkbox", { name: "Lina Vogt" });
      await row.waitFor();
      expect(
        await page.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .map((e) => e.name)
            .filter((url) => /signature|scanner|decoder|pdf[-.]|openjpeg|worker|jbig2/i.test(url)),
        ),
      ).toEqual([]);
      await row.press("Space");
      await button(page, "Details for Lina Vogt").press("Enter");
      await page.getByText("Team member").waitFor();
      await page.setViewportSize({ width: 1180, height: 820 });
      await tap(page, "Back");
      await row.waitFor();
      await settled(page);
      expect(await row.isChecked()).toBe(true);
      expect(await button(page, "Details for Lina Vogt").evaluate((el) => el === document.activeElement)).toBe(true);
      await tap(page, "Review");
      await page.getByRole("dialog", { name: "Selected people" }).getByText("Lina Vogt").waitFor();
      await tap(page, "Done");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await tap(page, "Filter");
      await page.getByRole("checkbox", { name: "Design" }).check();
      await tap(page, "Apply");
      await page.getByText("5 people · Design").waitFor();
      expect(await row.isChecked()).toBe(false);
      const search = page.getByRole("searchbox");
      await search.fill("Lina");
      await page.getByText("1 person · Design").waitFor();
      await tap(page, "Details for Lina Vogt");
      await page.getByText("Team member").waitFor();
      // Take focus as soon as the list returns, before the next animation frame.
      // A late scroll correction must not interrupt typing in the search field.
      await page.evaluate(() => {
        window.addEventListener("popstate", () => document.querySelector<HTMLInputElement>('#view input[type="search"]')?.focus(), {
          once: true,
        });
      });
      await page.goBack();
      await row.waitFor();
      await settled(page);
      expect(await search.evaluate((el) => el === document.activeElement)).toBe(true);
      expect(await search.inputValue()).toBe("Lina");
      await search.fill("No match");
      await tap(page, "Reset");
      await page.getByText("24 people").waitFor();
    }),
  45_000,
);

for (const [width, returnWidth] of [
  [390, 390],
  [820, 320],
  [390, 1180],
]) {
  test(
    "The virtual table restores a deep row and its focus from " + width + " to " + returnWidth + " px",
    () =>
      open("showcase.html#table", width, 820, async (page) => {
        await page.getByRole("checkbox", { name: "Stoneware vase" }).waitFor();
        const last = button(page, "Details for Jug");
        expect(await last.count()).toBe(0);
        await page.locator("[data-scroll-preserve]").evaluateAll((elements) => {
          for (const el of elements) el.scrollTop = el.scrollHeight;
        });
        await last.waitFor();
        await page.getByRole("checkbox", { name: "Jug", exact: true }).tap();
        await settled(page);
        const position = await last.boundingBox();
        await last.tap();
        await page.getByRole("heading", { name: "Detail", exact: true }).waitFor();
        await page.setViewportSize({ width: returnWidth, height: 820 });
        await tap(page, "Back");
        await last.waitFor();
        await settled(page);
        expect(await last.evaluate((el) => el === document.activeElement)).toBe(true);
        expect(await page.getByRole("checkbox", { name: "Jug", exact: true }).isChecked()).toBe(true);
        if (width === returnWidth) expect((await last.boundingBox())!.y).toBeCloseTo(position!.y, 0);
        expect((await last.boundingBox())!.y).toBeLessThan(820 - 100);
      }),
    30_000,
  );
}

test(
  "Filter keeps all 50 locations searchable, including the last selected one",
  () =>
    open("showcase.html#filter", 390, 844, async (page) => {
      await tap(page, "Try 6 locations");
      await page.getByRole("button", { name: /^Edit filter Location/ }).tap();
      const option = (name: string) => page.getByRole("option", { name, exact: true });
      await option("Wall 6").waitFor();
      expect(await visibleCount(page.getByRole("option"))).toBe(50);
      await option("Wall 6").tap();
      await tap(page, "Selected (7)");
      expect(await visibleCount(page.getByRole("option"))).toBe(7);
      await option("Shelf A1").tap();
      await page.getByRole("button", { name: /^Show \d+ items$/ }).tap();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page.getByRole("button", { name: /^Edit filter Location/ }).tap();
      await tap(page, "Selected (6)");
      await page.getByRole("option", { name: "Wall 6", selected: true }).waitFor();
      expect(await option("Shelf A1").count()).toBe(0);
    }),
  30_000,
);

test("the keyboard can pan the visible viewport without hiding the location dialog", async () => {
  await open("showcase.html#keyboard", 1180, 820, async (page) => {
    await tap(page, "Change location");
    const dialog = page.getByRole("dialog");
    const search = dialog.getByRole("searchbox");
    await dialog.getByRole("option", { name: "Shelf A3", exact: true }).tap();
    const apply = button(page, "Move to Shelf A3");
    await apply.waitFor();
    await search.focus();
    // The layout viewport keeps its size. iPadOS can move the visible part up or down to show a field.
    for (const [height, offsetTop] of [
      [384, 0],
      [384, 240],
      [820, 0],
    ]) {
      await page.evaluate(
        ([height, offsetTop]) => {
          const viewport = window.visualViewport!;
          const resize = viewport.height !== height;
          Object.defineProperties(viewport, {
            height: { configurable: true, value: height },
            offsetTop: { configurable: true, value: offsetTop },
          });
          if (resize) viewport.dispatchEvent(new Event("resize"));
          viewport.dispatchEvent(new Event("scroll"));
        },
        [height, offsetTop],
      );
      await settled(page);
      const box = await dialog.boundingBox();
      expect(box!.y).toBeGreaterThanOrEqual(offsetTop);
      expect(box!.y + box!.height).toBeLessThanOrEqual(offsetTop + height);
      expect(await search.evaluate((el) => el === document.activeElement)).toBe(true);
      const action = await apply.boundingBox();
      expect(action!.y + action!.height).toBeLessThanOrEqual(offsetTop + height);
    }
  });
}, 35_000);

test(
  "Move requires a new location and only its results scroll with a short keyboard viewport",
  () =>
    open("showcase.html#keyboard", 820, 1180, async (page) => {
      await tap(page, "Change location");
      const dialog = page.getByRole("dialog");
      const search = dialog.getByRole("searchbox");
      await search.focus();
      await page.setViewportSize({ width: 820, height: 410 });
      await page.getByRole("option", { name: "Shelf A2", selected: true }).waitFor();
      expect(await button(page, "Move to Shelf A2").count()).toBe(0);
      await search.fill("B2");
      await page.getByRole("option", { name: "Shelf B2", exact: true }).tap();
      const apply = button(page, "Move to Shelf B2");
      await apply.waitFor();
      await settled(page);
      const area = await apply.boundingBox();
      expect(area!.y + area!.height).toBeLessThanOrEqual(410);
      expect((await search.boundingBox())!.y).toBeGreaterThanOrEqual(0);
      await apply.tap();
      await page.getByText("Shelf B2", { exact: true }).waitFor();
      await tap(page, "Change location");
      await page.getByRole("option", { name: "Shelf B2", selected: true }).waitFor();
      await page.getByRole("option", { name: "Shelf A1", exact: true }).tap();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await page.getByText("Shelf B2", { exact: true }).waitFor();
    }),
  30_000,
);

test(
  "The ticket status, details and a long name remain separate, and each tap adds one drink",
  () =>
    open("showcase.html#row", 320, 720, async (page) => {
      const name = "Leonie von der Linden-Westerfeld";
      const guest = page.getByRole("listitem").filter({ hasText: name });
      await guest.getByText("Expected").waitFor();
      await guest.getByRole("button", { name: "Details for " + name }).tap();
      await tap(page, "Admit");
      await guest.getByText("Inside").waitFor();
      await sample(page, "tiles");
      await tap(page, "Cappuccino");
      await page.getByText("1 · €3.70").waitFor();
      await tap(page, "Add Espresso · €2.40");
      await page.getByText("2 · €6.10").waitFor();
      await tap(page, "Reset");
      await page.getByText("0 · €0.00").waitFor();
      await sample(page, "stepper");
      await tap(page, "Add one Espresso");
      await tap(page, "Add one Espresso");
      await tap(page, "Remove one Espresso");
      await page.getByText("1 · €2.40").waitFor();
      await tap(page, "Remove one Espresso");
      expect(await button(page, "Remove one Espresso").isDisabled()).toBe(true);
    }),
  30_000,
);

test(
  "An action opens its dialog, history expands in place, and the item returns to its source",
  () =>
    open("showcase.html#actionrow", 768, 1024, async (page) => {
      await tap(page, "Contact");
      await page.getByRole("dialog", { name: "Contact" }).getByText("lina@example.org").waitFor();
      await tap(page, "Done");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await tap(page, "Location");
      await page.getByRole("option", { name: "Shelf A3", exact: true }).tap();
      await tap(page, "Move to Shelf A3");
      await page.getByText("Shelf A3").waitFor();
      await sample(page, "disclosure");
      await tap(page, "History");
      await page.getByText("Added to inventory").waitFor();
      await page.getByText("Wrap the rim separately before packing.").waitFor();
      await sample(page, "facts");
      await page.getByText("28 × 16 cm").waitFor();
      await tap(page, "Open detail");
      await page.getByRole("heading", { name: "Detail", exact: true }).waitFor();
      await tap(page, "Back");
      await page.getByText("28 × 16 cm").waitFor();
      await sample(page, "steps");
      await tap(page, "Next");
      await tap(page, "Next");
      await tap(page, "Clear exit");
      await page.getByText("1 of 4 · Clear exit").waitFor();
      await tap(page, "Extinguisher");
      await page.getByText("2 of 4 · Extinguisher").waitFor();
    }),
  30_000,
);

test(
  "An invalid field returns focus, Cancel restores notes and the guest filter retains a draft",
  () =>
    open("showcase.html#field", 390, 844, async (page) => {
      const input = page.getByRole("textbox", { name: "First and last name", exact: true });
      await tap(page, "Check details");
      await page.getByText("Enter your first and last name.").waitFor();
      expect(await input.evaluate((el) => el === document.activeElement)).toBe(true);
      expect(await input.getAttribute("aria-invalid")).toBe("true");
      await input.fill("Lina Vogt");
      await input.press("Enter");
      await page.getByText("Details checked. No data was sent.").waitFor();
      await sample(page, "textarea");
      const note = page.getByRole("textbox", { name: "Note" });
      await note.fill("Two items");
      await tap(page, "Save");
      await note.fill("Two items\nCheck first");
      await tap(page, "Cancel");
      expect(await note.inputValue()).toBe("Two items");
      await sample(page, "choice");
      const confirm = page.getByRole("checkbox", { name: "Checked by the team" });
      await confirm.check();
      await page.getByRole("radio", { name: "Obstructed" }).check();
      expect(await confirm.isChecked()).toBe(true);
      await sample(page, "segmentedcontrol");
      const team = page.getByRole("textbox", { name: "Team note" });
      await team.fill("Two more");
      await page.getByRole("radio", { name: "Inside" }).tap();
      expect(await visibleCount(page.getByRole("listitem"))).toBe(1);
      expect(await team.inputValue()).toBe("Two more");
    }),
  30_000,
);

test(
  "Save is single-flight, Cancel restores focus, and Undo really reverses the move",
  () =>
    open("showcase.html#button", 820, 1180, async (page) => {
      await button(page, "Save").evaluate((el) => {
        if (!(el instanceof HTMLButtonElement)) throw new Error("Missing save control");
        el.click();
        el.click();
      });
      await page.getByText("Changes saved · 1").waitFor();
      await sample(page, "dialog");
      const close = button(page, "Close order");
      await close.press("Enter");
      await page.getByRole("dialog", { name: "Close order 24?" }).waitFor();
      await tap(page, "Cancel");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await settled(page);
      expect(await close.evaluate((el) => el === document.activeElement)).toBe(true);
      await close.tap();
      await tap(page, "Confirm");
      await page.getByText("Closed", { exact: true }).waitFor();
      await sample(page, "toast");
      await tap(page, "Move item");
      await page.getByText("Hall 1", { exact: true }).waitFor();
      await tap(page, "Undo");
      await page.getByText("Shelf A2", { exact: true }).waitFor();
      await sample(page, "notice");
      const review = button(page, "Review handover");
      expect(await review.isDisabled()).toBe(true);
      await page.getByRole("radio", { name: "Note" }).tap();
      await review.tap();
      await page.getByText("Has the owner checked the condition?").waitFor();
      await sample(page, "empty-loading");
      await tap(page, "Retry");
      await page.locator('[data-k2-part="Done"]').waitFor();
      const state = async (name: string) => {
        await page.getByRole("combobox", { name: "List state" }).tap();
        await page.getByRole("option", { name, exact: true }).tap();
      };
      await state("Loading");
      await page.locator('[data-k2-part="Loading"]').waitFor();
      await state("No results");
      await tap(page, "Clear filters");
      await page.getByText("Add the first item to this list.").waitFor();
    }),
  45_000,
);

test(
  "A lost reply is checked once and the simulated guest never gets the team menu",
  () =>
    open("showcase.html#retry", 390, 844, async (page) => {
      const submissions = page.locator("dd").first();
      await tap(page, "Check status");
      expect(await submissions.innerText()).toBe("1");
      await tap(page, "Try again");
      expect(await submissions.innerText()).toBe("2");
      await tap(page, "Already saved");
      await tap(page, "Check status");
      await page.getByText("The receipt was saved.").waitFor();
      expect(await submissions.innerText()).toBe("1");
      await sample(page, "session");
      await tap(page, "End session");
      await tap(page, "Simulate sign-in");
      await page.getByRole("radio", { name: "Offline" }).tap();
      await page.getByText("Reconnect before checking this device.").waitFor();
      await sample(page, "summary");
      await page.getByText("Brass lamp").waitFor();
      await page.getByText("Stoneware vase").waitFor();
      await tap(page, "Continue");
      await button(page, "Sign").waitFor();
      expect(await button(page, "Open menu").count()).toBe(0);
      expect(await button(page, "Confirm receipt").isDisabled()).toBe(true);
      await page.goBack();
      await page.getByText("Session ended.").waitFor();
      expect(await button(page, "Sign").count()).toBe(0);
      expect(await button(page, "Open menu").count()).toBe(0);
    }),
  30_000,
);
