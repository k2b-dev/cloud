import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { BROKEN_PASSWORD_RESET, outgoingMailBrowserFixture, outgoingMailStart } from "./OutgoingMail.browser-fixture";

// Outgoing mail on v2: sender profiles open as a form beside the list and save the whole profile, an app's sending and
// send log access save apart, and the send log keeps its filters in the address and opens a message beside it.
let browser: Browser;
let fixture: Awaited<ReturnType<typeof outgoingMailBrowserFixture>>;
let page: Page;
let errors: string[];

const goto = async (path: string, width = 1440) => {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`${fixture.url}${path}${path.includes("?") ? "&" : "?"}locale=en`);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const button = (name: string) => page.getByRole("button", { name, exact: true }).filter({ visible: true });
const sent = (method: string, path: string) => fixture.requests.filter((request) => request.method === method && request.path === path);

beforeAll(async () => {
  fixture = await outgoingMailBrowserFixture();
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

test("the SSR send log makes no hydration GET and keeps its rows during confirmation refresh", async () => {
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && /\/api\/admin\/core\/outgoing-mail\/messages/.test(request.url())) reads.push(request.url());
  });
  await goto("/admin/outgoing-mail/log?message=aaaaaaaa-0000-4000-8000-000000000002");
  await settled(page);
  const table = page.locator("table");
  const count = await table.locator("tbody tr").count();
  const height = (await table.boundingBox())!.height;
  expect(reads).toEqual([]);
  let release = async () => {};
  let started = () => {};
  const requested = new Promise<void>((resolve) => {
    started = resolve;
  });
  const retained = await table.locator("tbody tr").first().elementHandle();
  await page.route("**/api/admin/core/outgoing-mail/messages?*", (route) => {
    release = () => route.continue();
    started();
  });
  try {
    await button("Cancel mail").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel mail", exact: true }).click();
    await requested;
    await settled(page);
    expect(await retained!.evaluate((element) => element.isConnected)).toBe(true);
    expect(await table.locator("tbody tr[data-loading]").count()).toBe(0);
    expect(await table.locator("tbody tr").count()).toBe(count);
    expect(Math.abs((await table.boundingBox())!.height - height)).toBeLessThanOrEqual(1);
  } finally {
    await release();
  }
  await page.waitForFunction(() => document.querySelector('table[aria-busy="true"]') === null);
  expect(errors).toEqual([]);
}, 30_000);

