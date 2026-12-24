import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { baseAreaBrowserFixture } from "./BaseArea.browser-fixture";

// The Base settings area on v2: a registry form saves with "Save" in its footer through Core's settings API, reports
// a change by someone else with both ways out, resets a value of its own only on save, replaces an unreadable value
// only after the person confirms it, and keeps secrets write-only.
let browser: Browser;
let fixture: Awaited<ReturnType<typeof baseAreaBrowserFixture>>;
let page: Page;
let errors: string[];

const goto = async (path: string, width = 1440) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixture.url}${path}${path.includes("?") ? "&" : "?"}locale=en`);
  await page.waitForSelector('body[data-ready="true"]');
};
const button = (name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
const nameField = () => page.getByRole("textbox", { name: /^Name( |$)/ });
const footer = () => page.locator('main [data-k2-part="Bar"]').filter({ has: page.getByRole("button", { name: "Save", exact: true }) });

beforeAll(async () => {
  fixture = await baseAreaBrowserFixture();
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

test("the sections stand under their entry in the admin bar, and the page keeps the v2 rules at every width", async () => {
  for (const width of [1440, 1024, 390]) {
    await goto("/admin/base?state=legacy", width);
    if (width === 1440) {
      const nav = page.getByRole("navigation", { name: "Administration" });
      expect(await nav.locator('[data-level="2"]').allInnerTexts()).toEqual(["Allgemein", "PDF-Erstellung", "CLI"]);
      expect(await nav.locator('[aria-current="page"]').innerText()).toBe("Allgemein");
    }
    expect((await measureV2Layout(page, { root: "main.k2-ui" })).problems).toEqual([]);
    expect(await page.locator('main [data-k2-part="Loading"], main [aria-busy="true"]').count()).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  expect(errors).toEqual([]);
}, 60_000);

test("the settings history names the author and keeps the original dates in newest-first order", async () => {
  for (const width of [1440, 390]) {
    await goto("/admin/base", width);
    const entries = page.locator('[data-k2-part="Digest.Entry"]');
    expect(await entries.locator("time").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime")))).toEqual([
      "2026-11-18T14:47:00.000Z",
      "2026-10-27T08:00:00.000Z",
      "2026-10-26T16:05:00.000Z",
      "2026-10-20T07:45:00.000Z",
    ]);
    const first = await entries.first().innerText();
    expect(first).toContain("Ada Renz");
    expect(first).toContain("Copyright");
    expect(await entries.getByRole("button").count()).toBe(0);
  }
  expect(errors).toEqual([]);
}, 60_000);

test("the purpose stands apart from the head and the first section; logo and favicon show their picture or the default", async () => {
  await goto("/admin/base");
  await settled(page);
  const purpose = await page.evaluate(() => {
    const band = document.querySelector('main [data-k2-part="Pane"] [data-k2-part="Band"]');
    const text = band?.querySelector(".k2-text");
    const next = band?.nextElementSibling;
    if (!band || !text || !next) return null;
    const [b, t, n] = [band, text, next].map((element) => element.getBoundingClientRect());
    return { above: t!.top - b!.top >= 12, below: b!.bottom - t!.bottom >= 12, clear: n!.top >= b!.bottom - 0.5 };
  });
  // the band's room (12 px) above and below its words, and the section after it starts below its line
  expect(purpose).toEqual({ above: true, below: true, clear: true });
  // logo and favicon: the value is the picture's place with its deed beside it; with no picture of its own the hint
  // says the default stands
  const pictures = page.locator('main [data-k2-part="Field"]').filter({ has: page.locator('[data-k2-part="ImageInput"]') });
  expect(await pictures.count()).toBe(2);
  for (const field of await pictures.all()) {
    await field.locator(".k2-image-preview").waitFor({ state: "visible" });
    await field.getByRole("button", { name: "Choose image" }).waitFor({ state: "visible" });
    expect(await field.innerText()).toContain("Default: the Cloud logo.");
  }
});

test("general settings save with the footer's Save, which counts the changes, and continue from the stored versions", async () => {
  await goto("/admin/base");
  expect(await button("Save").isDisabled()).toBe(true);
  await nameField().fill("Neue Cloud");
  expect(await footer().innerText()).toContain("1 change");
  const request = page.waitForRequest((candidate) => candidate.method() === "PUT");
  await button("Save").click();
  expect((await request).postDataJSON()).toEqual({
    updates: { "app.name": "Neue Cloud" },
    resets: [],
    replaceUnreadable: [],
    expectedUpdatedAt: { "app.name": "2026-10-27T08:00:00.000Z" },
  });
  await footer().getByText("1 change").waitFor({ state: "detached" });
  expect(await button("Save").isDisabled()).toBe(true);
  // A second save sends the version the server stored after the first one.
  await nameField().fill("Neue Cloud 2");
  const second = page.waitForRequest((candidate) => candidate.method() === "PUT");
  await button("Save").click();
  expect((await second).postDataJSON().expectedUpdatedAt).toEqual({ "app.name": "2026-10-28T10:00:00.000Z" });
  expect(errors).toEqual([]);
}, 30_000);

test("a value someone else changed is a notice with both ways out", async () => {
  await goto("/admin/base?state=conflict");
  await nameField().fill("Meine Cloud");
  await button("Save").click();
  const notice = page.locator('[data-k2-part="Notice"]', { hasText: "Mara Beispiel changed this at" });
  await notice.waitFor();
  expect(await notice.innerText()).toContain('Name: now "Andere Cloud" applies.');
  await notice.getByRole("button", { name: "Save my value", exact: true }).click();
  await button("Save").and(page.locator("[disabled]")).waitFor();
  expect(fixture.saves()).toBe(2);
  expect(errors).toEqual([]);
}, 30_000);

test("a reset goes back to the default only on save, Discard drops it, and a removed value is saved against no row", async () => {
  await goto("/admin/base");
  // The third field's place below the first, independent of where the pane is scrolled.
  const thirdTop = () =>
    page.evaluate(() => {
      const fields = document.querySelectorAll('main [data-k2-part="Field"]');
      return Math.round(fields[2]!.getBoundingClientRect().top - fields[0]!.getBoundingClientRect().top);
    });
  await settled(page);
  const before = await thirdTop();
  // the reset is the setting's own deed, at the end of its name's line
  const name = page.locator('main [data-k2-part="Field"]').first();
  await name.getByRole("button", { name: "Reset to default", exact: true }).click();
  expect(await nameField().isDisabled()).toBe(true);
  await page.getByText("Goes back to the default when you save.").waitFor({ state: "visible" });
  // A staged reset keeps every field where it was.
  await settled(page);
  expect(await thirdTop()).toBe(before);
  await name.getByRole("button", { name: "Undo", exact: true }).waitFor({ state: "visible" });
  await button("Discard").click();
  expect(await nameField().isDisabled()).toBe(false);
  expect(await button("Save").isDisabled()).toBe(true);
  // an unsaved change says what the value was
  await nameField().fill("Neue Cloud");
  expect(await name.innerText()).toContain("changed · was Beispiel Cloud");

  await goto("/admin/base?state=conflictgone");
  await nameField().fill("Meine Cloud");
  await button("Save").click();
  await button("Save my value").waitFor();
  const retry = page.waitForRequest((candidate) => candidate.method() === "PUT");
  await button("Save my value").click();
  expect((await retry).postDataJSON().expectedUpdatedAt).toEqual({ "app.name": null });
  expect(errors).toEqual([]);
}, 30_000);

test("an unreadable value is replaced only after the person confirms it", async () => {
  await goto("/admin/base?state=unreadable");
  const notice = page.locator('[data-k2-part="Notice"]', { hasText: "Time zone: The stored value cannot be read." });
  await notice.waitFor({ state: "visible" });
  expect(await page.getByRole("textbox", { name: /^Time zone/ }).isDisabled()).toBe(true);
  expect(await button("Save").isDisabled()).toBe(true);
  await page.getByRole("checkbox", { name: "Replace stored value: Time zone" }).check();
  expect(await page.getByRole("textbox", { name: /^Time zone/ }).isDisabled()).toBe(false);
  const request = page.waitForRequest((candidate) => candidate.method() === "PUT");
  await button("Save").click();
  const body = (await request).postDataJSON();
  expect(body.replaceUnreadable).toEqual(["app.timezone"]);
  expect(body.updates).toEqual({ "app.timezone": "Europe/Berlin" });
  expect(errors).toEqual([]);
}, 30_000);

test("a refused save keeps the draft and names the field; secrets stay empty until replaced", async () => {
  await goto("/admin/base?state=savefail");
  await nameField().fill("Andere");
  await button("Save").click();
  await page.getByText("The name could not be saved.").waitFor();
  expect(await nameField().inputValue()).toBe("Andere");
  expect(await nameField().getAttribute("aria-invalid")).toBe("true");
  await page.locator('[data-k2-part="Notice"]', { hasText: "Not saved." }).waitFor({ state: "visible" });
  // The refused save can be tried again without changing anything.
  expect(await button("Save").isDisabled()).toBe(false);

  await goto("/admin/base/pdf");
  const password = page.getByLabel(/^Password/);
  expect(await password.inputValue()).toBe("");
  expect(await password.getAttribute("type")).toBe("password");
  expect(await button("Test renderer").isDisabled()).toBe(false);
  await page.getByRole("textbox", { name: /^Gotenberg address/ }).fill("http://pdf:3000");
  expect(await button("Test renderer").isDisabled()).toBe(true);
  expect(errors).toEqual([]);
}, 30_000);

test("the PDF test reports in a toast and a failure in place; the legacy settings go after one question, and the cache clears", async () => {
  await goto("/admin/base/pdf");
  await button("Test renderer").click();
  // The announcer says the same words, so the toast is found in its own region.
  await page.getByRole("region", { name: "Notifications" }).getByText("PDF rendered (", { exact: false }).waitFor();
  // a failed test names the reason above the form, where it stays until the next test
  await goto("/admin/base/pdf?state=testfail");
  await button("Test renderer").click();
  const failed = page.locator('main [data-k2-part="Notice"][data-tone="bad"]');
  await failed.waitFor();
  expect(await failed.innerText()).toContain("Test failed");
  expect(await failed.innerText()).toContain("Gotenberg did not answer within 10 s");

  await goto("/admin/base?state=legacy");
  await page.getByRole("table", { name: "Legacy settings" }).getByText("mail.old_relay_host").waitFor({ state: "visible" });
  await button("Clean up").click();
  const question = page.getByRole("alertdialog");
  await question.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(fixture.legacyDeletes()).toBe(0);
  await button("Clean up").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Clean up", exact: true }).click();
  await page.getByRole("region", { name: "Notifications" }).getByText("2 legacy settings deleted.").waitFor();
  expect(fixture.legacyDeletes()).toBe(1);
  await page.getByText("No legacy settings found.").waitFor({ state: "visible" });

  await button("Clear settings cache").click();
  await page.getByRole("region", { name: "Notifications" }).getByText("Cache cleared", { exact: true }).waitFor();
  expect(errors).toEqual([]);
}, 30_000);

test("legacy cleanup stays successful when the follow-up read fails", async () => {
  await goto("/admin/base?state=legacy");
  const before = fixture.legacyDeletes();
  await page.route("**/api/admin/core/settings/legacy", (route) =>
    route.request().method() === "GET" ? route.fulfill({ status: 503 }) : route.fallback(),
  );
  await button("Clean up").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Clean up", exact: true }).click();
  // the live region says the same words for a moment, so the toast is read in its own region
  await page.getByRole("region", { name: "Notifications" }).getByText("2 legacy settings deleted.", { exact: true }).waitFor();
  await page.getByText("Could not load legacy settings.", { exact: true }).waitFor();
  expect(await page.getByRole("table", { name: "Legacy settings" }).getByText("mail.old_relay_host").count()).toBe(0);
  await page.getByText("No legacy settings found.", { exact: true }).waitFor({ state: "visible" });
  expect(fixture.legacyDeletes()).toBe(before + 1);
  expect(errors).toEqual([]);
});
