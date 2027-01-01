import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { inSight } from "../../../../../../../../packages/ui/test/dialog-places";
import { adminV2BrowserFixture } from "../admin-v2.browser-fixture";

// The form of an announcement or a banner: the two cards send what the choice always sent, nothing moves while an
// administrator chooses or saving is refused, and a refusal stands at its field and keeps every entry.
setDefaultTimeout(60_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof adminV2BrowserFixture>>;
let page: Page;
let errors: string[];
const stored = "aaaaaaaa-0000-4000-8000-000000000002";
const goto = async (entry: string, size = { width: 1440, height: 900 }, locale = "en") => {
  await page.setViewportSize(size);
  await page.goto(`${fixture.url}/admin/announcements?entry=${entry}&locale=${locale}`);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const kind = (value: string) => page.locator(`input[name="kind"][value="${value}"]`);
const button = (name: string) => page.locator("main").getByRole("button", { name, exact: true }).filter({ visible: true });
const title = () => page.getByRole("textbox", { name: /^Title/ });
const body = () => page.getByRole("textbox", { name: /^Body/ });

beforeAll(async () => {
  fixture = await adminV2BrowserFixture();
  browser = await launchBrowser();
}, 120_000);
beforeEach(async () => {
  if (page) await page.close();
  fixture.reset();
  page = await browser.newPage();
  page.setDefaultTimeout(8000);
  errors = pageErrors(page);
});
afterAll(async () => {
  await browser?.close();
  fixture?.close();
});

test("an announcement and a banner send what they always sent, new and stored", async () => {
  const sent: unknown[] = [];
  await page.route("**/api/admin/core/announcements**", async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 500, json: { message: "Synthetic refusal" } });
  });
  for (const value of ["announcement", "banner"]) {
    await goto("new");
    await kind(value).check();
    await title().fill("Maintenance");
    await body().fill("On Saturday.");
    await button("Create").click();
    await page.locator(".k2-fswap [role=none]:not(:disabled)").getByText("Could not create the announcement.").waitFor();
    expect(sent.pop()).toEqual({ kind: value, title: "Maintenance", body: "On Saturday.", tone: "info" });
    await goto(stored);
    await kind(value).check();
    await button("Save").click();
    await page.locator(".k2-fswap [role=none]:not(:disabled)").getByText("Could not update the announcement.").waitFor();
    expect(sent.pop()).toMatchObject({ kind: value, title: "Wartung am Samstag", tone: "warning", expiresAt: null });
  }
});

