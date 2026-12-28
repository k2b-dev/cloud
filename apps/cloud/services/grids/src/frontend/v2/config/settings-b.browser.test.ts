import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../../../../packages/ui/test/browser";
import { axeViolations, expectClean, open, phone, shoot, start, stop, wide, xl } from "../_harness/lane-b.browser-page";

// The configuration tab "Darstellung" (mockup cloud-dev/grids-v2-neu v20, part 4 D) in a real
// browser: the settings stand label-left with their control beside them, every change applies at once and the preview
// follows it, the form's fields keep their visibility and order, and the v2 rules and axe hold at 1920, 1440 and 390.

// GRIDS_V2_SHOTS=<dir> keeps a picture of each view
beforeAll(() => start(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stop);

const display = "/app/grids/werkstatt/ersatzteile/konfiguration/darstellung";
const settings = async (tab: Page) => JSON.parse((await tab.evaluate(() => document.body.dataset.settings)) ?? "{}");

describe("the tab Darstellung", () => {
  // the configuration is a desktop task (03.12.); its phone sentence is tested in config.browser.test.ts
  for (const view of [wide])
    test(`keeps worst-case names, labels and values contained (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, `${display}?variant=worst`);
      try {
        await tab.locator(".gs-tset").waitFor();
        await shoot(tab, `grids-v2-darstellung-worst-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(view.width);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  for (const view of [xl, wide])
    test(`shows record, tiles and calendar with a preview (${view.name})`, async () => {
      const { context, tab, errors } = await open(view, display);
      try {
        await tab.locator(".gs-tset").waitFor();
        await shoot(tab, `grids-v2-darstellung-light-${view.name}`);
        expect(await tab.locator(".gs-sec h2").allTextContents()).toEqual(["Datensatz", "Kacheln", "Kalender"]);
        expect(await tab.getByRole("link", { name: "Darstellung" }).getAttribute("aria-current")).toBe("page");
        // the preview shows the first part as its tile and its calendar entry
        const preview = tab.getByRole("complementary", { name: "Vorschau" });
        expect((await preview.locator(".gk-card").innerText()).replace(/\s+/g, " ").trim()).toBe(
          "Bestellt Bremsbelag Shimano B01S SH-B01S 0 Stück 24,90 €",
        );
        expect((await preview.locator(".gs-ev").innerText()).replace(/\s+/g, " ").trim()).toBe(
          "Bremsbelag Shimano B01S Do., 03.12. · Regal B",
        );
        await expectClean(tab);
        expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);

  test("a change applies at once and the preview follows it", async () => {
    const { context, tab, errors } = await open(wide, display);
    try {
      await tab.getByRole("heading", { name: "Konfiguration Ersatzteile" }).waitFor();
      // no choice on the picture: the chip leaves the preview's tile
      await tab.getByRole("combobox", { name: "Auswahl auf dem Bild" }).click();
      await tab.getByRole("option", { name: "keins" }).click();
      await tab.waitForFunction(() => !document.querySelector(".gs-preview .gk-chip"));
      expect((await settings(tab)).tiles.choice).toBeNull();
      // no begin: the calendar entry leaves the preview
      await tab.getByRole("combobox", { name: "Beginn" }).click();
      await tab.getByRole("option", { name: "keins" }).click();
      await tab.waitForFunction(() => !document.querySelector(".gs-ev"));
      expect((await settings(tab)).calendar.start).toBeNull();
      // the record's name
      await tab.getByRole("textbox", { name: "Name eines Datensatzes" }).fill("Teil");
      expect((await settings(tab)).recordName).toBe("Teil");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  // #4763: the tab as the page mounts it saves each change; a save that fails never takes what was typed
  const editor = "/app/grids/werkstatt/ersatzteile/konfiguration/darstellung-editor";
  const api = "**/api/grids/bases/werkstatt/tables/ersatzteile**";
  type Sent = { method: string; path: string; body: unknown };
  /** Routes the display API: refused while `down()` says so, otherwise stored; every request lands in `sent`. */
  const serve = (sent: Sent[], down: () => boolean | string) => (tab: Page) =>
    tab.route(api, (route) => {
      const request = route.request();
      sent.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() });
      const refused = down();
      // a reason of the server's own words, else one the tab names itself
      if (typeof refused === "string") return route.fulfill({ status: 409, json: { message: refused } });
      if (refused) return route.fulfill({ status: 503, json: { message: "down" } });
      return route.fulfill({ json: request.method() === "PATCH" ? { schemaVersion: 5 } : request.postDataJSON() });
    });
  const bar = (tab: Page) => tab.locator('[data-k2-part="UnsavedBar"]');
  const words = (text: string) => text.replace(/\s+/g, " ").trim();

  test("a failed save keeps what was typed, marked as not saved without moving the form, and Erneut versuchen saves the newest", async () => {
    let down: boolean | string = true;
    const sent: Sent[] = [];
    const { context, tab, errors } = await open(
      wide,
      editor,
      serve(sent, () => down),
    );
    try {
      const name = tab.getByRole("textbox", { name: "Name eines Datensatzes" });
      await name.waitFor();
      const top = async () => (await tab.locator(".gs-sec h2").first().boundingBox())?.y;
      const before = await top();
      await name.fill("Teil");
      await bar(tab).waitFor();
      // the words stay, the bar counts what is not stored and offers to try again, and nothing in the form moved for it
      expect(await name.inputValue()).toBe("Teil");
      // the save nobody pressed failed: the bar says so at once, with its red sign and the reason
      expect(words(await bar(tab).innerText())).toContain("Nicht gespeichert: Die Darstellung ließ sich nicht speichern");
      expect(await bar(tab).locator(".k2-bars-bad").isVisible()).toBe(true);
      await bar(tab).getByRole("button", { name: "Erneut versuchen" }).waitFor();
      expect(await top()).toBe(before);
      // the bar alone says it: no toast repeats it
      const toasts = tab.locator(".k2-toast");
      expect(await toasts.count()).toBe(0);
      await shoot(tab, "grids-v2-darstellung-unsaved-light-1440");
      // a second change while the base is down: both stay, both are counted
      await tab.getByRole("combobox", { name: "Beginn" }).click();
      const tried = tab.waitForResponse((response) => response.url().includes("/display"));
      await tab.getByRole("option", { name: "keins" }).click();
      await tried;
      await bar(tab).getByRole("alert").waitFor();
      // a retry that fails for another reason keeps the bar and shows that one
      down = "Die Tabelle ist gesperrt.";
      await bar(tab).getByRole("button", { name: "Erneut versuchen" }).click();
      await tab.waitForFunction(() => document.querySelector('[data-k2-part="UnsavedBar"]')?.textContent?.includes("gesperrt"));
      expect(words(await bar(tab).innerText())).toContain("Nicht gespeichert: Die Tabelle ist gesperrt.");
      expect(await toasts.count()).toBe(0);
      await shoot(tab, "grids-v2-darstellung-unsaved-failed-light-1440");
      await expectClean(tab);
      expect(await axeViolations(tab, "[data-k2-workspace]")).toEqual([]);
      // the base answers again: the retry sends the newest settings, and the mark goes
      down = false;
      sent.length = 0;
      await bar(tab).getByRole("button", { name: "Erneut versuchen" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
        "PUT /api/grids/bases/werkstatt/tables/ersatzteile/display",
        "PATCH /api/grids/bases/werkstatt/tables/ersatzteile",
      ]);
      expect((sent[0]?.body as { calendar: { start: unknown } }).calendar.start).toBeNull();
      expect(sent[1]?.body).toMatchObject({ recordName: "Teil" });
      expect(await name.inputValue()).toBe("Teil");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a later change that saves takes the mark away, and Verwerfen goes back to what is stored", async () => {
    let down = true;
    const sent: Sent[] = [];
    const { context, tab, errors } = await open(
      wide,
      editor,
      serve(sent, () => down),
    );
    try {
      const name = tab.getByRole("textbox", { name: "Name eines Datensatzes" });
      await name.waitFor();
      await name.fill("Teil");
      await bar(tab).waitFor();
      // the base answers again and the person goes on typing: that save succeeds and the mark goes
      down = false;
      await name.fill("Teile");
      await bar(tab).waitFor({ state: "detached" });
      expect(sent.at(-1)?.body).toMatchObject({ recordName: "Teile" });
      // down again: Verwerfen returns to what is stored now, and sends nothing
      down = true;
      await name.fill("Bauteil");
      await bar(tab).waitFor();
      const asked = sent.length;
      await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
      await bar(tab).waitFor({ state: "detached" });
      expect(await name.inputValue()).toBe("Teile");
      expect(sent.length).toBe(asked);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("leaving right after a change saves it first; a save that fails keeps the tab and its change", async () => {
    let down = false;
    const sent: Sent[] = [];
    const { context, tab, errors } = await open(
      wide,
      editor,
      serve(sent, () => down),
    );
    try {
      const start = tab.getByRole("combobox", { name: "Beginn" });
      const choose = async (name: string) => {
        await start.click();
        await tab.getByRole("option", { name }).click();
      };
      const rules = tab.getByRole("link", { name: "Regeln" });
      down = true;
      await choose("keins");
      await rules.click();
      await bar(tab).waitFor();
      expect(new URL(tab.url()).pathname).toBe(editor);
      expect(await start.innerText()).toContain("keins");
      await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
      await bar(tab).waitFor({ state: "detached" });
      down = false;
      sent.length = 0;
      await choose("keins");
      await rules.click();
      await tab.waitForURL("**/konfiguration/regeln");
      expect(sent.map(({ method }) => method)).toEqual(["PUT"]);
      expect((sent[0]?.body as { calendar: { start: unknown } }).calendar.start).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Verwerfen while a save is on its way ends with the stored settings, on the screen and in the base", async () => {
    let answer = Promise.withResolvers<void>();
    let down = true;
    const sent: Sent[] = [];
    const { context, tab, errors } = await open(wide, editor, (tab) =>
      tab.route(api, async (route) => {
        const request = route.request();
        sent.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() });
        if (down) return route.fulfill({ status: 503, json: { message: "down" } });
        await answer.promise;
        return route.fulfill({ json: request.postDataJSON() });
      }),
    );
    try {
      const start = tab.getByRole("combobox", { name: "Beginn" });
      const before = await start.innerText();
      const choose = async (box: string, name: string) => {
        await tab.getByRole("combobox", { name: box }).click();
        await tab.getByRole("option", { name }).click();
      };
      await choose("Beginn", "keins");
      await bar(tab).waitFor();
      down = false;
      const [saving] = await Promise.all([tab.waitForRequest(api), choose("Auswahl auf dem Bild", "keins")]);
      expect(saving.postDataJSON().calendar.start).toBeNull();
      await bar(tab).getByRole("button", { name: "Verwerfen" }).click();
      const back = tab.waitForRequest(api);
      answer.resolve();
      expect((await back).postDataJSON().calendar.start).not.toBeNull();
      expect(await start.innerText()).toBe(before);
      expect(errors).toEqual([]);
    } finally {
      answer.resolve();
      await context.close();
    }
  }, 60_000);

  test("on the phone the tab stays a sentence, with no bar (390)", async () => {
    const { context, tab, errors } = await open(phone, editor);
    try {
      await tab.locator("[data-k2-workspace]").waitFor();
      await shoot(tab, "grids-v2-darstellung-editor-light-390");
      expect(await bar(tab).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
});