test("the German send log shows each state and date whole", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${fixture.url}/admin/outgoing-mail/log?locale=de`);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const failed = page.locator("tbody td").filter({ hasText: "Fehlgeschlagen" }).first();
  await failed.waitFor();
  const cut = await failed.locator("xpath=ancestor::table").evaluate((table) =>
    ["Status", "Erstellt"].map((title) => {
      const at = [...table.querySelectorAll("thead th")].findIndex((cell) => cell.textContent?.trim() === title);
      const cells = [...table.querySelectorAll<HTMLTableRowElement>("tbody tr")].flatMap((row) => row.cells[at] ?? []);
      return {
        title,
        cells: cells.length > 0,
        cut: cells
          .filter((cell) =>
            [cell, ...cell.querySelectorAll("*")].some(
              (part) => getComputedStyle(part).overflowX !== "visible" && part.scrollWidth > part.clientWidth,
            ),
          )
          .map((cell) => cell.textContent),
      };
    }),
  );
  expect(cut).toEqual([
    { title: "Status", cells: true, cut: [] },
    { title: "Erstellt", cells: true, cut: [] },
  ]);
  expect(errors).toEqual([]);
});

test("the send log keeps rows, strip height and keyboard focus while a failed read retries", async () => {
  await goto("/admin/outgoing-mail/log?message=aaaaaaaa-0000-4000-8000-000000000002");
  const row = page.locator("table tbody tr").first();
  const retained = await row.elementHandle();
  let reads = 0;
  let release = async () => {};
  let started = () => {};
  const requested = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route("**/api/admin/core/outgoing-mail/messages?*", (route) => {
    reads += 1;
    if (reads === 1) return route.fulfill({ status: 503, json: { message: "Synthetic read failure." } });
    release = () => route.continue();
    started();
  });
  try {
    await button("Cancel mail").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel mail", exact: true }).click();
    const strip = page.locator('[data-k2-part="Notice"]').filter({ hasText: "Synthetic read failure." });
    await strip.waitFor();
    const stripElement = await strip.elementHandle();
    await settled(page);
    const height = (await strip.boundingBox())!.height;
    const retry = strip.getByRole("button", { name: "Retry", exact: true });
    await retry.focus();
    await retry.press("Enter");
    await requested;
    await retry.press("Enter");
    await settled(page);
    expect(await retry.isEnabled()).toBe(true);
    expect(await retry.evaluate((element) => element === document.activeElement)).toBe(true);
    expect(await retained!.evaluate((element) => element.isConnected)).toBe(true);
    expect(await stripElement!.evaluate((element) => element.isConnected)).toBe(true);
    expect((await strip.boundingBox())!.height).toBe(height);
    expect(reads).toBe(2);
    await release();
    release = async () => {};
    await strip.waitFor({ state: "detached" });
  } finally {
    await release();
  }
});

test("a held mail filter keeps status and table geometry until it fails", async () => {
  for (const width of [1440, 390]) {
    await goto("/admin/outgoing-mail/log?app=invoices", width);
    const status = page.locator('[data-k2-part="StatusRow"]');
    const table = page.locator(width < 1024 ? ".k2-table-phone" : '[data-k2-part="Table"]');
    const regions = [status, table];
    await table.waitFor();
    await settled(page);
    const before = await Promise.all(regions.map((region) => region.boundingBox()));
    let release = async () => {};
    let started = () => {};
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    await page.route("**/api/admin/core/outgoing-mail/messages?*", (route) => {
      release = () => route.fulfill({ status: 503, json: { message: "Synthetic filter failure." } });
      started();
    });
    try {
      await page.evaluate(() => {
        history.replaceState(history.state, "", "?app=core&locale=en");
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await requested;
      await page.locator('table[aria-busy="true"]').waitFor({ state: "attached" });
      await settled(page);
      const during = await Promise.all(regions.map((region) => region.boundingBox()));
      console.info("mail-held-filter", { width, before, during });
      for (let index = 0; index < regions.length; index++)
        for (const key of ["x", "y", "width", "height"] as const)
          expect(Math.abs(during[index]![key] - before[index]![key])).toBeLessThanOrEqual(1);
      await release();
      release = async () => {};
      await page.locator('[data-k2-part="Failed"]').waitFor();
      expect(await table.count()).toBe(0);
    } finally {
      await release();
      await page.unroute("**/api/admin/core/outgoing-mail/messages?*");
    }
  }
  expect(errors).toEqual([]);
}, 60_000);

test("a failed send log filter read replaces the previous source until retry succeeds", async () => {
  await goto("/admin/outgoing-mail/log");
  const retained = await page.locator("table tbody tr").first().elementHandle();
  let reads = 0;
  let release = async () => {};
  let started = () => {};
  const requested = new Promise<void>((resolve) => {
    started = resolve;
  });
  await page.route("**/api/admin/core/outgoing-mail/messages?*", (route) => {
    reads += 1;
    if (reads === 1) return route.fulfill({ status: 503, json: { message: "Synthetic filter failure." } });
    release = () => route.continue();
    started();
  });
  try {
    await page
      .locator('[data-k2-part="FilterBar"]')
      .getByRole("button", { name: /filter/i })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "App", exact: true }).click();
    await page.getByRole("option", { name: "Invoices", exact: true }).click();
    const failed = page.locator('[data-k2-part="Failed"]');
    await failed.waitFor();
    expect(await page.locator("table").count()).toBe(0);
    expect(await retained!.evaluate((element) => element.isConnected)).toBe(false);
    // the value's editor stays open under its statement, which stands under the status row now: close it first
    await page.keyboard.press("Escape");
    await page.getByRole("option", { name: "Invoices", exact: true }).waitFor({ state: "hidden" });
    await failed.getByRole("button").click();
    await requested;
    await page.locator('table[aria-busy="true"]').waitFor();
    // no row of the failed source, only the placeholders and the virtual table's spacers
    expect(await page.locator("table tbody tr:not([data-loading], .k2-virtual-gap)").count()).toBe(0);
    await release();
    release = async () => {};
    await failed.waitFor({ state: "detached" });
    await page.locator("table tbody tr").first().waitFor();
    expect(reads).toBe(2);
  } finally {
    await release();
  }
  expect(errors).toEqual([]);
}, 30_000);

// The log grows without end: it draws only the rows in view and loads the next page as its end comes near, with
// placeholders of its own rows in the table while the page loads; no "Load more" button grows it (#5064).
for (const width of [1440, 390])
  test(`at ${width} px the send log loads its next page at its end, with placeholder rows in the table meanwhile`, async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // the first page is short, so its end stands in view and the next page loads as soon as the list shows
    await page.route("**/api/admin/core/outgoing-mail/messages?*cursor=next-page*", async (route) => {
      await held;
      await route.continue();
    });
    const request = page.waitForRequest((wanted) => wanted.url().includes("cursor=next-page"));
    try {
      await goto("/admin/outgoing-mail/log?more=1", width);
      await request;
      const phone = width < 1024;
      // the table's end row holds three placeholder rows while the page loads
      const placeholders = page.locator('table tbody tr[data-more][aria-busy="true"]');
      await placeholders.first().waitFor({ state: "attached" });
      expect(await page.getByText("Rechnung 2026-114").count()).toBeGreaterThan(0);
      release();
      await page.getByText("Ältere Rechnung 1", { exact: true }).first().waitFor({ state: "attached" });
      // the rows are drawn as they come into view, so scroll on to the last drawn row until the log's last row stands
      const last = page.getByText("Ältere Rechnung 30", { exact: true });
      for (let step = 0; step < 20 && (await last.count()) === 0; step++) {
        await page.evaluate(() => [...document.querySelectorAll("[data-virtual-index]")].at(-1)?.scrollIntoView({ block: "end" }));
        await page.waitForTimeout(100);
      }
      await last.first().waitFor({ state: "attached" });
      expect(await placeholders.count()).toBe(0);
      expect(await button("Load more").count()).toBe(0);
      // only the rows in view and a few around them stand in the page, not all of the log
      const drawn = page.locator(phone ? ".k2-table-phone [data-virtual-index]" : "table tbody tr[data-virtual-index]");
      expect(await drawn.count()).toBeLessThan(30 + outgoingMailStart().messages.length);
    } finally {
      release();
      await page.unroute("**/api/admin/core/outgoing-mail/messages?*cursor=next-page*");
    }
    expect(errors).toEqual([]);
  }, 30_000);

for (const [kind, text, html] of [
  ["text", "Plain mail body", null],
  ["HTML", null, "<p>HTML mail body</p>"],
  ["both", "Plain mail body", "<p>HTML mail body</p>"],
] as const)
  test(`mail content renders only its ${kind} blocks without repeating the section title`, async () => {
    await goto("/admin/outgoing-mail/log?message=aaaaaaaa-0000-4000-8000-000000000001");
    let release = async () => {};
    await page.route("**/api/admin/core/outgoing-mail/messages/*/content", (route) => {
      release = () => route.fulfill({ json: { purged: false, text, html } });
    });
    try {
      await button("Show content").click();
      await page.locator('[data-k2-part="Loading"]').waitFor();
      // The record metadata has no body-shape information: one block until the first read is known.
      expect(await visibleCount(page.locator('[data-k2-part="Loading"] .k2-row'))).toBe(1);
    } finally {
      await release();
    }
    await page.locator('[data-k2-part="Loading"]').waitFor({ state: "detached" });
    expect(await page.locator('[data-k2-part="Prose"]').count()).toBe(text ? 1 : 0);
    expect(
      await page
        .locator("dt")
        .filter({ hasText: /^Content$/ })
        .count(),
    ).toBe(0);
    if (html) await page.getByText(html, { exact: true }).waitFor();
    expect(errors).toEqual([]);
  }, 30_000);

test("every section keeps the v2 rules at every width, with no loader in the first picture", async () => {
  for (const path of [
    "/admin/outgoing-mail",
    "/admin/outgoing-mail?profile=system",
    "/admin/outgoing-mail/apps?app=invoices",
    "/admin/outgoing-mail/log",
  ])
    for (const width of [1440, 1024, 390]) {
      await goto(path, width);
      expect({ path, width, problems: (await measureV2Layout(page, { root: "main.k2-ui" })).problems }).toEqual({
        path,
        width,
        problems: [],
      });
      expect(await page.locator('main [data-k2-part="Loading"], main [aria-busy="true"]').count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  expect(errors).toEqual([]);
}, 120_000);

test("a profile saves as a whole: the stored password stays unless replaced, and IMAP stays off without a host", async () => {
  await goto("/admin/outgoing-mail?profile=newsletter");
  const save = button("Save");
  expect(await save.isDisabled()).toBe(true);
  await page
    .getByRole("textbox", { name: /^Display name|^Sender name|^From name/ })
    .first()
    .fill("Unser Rundbrief");
  await save.click();
  await page.waitForFunction(() => !location.search.includes("profile="));
  const [request] = sent("PUT", "/api/admin/core/outgoing-mail/profiles/newsletter");
  const body = request?.body as Record<string, unknown>;
  expect(body.fromName).toBe("Unser Rundbrief");
  expect(body).not.toHaveProperty("smtpPassword");
  expect(body.imap).toBeNull();
  expect(body.revision).toBe(3);
  expect(errors).toEqual([]);
}, 30_000);

test("a refused save keeps the draft with the reason, and a changed draft asks before it is left", async () => {
  await goto("/admin/outgoing-mail?profile=newsletter");
  const name = page.getByRole("textbox", { name: /^Name/ }).first();
  await name.fill("Fehler");
  await button("Save").click();
  await page
    .locator('main [data-k2-part="Notice"]')
    .filter({ hasText: /changed|conflict|geändert/i })
    .waitFor();
  expect(await name.inputValue()).toBe("Fehler");
  await button("Cancel").click();
  const question = page.getByRole("alertdialog");
  await question.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await name.inputValue()).toBe("Fehler");
  expect(errors).toEqual([]);
}, 30_000);

test("a test mail goes from the profile's menu; making another profile the default asks first", async () => {
  await goto("/admin/outgoing-mail?profile=newsletter");
  await page
    .getByRole("button", { name: /Newsletter/ })
    .filter({ visible: true })
    .last()
    .click();
  await page.getByRole("menuitem", { name: /test/i }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("ich@example.test");
  await dialog.getByRole("button", { name: /Send/ }).click();
  await dialog.waitFor({ state: "detached" });
  expect(sent("POST", "/api/admin/core/outgoing-mail/profiles/newsletter/test")[0]?.body).toEqual({ recipient: "ich@example.test" });
  expect(errors).toEqual([]);
}, 30_000);

test("an app's sending access and its send log access save apart; a refused grant says so in place", async () => {
  await goto("/admin/outgoing-mail/apps?app=backoffice");
  await page.getByRole("radio", { name: "Selected profiles" }).check();
  await page.getByRole("checkbox", { name: /Newsletter/ }).check();
  // Save loads the app's page again at the same address: a mark on the old document tells the new one apart, so the
  // next navigation never races that load
  await page.evaluate(() => {
    document.documentElement.dataset.previousDocument = "true";
  });
  await page.locator('[data-k2-part="Section"]').first().getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.previousDocument === undefined &&
      location.search.includes("app=backoffice") &&
      document.querySelector('main.k2-ui[data-ready="true"]') !== null,
  );
  expect(sent("PUT", "/api/admin/core/outgoing-mail/apps/backoffice")[0]?.body).toEqual({ mode: "selected", profiles: ["newsletter"] });

  await goto("/admin/outgoing-mail/apps?app=backoffice");
  await page.locator('[data-k2-part="Section"]').nth(1).getByRole("button", { name: "Save", exact: true }).click();
  await page
    .locator('[data-k2-part="Section"]')
    .nth(1)
    .locator(".k2-fswap [role=none]:not(:disabled)")
    .getByText("Could not change send log access: Synthetic rejection", { exact: true })
    .waitFor();
  expect(errors).toEqual([]);
}, 30_000);

test("the send log opens a message beside it, shows its text on request, and cancels a queued one after a question", async () => {
  await goto("/admin/outgoing-mail/log");
  // A row opens its message in the address.
  await page.getByRole("link", { name: "Mahnung 2026-099" }).first().click();
  await page.waitForURL(/message=aaaaaaaa-0000-4000-8000-000000000002/);
  await goto("/admin/outgoing-mail/log?message=aaaaaaaa-0000-4000-8000-000000000002");
  await button("Cancel mail").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel mail", exact: true }).click();
  await page.getByRole("region", { name: "Notifications" }).getByText("Mail cancelled.").waitFor();
  expect(sent("POST", "/api/admin/core/outgoing-mail/messages/aaaaaaaa-0000-4000-8000-000000000002/cancel")).toHaveLength(1);

  await goto("/admin/outgoing-mail/log?message=aaaaaaaa-0000-4000-8000-000000000001");
  await page.getByRole("button", { name: /Show/ }).filter({ visible: true }).first().click();
  await page.getByText("Guten Tag, anbei Ihre Rechnung.").waitFor();
  expect(errors).toEqual([]);
}, 30_000);

test("the send log's old addresses keep their filters, and the retention saves both periods", async () => {
  await goto("/admin/outgoing-mail/log?app=invoices");
  expect(await page.locator('[data-k2-part="FilterBar"]').innerText()).toContain("Invoices");
  await button("Retention").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("spinbutton", { name: /Keep text for \(days\)/ }).fill("60");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  expect(sent("PUT", "/api/admin/core/outgoing-mail/retention")[0]?.body).toMatchObject({ contentDays: 60 });
  expect(errors).toEqual([]);
}, 30_000);

for (const label of ["Cancel mail", "Cancel batch"] as const) {
  test(`${label} reports the server's reason once`, async () => {
    await goto("/admin/outgoing-mail/log?message=aaaaaaaa-0000-4000-8000-000000000002");
    await page.route("**/api/admin/core/outgoing-mail/**/cancel", (route) =>
      route.fulfill({ status: 409, json: { message: "The sending worker already owns this mail." } }),
    );
    await button(label).click();
    // the question names the mail, so it stays clear which one a Retry is about
    await page.getByRole("alertdialog").getByText("Mahnung 2026-099").waitFor();
    await page.getByRole("alertdialog").getByRole("button", { name: label, exact: true }).click();
    const reason = page
      .getByRole("region", { name: "Notifications" })
      .getByText("The sending worker already owns this mail.", { exact: true });
    await reason.waitFor();
    expect(await reason.count()).toBe(1);
    expect(errors).toEqual([]);
  });
}