for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  test(`at ${size.width} px nothing moves while an administrator chooses, types and gets an error`, async () => {
    let refusal: { status: number; json: unknown } = { status: 500, json: {} };
    const sent: { [key: string]: unknown }[] = [];
    await page.route("**/api/admin/core/announcements**", async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill(refusal);
    });
    const places = async () => {
      await settled(page);
      return page
        .locator(".k2-pane[data-detail]")
        .last()
        .locator(".k2-tile-button, .k2-input, .k2-field, .k2-btn")
        .evaluateAll((parts) =>
          parts.map((part) => {
            const box = part.getBoundingClientRect();
            return [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
          }),
        );
    };
    await goto("new", size);
    const before = await places();
    expect(before.length).toBeGreaterThan(8);
    await kind("announcement").focus();
    await page.keyboard.press("ArrowRight");
    expect(await kind("banner").isChecked()).toBe(true);
    expect(await places()).toEqual(before);
    // both are missing: nothing is sent
    await button("Create").click();
    expect(await page.locator(".k2-field").getByRole("alert").count()).toBe(2);
    expect(sent).toEqual([]);
    expect(await places()).toEqual(before);
    // a title that is too long is marked before anything is sent, and so is one only the server refuses
    const long = "x".repeat(181);
    await title().fill(long);
    await body().fill("On Saturday.");
    expect(await places()).toEqual(before);
    await button("Create").click();
    await page.getByRole("alert").getByText("The title may have at most 180 characters.").waitFor();
    expect(sent).toEqual([]);
    expect(await places()).toEqual(before);
    expect([await title().inputValue(), await body().inputValue(), await kind("banner").isChecked()]).toEqual([long, "On Saturday.", true]);
    await title().fill("Maintenance");
    expect(await page.getByRole("alert").filter({ hasText: "180" }).count()).toBe(0);
    refusal = { status: 400, json: { message: "title: Too big: expected string to have <=180 characters" } };
    await button("Create").click();
    await page.getByRole("alert").getByText("The title may have at most 180 characters.").waitFor();
    expect(sent).toHaveLength(1);
    expect(await places()).toEqual(before);
    await title().fill("Maintenance ");
    refusal = { status: 500, json: { message: "Internal server error" } };
    await button("Create").click();
    const failed = page.locator(".k2-fswap [role=none]:not(:disabled)").getByText("Could not create the announcement.");
    await failed.waitFor();
    expect(await page.getByText("Internal server error").count()).toBe(0);
    // on the phone the form scrolls to the words a frame after they appear; back at its start everything stands where it stood
    expect(await inSight(failed)).toBe(true);
    await kind("banner").evaluate((radio) => radio.closest(".k2-field")?.scrollIntoView({ block: "end" }));
    expect(await places()).toEqual(before);
    expect([await title().inputValue(), await body().inputValue(), await kind("banner").isChecked()]).toEqual([
      "Maintenance ",
      "On Saturday.",
      true,
    ]);
    expect((await measureV2Layout(page, { root: "main.k2-ui" })).problems).toEqual([]);
    // on the phone the buttons stay in view above a form that scrolls; a wide window has them at the end of the form
    if (size.width !== 390) return;
    await page.setViewportSize({ width: size.width, height: 420 });
    await settled(page);
    for (const part of [button("Create"), page.getByRole("link", { name: "Cancel", exact: true })]) {
      const box = (await part.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(420);
    }
    // the refused answers are the only thing the browser reports
    expect(errors.filter((error) => !/status of (400|500)/.test(error))).toEqual([]);
  });

const words = {
  en: {
    create: "Create",
    save: "Save",
    failed: "Could not create the announcement.",
    unknown: "Could not create the announcement: A new rule of the server.",
    lost: "No connection to the server. Check your connection and try again.",
    gone: "This announcement no longer exists. Go back to the list.",
    required: "Required",
    start: "From when?",
    end: "Until when?",
    clear: "Clear",
    now: "Now",
    early: "The end must be after the start.",
  },
  de: {
    create: "Erstellen",
    save: "Speichern",
    failed: "Die Ankündigung konnte nicht erstellt werden.",
    unknown: "Die Ankündigung konnte nicht erstellt werden: A new rule of the server.",
    lost: "Keine Verbindung zum Server. Prüfe deine Verbindung und versuche es erneut.",
    gone: "Diese Ankündigung gibt es nicht mehr. Gehe zurück zur Liste.",
    required: "Pflichtfeld",
    start: "Ab wann?",
    end: "Bis wann?",
    clear: "Leeren",
    now: "Sofort",
    early: "Das Ende muss nach dem Beginn liegen.",
  },
};
for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  for (const lang of ["en", "de"] as const) {
    const t = words[lang];
    const pane = () => page.locator(".k2-pane[data-detail]").last();
    const inputs = () => pane().locator("input[type=text], input:not([type]), textarea");
    /** Where the button stands that was pressed. */
    const place = async (name: string) => {
      await settled(page);
      const box = (await button(name).boundingBox())!;
      return [box.x, box.y, box.width, box.height].map(Math.round);
    };
    const field = (name: string) => pane().locator(".k2-field").filter({ hasText: name });

    test(`at ${size.width} px, ${lang}: every refusal comes into sight wherever the form is scrolled`, async () => {
      const internal = { status: 500, json: { message: `Internal server error ${"and more ".repeat(40)}` } };
      let answer: typeof internal | "lost" = internal;
      await page.route("**/api/admin/core/announcements**", (route) => (answer === "lost" ? route.abort() : route.fulfill(answer)));
      // a low window is the worst place for words at either end of the form
      for (const height of [size.height, 520]) {
        await goto("new", { width: size.width, height }, lang);
        await button(t.create).focus();
        const before = await place(t.create);
        // both fields are missing: the first of them comes into sight
        await button(t.create).click();
        expect({ height, missing: await inSight(field(t.required).first()) }).toEqual({ height, missing: true });
        await inputs().nth(0).fill("Maintenance");
        await inputs().nth(1).fill("On Saturday.");
        for (const [next, says] of [
          [internal, t.failed],
          [{ status: 400, json: { message: "A new rule of the server." } }, t.unknown],
          [{ status: 404, json: { message: "Announcement not found" } }, t.gone],
          ["lost", t.lost],
        ] as const) {
          answer = next;
          await inputs().nth(0).focus();
          await button(t.create).click();
          const failed = page.locator(".k2-fswap [role=none]:not(:disabled)").getByText(says, { exact: true });
          await failed.waitFor();
          expect({ height, says, failed: await inSight(failed) }).toEqual({ height, says, failed: true });
          // the fixed buttons of the phone stay where they are
          if (size.width === 390) expect({ height, says, place: await place(t.create) }).toEqual({ height, says, place: before });
          expect(await page.getByText("and more").count()).toBe(0);
        }
      }
    });

    test(`at ${size.width} px, ${lang}: an end that is over stands at its field, without a start and with a cleared one`, async () => {
      // today is 10 December; the clock goes on, because a dialog that closes waits for it
      await page.addInitScript(`{
        const Real = Date, shift = Real.parse("2026-12-10T12:00:00Z") - Real.now();
        globalThis.Date = class extends Real {
          constructor(...parts) { parts.length ? super(...parts) : super(Real.now() + shift); }
          static now() { return Real.now() + shift; }
        };
      }`);
      const sent: { [key: string]: unknown }[] = [];
      await page.route("**/api/admin/core/announcements**", async (route) => {
        sent.push(route.request().postDataJSON());
        await route.fulfill({ status: 400, json: { message: "expiresAt: Expiry date must be after publish date." } });
      });
      const pick = async (name: string, day?: string) => {
        await field(name).getByRole("button").click();
        const dialog = page.getByRole("dialog", { name });
        if (day) {
          await dialog.locator(`[data-value="${day}"]`).click();
          await dialog.getByRole("button", { name: lang === "en" ? "Apply" : "Übernehmen", exact: true }).click();
        } else await dialog.getByRole("button", { name: t.clear, exact: true }).click();
        await dialog.waitFor({ state: "detached" });
      };
      const early = () => field(t.end).getByRole("alert").getByText(t.early);
      await goto("new", size, lang);
      await inputs().nth(0).fill("Maintenance");
      await inputs().nth(1).fill("On Saturday.");
      await pick(t.end, "2026-12-01");
      const before = await place(t.create);
      await button(t.create).click();
      await early().waitFor();
      expect({ sent, seen: await inSight(early()), place: await place(t.create) }).toEqual({ sent: [], seen: true, place: before });
      // another end takes the words away; only the server's clock knows better, and its answer stands at the field too
      await pick(t.end, "2026-12-11");
      expect(await early().count()).toBe(0);
      await button(t.create).click();
      await early().waitFor();
      expect({ sent: sent.length, start: sent[0]?.publishedAt, seen: await inSight(early()) }).toEqual({
        sent: 1,
        start: undefined,
        seen: true,
      });

      // a stored start that is cleared means now, for the check and for what is sent
      await goto(stored, size, lang);
      await pick(t.start);
      await field(t.start).getByRole("button", { name: t.now }).waitFor();
      await pick(t.end, "2026-12-01");
      await button(t.save).click();
      await early().waitFor();
      expect({ sent: sent.length, seen: await inSight(early()) }).toEqual({ sent: 1, seen: true });
      await pick(t.end, "2026-12-11");
      await button(t.save).click();
      await early().waitFor();
      expect(sent[1]?.publishedAt).toStartWith("2026-12-10T12:0");
    });
  }