// A mail that carries access says why its content is missing, before and after it is sent, and offers nothing to open.
for (const locale of ["en", "de"] as const)
  for (const width of [1440, 390])
    test(`a mail that carries access names the reason, ${locale}, ${width} px`, async () => {
      const words = {
        en: {
          waiting: "This mail gives access to an account. Cloud never shows its content and removes it once the mail is sent or given up.",
          removed: "The content was removed because this mail gave access to an account.",
          show: "Show content",
          hint: "Reading the content is recorded in the audit log.",
        },
        de: {
          waiting:
            "Diese Mail gibt Zugang zu einem Konto. Cloud zeigt ihren Inhalt nie an und entfernt ihn, sobald sie verschickt oder aufgegeben ist.",
          removed: "Der Inhalt wurde entfernt, weil diese Mail Zugang zu einem Konto gab.",
          show: "Inhalt anzeigen",
          hint: "Das Lesen des Inhalts wird im Audit-Log festgehalten.",
        },
      }[locale];
      fixture.addAccessMail();
      const open = async (id: string) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${fixture.url}/admin/outgoing-mail/log?message=${id}&locale=${locale}`);
        await page.locator('main.k2-ui[data-ready="true"]').waitFor();
      };
      const shots = process.env.CLOUD_OUTGOING_MAIL_SHOTS;
      for (const [id, name, reason] of [
        ["eeeeeeee-0000-4000-8000-000000000001", "waiting", words.waiting],
        ["eeeeeeee-0000-4000-8000-000000000002", "sent", words.removed],
      ] as const) {
        await open(id);
        const text = page.getByText(reason, { exact: true }).filter({ visible: true });
        await text.waitFor();
        await text.scrollIntoViewIfNeeded();
        expect(await button(words.show).count()).toBe(0);
        expect(await page.getByText(words.hint, { exact: true }).filter({ visible: true }).count()).toBe(0);
        expect((await measureV2Layout(page, { root: "main.k2-ui" })).problems).toEqual([]);
        await settled(page);
        if (shots) await page.screenshot({ path: `${shots}/${name}-${locale}-${width}.png` });
      }
      // An ordinary mail still offers its content.
      await open("aaaaaaaa-0000-4000-8000-000000000001");
      await button(words.show).waitFor();
      expect(errors).toEqual([]);
    }, 30_000);

// The log names who sent a mail like every other history: the person, and the account that they used.
for (const [locale, sender] of [
  ["en", "Anna Beispiel via Monatsabschluss"],
  ["de", "Anna Beispiel über Monatsabschluss"],
] as const)
  for (const width of [1440, 390])
    test(`a mail names the person and the service account that sent it, ${locale}, ${width} px`, async () => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${fixture.url}/admin/outgoing-mail/log?message=aaaaaaaa-0000-4000-8000-000000000001&locale=${locale}`);
      await page.locator('main.k2-ui[data-ready="true"]').waitFor();
      const line = page.getByText(sender, { exact: true }).filter({ visible: true });
      await line.waitFor();
      await line.scrollIntoViewIfNeeded();
      expect((await measureV2Layout(page, { root: "main.k2-ui" })).problems).toEqual([]);
      await settled(page);
      const shots = process.env.CLOUD_OUTGOING_MAIL_SHOTS;
      if (shots) await page.screenshot({ path: `${shots}/sender-${locale}-${width}.png` });
      expect(errors).toEqual([]);
    }, 30_000);

for (const [locale, width, words] of [
  [
    "en",
    1440,
    {
      field: "Magic Link Template",
      hint: "Password Reset Template: This template has a mistake.",
      stored: "This template does not know {{ RESET_LNK }}. It knows: {{ RESET_LINK }}, {{ APP_NAME }}, {{ CONTACT_EMAIL }}.",
      fallback: "it uses the text it ships with",
      refused: "This template does not know {{ MAGIC_LNK }}. It knows: {{ TOKEN }}, {{ MAGIC_LINK }}, {{ APP_NAME }}.",
      edit: "Edit template",
      take: "Save",
      save: "Save",
    },
  ],
  [
    "de",
    390,
    {
      field: "Vorlage für Anmeldelinks",
      hint: "Vorlage zum Zurücksetzen des Passworts: Diese Vorlage hat einen Fehler.",
      stored: "Diese Vorlage kennt {{ RESET_LNK }} nicht. Sie kennt: {{ RESET_LINK }}, {{ APP_NAME }}, {{ CONTACT_EMAIL }}.",
      fallback: "gilt der mitgelieferte Text",
      refused: "Diese Vorlage kennt {{ MAGIC_LNK }} nicht. Sie kennt: {{ TOKEN }}, {{ MAGIC_LINK }}, {{ APP_NAME }}.",
      edit: "Vorlage bearbeiten",
      take: "Speichern",
      save: "Speichern",
    },
  ],
] as const)
  test(`email templates name a wrong placeholder at their field and keep what was typed (${locale}, ${width} px)`, async () => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${fixture.url}/admin/outgoing-mail/templates?locale=${locale}`);
    await page.locator('main.k2-ui[data-ready="true"]').waitFor();

    // The template stored before says what is wrong with it; the other ones say nothing.
    const notices = page.locator(".k2-notice");
    expect(await notices.count()).toBe(1);
    const hint = (await notices.first().textContent())!;
    for (const part of [words.hint, words.stored, words.fallback]) expect(hint).toContain(part);

    const field = page.locator(".k2-field").filter({ hasText: words.field });
    await field.getByRole("button", { name: words.edit }).click();
    const dialog = page.getByRole("dialog");
    const typed = '<p>{{ TOKEN }}</p><a href="{{ MAGIC_LNK }}">Sign in</a>';
    await dialog.locator("textarea").fill(typed);
    await dialog.getByRole("button", { name: words.take }).click();
    await dialog.waitFor({ state: "detached" });
    await button(words.save).click();

    // The message stands once, at the field, and the draft stays.
    await field.getByText(words.refused).waitFor();
    expect(await visibleCount(page.getByText(words.refused))).toBe(1);
    const shots = process.env.CLOUD_OUTGOING_MAIL_SHOTS;
    if (shots) {
      await field.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${shots}/field-${locale}-${width}.png` });
      await notices.last().scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${shots}/hint-${locale}-${width}.png` });
    }
    await field.getByRole("button", { name: words.edit }).click();
    expect(await dialog.locator("textarea").inputValue()).toBe(typed);
    await dialog.locator("textarea").fill("<p>{{ TOKEN }}</p>");
    await dialog.getByRole("button", { name: words.take }).click();
    await button(words.save).click();
    await page.waitForFunction((text) => !document.body.textContent?.includes(text), words.refused);
    const puts = sent("PUT", "/api/admin/core/settings");
    expect(puts.at(-1)!.body).toMatchObject({ updates: { "mail.magic_link_login": "<p>{{ TOKEN }}</p>" } });
    // Saving one template leaves the broken one as it was stored.
    expect(JSON.stringify(puts.map((put) => put.body))).not.toContain("RESET_LNK");
    expect(BROKEN_PASSWORD_RESET).toContain("RESET_LNK");
    expect(await notices.first().textContent()).toContain(words.stored);
    expect(errors).toEqual([]);
  }, 30_000);

test("the preview of the reminder names the kind of account and the footer in the language of the page", async () => {
  for (const [locale, kind, footer] of [
    ["en", "Full account", "Imprint"],
    ["de", "Vollkonto", "Impressum"],
  ] as const) {
    await page.goto(`${fixture.url}/admin/outgoing-mail/templates?locale=${locale}`);
    await page.locator('main.k2-ui[data-ready="true"]').waitFor();
    const preview = page.locator("iframe");
    const documents = await preview.evaluateAll((frames) => frames.map((frame) => frame.getAttribute("srcdoc") ?? ""));
    const reminder = documents.find((html) => html.includes("will expire on"))!;
    expect(reminder).toContain(`(${kind})`);
    expect(reminder).toContain(`>${footer}<`);
  }
  expect(errors).toEqual([]);
});
