/// <reference path="../../../../../../../packages/ui/test/babel.d.ts" />

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { robotAvatarFromSeed } from "@k2b/cloud/contracts/avatar";
import { renderAvatarSvg } from "@k2b/cloud/shared";
import type { Locator, Page, Route } from "playwright";
import { appHostCss } from "../../../../../../../packages/ui/test/app-host-fixture";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../../packages/ui/test/dialog-small-window";
import { ownerlessGuard } from "../../../../../../../packages/ui/test/ownerless-guard";
import { bundleV2Entry, splitV2Entry } from "../../../../../../../packages/ui/test/v2-bundle";
import { tinyPng } from "../../../../../../../scripts/fixtures/image-metadata";
import { feedbackContact } from "../../../test/fixtures/feedback-contact";
import type { Contact } from "../../service";

const now = feedbackContact.updatedAt;
const malin: Contact = {
  ...feedbackContact,
  firstName: "Malin",
  lastName: "Adler",
  companyName: "Fjord Studio",
  jobTitle: "Art Director",
  birthday: "1991-04-16",
  memo: "Muster für die Frühjahrskollektion direkt ans Studio schicken. Am besten vormittags erreichbar.",
  emails: [
    {
      id: "mail",
      contactId: feedbackContact.id,
      label: null,
      email: "malin@fjordstudio.example",
      createdAt: now,
      updatedAt: now,
      position: 0,
    },
  ],
  phones: [
    { id: "phone", contactId: feedbackContact.id, label: null, phone: "+49 30 23125 000", createdAt: now, updatedAt: now, position: 0 },
  ],
  websites: [
    {
      id: "site",
      contactId: feedbackContact.id,
      label: null,
      url: "https://fjordstudio.example",
      createdAt: now,
      updatedAt: now,
      position: 0,
    },
  ],
  addresses: [
    {
      id: "address",
      contactId: feedbackContact.id,
      label: null,
      recipientName: null,
      companyName: null,
      line1: "Fleetstraße 18",
      line2: null,
      city: "Hamburg",
      postalCode: "20457",
      countryCode: "DE",
      stateRegion: null,
      location: null,
      createdAt: now,
      updatedAt: now,
      position: 0,
    },
  ],
  bankAccounts: [
    {
      id: "bank",
      contactId: feedbackContact.id,
      label: null,
      accountHolderName: "Fjord Studio GmbH",
      iban: "DE00000000000000000042",
      bic: null,
      bankName: "Beispielbank",
      note: null,
      position: 0,
      createdAt: now,
      updatedAt: now,
    },
  ],
  tags: [{ id: "Tag001", bookId: feedbackContact.bookId, name: "Kunden", color: "#2f9980", createdAt: now, updatedAt: now }],
};
const next = { ...feedbackContact, id: "Cont02", firstName: "Jonas", lastName: "Bach", companyName: "Nordlicht Outdoor" };
const rows = [malin, next].map((c) => ({
  id: c.id,
  bookId: c.bookId,
  label: c.label,
  companyName: c.companyName,
  firstName: c.firstName,
  lastName: c.lastName,
  letter: c.lastName!.charAt(0),
  email: c.emails[0]?.email ?? null,
  phone: c.phones[0]?.phone ?? null,
  jobTitle: c.jobTitle,
  version: now,
  favorite: c === malin,
  hasPhoto: false,
}));
const bach = (bookId: string, index: number) => ({
  ...rows[1]!,
  bookId,
  id: "Row" + String(index).padStart(3, "0"),
  firstName: "Person " + index,
});
const navigation = {
  books: [
    { id: malin.bookId, name: "Studio Nord", permission: "admin" as const },
    { id: "Book02", name: "Persönlich", permission: "read" as const },
  ],
  tags: malin.tags,
};
const counts = { books: { Book01: 2, Book02: 0 }, total: 2, companies: 0, favorites: 1, tags: { Tag001: 1 } };
const otherBookContact = { ...next, id: "Cont03", bookId: "Book02" };
const reader = (c: Contact) => ({
  ...c,
  favorite: c === malin,
  bankAccounts: [],
  bankEndings: c.bankAccounts.map((a) => a.iban.slice(-4)),
});
let browser: Awaited<ReturnType<typeof launchBrowser>>;
let server: ReturnType<typeof Bun.serve>;
let patch: unknown;
const temp = mkdtempSync(resolve(tmpdir(), "contacts-directory-"));
beforeAll(async () => {
  const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
  const file = resolve(temp, "server.js");
  await Bun.write(file, await bundleV2Entry(resolve(import.meta.dir, "Directory.browser-server.tsx"), "ssr"));
  const { render }: typeof import("./Directory.browser-server") = await import(file);
  const shell = await bundleV2Entry(
    resolve(import.meta.dir, "../../../../../../../packages/cloud/src/ssr/workspace-search.browser-harness.tsx"),
    "dom",
  );
  const bundle = await bundleV2Entry(resolve(import.meta.dir, "Directory.browser-harness.tsx"), "dom");
  const css = await appHostCss(resolve(import.meta.dir, "../../styles/app.css"));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === "/shell.js") return new Response(shell, { headers: { "content-type": "application/javascript" } });
      if (path === "/api/search/recent")
        return request.method === "POST" ? new Response(null, { status: 204 }) : Response.json({ items: [] });
      if (path === "/api/search/preview") return Response.json({ view: null });
      if (path === "/api/search") {
        const q = url.searchParams.get("q");
        const app = { id: "contacts", name: "Kontakte", icon: "ti ti-address-book", accent: "#4f46e5", tags: [] };
        const match = [next, malin].find((contact) => contact.firstName === q);
        const results = match
          ? [
              {
                appId: app.id,
                appName: app.name,
                appIcon: app.icon,
                appAccent: app.accent,
                readable: true,
                ref: { type: "contacts.contact", id: match.id },
                title: `${match.firstName} ${match.lastName}`,
                typeName: "Kontakt",
                href: `/app/contacts/${match.bookId}?contact=${match.id}&contactBook=${match.bookId}`,
              },
            ]
          : [];
        const lines = [
          { type: "start", query: q ?? "", apps: [app], providers: [app.id] },
          { type: "provider", provider: app.id, status: results.length ? "ok" : "empty", results, ms: 1 },
          { type: "done", status: "complete", count: results.length },
        ];
        return new Response(lines.map((line) => JSON.stringify(line) + "\n").join(""), {
          headers: { "content-type": "application/x-ndjson" },
        });
      }
      if (path === "/entry.js") return new Response(bundle, { headers: { "content-type": "application/javascript" } });
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(path)) return new Response(Bun.file(resolve(ui, "dist", path.slice(1))));
      if (path === "/api/contacts/directory/counts") return Response.json(counts);
      if (path === "/api/contacts/directory/navigation") return Response.json(navigation);
      if (path === "/api/contacts/directory") return Response.json({ items: url.searchParams.has("companies") ? [] : rows, next: null });
      if (path.startsWith("/api/contacts/directory/")) return Response.json(path.endsWith(next.id) ? reader(next) : reader(malin));
      if (path.startsWith("/api/contacts/favorites/")) return Response.json({ favorite: path.endsWith(malin.id) });
      if (path === "/api/contacts/books" && request.method === "POST") return Response.json({ id: "Book03" });
      if (path.endsWith("settings-context")) {
        const existing = path.endsWith("/Book01/settings-context");
        return Response.json({
          book: {
            id: existing ? "Book01" : "Book03",
            name: existing ? "Studio Nord" : "Team Nord",
            description: "",
            createdAt: now,
            updatedAt: now,
            permissionCount: 1,
          },
          accessEntries: [],
          tags: [],
        });
      }
      if (path.startsWith("/api/contacts/books/")) {
        if (request.method === "PATCH") patch = await request.json();
        return Response.json(path.endsWith(next.id) ? next : malin);
      }
      if (!path.startsWith("/app/contacts")) return new Response(null, { status: 404 });
      const props = {
        href: path + url.search,
        // the second book takes changes where a test asks for it
        navigation: url.searchParams.has("writable")
          ? { ...navigation, books: navigation.books.map((book) => ({ ...book, permission: "admin" as const })) }
          : navigation,
        firstPage:
          url.searchParams.get("search") === "Bach"
            ? {
                items: [
                  path.endsWith("Book01") ? rows[1]! : bach("Book02", 0),
                  ...Array.from({ length: 99 }, (_, i) => bach(path.slice(-6), i + 1)),
                ],
                next: "Row099",
              }
            : { items: rows, next: null },
        initialContact: url.searchParams.has("contact")
          ? reader(url.searchParams.get("contact") === otherBookContact.id ? otherBookContact : malin)
          : null,
        userId: "test",
        timeZone: "Europe/Berlin",
      };
      const ssr = render(props);
      // The Contacts app opts into page swaps. Mirror Layout's navigation shell so links see its transition policy.
      return new Response(
        `<!doctype html><html lang="de" class="${url.searchParams.get("theme") ?? "light"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head><body class="k2b-ui"><script id="cloud-shell-data" type="application/json">{"profile":{"name":"Test"},"apps":[],"searchLinks":{},"legalLinks":[],"theme":"light"}</script><div data-nav-shell="contacts" data-nav-transition="none" data-nav-scope="/app/contacts"><div id="root" class="k2-ui" data-nav-root style="position:fixed;inset:0;display:flex">${ssr.html}</div></div><script type="application/json" id="fixture">${JSON.stringify(props).replaceAll("<", "\\u003c")}</script><script type="module" src="/entry.js"></script></body></html>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60000);
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
  rmSync(temp, { recursive: true, force: true });
});
/** `clock` puts the page on a clock that the test can move on, so no wait of the page takes real time. */
const open = async (width: number, { theme = "light", clock = false } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  if (clock) await page.clock.install({ time: new Date(later) });
  const errors = pageErrors(page);
  await page.goto(`${server.url.origin}/app/contacts?contact=Cont01&contactBook=Book01${theme === "light" ? "" : `&theme=${theme}`}`);
  await settled(page);
  expect(errors).toEqual([]);
  expect(await page.locator("#root").getAttribute("data-mounted")).toBe("true");
  return { page, errors };
};
const choose = async (page: Awaited<ReturnType<typeof browser.newPage>>, name: string) => {
  await page.getByRole("button", { name: "Suchen", exact: true }).click();
  const port = page.locator('[data-port="global-search"]');
  const sent = page.waitForRequest((r) => new URL(r.url()).searchParams.get("q") === name);
  const field = port.getByRole("combobox");
  await field.fill(name);
  expect(new URL((await sent).url()).searchParams.get("app")).toBe("contacts");
  const hit = port.getByRole("option").filter({ hasText: name });
  await hit.waitFor();
  const viewport = page.viewportSize();
  if (viewport && viewport.width < 1024) {
    await hit.click();
    await port.getByRole("button", { name: "In Kontakte öffnen" }).click();
  } else await field.press("Enter");
  await port.waitFor({ state: "detached" });
};

for (const book of ["Book02", "Book01"])
  test(`phone: a global hit from ${book} returns to the same filtered list position`, async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      const before = `${server.url.origin}/app/contacts/${book}?sort=updated&search=Bach`;
      const reads: string[] = [];
      await page.route(/\/directory(?:\?|$)/, async (route) => {
        const url = new URL(route.request().url());
        reads.push(url.searchParams.get("after") ?? "first");
        await route.fulfill({ json: { items: Array.from({ length: 50 }, (_, i) => bach(book, i + 100)), next: null } });
      });
      await page.goto(before);
      await page.locator('#root[data-mounted="true"]').waitFor();
      await page.addScriptTag({ url: "/shell.js" });
      await settled(page);
      const list = page.locator(".k2-split");
      const beforeAppend = await list.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
      });
      const row = page.locator('a[href*="contact=Row101"]');
      await row.waitFor();
      // The next fifty contacts replace the loading rows without skipping ahead to the new end.
      await settled(page);
      expect(await list.evaluate((el) => el.scrollTop)).toBe(beforeAppend);
      await row.scrollIntoViewIfNeeded();
      await settled(page);
      const offset = await list.evaluate((el) => el.scrollTop);
      expect(offset).toBeGreaterThan(3000);
      const checkList = async () => {
        await page.waitForURL(before);
        await row.waitFor();
        await settled(page);
        expect(await list.evaluate((el) => el.scrollTop)).toBe(offset);
        expect(
          await row.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return box.bottom > 0 && box.top < innerHeight;
          }),
        ).toBeTrue();
      };
      if (book === "Book01") await page.route("**/directory/Book01/Cont02", (route) => route.fulfill({ status: 503 }), { times: 1 });
      await choose(page, "Jonas");
      if (book === "Book01") {
        const retry = page.getByRole("button", { name: /Erneut/ });
        await retry.waitFor();
        await settled(page);
        expect(page.url()).toBe(before);
        expect(
          await retry.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return (
              box.top >= 0 &&
              box.bottom <= innerHeight &&
              el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
            );
          }),
        ).toBeTrue();
        await retry.click();
      }
      const heading = page.locator("h1").filter({ hasText: "Jonas Bach" });
      await heading.waitFor();
      await page.goBack();
      await checkList();
      await page.goForward();
      await heading.waitFor();
      await page.getByRole("button", { name: "Bearbeiten", exact: true }).click();
      await page.getByRole("button", { name: "Abbrechen", exact: true }).last().click();
      await heading.waitFor();
      await page.getByRole("button", { name: "Kontakte", exact: true }).click();
      await checkList();
      expect(reads).toEqual(["Row099"]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);

for (const width of [1440, 1024, 1023, 390])
  test(`${width}: a global result opens in place, Back restores the book and a draft survives another hit`, async () => {
    const { page, errors } = await open(width);
    try {
      const documents: string[] = [];
      page.on("request", (r) => {
        if (r.isNavigationRequest()) documents.push(r.url());
      });
      await page.addScriptTag({ url: "/shell.js" });
      if (width >= 1024)
        await page
          .getByRole("link", { name: /Persönlich/ })
          .first()
          .click();
      if (width >= 1024) await page.waitForURL(/contacts\/Book02/);
      const before = page.url();
      await choose(page, "Jonas");
      await page.waitForURL(/contact=Cont02/);
      const head = page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Jonas Bach" });
      await head.waitFor();
      await page.goBack();
      await page.waitForURL(before);
      await page.goForward();
      await head.waitFor();
      await settled(page);
      // A narrow desktop pane can fold Edit into the head's menu.
      const edit = head.getByRole("button", { name: "Bearbeiten", exact: true });
      if (await edit.isVisible()) await edit.click();
      else {
        await head.getByRole("button", { name: "Weitere Aktionen" }).click();
        await page.getByRole("menuitem", { name: "Bearbeiten", exact: true }).click();
      }
      const first = page.locator('input[name="firstName"]');
      await first.fill("Ungespeichert");
      const editing = page.url();
      await choose(page, "Malin");
      expect(page.url()).toBe(editing);
      expect(await first.inputValue()).toBe("Ungespeichert");
      expect(documents).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);

test("a fast global hit opens the card without mounting a temporary loading pane", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  const release = Promise.withResolvers<void>();
  try {
    await page.clock.install({ time: new Date("2026-01-15T12:00:00Z") });
    await page.goto(server.url.origin + "/app/contacts");
    await page.locator('#root[data-mounted="true"]').waitFor();
    await page.addScriptTag({ url: "/shell.js" });
    await page.route("**/directory/Book01/Cont02", async (route) => {
      await release.promise;
      await route.continue();
    });
    const opener = page.getByRole("button", { name: "Suchen", exact: true });
    await opener.press("Enter");
    const port = page.locator('[data-port="global-search"]');
    const field = port.getByRole("combobox");
    await field.fill("Jonas");
    await port.getByRole("option").filter({ hasText: "Jonas" }).waitFor();
    // Start the request immediately. The old address and pane stay until the directory confirms the selection.
    await page.clock.pauseAt(new Date("2026-01-15T12:01:00Z"));
    const request = page.waitForRequest("**/directory/Book01/Cont02");
    await field.press("Enter");
    await request;
    expect(new URL(page.url()).searchParams.get("contact")).toBeNull();
    expect(await page.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(0);
    release.resolve();
    await page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Jonas Bach" }).waitFor({ state: "attached" });
    expect(new URL(page.url()).searchParams.get("contact")).toBe("Cont02");
    await page.clock.resume();
    await port.waitFor({ state: "detached" });
    expect(await opener.evaluate((el) => el === document.activeElement)).toBeTrue();
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    await page.close();
  }
}, 30000);

test("the desktop reader leaves the hidden phone action in place, resizing shows it only on the list", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.goto(server.url.origin + "/app/contacts");
    await page.locator('#root[data-mounted="true"]').waitFor();
    const floating = page.locator(".k2-fab");
    const original = await floating.elementHandle();
    await floating.waitFor({ state: "hidden" });
    await page.getByRole("link", { name: "Jonas Bach", exact: true }).click();
    await page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Jonas Bach" }).waitFor();
    expect(await original.evaluate((button) => button.isConnected)).toBeTrue();
    await floating.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 390, height: 900 });
    await floating.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Kontakte", exact: true }).click();
    await floating.waitFor();
    await floating.click();
    await page.locator('input[name="firstName"]').waitFor();
    expect(await floating.count()).toBe(0);
    await page.getByRole("button", { name: "Abbrechen", exact: true }).last().click();
    await floating.waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("phone navigation offers creation and settings for the administered book only", async () => {
  const { page, errors } = await open(390);
  try {
    await page.addScriptTag({ url: "/shell.js" });
    const menu = page.getByRole("button", { name: "App-Menü" });
    await menu.click();
    const sheet = page.locator("dialog .k2b-navigation");
    await sheet.getByText("Adressbuch hinzufügen").waitFor();
    expect(await sheet.getByRole("button", { name: /^Persönlich:/ }).count()).toBe(0);
    await sheet.getByRole("button", { name: /^Studio Nord:/ }).click();
    await page.getByText("Einstellungen für Studio Nord öffnen", { exact: true }).click();
    await sheet.waitFor({ state: "detached" });
    const dialog = page.getByRole("dialog");
    const settings = page.getByRole("dialog", { name: "Adressbuch verwalten" });
    const picker = settings.getByRole("combobox", { name: "Bereiche von Adressbuch verwalten" });
    await picker.selectOption({ label: "Zugriff" });
    await settings.getByRole("region", { name: "Zugriff", exact: true }).waitFor();
    expect(await settings.getByText("Studio Nord", { exact: true }).count()).toBeGreaterThan(0);
    await page.setViewportSize({ width: 320, height: 720 });
    await settled(page);
    expect(await picker.inputValue()).toBe("access");
    const close = settings.getByRole("button", { name: "Schließen", exact: true });
    const [sectionBox, closeBox] = await Promise.all([picker.boundingBox(), close.boundingBox()]);
    expect(sectionBox).not.toBeNull();
    expect(closeBox).not.toBeNull();
    expect(sectionBox!.x + sectionBox!.width).toBeLessThanOrEqual(closeBox!.x);
    expect(closeBox!.x + closeBox!.width).toBeLessThanOrEqual(320);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await menu.click();
    await sheet.getByText("Adressbuch hinzufügen").click();
    await dialog.locator('input[name="name"]').fill("Team Nord");
    await dialog.getByRole("button", { name: "Speichern", exact: true }).click();
    await page.waitForURL(/contacts\/Book03/);
    await picker.selectOption({ label: "Zugriff" });
    await settings.getByRole("region", { name: "Zugriff", exact: true }).waitFor();
    expect(await settings.getByText("Team Nord", { exact: true }).count()).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);
test("local selection, edit, cancel and save use one document", async () => {
  const { page, errors } = await open(1440);
  try {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    expect(await page.locator('input[type="search"]').count()).toBe(0);
    expect(await page.locator("body").innerHTML()).not.toContain(malin.bankAccounts[0]!.iban);
    await button("Bankverbindung").click();
    await page.getByText("Beispielbank").waitFor();
    await button("Bearbeiten").click();
    const first = page.locator('input[name="firstName"]');
    await first.fill("Mia");
    await first.pressSequentially(" Jane");
    expect(await first.inputValue()).toBe("Mia Jane");
    await button("Abbrechen").last().click();
    await button("Bearbeiten").click();
    expect(await first.inputValue()).toBe("Malin");
    await first.fill("Anna");
    await button("Speichern").click();
    await button("Bearbeiten").waitFor();
    expect(patch).toMatchObject({ firstName: "Anna", expectedUpdatedAt: now });
    for (const key of ["parentContactId", "photo", "addresses", "bankAccounts", "tagIds"]) expect(patch).not.toHaveProperty(key);
    await page.getByRole("link", { name: "Jonas Bach", exact: true }).click();
    await page.waitForURL(/contact=Cont02/);
    await page.goBack();
    await page.waitForURL(/contact=Cont01/);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("a failed selection adds no history entry and a retry adds exactly one", async () => {
  const { page, errors } = await open(1440);
  const release = Promise.withResolvers<void>();
  try {
    const first = page.url();
    const length = await page.evaluate(() => history.length);
    await page.route(
      "**/directory/Book01/Cont02",
      async (route) => {
        await release.promise;
        await route.fulfill({ status: 503 });
      },
      { times: 1 },
    );
    const requested = page.waitForRequest("**/directory/Book01/Cont02");
    await page.getByRole("link", { name: "Jonas Bach", exact: true }).click();
    await requested;
    const during = page.url();
    release.resolve();
    const retry = page.getByRole("button", { name: /Erneut/ }).first();
    await retry.waitFor();
    expect(page.url()).toBe(first);
    expect(await page.evaluate(() => history.length)).toBe(length);
    expect(during).toBe(first);
    await retry.click();
    await page.waitForURL(/contact=Cont02/);
    expect(await page.evaluate(() => history.length)).toBe(length + 1);
    await page.goBack();
    await page.waitForURL(first);
    await page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Malin Adler" }).waitFor();
    await page.goForward();
    await page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Jonas Bach" }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    await page.close();
  }
}, 30_000);

test("selecting a contact starts in the click and commits its URL with the record even with motion enabled", async () => {
  const { page, errors } = await open(1440);
  try {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const row = page.getByRole("link", { name: "Jonas Bach", exact: true });
    const selected = await row.evaluate((element) => {
      if (!(element instanceof HTMLAnchorElement)) throw new Error("Missing contact link");
      element.click();
      return new URL(location.href).searchParams.get("contact");
    });
    expect(selected).toBe("Cont01");
    await page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Jonas Bach" }).waitFor();
    expect(new URL(page.url()).searchParams.get("contact")).toBe("Cont02");
    await page.goBack();
    await page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Malin Adler" }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("the first frame back from a phone deep link already shows the selected contact in the list", async () => {
  const { page, errors } = await open(390);
  try {
    const back = page.getByRole("button", { name: "Kontakte", exact: true });
    const first = await back.evaluate(async (button) => {
      if (!(button instanceof HTMLElement)) throw new Error("Missing back control");
      button.click();
      await new Promise((done) => requestAnimationFrame(done));
      const row = document.querySelector<HTMLAnchorElement>('a[href*="contact=Cont01"]');
      const box = row?.getBoundingClientRect();
      return {
        shown: !!box && box.height > 0 && box.top >= 0 && box.bottom <= innerHeight,
        focused: !!row && row === document.activeElement,
      };
    });
    expect(first).toEqual({ shown: true, focused: true });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("phone returns to the selected row and an unsaved photo stays local", async () => {
  const { page, errors } = await open(390, { theme: "dark" });
  try {
    patch = undefined;
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Bearbeiten").click();
    await page.locator('input[type="file"]').setInputFiles({ name: "portrait.png", mimeType: "image/png", buffer: Buffer.from(tinyPng()) });
    await button("Bild entfernen").waitFor();
    expect(await page.locator('input[name="photo"]').inputValue()).toStartWith("data:image/");
    await button("Bild entfernen").click();
    expect(await page.locator('input[name="photo"]').inputValue()).toBe("");
    await button("Abbrechen").last().click();
    expect(patch).toBeUndefined();
    await button("Kontakte").click();
    const row = page.getByRole("link", { name: "Malin Adler", exact: true });
    await row.waitFor();
    await settled(page);
    expect(await row.evaluate((node) => document.activeElement === node)).toBeTrue();
    await row.press("Enter");
    await button("Bearbeiten").waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

for (const width of [1440, 390]) {
  test(`${width}: the website lines up with the other contact fields, including when adding a second website`, async () => {
    const { page, errors } = await open(width);
    try {
      await page.getByRole("button", { name: "Bearbeiten", exact: true }).click();
      await settled(page);
      const left = async (name: string) => page.locator('input[name="' + name + '"]').evaluate((node) => node.getBoundingClientRect().left);
      const first = await left("firstName");
      expect(await left("websites0")).toBeCloseTo(first, 0);
      await page.getByRole("button", { name: "Weitere Angaben", exact: true }).click();
      await page.getByRole("button", { name: /Website hinzufügen/ }).click();
      await settled(page);
      expect(await left("websites0")).toBeCloseTo(first, 0);
      expect(await left("websites1")).toBeCloseTo(first, 0);
      const centers = await page.locator('input[name="websites1"]').evaluate((input) => {
        const remove = input.closest('[data-k2-part="Field.Row"]')!.querySelector(".k2-frow-end button")!;
        const center = (node: Element) => node.getBoundingClientRect().top + node.getBoundingClientRect().height / 2;
        return [center(input), center(remove)];
      });
      expect(centers[0]).toBeCloseTo(centers[1]!, 0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
}

test("an invalid birthday survives expanding the form and cannot save the previous date", async () => {
  const { page, errors } = await open(1440);
  try {
    patch = undefined;
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Bearbeiten").click();
    const birthday = page.getByRole("textbox", { name: "Geburtstag" });
    await birthday.fill("31.02.1991");
    await birthday.press("Tab");
    expect(await birthday.getAttribute("aria-invalid")).toBe("true");
    await button("Weitere Angaben").click();
    expect(await birthday.inputValue()).toBe("31.02.1991");
    await button("Speichern").click();
    expect(await birthday.evaluate((node) => document.activeElement === node)).toBe(true);
    expect(patch).toBeUndefined();
    await birthday.fill("28.02.1991");
    await birthday.press("Tab");
    await button("Speichern").click();
    await button("Bearbeiten").waitFor();
    expect(patch).toMatchObject({ birthday: "1991-02-28" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("bank details load on demand and a second account does not overwrite the first", async () => {
  const { page, errors } = await open(1440);
  try {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("Bearbeiten").click();
    expect(await page.locator('input[name="bank-0iban"]').count()).toBe(0);
    await button("Bankverbindung").click();
    expect(await page.locator('input[name="bank-0iban"]').inputValue()).toBe(malin.bankAccounts[0]!.iban);
    await button("Bankverbindung hinzufügen").click();
    await page.locator('input[name="bank-1accountHolderName"]').fill("Studio");
    await page.locator('input[name="bank-1iban"]').fill("DE02 120300000000202051");
    await button("Speichern").click();
    await button("Bearbeiten").waitFor();
    expect(patch).toMatchObject({
      bankAccounts: [{ iban: malin.bankAccounts[0]!.iban, bankName: "Beispielbank", label: null }, { iban: "DE02120300000000202051" }],
    });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("selecting a contact loads its personal star with the directory record", async () => {
  const { page, errors } = await open(1440);
  try {
    const reads: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "GET" && /^\/api\/contacts\/(directory|favorites)\/Book01\//.test(path)) reads.push(path);
    });
    for (const [name, label] of [
      ["Jonas Bach", "Zu Favoriten hinzufügen"],
      ["Malin Adler", "Aus Favoriten entfernen"],
    ] as const) {
      await page.getByRole("link", { name, exact: true }).click();
      await page.getByRole("button", { name: label, exact: true }).waitFor();
    }
    expect(reads).toEqual(["/api/contacts/directory/Book01/Cont02", "/api/contacts/directory/Book01/Cont01"]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

const context = (page: Awaited<ReturnType<typeof browser.newPage>>) =>
  page.evaluate(() => {
    const detail: { sources: unknown[] } = { sources: [] };
    window.dispatchEvent(new CustomEvent("cloud.page-context.collect", { detail }));
    return detail.sources;
  });

test("book navigation waits for the list before publishing its new context", async () => {
  const { page, errors } = await open(1440);
  const response = Promise.withResolvers<void>();
  try {
    const initial = await context(page);
    expect(initial).toEqual([{ scope: null, open: [{ type: "contacts.contact", id: "Cont01" }] }]);
    const directory = /\/api\/contacts\/directory\?/;
    await page.route(directory, async (route) => {
      await response.promise;
      await route.fulfill({ json: { items: [], next: null } });
    });
    const before = page.url();
    const request = page.waitForRequest(directory);
    await page
      .getByRole("link", { name: /Persönlich/ })
      .first()
      .click();
    await request;
    expect(page.url()).toBe(before);
    expect(await context(page)).toEqual(initial);
    expect(await page.locator("html").getAttribute("data-nav-pending")).toBe("");
    response.resolve();
    await page.locator('[data-k2-part="Pane"]:not([data-detail-empty]) [data-k2-part="Empty"]').waitFor();
    expect(await page.locator("html").getAttribute("data-nav-pending")).toBeNull();
    expect(await context(page)).toEqual([{ scope: { type: "contacts.book", id: "Book02" }, open: [] }]);
    expect(errors).toEqual([]);
  } finally {
    response.resolve();
    await page.close();
  }
}, 30000);

for (const status of [403, 404]) {
  test(`an unavailable contact clears the panel context after a ${status}`, async () => {
    const { page, errors } = await open(1440);
    try {
      await page.route("**/directory/Book01/Cont02", (route) => route.fulfill({ status }));
      await page.getByRole("link", { name: "Jonas Bach", exact: true }).click();
      await page.getByRole("alert").filter({ hasText: "Dieser Kontakt ist nicht verfügbar." }).waitFor();
      expect(await context(page)).toEqual([{ scope: null, open: [] }]);
      expect(await page.locator("html").getAttribute("data-nav-pending")).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
}

test("a late contact response cannot replace a newer selection, a failed request can be retried", async () => {
  const { page, errors } = await open(1440);
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    let attempts = 0;
    await page.route("**/directory/Book01/Cont02", async (route) => {
      if (++attempts === 1) {
        await delayed;
        await route.fulfill({ json: reader(next) });
        return;
      }
      if (attempts === 2) {
        await route.fulfill({ status: 503 });
        return;
      }
      await route.continue();
    });
    const select = (name: string) => page.getByRole("link", { name, exact: true }).click();
    const request = page.waitForRequest("**/directory/Book01/Cont02");
    const initial = await context(page);
    await select("Jonas Bach");
    await request;
    // Between two contacts the pane stays open, but nothing from the previous card remains.
    expect(await page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="Loading"]').count()).toBe(1);
    expect(await page.getByText(malin.memo!).count()).toBe(0);
    expect(await page.locator("html").getAttribute("data-nav-pending")).toBe("");
    expect(await context(page)).toEqual(initial);
    const length = await page.evaluate(() => history.length);
    await select("Malin Adler");
    release();
    await page.locator('a[href^="mailto:"]').waitFor();
    expect(await page.locator("html").getAttribute("data-nav-pending")).toBeNull();
    expect(await context(page)).toEqual(initial);
    // Returning to the shown contact ends the request; the address never changed, so no entry is added.
    expect(await page.evaluate(() => history.length)).toBe(length);
    await select("Jonas Bach");
    const retry = page.getByRole("button", { name: /Erneut/ }).first();
    await retry.waitFor();
    expect(await context(page)).toEqual(initial);
    await retry.click();
    await page.getByRole("button", { name: "Bearbeiten", exact: true }).waitFor();
    expect(await page.locator('a[href^="mailto:"]').count()).toBe(0);
    expect(attempts).toBe(3);
    expect(await page.locator("html").getAttribute("data-nav-pending")).toBeNull();
    expect(await context(page)).toEqual([{ scope: null, open: [{ type: "contacts.contact", id: "Cont02" }] }]);
    expect(errors).toEqual([]);
  } finally {
    release();
    await page.close();
  }
}, 30000);

test("deletion closes the menu before asking and Escape leaves the contact intact", async () => {
  const { page, errors } = await open(1440);
  try {
    const deletes: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "DELETE") deletes.push(request.url());
    });
    const head = page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Malin Adler" });
    await head.getByRole("button", { name: "Weitere Aktionen" }).click();
    const item = page.getByRole("menuitem", { name: "Kontakt löschen" });
    await item.click();
    const question = page.getByRole("alertdialog");
    await question.waitFor();
    await item.waitFor({ state: "hidden" });
    expect(await question.innerText()).toContain("Malin Adler");
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "hidden" });
    await head.getByRole("button", { name: "Bearbeiten" }).waitFor();
    expect(deletes).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("Duplicate opens the new contact and keeps the original address book", async () => {
  const { page, errors } = await open(1440);
  try {
    let count = 0;
    await page.route("**/books/Book01/contacts/Cont01/duplicate", async (route) => {
      if (route.request().method() === "POST") count++;
      await route.fulfill({ json: { ...malin, id: "Copy01" } });
    });
    await page.route("**/directory/Book01/Copy01", (route) => route.fulfill({ json: reader({ ...malin, id: "Copy01" }) }));
    const head = page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Malin Adler" });
    await head.getByRole("button", { name: "Weitere Aktionen" }).click();
    await page.getByRole("menuitem", { name: "Kontakt duplizieren" }).click();
    await page.waitForURL(/contact=Copy01/);
    expect(new URL(page.url()).searchParams.get("contactBook")).toBe("Book01");
    expect(count).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("the address book menu opens settings for that book and respects read access", async () => {
  const { page, errors } = await open(1440);
  try {
    expect(await page.getByRole("button", { name: "Aktionen für Persönlich" }).count()).toBe(0);
    await page
      .getByRole("link", { name: /Studio Nord/ })
      .first()
      .hover();
    await page.getByRole("button", { name: "Aktionen für Studio Nord" }).first().click();
    await page.getByRole("menuitem", { name: "Einstellungen für Studio Nord öffnen" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("tab", { name: "Zugriff" }).click();
    await dialog.getByRole("tabpanel", { name: "Zugriff" }).waitFor();
    expect(await dialog.getByText("Studio Nord", { exact: true }).count()).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

for (const width of [1440, 390])
  test(`${width}: the settings show the service accounts with their level and a paused entry, and the deletion names them`, async () => {
    const { page, errors } = await open(width);
    const phone = width === 390;
    const accounts = [
      ["Telefonanlage", "read"],
      ["Webformular", "write"],
      ["Sicherung", "admin"],
    ].map(([name, level], index) => ({
      id: `10000000-0000-4000-8000-00000000000${index}`,
      name,
      avatarHash: null,
      status: "active",
      level,
      key: { id: `key-${index}`, state: "active", createdAt: now, expiresAt: null, lastUsedAt: null },
      managedBy: null,
      createdAt: now,
    }));
    const entry = (name: string, principal: object, permission: string, more: object = {}) => ({
      id: name,
      principal,
      permission,
      displayName: name,
      createdAt: now,
      ...more,
    });
    const picture = async (name: string) => {
      await settled(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      if (shots) await page.screenshot({ path: join(shots, `service-accounts-${name}-${width}.png`) });
    };
    try {
      if (shots) mkdirSync(shots, { recursive: true });
      await page.route(/\/api\/accounts\/users\/[^/]+\/avatar/, (route) => {
        const seed = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
        return route.fulfill({ contentType: "image/svg+xml", body: renderAvatarSvg(robotAvatarFromSeed(seed)) });
      });
      await page.route("**/api/resources/types/contacts.book/service-accounts", (route) =>
        route.fulfill({ json: { path: "/api/contacts/_cloud/service-accounts/book", levels: ["read", "write", "admin"] } }),
      );
      await page.route(/\/api\/contacts\/_cloud\/service-accounts\/book\/Book01(?:\?|$)/, (route) =>
        route.fulfill({
          json: { items: accounts, pagination: { page: 1, per_page: 100, total: 3, total_pages: 1, has_next: false } },
        }),
      );
      await page.route("**/books/Book01/settings-context", (route) =>
        route.fulfill({
          json: {
            book: { id: "Book01", name: "Studio Nord", description: "", createdAt: now, updatedAt: now },
            accessEntries: [
              entry("Mia Muster", { type: "user", userId: "10000000-0000-4000-8000-000000000051" }, "admin"),
              entry("Wandanzeige", { type: "service_account", serviceAccountId: "10000000-0000-4000-8000-000000000061" }, "write", {
                atRest: true,
              }),
            ],
            tags: [],
          },
        }),
      );
      if (phone) {
        await page.addScriptTag({ url: "/shell.js" });
        await page.getByRole("button", { name: "App-Menü" }).click();
        await page
          .locator("dialog .k2b-navigation")
          .getByRole("button", { name: /^Studio Nord:/ })
          .click();
        await page.getByText("Einstellungen für Studio Nord öffnen", { exact: true }).click();
      } else {
        await page
          .getByRole("link", { name: /Studio Nord/ })
          .first()
          .hover();
        await page.getByRole("button", { name: "Aktionen für Studio Nord" }).first().click();
        await page.getByRole("menuitem", { name: "Einstellungen für Studio Nord öffnen" }).click();
      }
      const settings = page.getByRole("dialog", { name: "Adressbuch verwalten" });
      const show = (label: string) =>
        phone
          ? settings.getByRole("combobox", { name: "Bereiche von Adressbuch verwalten" }).selectOption({ label })
          : settings.getByRole("tab", { name: label, exact: true }).click();
      await show("Dienstkonten");
      const line = async (name: string) => {
        const row = settings.locator(".k2-row:visible").filter({ hasText: name });
        await row.waitFor();
        return row.innerText();
      };
      expect(await line("Telefonanlage")).toContain("Darf ansehen");
      expect(await line("Webformular")).toContain("Darf bearbeiten");
      expect(await line("Sicherung")).toContain("Darf verwalten");
      await picture("list");
      await show("Zugriff");
      expect(await line("Wandanzeige")).toContain("Ruht: Dieser Eintrag gibt gerade keinen Zugriff.");
      await picture("access");
      await show("Löschen");
      await settings.getByRole("button", { name: /Adressbuch löschen/ }).click();
      await page.getByText("Auch die Dienstkonten dieses Adressbuchs werden mit ihren API-Schlüsseln gelöscht").waitFor();
      await picture("delete");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);

const otherSelection = "?contact=Cont03&contactBook=Book02";
for (const [start, after, requests] of [
  ["/Book02?sort=updated", "/Book02?sort=updated", 0],
  ["/Book02" + otherSelection, "/Book02" + otherSelection, 0],
  [otherSelection, otherSelection, 1],
  ["?favorites=true&contact=Cont01&contactBook=Book01", "?favorites=true", 1],
  ["/Book01?contact=Cont01&contactBook=Book01", "", 1],
  ["?tag_id=Tag001", "", 1],
  ["/Book01?sort=company", "", 2],
] as const)
  test(`deleting a book from ${start} leaves unrelated contacts and filters in place`, async () => {
    const { page, errors } = await open(1440);
    try {
      const root = `${server.url.origin}/app/contacts`;
      await page.goto(root + start);
      await settled(page);
      const writes: string[] = [];
      const reads: string[] = [];
      const retry = requests === 2;
      await page.route("**/api/contacts/books/*", async (route) => {
        writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
        await route.fulfill({ status: 204 });
      });
      await page.route("**/directory/navigation", (route) => route.fulfill({ json: { books: [navigation.books[1]], tags: [] } }));
      await page.route(/\/directory(?:\?|$)/, async (route) => {
        reads.push(route.request().url());
        if (retry && reads.length === 1) return route.fulfill({ status: 503, json: { message: "Directory unavailable" } });
        await route.fulfill({ json: { items: [], next: null } });
      });
      const book = page.getByRole("link", { name: /Studio Nord/ }).first();
      await book.hover();
      await page.getByRole("button", { name: "Aktionen für Studio Nord" }).first().click();
      await page.getByRole("menuitem", { name: "Einstellungen für Studio Nord öffnen" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("tab", { name: "Löschen" }).click();
      await dialog.getByRole("button", { name: /Adressbuch löschen/ }).click();
      await dialog.getByRole("button", { name: "Löschen", exact: true }).last().click();
      await dialog.waitFor({ state: "hidden" });
      await book.waitFor({ state: "hidden" });
      if (retry) {
        const reload = page.getByRole("button", { name: /Erneut/ });
        await reload.waitFor();
        expect(page.url()).toBe(root);
        await reload.click();
        await reload.waitFor({ state: "hidden" });
      }
      await settled(page);
      expect(writes).toEqual(["DELETE /api/contacts/books/Book01"]);
      expect(page.url()).toBe(root + after);
      expect(reads.length).toBe(requests);
      if (after.includes("favorites")) expect(new URL(reads[0]!).searchParams.get("favorites")).toBe("true");
      if (after.includes("Cont03")) expect(await page.locator("h1").textContent()).toContain("Jonas Bach");
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);

test("choosing a read-only address book never redirects a new contact to a different book", async () => {
  const { page, errors } = await open(1440);
  try {
    await page
      .getByRole("link", { name: /Persönlich/ })
      .first()
      .click();
    await page.waitForURL(/Book02/);
    const create = page.getByRole("button", { name: "Neuer Kontakt", exact: true }).first();
    expect(await create.isDisabled()).toBe(true);
    await page
      .getByRole("link", { name: /Studio Nord/ })
      .first()
      .click();
    await create.click();
    expect(new URL(page.url()).searchParams.get("target")).toBe("Book01");
    await page.locator('input[name="firstName"]').waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

for (const target of ["Book02", "Gone01"]) {
  test(`a new contact link to ${target} cannot open a draft in the first writable book`, async () => {
    const { page, errors } = await open(390);
    try {
      await page.goto(`${server.url.origin}/app/contacts?new=1&target=${target}`);
      await settled(page);
      await page.getByText("Hier kannst du keinen Kontakt anlegen.").waitFor();
      expect(await page.locator('input[name="firstName"]').count()).toBe(0);
      await page.getByRole("button", { name: "Schließen", exact: true }).click();
      await page.waitForURL(`${server.url.origin}/app/contacts`);
      await page.getByRole("link", { name: "Malin Adler", exact: true }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30000);
}

test("creating a book opens shared settings and Access while the list and counts are pending", async () => {
  const { page, errors } = await open(1440);
  const release = Promise.withResolvers<void>();
  try {
    await page.route("**/directory/navigation", async (route) => {
      await release.promise;
      await route.fulfill({
        json: { ...navigation, books: [...navigation.books, { id: "Book03", name: "Team Nord", permission: "admin" }] },
      });
    });
    await page.route("**/directory/counts", async (route) => {
      await release.promise;
      await route.fulfill({ json: counts });
    });
    await page.getByRole("button", { name: "Adressbuch hinzufügen", exact: true }).first().click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('input[name="name"]').fill("Team Nord");
    const loading = page.waitForRequest("**/directory/counts");
    await dialog.getByRole("button", { name: "Speichern", exact: true }).click();
    await loading;
    await page.waitForURL(/contacts\/Book03/);
    const settings = page.getByRole("dialog", { name: "Adressbuch verwalten" });
    await settings.getByRole("tab", { name: "Zugriff" }).click();
    await settings.getByRole("tabpanel", { name: "Zugriff" }).waitFor();
    expect(await dialog.getByText("Team Nord", { exact: true }).count()).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const createContact = page.getByRole("button", { name: "Neuer Kontakt", exact: true }).first();
    expect(await createContact.isDisabled()).toBe(true);
    // Refreshing book metadata and counts is silent once its list has arrived.
    await page.locator('[data-k2-part="VirtualList"]').waitFor();
    expect(await page.locator("html").getAttribute("data-nav-pending")).toBeNull();
    const done = Promise.all([page.waitForResponse("**/directory/counts"), page.waitForResponse("**/directory/navigation")]);
    release.resolve();
    await done;
    await page
      .getByRole("link", { name: /Team Nord/ })
      .first()
      .waitFor();
    await createContact.click();
    expect(new URL(page.url()).searchParams.get("target")).toBe("Book03");
    const first = page.locator('input[name="firstName"]');
    await first.fill("Lea");
    expect(await page.locator('input[name="emails0"],input[name="phones0"],input[name="websites0"],input[name="address-0"]').count()).toBe(
      0,
    );
    await page.getByRole("button", { name: "E-Mail hinzufügen", exact: true }).click();
    await page.locator('input[name="emails0"]').fill("lea@example.test");
    await page
      .getByRole("link", { name: /Team Nord/ })
      .first()
      .hover();
    await page.getByRole("button", { name: "Aktionen für Team Nord" }).first().click();
    await page.getByRole("menuitem", { name: "Einstellungen für Team Nord öffnen" }).click();
    await settings.getByRole("tab", { name: "Zugriff" }).waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    expect(await first.inputValue()).toBe("Lea");
    expect(await page.locator('input[name="emails0"]').inputValue()).toBe("lea@example.test");
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    await page.close();
  }
}, 30000);

test("filters and a company draft stay in the directory and cancel restores the selected contact", async () => {
  const { page, errors } = await open(1440);
  try {
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(request.url());
    });
    await page.getByRole("button", { name: "Neuer Kontakt", exact: true }).first().click();
    await page.locator('input[name="companyName"]').fill("Team Nord");
    expect(await page.locator('input[name="parentContactId"]').count()).toBe(0);
    await page.getByRole("button", { name: "Abbrechen", exact: true }).last().click();
    await page.locator('a[href^="mailto:"]').waitFor();
    await page
      .getByRole("link", { name: /Firmen/ })
      .first()
      .click();
    await page.getByText("oder ein anderes Adressbuch wählen.").first().waitFor();
    await page.goBack();
    await page.locator('a[href^="mailto:"]').waitFor();
    expect(documents).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("an open editor answers links, Back and Forward with its notice and keeps the entries around it", async () => {
  const { page, errors } = await open(1440);
  try {
    const documents: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest()) documents.push(request.url());
    });
    await page.locator('[data-k2-part="RecordHead"]').getByRole("button", { name: "Bearbeiten", exact: true }).click();
    const first = page.locator('input[name="firstName"]');
    await first.waitFor();
    const editing = page.url();
    const later = "/app/contacts?contact=Cont02&contactBook=Book01";
    const length = await page.evaluate((later) => {
      history.pushState({ later: true }, "", later);
      history.back();
      return history.length;
    }, later);
    await page.waitForURL(editing);
    await first.fill("Ungespeichert");
    // Each refusal replaces the notice before it.
    const notice = page.locator(".k2-toast-text:not([data-seen])", { hasText: "Änderungen erst speichern oder abbrechen." });
    const kept = async () => {
      await notice.waitFor();
      await notice.evaluate((element) => element.setAttribute("data-seen", ""));
      await page.waitForURL(editing);
      expect(await page.evaluate(() => history.length)).toBe(length);
      expect(await first.inputValue()).toBe("Ungespeichert");
    };
    await page.evaluate(() => history.back());
    await kept();
    await page.evaluate(() => history.forward());
    await kept();
    await page.evaluate(() => {
      const link = document.createElement("a");
      link.href = "/app/contacts/elsewhere";
      document.getElementById("root")!.append(link);
      link.click();
      link.remove();
    });
    await kept();
    expect(documents).toEqual([]);
    await page.getByRole("button", { name: "Abbrechen", exact: true }).last().click();
    await page.locator('a[href^="mailto:"]').waitFor();
    await page.evaluate(() => history.forward());
    await page.waitForURL(new URL(later, editing).href);
    await page.locator('[data-k2-part="RecordHead"]').filter({ hasText: "Jonas Bach" }).waitFor();
    expect(await page.evaluate(() => history.length)).toBe(length);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("a birthday that the field refuses is not lost: Back, a link and a reload ask first, and the text stays", async () => {
  const { page, errors } = await open(1440);
  try {
    await page.locator('[data-k2-part="RecordHead"]').getByRole("button", { name: "Bearbeiten", exact: true }).click();
    const birthday = page.getByRole("textbox", { name: "Geburtstag" });
    await birthday.fill("31.02.1991");
    await birthday.press("Tab");
    const editing = page.url();
    const notice = page.locator(".k2-toast-text:not([data-seen])", { hasText: "Änderungen erst speichern oder abbrechen." });
    for (const leave of [
      () => page.evaluate(() => history.back()),
      () =>
        page.evaluate(() => {
          const link = document.createElement("a");
          link.href = "/app/contacts/elsewhere";
          document.getElementById("root")!.append(link);
          link.click();
          link.remove();
        }),
    ]) {
      await leave();
      await notice.waitFor();
      await notice.evaluate((element) => element.setAttribute("data-seen", ""));
      await page.waitForURL(editing);
      expect(await birthday.inputValue()).toBe("31.02.1991");
    }
    expect(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30000);

test("sorting and filtering replace the entry of the list, a selection adds one", async () => {
  const { page, errors } = await open(1440);
  try {
    const first = page.url();
    await page
      .getByRole("link", { name: /Favoriten/ })
      .first()
      .click();
    await page.waitForURL(/favorites=true/);
    const length = await page.evaluate(() => history.length);
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    // The menu stays open for the next choice.
    await page.getByRole("menuitemcheckbox", { name: "Erstellt" }).click();
    await page.waitForURL(/sort=created/);
    await page.getByRole("menuitemcheckbox", { name: "Mit" }).first().click();
    await page.waitForURL(/email=yes/);
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => history.length)).toBe(length);
    await page.evaluate(() => history.back());
    await page.waitForURL(first);
    await page.locator('a[href^="mailto:"]').waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("bulk tag retry keeps the original selection and locks actions until the list is current", async () => {
  const { page, errors } = await open(1440);
  const release = Promise.withResolvers<void>();
  const refreshing = Promise.withResolvers<void>();
  try {
    const bodies: unknown[] = [];
    await page.route("**/contacts/bulk/tags", async (route) => {
      bodies.push(route.request().postDataJSON());
      await route.fulfill(bodies.length === 1 ? { status: 503, json: { message: "Failed" } } : { json: {} });
    });
    await page
      .getByRole("link", { name: /Studio Nord/ })
      .first()
      .click();
    await page.waitForURL(/contacts\/Book01/);
    await page.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("menuitem", { name: "Kontakte auswählen" }).click();
    const row = (name: string) => page.locator('[data-k2-part="Row"]').filter({ hasText: name }).first();
    await row("Malin Adler").click();
    const tag = page.getByRole("button", { name: "Tags zuweisen", exact: true });
    await tag.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: "Kunden" }).click();
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Tags hinzufügen", exact: true }).click();
    const retry = page.getByRole("button", { name: /Erneut versuchen/ });
    await retry.waitFor();
    await row("Jonas Bach").click();
    await row("Malin Adler").click();
    let reads = 0;
    await page.route("**/directory/counts", async (route) => {
      reads++;
      refreshing.resolve();
      await release.promise;
      await route.fulfill(reads === 1 ? { status: 503, json: { message: "Counts unavailable" } } : { json: counts });
    });
    await retry.click();
    await refreshing.promise;
    expect(bodies).toEqual([
      { contactIds: ["Cont01"], tagIds: ["Tag001"] },
      { contactIds: ["Cont01"], tagIds: ["Tag001"] },
    ]);
    expect(await tag.isDisabled()).toBeTrue();
    expect(await page.getByText("Tags hinzugefügt").count()).toBe(0);
    release.resolve();
    await page.locator('[data-k2-part="Toast"]').getByText("Tags hinzugefügt").waitFor();
    await tag.waitFor({ state: "hidden" });
    // The tags have been saved. A second retry must only reload data.
    await retry.click();
    await retry.waitFor({ state: "hidden" });
    expect(reads).toBe(2);
    expect(bodies).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    await page.close();
  }
}, 30000);

for (const width of [1440, 390])
  test(`${width}: reopening a contact waits for fresh permission before displaying its details`, async () => {
    const { page, errors } = await open(width);
    const allow = Promise.withResolvers<void>();
    try {
      await page.getByRole("button", { name: width === 390 ? "Kontakte" : "Schließen", exact: true }).click();
      const row = page.getByRole("link", { name: "Malin Adler", exact: true });
      await row.waitFor();
      await page.route("**/directory/Book01/Cont01", async (route) => {
        await allow.promise;
        await route.fulfill({ status: 403 });
      });
      const requested = page.waitForRequest("**/directory/Book01/Cont01");
      await row.click();
      await requested;
      await page.locator('[data-k2-part="Pane"][data-detail] [data-k2-part="Loading"]').waitFor();
      const edit = page.getByRole("button", { name: "Bearbeiten", exact: true });
      expect(await edit.count()).toBe(0);
      expect(await page.getByText(malin.memo!).count()).toBe(0);
      allow.resolve();
      await page.getByText("Dieser Kontakt ist nicht verfügbar.").waitFor();
      expect(await edit.count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      allow.resolve();
      await page.close();
    }
  }, 30000);

// The review of duplicates: one pair after the other, a card for each entry, and the server's merge for the one that
// stays. With CLOUD_CONTACTS_SHOTS set to a folder, the test also leaves its pictures there.
const shots = process.env.CLOUD_CONTACTS_SHOTS;
const double: Contact = {
  ...feedbackContact,
  id: "Cont04",
  firstName: "M.",
  lastName: "Adler",
  companyName: "Fjord Studio",
  phones: [{ ...malin.phones[0]!, id: "phone-2", contactId: "Cont04", phone: "+49 170 5550142" }],
  emails: malin.emails.map((entry) => ({ ...entry, id: "mail-2", contactId: "Cont04" })),
  updatedAt: "2026-10-05T10:00:00.000Z",
};
const pairs = [
  { first: malin, second: double, reasons: ["email"] },
  { first: next, second: { ...next, id: "Cont05", phones: double.phones, updatedAt: "2026-10-06T10:00:00.000Z" }, reasons: ["name"] },
];

/** What Contacts has under each ID now: an entry, `null` for one that is gone, or nothing where it gives no answer. */
type Entries = Record<string, Contact | null | undefined>;
const answerEntries = (page: Page, entries: () => Entries) =>
  page.route(/\/api\/contacts\/books\/Book01\/contacts\/Cont\d+$/, (route) => {
    const entry = entries()[route.request().url().split("/").at(-1)!];
    if (entry) return route.fulfill({ json: entry });
    if (entry === null) return route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Contact not found" } });
    return route.fulfill({ status: 503, json: { code: "app_unavailable" } });
  });
const later = "2026-12-01T10:00:00.000Z";
/** The first pair after its merge: the entry that stays has a new date and the number of the other one. */
const mergedPair: Entries = { Cont01: { ...malin, phones: [...malin.phones, ...double.phones], updatedAt: later }, Cont04: null };

/** Opens the review from the menu of the book. */
const openDuplicates = async (page: Page, width: number) => {
  if (width < 1024) {
    await page.goto(`${server.url.origin}/app/contacts`);
    await page.locator('#root[data-mounted="true"]').waitFor();
    await page.locator(".k2-ws-toggle").click();
  } else
    await page
      .getByRole("link", { name: /Studio Nord/ })
      .first()
      .hover();
  await page.getByRole("button", { name: "Aktionen für Studio Nord" }).first().click();
  await page.getByRole("menuitem", { name: "Duplikate prüfen" }).click();
  return page.getByRole("dialog", { name: "Ist das dieselbe Person?" });
};

/** An element as a person would tell it apart: tag, role and name. Runs in the page, so it takes nothing from here. */
const recordFocus = (page: Page) =>
  page.addInitScript(() => {
    const name = (element: Element | null) => {
      if (!element) return "nothing";
      const label = element instanceof HTMLInputElement ? element.labels?.[0]?.textContent : element.textContent;
      return `${element.tagName} ${element.getAttribute("role") ?? ""} "${(element.getAttribute("aria-label") ?? label ?? "").slice(0, 40)}"`;
    };
    const changes: string[] = [];
    const note = (change: string) => changes.push(`${Math.round(performance.now())} ms ${change}`) > 5 && changes.shift();
    document.addEventListener("focusin", (event) => note(`to ${name(event.target as Element)}`), true);
    document.addEventListener("focusout", (event) => event.relatedTarget || note(`left ${name(event.target as Element)}`), true);
    Object.assign(window, { focusTrail: () => ({ focused: name(document.activeElement), changes }) });
  });
/** Where the focus is and how it got there, for the message of a red run. */
const focusTrail = (page: Page) =>
  page.evaluate(() => (window as unknown as { focusTrail: () => { focused: string; changes: string[] } }).focusTrail());

/** The message of the page, not the copy of it that a screen reader hears. */
const mergedMessage = (page: Page) => page.locator('[data-slot="toast-title"]').getByText("Kontakte zusammengeführt", { exact: true });
/** The pause of a person between two presses, on the clock of the page. */
const pause = (page: Page, ms: number) => page.clock.fastForward(ms);
/** Stops the clock of the page until `runClock`: only `pause` moves it, so a slow machine adds nothing between two presses. */
const stopClock = async (page: Page) => {
  const stops = (stoppedClocks.get(page) ?? 0) + 1;
  stoppedClocks.set(page, stops);
  // a clock stops only ahead of itself: an hour further each time
  await page.clock.pauseAt(new Date(later).getTime() + stops * 3_600_000);
};
const runClock = (page: Page) => page.clock.resume();
const stoppedClocks = new WeakMap<Page, number>();
/** A new pair takes an answer after 0.6 seconds, and nothing on the screen says so. */
const looked = async (dialog: Locator) => {
  await dialog.getByText(/\d+ von \d+/).waitFor();
  await pause(dialog.page(), 1000);
};

for (const width of [1440, 390])
  test(`at ${width} px duplicates come one pair after the other, the chosen entry stays, and nothing moves`, async () => {
    const { page, errors } = await open(width, { clock: true });
    try {
      const writes: unknown[] = [];
      let left = pairs;
      let answer: { status: number; json: unknown } = { status: 200, json: malin };
      await page.route("**/contacts/duplicates", (route) => route.fulfill({ json: left }));
      await page.route("**/contacts/duplicates/merge", async (route) => {
        writes.push(route.request().postDataJSON());
        if (answer.status === 200) left = left.slice(1);
        await route.fulfill(answer);
      });
      const shoot = async (name: string) => {
        if (!shots) return;
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: join(shots, `${name}-${width}.png`) });
      };
      const dialog = await openDuplicates(page, width);
      await dialog.getByText("Gleiche E-Mail-Adresse · 1 von 2").waitFor();
      const first = dialog.getByRole("radio", { name: "Malin Adler" });
      const second = dialog.getByRole("radio", { name: "M. Adler" });
      expect(await first.isChecked()).toBe(true);
      // what sets an entry apart comes first, then what both say
      expect(await dialog.locator(".k2-tile-button").nth(1).innerText()).toMatch(/\+49 170 5550142[^]*malin@fjordstudio\.example/);
      const before = await dialogPlaces(dialog);
      const merge = dialog.getByRole("button", { name: "Zusammenführen" });
      await looked(dialog);
      await shoot("duplicates-first");
      await second.check();
      expect(await dialogPlaces(dialog)).toEqual(before);
      await shoot("duplicates-second");
      // only its buttons close it, as before
      await page.keyboard.press("Escape");
      await page.mouse.click(4, 4);
      await settled(page);
      expect(await dialogPlaces(dialog)).toEqual(before);
      answer = { status: 500, json: { message: "Der Server antwortet gerade nicht." } };
      await merge.click();
      await dialog.getByRole("status").getByText("Der Server antwortet gerade nicht.").waitFor();
      expect(await second.isChecked()).toBe(true);
      expect(await dialogPlaces(dialog)).toEqual(before);
      answer = { status: 409, json: { message: "Contacts changed while merging; review them again" } };
      await merge.click();
      await dialog.getByRole("status").getByText("Nicht zusammengeführt, weil sich einer der Einträge geändert hat.").waitFor();
      // the entries have been read again
      await dialog.locator('[data-slot="foot"] [aria-busy="true"]').waitFor({ state: "detached" });
      expect(await second.isChecked()).toBe(true);
      expect(await dialogPlaces(dialog)).toEqual(before);
      await shoot("duplicates-error");
      answer = { status: 200, json: double };
      await merge.click();
      await dialog.getByText("Gleicher Name · 2 von 2").waitFor();
      // the next pair stands where the first stood: the dialog, its content and its buttons
      const following = (await dialogPlaces(dialog)).parts;
      expect([...following.slice(0, 2), ...following.slice(-2)]).toEqual([...before.parts.slice(0, 2), ...before.parts.slice(-2)]);
      const chosen = { keepId: double.id, removeId: malin.id, keepUpdatedAt: double.updatedAt, removeUpdatedAt: malin.updatedAt };
      expect(writes).toEqual([chosen, chosen, chosen]);
      expect(await inSmallWindow(dialog)).toEqual({ buttons: true, end: true });
      await looked(dialog);
      // the last pair stays as it is: the dialog has nothing left to ask, and the page says what was merged
      await dialog.getByRole("button", { name: "Beide behalten" }).click();
      await dialog.waitFor({ state: "detached" });
      await mergedMessage(page).waitFor();
      expect(writes).toHaveLength(3);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60000);

// A merge cannot be taken back and the buttons keep their place, so whatever a person does with one press too many must
// not decide the next pair, nor reach the page once the last pair closes the dialog.
type Press = (page: Page, button: Locator) => Promise<void>;
const middle = async (button: Locator) => {
  const box = (await button.boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
};
const twoClicks =
  (gap: number): Press =>
  async (page, button) => {
    const at = await middle(button);
    await page.mouse.click(...at);
    await pause(page, gap);
    // the browser counts the second click of a double click; the test driver has to be told
    await page.mouse.click(...at, { clickCount: 2 });
  };
const twoTaps: Press = async (page, button) => {
  const at = await middle(button);
  await page.touchscreen.tap(...at);
  await pause(page, 150);
  await page.touchscreen.tap(...at);
};
const twice =
  (key: string): Press =>
  async (page, button) => {
    await button.focus();
    await page.keyboard.press(key);
    await pause(page, 150);
    await page.keyboard.press(key);
  };
/** A key held for two seconds: the system repeats it after a moment. */
const held =
  (key: string): Press =>
  async (page, button) => {
    await button.focus();
    await page.keyboard.down(key);
    await pause(page, 400);
    for (let waited = 400; waited < 2000; waited += 40) {
      await page.keyboard.down(key);
      await pause(page, 40);
    }
    await page.keyboard.up(key);
  };
const presses: Record<string, Press> = {
  "two clicks 120 ms apart": twoClicks(120),
  "two clicks 200 ms apart": twoClicks(200),
  "two clicks 300 ms apart": twoClicks(300),
  "two clicks 450 ms apart": twoClicks(450),
  "two taps": twoTaps,
  "Enter twice": twice("Enter"),
  "Enter held": held("Enter"),
  "Space twice": twice(" "),
  "Space held": held(" "),
};
const many = [...pairs, { ...pairs[1]!, first: { ...next, id: "Cont06" }, second: { ...next, id: "Cont07" } }];

for (const [button, delay] of [
  ["Zusammenführen", 5],
  ["Zusammenführen", 400],
  ["Beide behalten", 5],
] as const)
  test(`one press too many on "${button}" decides only the pair it was meant for (answers after ${delay} ms)`, async () => {
    const cases = Object.entries(presses).flatMap(([name, press]) => [false, true].map((last) => ({ name, press, last })));
    const seen: unknown[] = [];
    // a few pages side by side, each for several cases: a page of its own for every case takes WebKit's memory
    const lane = async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", hasTouch: true });
      page.setDefaultTimeout(10_000);
      await page.clock.install({ time: new Date(later) });
      const errors = pageErrors(page);
      try {
        await recordFocus(page);
        let merges = 0;
        let left = many;
        await page.route("**/contacts/duplicates", async (route) => {
          await Bun.sleep(delay);
          await route.fulfill({ json: left });
        });
        await page.route("**/contacts/duplicates/merge", async (route) => {
          merges += 1;
          await Bun.sleep(delay);
          left = left.slice(1);
          await route.fulfill({ json: malin });
        });
        await page.goto(`${server.url.origin}/app/contacts?contact=Cont01&contactBook=Book01`);
        await settled(page);
        await page.evaluate(() => {
          window.addEventListener(
            "click",
            (event) => {
              if (event.target instanceof Element && !event.target.closest('[role="dialog"]')) document.body.dataset.hit = "";
            },
            true,
          );
        });
        for (let next = cases.shift(); next; next = cases.shift()) {
          const { name, press, last } = next;
          merges = 0;
          left = last ? many.slice(0, 1) : many;
          const dialog = await openDuplicates(page, 1440);
          const target = dialog.getByRole("button", { name: button });
          await looked(dialog);
          await page.evaluate(() => delete document.body.dataset.hit);
          const menus = await page.getByRole("menu").count();
          await stopClock(page);
          await press(page, target);
          await runClock(page);
          if (last) await dialog.waitFor({ state: "detached" });
          else {
            await dialog.getByText("2 von 3").waitFor();
            // nothing that was pressed before is still on its way
            await looked(dialog);
            await dialog.getByText("2 von 3").waitFor();
          }
          seen.push({
            name,
            last,
            merges,
            hit: await page.evaluate(() => "hit" in document.body.dataset),
            // the menu that opened the dialog may still be closing, so only one more counts
            menuOpened: (await page.getByRole("menu").count()) > menus,
            // the focus stands on the new pair, which tells a screen reader that it is a new one
            focus:
              last ||
              (await dialog.locator("input:checked").evaluateAll((all) => all.some((input) => input === document.activeElement))) ||
              (await focusTrail(page)),
          });
          if (last) continue;
          await dialog.locator('[data-slot="head"]').getByRole("button", { name: "Schließen" }).click();
          await dialog.waitFor({ state: "detached" });
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    };
    const expected = cases.map(({ name, last }) => ({
      name,
      last,
      merges: button === "Zusammenführen" ? 1 : 0,
      hit: false,
      menuOpened: false,
      focus: true,
    }));
    // lanes that wait for the server cost nothing
    await Promise.all(Array.from({ length: delay > 100 ? 6 : 3 }, lane));
    expect(seen).toHaveLength(expected.length);
    for (const one of expected) expect(seen).toContainEqual(one);
  }, 120_000);

test("a press that is still down when the next pair comes does not decide it", async () => {
  const { page, errors } = await open(1440, { clock: true });
  try {
    let merges = 0;
    let left = many;
    await page.route("**/contacts/duplicates", (route) => route.fulfill({ json: left }));
    await page.route("**/contacts/duplicates/merge", async (route) => {
      merges += 1;
      await Bun.sleep(400);
      left = left.slice(1);
      await route.fulfill({ json: malin });
    });
    const dialog = await openDuplicates(page, 1440);
    await looked(dialog);
    const [merge, both] = [dialog.getByRole("button", { name: "Zusammenführen" }), dialog.getByRole("button", { name: "Beide behalten" })];
    // so that the new pair is not ready before the pointer is down, however late that is
    await stopClock(page);
    await merge.click();
    // the button keeps its place while the merge runs
    await settled(page);
    await page.mouse.move(...(await middle(both)));
    await page.mouse.down();
    await dialog.getByText("2 von 3").waitFor();
    await pause(page, 1200);
    await page.mouse.up();
    await runClock(page);
    await looked(dialog);
    await dialog.getByText("2 von 3").waitFor();
    expect(merges).toBe(1);
    // and the next deliberate press works
    await both.click();
    await dialog.getByText("3 von 3").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

// A person who works through a long list with the keyboard keeps one pace and does not look at every pair for long. A key
// that comes too early must neither skip the buttons nor reach the one that closes the dialog.
test("five pairs by keyboard alone: Tab finds the same button on each, at every pace, and the dialog stays open", async () => {
  const list = Array.from({ length: 5 }, (_, index) => ({
    ...pairs[1]!,
    first: { ...next, id: `First${index}` },
    second: { ...next, id: `Second${index}` },
  }));
  const walk = async (pace: number) => {
    const { page, errors } = await open(1440, { clock: true });
    try {
      let merges = 0;
      await page.route("**/contacts/duplicates", (route) => route.fulfill({ json: list }));
      await page.route("**/contacts/duplicates/merge", (route) => {
        merges += 1;
        return route.abort();
      });
      await recordFocus(page);
      await page.reload();
      await settled(page);
      const dialog = await openDuplicates(page, 1440);
      await looked(dialog);
      const reached: unknown[] = [];
      // a pair takes at most the wait and one more round
      const rounds = 4 * (Math.ceil(600 / (2 * pace)) + 2);
      for (let round = 0; round < rounds && !(await dialog.getByText("5 von 5").isVisible()); round += 1) {
        await page.keyboard.press("Tab");
        const text = await page.evaluate(() => document.activeElement?.textContent ?? "");
        reached.push(text === "Beide behalten" ? text : await focusTrail(page));
        await pause(page, pace);
        await page.keyboard.press("Enter");
        await pause(page, pace);
      }
      await dialog.getByText("5 von 5").waitFor();
      expect({ pace, reached: [...new Set(reached)], merges, errors }).toEqual({
        pace,
        reached: ["Beide behalten"],
        merges: 0,
        errors: [],
      });
      // and every other button is where the Tab key looks for it
      const order: string[] = [];
      for (let step = 0; step < 3; step += 1) {
        await page.keyboard.press("Tab");
        order.push(
          await page.evaluate(() => document.activeElement?.textContent || document.activeElement?.getAttribute("aria-label") || ""),
        );
      }
      expect(order).toEqual(["Beide behalten", "Zusammenführen", "Schließen"]);
    } finally {
      await page.close();
    }
  };
  await Promise.all([20, 120, 200, 350, 700].map(walk));
}, 180_000);

// The page behind the dialog turns inert only one frame after the dialog stands there. A menu that stayed open behind it
// took the focus back when the dialog came to cover it, and the next Tab went to a link behind the dialog. The test holds
// that frame back, so the order does not depend on the machine.
test("the menu that opened the review of duplicates is gone and takes no focus back, also before the page is inert", async () => {
  const { page, errors } = await open(1440);
  try {
    await recordFocus(page);
    await page.reload();
    await settled(page);
    await page.route("**/contacts/duplicates", (route) => route.fulfill({ json: pairs }));
    await page
      .getByRole("link", { name: /Studio Nord/ })
      .first()
      .hover();
    const actions = page.getByRole("button", { name: "Aktionen für Studio Nord" }).first();
    await actions.click();
    await page.evaluate(() => {
      window.requestAnimationFrame = () => 0;
    });
    await page.getByRole("menuitem", { name: "Duplikate prüfen" }).click();
    const dialog = page.getByRole("dialog", { name: "Ist das dieselbe Person?" });
    const pair = dialog.getByRole("radio", { name: "Malin Adler" });
    await pair.and(page.locator(":focus")).waitFor();
    // the pointer moves on, off the place of the menu
    await page.mouse.move(700, 450);
    await page.mouse.move(720, 460);
    expect({ menus: await page.getByRole("menu").count(), focus: await focusTrail(page) }).toMatchObject({
      menus: 0,
      focus: { focused: expect.stringContaining("Malin Adler") },
    });
    await page.keyboard.press("Tab");
    expect(await focusTrail(page)).toMatchObject({ focused: expect.stringContaining("Beide behalten") });
    // and closing leaves the person on the button of the menu
    await dialog.getByRole("button", { name: "Schließen" }).click();
    await dialog.waitFor({ state: "detached" });
    await actions.and(page.locator(":focus")).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

/** Contacts with its code in the parts a release has: `code` decides what becomes of the part with the review. */
const openWithLateReview = async (code: (route: Route, body: string) => Promise<void>, width = 1440, hasTouch = false) => {
  const { outputs, scripts } = await splitV2Entry(resolve(import.meta.dir, "Directory.browser-harness.tsx"));
  const review = [...outputs].find(([, output]) => Object.keys(output.inputs).some((path) => path.endsWith("ContactDuplicatesDialog.tsx")));
  if (!review) throw new Error("The review of duplicates is no module of its own");
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce", hasTouch });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  /** The books whose duplicates were asked for. */
  const reads: string[] = [];
  await page.route("**/contacts/duplicates", (route) => {
    reads.push(new URL(route.request().url()).pathname.split("/").at(-3)!);
    return route.fulfill({ json: pairs });
  });
  await page.route(/\.js$/, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === "shell.js") return route.continue();
    const body = name === "entry.js" ? 'import "./Directory.browser-harness.js";' : scripts.get(name);
    if (body === undefined) return route.fulfill({ status: 404 });
    if (name === review[0]) return code(route, body);
    return route.fulfill({ contentType: "text/javascript", body });
  });
  await page.addInitScript({ content: ownerlessGuard });
  const list = width < 1024 ? "?writable" : "?contact=Cont01&contactBook=Book01&writable";
  await page.goto(`${server.url.origin}/app/contacts${list}`);
  await settled(page);
  const actions = (book = "Studio Nord") => page.getByRole("button", { name: `Aktionen für ${book}` }).first();
  const openMenu = async (book = "Studio Nord") => {
    if (width >= 1024)
      await page
        .getByRole("link", { name: new RegExp(book) })
        .first()
        .hover();
    else if (!(await actions(book).isVisible())) await page.locator(".k2-ws-toggle").click();
    await actions(book).click();
  };
  const entry = page.getByRole("menuitem", { name: "Duplikate prüfen" });
  const busy = entry.and(page.locator('[aria-busy="true"]'));
  const dialog = page.getByRole("dialog", { name: "Ist das dieselbe Person?" });
  return { page, errors, reads, actions, openMenu, entry, busy, dialog };
};
/**
 * Waits until nothing moves for two frames. Unlike `settled`, a movement that starts meanwhile is waited for as well:
 * what follows a choice starts its own.
 */
const still = (page: Page) =>
  page.evaluate(async () => {
    const moving = () =>
      // those that follow a scroll never end, so only those on the page's clock count
      document
        .getAnimations()
        .some(
          (each) =>
            each.timeline === document.timeline &&
            each.playState === "running" &&
            Number.isFinite(each.effect?.getComputedTiming().endTime),
        );
    const end = performance.now() + 5000;
    do await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    while (moving() && performance.now() < end);
  });
/** The code of the review, held back until `arrive`, which resolves once the page had its turn with it. */
const lateCode = () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const code = async (route: Route, body: string) => {
    await held;
    await route.fulfill({ contentType: "text/javascript", body });
  };
  const arrive = async (page: Page) => {
    const loaded = page.waitForResponse((response) => response.url().includes("ContactDuplicatesDialog"));
    release();
    const response = await loaded;
    await response.finished();
    // the page asked for this module before the test does, so what it does with it comes first
    await page.evaluate(async (url) => {
      await import(url);
      await new Promise((resolve) => setTimeout(resolve));
    }, response.url());
    await still(page);
  };
  return { code, arrive, release: () => release() };
};

for (const width of [1440, 390])
  test(`at ${width} px the review whose code comes late opens once, after its menu, with the focus on the pair`, async () => {
    const late = lateCode();
    const { page, errors, reads, actions, openMenu, entry, busy, dialog } = await openWithLateReview(late.code, width);
    try {
      await openMenu();
      await entry.click();
      await busy.waitFor();
      // the same book chosen again: the busy entry takes no second choice
      await entry.dispatchEvent("click");
      expect(await dialog.count()).toBe(0);
      await late.arrive(page);
      const pair = dialog.getByRole("radio", { name: "Malin Adler" });
      await pair.and(page.locator(":focus")).waitFor();
      await page.mouse.move(width / 2, 450);
      await page.mouse.move(width / 2 + 20, 460);
      expect({ dialogs: await dialog.count(), reads, menus: await page.getByRole("menu").count() }).toEqual({
        dialogs: 1,
        reads: ["Book01"],
        menus: 0,
      });
      await page.keyboard.press("Tab");
      await dialog.getByRole("button", { name: "Beide behalten" }).and(page.locator(":focus")).waitFor();
      await dialog.getByRole("button", { name: "Schließen" }).first().click();
      await dialog.waitFor({ state: "detached" });
      if (width >= 1024) await actions().and(page.locator(":focus")).waitFor();
      // and once it is closed, it opens again
      await openMenu();
      await entry.click();
      await pair.waitFor();
      expect(errors).toEqual([]);
    } finally {
      late.release();
      await page.close();
    }
  }, 60_000);

test("while the code of the review comes, only the book chosen last is read", async () => {
  const late = lateCode();
  const { page, errors, reads, openMenu, entry, busy, dialog } = await openWithLateReview(late.code);
  try {
    await openMenu();
    await entry.click();
    await busy.waitFor();
    await page.keyboard.press("Escape");
    await entry.waitFor({ state: "detached" });
    await openMenu("Persönlich");
    await entry.click();
    await busy.waitFor();
    await late.arrive(page);
    await dialog.getByRole("radio", { name: "Malin Adler" }).and(page.locator(":focus")).waitFor();
    expect({ dialogs: await dialog.count(), reads }).toEqual({ dialogs: 1, reads: ["Book02"] });
    expect(errors).toEqual([]);
  } finally {
    late.release();
    await page.close();
  }
}, 60_000);

type Chooser = Awaited<ReturnType<typeof openWithLateReview>>;
type Deed = {
  /** Which width it happens at, when not at both 1440 and 390 px. */
  widths?: number[];
  touch?: boolean;
  /** What the person did before the choice. */
  before?: (chooser: Chooser) => Promise<void>;
  act: (chooser: Chooser, width: number) => Promise<void>;
  /** Whether closing the review leaves the person on the button of the menu, with the sidebar still there. */
  back?: boolean;
};
/** A point of the page well outside the open menu. */
const besideMenu = async (page: Page, width: number) => {
  const box = (await page.getByRole("menu").first().boundingBox())!;
  return { x: width - 8, y: box.y > 60 ? 10 : box.y + box.height + 40 };
};
/** The centre of the button that opens the menu of the book. */
const menuButton = async ({ actions }: Chooser) => {
  const box = (await actions().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const menuOff = (page: Page) => page.getByRole("menu").first().waitFor({ state: "hidden" });

// What happens after the choice and before the code is there, without the person turning away from it.
const keeps: Record<string, Deed> = {
  "looked into another window": {
    act: async ({ page }) => {
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      await menuOff(page);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    },
  },
  "made the window 800 px narrow, so that the sidebar folded away": {
    widths: [1440],
    act: async ({ page }) => {
      await page.setViewportSize({ width: 800, height: 900 });
      await menuOff(page);
    },
  },
  "turned a tablet upright, so that the sidebar folded away": {
    widths: [1180],
    touch: true,
    act: async ({ page }) => {
      await page.setViewportSize({ width: 820, height: 1180 });
      await menuOff(page);
    },
  },
  "turned a phone": { widths: [390], touch: true, act: ({ page }) => page.setViewportSize({ width: 844, height: 390 }) },
  "scrolled with the wheel": {
    act: async ({ page }, width) => {
      await page.mouse.move(width / 2, 450);
      await page.mouse.wheel(0, 300);
    },
  },
  "moved the pointer away": {
    widths: [1440],
    act: async ({ page }) => {
      await page.mouse.move(700, 450);
      await page.mouse.move(720, 460);
    },
  },
  "used the arrow keys": {
    act: async ({ page }) => {
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowUp");
    },
  },
  "pressed the busy entry again": { act: ({ entry }) => entry.click({ force: true }) },
  "opened the menu again and pressed the busy entry": {
    back: true,
    act: async ({ page, openMenu, entry }) => {
      await page.keyboard.press("Escape");
      await openMenu();
      await entry.click({ force: true });
    },
  },
  // nothing here drops the choice, and the menu that is open again closes before the review
  "came back to the window and opened the menu again with the keyboard": {
    widths: [1440],
    back: true,
    act: async ({ page, actions, entry }) => {
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
      await menuOff(page);
      await actions().focus();
      await page.keyboard.press("ArrowDown");
      await entry.waitFor();
    },
  },
};
// And what a person does who has moved on. None of it may be followed by the review later.
const drops: Record<string, Deed> = {
  "pressed Escape": { act: ({ page }) => page.keyboard.press("Escape") },
  "pressed Tab": { act: ({ page }) => page.keyboard.press("Tab") },
  "clicked beside the menu": {
    act: async ({ page }, width) => {
      const { x, y } = await besideMenu(page, width);
      await page.mouse.click(x, y);
    },
  },
  "tapped beside the menu": {
    touch: true,
    act: async ({ page }, width) => {
      const { x, y } = await besideMenu(page, width);
      await page.touchscreen.tap(x, y);
    },
  },
  "clicked the button of the menu": {
    act: async (chooser) => {
      const { x, y } = await menuButton(chooser);
      await chooser.page.mouse.click(x, y);
    },
  },
  "tapped the button of the menu": {
    touch: true,
    act: async (chooser) => {
      const { x, y } = await menuButton(chooser);
      await chooser.page.touchscreen.tap(x, y);
    },
  },
  "clicked beside the menu with the right button": {
    act: async ({ page }, width) => {
      const { x, y } = await besideMenu(page, width);
      await page.mouse.click(x, y, { button: "right" });
    },
  },
  "chose the settings in the same menu": {
    act: async ({ page }) => {
      await page.getByRole("menuitem", { name: "Einstellungen für Studio Nord öffnen" }).click();
      await page.getByRole("dialog").last().locator(":focus").first().waitFor();
      await still(page);
    },
  },
  // the shell opens the search; this page has none, so only the keys are pressed
  "pressed the shortcut of the search": { act: ({ page }) => page.keyboard.press("ControlOrMeta+Shift+K") },
  "went back to the contact before": {
    // on a phone the menu is not in reach from a contact
    widths: [1440],
    before: async ({ page }) => {
      await page.getByRole("link", { name: "Jonas Bach" }).first().click();
      await page.waitForURL(/contact=Cont02/);
      await still(page);
    },
    act: async ({ page }) => {
      await page.goBack();
    },
  },
};
for (const [deeds, opens] of [
  [keeps, true],
  [drops, false],
] as const)
  for (const [deed, { widths = [1440, 390], touch, before, act, back }] of Object.entries(deeds))
    for (const width of widths)
      test(`at ${width} px the review ${opens ? "opens" : "is not opened later"} for a person who ${deed} while its code came`, async () => {
        const late = lateCode();
        const chooser = await openWithLateReview(late.code, width, touch);
        const { page, errors, reads, openMenu, entry, busy, dialog } = chooser;
        const focused = dialog.getByRole("radio", { name: "Malin Adler" }).and(page.locator(":focus"));
        try {
          await before?.(chooser);
          await openMenu();
          await entry.click();
          await busy.waitFor();
          await act(chooser, width);
          await late.arrive(page);
          if (!opens) {
            expect({ dialogs: await dialog.count(), reads }).toEqual({ dialogs: 0, reads: [] });
            // the code is there now: choosing again opens the review
            for (let open = 0; open < 3; open++) await page.keyboard.press("Escape");
            await entry.waitFor({ state: "detached" });
            // on a phone the sidebar is still sliding out
            if (width < 1024) await chooser.actions().waitFor({ state: "hidden" });
            await openMenu();
            await entry.click();
          }
          await focused.waitFor();
          expect({ dialogs: await dialog.count(), reads }).toEqual({ dialogs: 1, reads: ["Book01"] });
          if (back) {
            await dialog.getByRole("button", { name: "Schließen" }).first().click();
            await dialog.waitFor({ state: "detached" });
            await chooser.actions().and(page.locator(":focus")).waitFor();
          }
          expect(errors).toEqual([]);
        } finally {
          late.release();
          await page.close();
        }
      }, 60_000);

test("when the code of the review does not come, the person is told and the entry works again", async () => {
  const { page, openMenu, entry, dialog } = await openWithLateReview((route) => route.abort());
  try {
    await openMenu();
    await entry.click();
    await page.getByText("Ein Teil dieser Seite konnte nicht geladen werden.", { exact: false }).first().waitFor();
    await entry.waitFor({ state: "detached" });
    await openMenu();
    await entry.and(page.locator(":not([aria-disabled])")).click();
    await entry.waitFor({ state: "detached" });
    expect(await dialog.count()).toBe(0);
  } finally {
    await page.close();
  }
}, 60_000);

// What the dialog says after which answer stands in `contact-duplicates.behavior.test.tsx`. One example of each ending is
// here: a merge that worked, one that did not because somebody else was faster, and one nobody can tell.
const says = {
  merged: "Kontakte zusammengeführt",
  notMerged: "Nicht zusammengeführt, weil einer der Einträge inzwischen gelöscht oder geändert wurde.",
  notCertain: "Es ist nicht sicher, ob die Kontakte zusammengeführt wurden.",
};
for (const { ending, entries, list, width } of [
  { ending: "merged", entries: mergedPair, list: many, width: 390 },
  { ending: "merged", entries: mergedPair, list: pairs.slice(0, 1), width: 1440 },
  { ending: "notMerged", entries: { Cont01: malin, Cont04: null }, list: many, width: 1440 },
  { ending: "notMerged", entries: { Cont01: malin, Cont04: null }, list: pairs.slice(0, 1), width: 390 },
  { ending: "notCertain", entries: { Cont01: null, Cont04: null }, list: pairs.slice(0, 1), width: 1440 },
] as const)
  test(`a merge without an answer and then a 404 ends as "${says[ending]}", of ${list.length} at ${width} px`, async () => {
    const { page, errors } = await open(width, { clock: true });
    try {
      let left: readonly unknown[] = list;
      let tries = 0;
      await answerEntries(page, () => entries);
      await page.route("**/contacts/duplicates", (route) => route.fulfill({ json: left }));
      await page.route("**/contacts/duplicates/merge", (route) => {
        tries += 1;
        return tries === 1
          ? route.fulfill({ status: 504, json: { code: "upstream_timeout" } })
          : route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Contact not found" } });
      });
      const dialog = await openDuplicates(page, width);
      const merge = dialog.getByRole("button", { name: "Zusammenführen" });
      const status = dialog.getByRole("status");
      const idle = () => dialog.locator('[data-slot="foot"] [aria-busy="true"]').waitFor({ state: "detached" });
      await looked(dialog);
      await merge.click();
      await status.getByText(says.notCertain).waitFor();
      await dialog.getByText(`1 von ${list.length}`).waitFor();
      await idle();
      left = list.slice(1);
      await looked(dialog);
      await merge.click();
      const message = mergedMessage(page);
      if (ending === "merged" && list.length === 1) {
        // nothing is left to ask, and no error stands below "No duplicates found": the page says what happened
        await dialog.waitFor({ state: "detached" });
        await message.waitFor();
      } else {
        // a pair that was not merged does not count as decided
        await dialog.getByText(list.length === 1 ? "Keine Duplikate gefunden." : ending === "merged" ? "2 von 3" : "1 von 2").waitFor();
        await status.getByText(says[ending], { exact: true }).waitFor();
        await idle();
        expect((await status.innerText()).trim()).toBe(says[ending]);
        if (shots && ending === "notMerged") {
          mkdirSync(shots, { recursive: true });
          await page.screenshot({ path: join(shots, `duplicates-not-merged-${width}.png`) });
        }
        await pause(page, 1000);
        await dialog.locator('[data-slot="head"]').getByRole("button", { name: "Schließen" }).click();
        await dialog.waitFor({ state: "detached" });
        await pause(page, 500);
        expect(await message.count()).toBe(ending === "merged" ? 1 : 0);
      }
      expect(tries).toBe(2);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

test("a merge without an answer is not called done when the dialog closes, and says so late when it turns out to be", async () => {
  const { page, errors } = await open(1440, { clock: true });
  try {
    let left = many;
    const answers = [504, 504, 200];
    await page.route("**/contacts/duplicates", (route) => route.fulfill({ json: left }));
    await page.route("**/contacts/duplicates/merge", (route) => {
      const status = answers.shift()!;
      return route.fulfill({ status, json: status === 200 ? double : { code: "upstream_timeout" } });
    });
    const dialog = await openDuplicates(page, 1440);
    const unsure = dialog.getByRole("status").getByText("Es ist nicht sicher, ob die Kontakte zusammengeführt wurden.");
    const merge = dialog.getByRole("button", { name: "Zusammenführen" });
    await looked(dialog);
    await merge.click();
    await unsure.waitFor();
    await dialog.locator('[data-slot="foot"] [aria-busy="true"]').waitFor({ state: "detached" });
    // closed now, the page reads its list again but does not say that they were merged
    const reads = page.waitForRequest((request) => request.method() === "GET" && request.url().includes("/api/contacts/directory"));
    await dialog.getByRole("button", { name: "Schließen" }).click();
    await dialog.waitFor({ state: "detached" });
    await reads;
    await pause(page, 500);
    expect(await mergedMessage(page).count()).toBe(0);
    // the next time the person keeps both after such a try: the count stays right when the pair goes after all
    await openDuplicates(page, 1440);
    await looked(dialog);
    await merge.click();
    await unsure.waitFor();
    await dialog.locator('[data-slot="foot"] [aria-busy="true"]').waitFor({ state: "detached" });
    await looked(dialog);
    await dialog.getByRole("button", { name: "Beide behalten" }).click();
    await dialog.getByText("2 von 3").waitFor();
    expect(await unsure.count()).toBe(0);
    left = many.slice(2);
    await looked(dialog);
    await merge.click();
    await dialog.getByText("3 von 3").waitFor();
    await dialog.getByRole("status").getByText("Kontakte zusammengeführt").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

// After each answer the focus stands on the new pair, wherever the next press falls. The page itself holds back the list
// of duplicates and lets it go at a named event, so the order does not depend on the speed of the machine.
type Held = { list: unknown[]; fails?: boolean };
type HeldWindow = Window & { heldList?: Held; heldReads: (() => void)[]; letGoAt?: string };
const holdReads = async (page: Page) => {
  await page.addInitScript(() => {
    const held = window as unknown as HeldWindow;
    held.heldReads = [];
    const send = window.fetch;
    window.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!held.heldList || !String(input instanceof Request ? input.url : input).endsWith("/contacts/duplicates"))
        return send(input, init);
      await new Promise<void>((resolve) => held.heldReads.push(resolve));
      const { list, fails } = held.heldList;
      // the body is there at once: the new pair stands before the browser goes on to its next event
      return Object.assign(new Response(null, { status: fails ? 500 : 200 }), { json: async () => (fails ? {} : structuredClone(list)) });
    }, send);
    for (const type of ["pointerup", "keydown"])
      window.addEventListener(type, () => {
        if (held.letGoAt !== type) return;
        held.letGoAt = undefined;
        held.heldReads.shift()?.();
      });
  });
  const answerWith = (held: Held | undefined) =>
    page.evaluate((next) => {
      (window as unknown as HeldWindow).heldList = next;
    }, held);
  const waits = () => page.waitForFunction(() => (window as unknown as HeldWindow).heldReads.length > 0);
  return {
    answerWith,
    waits,
    /** Lets the read that waits have its answer. */
    letGo: async (held?: Held) => {
      await waits();
      if (held) await answerWith(held);
      await page.evaluate(() => (window as unknown as HeldWindow).heldReads.shift()!());
    },
    /** The read that waits has its answer as soon as an event of this type is over. */
    letGoAt: async (type: string) => {
      await waits();
      await page.evaluate((next) => {
        (window as unknown as HeldWindow).letGoAt = next;
      }, type);
    },
  };
};
/** What has the focus: the chosen entry of a pair, or the words of a button. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    if (element instanceof HTMLInputElement && element.checked) return `pair ${element.name.replace("keep-", "")}`;
    return `${element?.tagName} ${element?.getAttribute("aria-label") ?? element?.textContent?.slice(0, 40)}`;
  });
const keyOf = (pair: { first: Contact; second: Contact }) => `pair ${pair.first.id}:${pair.second.id}`;
/** One press on a button at `at`: with a finger, the mouse, or a key of a person who is on it. */
const press = {
  tap: (page: Page, at: readonly [number, number]) => page.touchscreen.tap(...at),
  click: (page: Page, at: readonly [number, number]) => page.mouse.click(...at),
  Enter: (page: Page) => page.keyboard.press("Enter"),
  Space: (page: Page) => page.keyboard.press(" "),
};
const pressNames = ["tap", "click", "Enter", "Space"] as const;
const openHeldReview = async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", hasTouch: true });
  page.setDefaultTimeout(10_000);
  await page.clock.install({ time: new Date(later) });
  const errors = pageErrors(page);
  const reads = await holdReads(page);
  const merges = { count: 0 };
  await page.goto(`${server.url.origin}/app/contacts?contact=Cont01&contactBook=Book01`);
  await settled(page);
  /** Opens the review of `list` in full and holds back every read after that. */
  const review = async (list: unknown[]) => {
    await reads.answerWith(undefined);
    await page.unroute("**/contacts/duplicates");
    await page.route("**/contacts/duplicates", (route) => route.fulfill({ json: list }));
    merges.count = 0;
    const dialog = await openDuplicates(page, 1440);
    await looked(dialog);
    await reads.answerWith({ list: list.slice(1) });
    return {
      dialog,
      merge: dialog.getByRole("button", { name: "Zusammenführen" }),
      both: dialog.getByRole("button", { name: "Beide behalten" }),
    };
  };
  const answerMerges = (answer: (route: Route) => Promise<void>) =>
    page.route("**/contacts/duplicates/merge", (route) => {
      merges.count += 1;
      return answer(route);
    });
  const close = async (dialog: Locator) => {
    await dialog.locator('[data-slot="head"]').getByRole("button", { name: "Schließen" }).click();
    await dialog.waitFor({ state: "detached" });
  };
  return { page, errors, reads, merges, review, answerMerges, close };
};

const moments = ["before the answer", "that the answer overtakes", "in the pause", "after the pause"] as const;
for (const [moment, second] of moments.flatMap((moment) => [[moment, "Zusammenführen"] as const, [moment, "Beide behalten"] as const]))
  test(`after a merge the focus stands on the new pair, also with one more press on "${second}" ${moment}`, async () => {
    const { page, errors, reads, merges, review, answerMerges, close } = await openHeldReview();
    try {
      await answerMerges((route) => route.fulfill({ json: malin }));
      const seen: unknown[] = [];
      const expected: unknown[] = [];
      for (const name of pressNames) {
        const { dialog, merge, both } = await review(many);
        const target = second === "Zusammenführen" ? merge : both;
        // "in the pause" means before the pause of the new pair is over, however long the press takes. Stopping moves
        // the clock an hour on, so it comes before the merge: a read that waits would reach its time limit.
        if (moment === "in the pause") await stopClock(page);
        await merge.click();
        await reads.waits();
        await settled(page);
        const key = name === "Enter" || name === "Space";
        const at = await middle(target);
        if (moment === "in the pause" || moment === "after the pause") {
          await reads.letGo();
          await dialog.getByText("2 von 3").waitFor();
          if (moment === "after the pause") await looked(dialog);
        }
        if (key) await target.focus();
        if (moment === "that the answer overtakes") await reads.letGoAt(key ? "keydown" : "pointerup");
        await press[name](page, at);
        if (moment === "in the pause") await runClock(page);
        if (moment === "before the answer") await reads.letGo();
        // the only press that is meant for the second pair
        const decides = moment === "after the pause";
        if (decides && second === "Zusammenführen") await reads.letGo({ list: many.slice(2) });
        await dialog.getByText(decides ? "3 von 3" : "2 von 3").waitFor();
        const soon = await focused(page);
        await looked(dialog);
        seen.push({
          name,
          pair: await dialog.getByText(/\d von 3/).innerText(),
          merges: merges.count,
          soon,
          late: await focused(page),
        });
        const pair = keyOf(many[decides ? 2 : 1]!);
        expected.push({
          name,
          pair: `Gleicher Name · ${decides ? 3 : 2} von 3`,
          merges: decides && second === "Zusammenführen" ? 2 : 1,
          soon: pair,
          late: pair,
        });
        await close(dialog);
      }
      expect(seen).toEqual(expected);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

test("a press that goes down on a busy button and comes up after the pause leaves the focus on the new pair", async () => {
  const { page, errors, reads, merges, review, answerMerges, close } = await openHeldReview();
  try {
    await answerMerges((route) => route.fulfill({ json: malin }));
    const seen: unknown[] = [];
    const expected: unknown[] = [];
    for (const words of ["Zusammenführen", "Beide behalten"])
      for (const up of ["on the button", "beside it"]) {
        const { dialog, merge, both } = await review(many);
        await merge.click();
        await reads.waits();
        await settled(page);
        await page.mouse.move(...(await middle(words === "Zusammenführen" ? merge : both)));
        await page.mouse.down();
        await reads.letGo();
        await dialog.getByText("2 von 3").waitFor();
        await looked(dialog);
        if (up === "beside it") await page.mouse.move(4, 4);
        await page.mouse.up();
        await looked(dialog);
        seen.push({ words, up, merges: merges.count, pair: await dialog.getByText("2 von 3").count(), focus: await focused(page) });
        expected.push({ words, up, merges: 1, pair: 1, focus: keyOf(many[1]!) });
        await close(dialog);
      }
    expect(seen).toEqual(expected);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

// Without an answer to the merge the dialog reads twice: the first read brings the new pair, and until the second one is
// done the dialog is still busy. A press then does not count either.
test("a new pair that comes while the dialog is still busy keeps the focus after a press, and a person who moved on keeps theirs", async () => {
  const { page, errors, reads, merges, review, answerMerges, close } = await openHeldReview();
  try {
    await answerMerges((route) => route.abort());
    await answerEntries(page, () => ({}));
    const next = keyOf(many[1]!);
    const seen: unknown[] = [];
    const expected: unknown[] = [];
    for (const words of ["Zusammenführen", "Beide behalten", undefined])
      for (const name of words ? pressNames : (["nothing", "Tab"] as const)) {
        const { dialog, merge, both } = await review(many);
        await merge.click();
        await reads.letGo();
        await dialog.getByText("1 von 2").waitFor();
        await reads.waits();
        // the pause of the pair is over, so only the read still holds a press back
        await looked(dialog);
        await settled(page);
        const target = words === "Beide behalten" ? both : merge;
        const at = await middle(target);
        if (name === "Enter" || name === "Space") await target.focus();
        if (name === "Tab") await page.keyboard.press("Tab");
        else if (name !== "nothing") await press[name](page, at);
        const busy = await focused(page);
        await reads.letGo();
        await dialog.locator('[data-slot="foot"] [aria-busy="true"]').waitFor({ state: "detached" });
        seen.push({ words, name, merges: merges.count, busy, after: await focused(page), pair: await dialog.getByText("1 von 2").count() });
        const place = name === "Tab" ? "BUTTON Beide behalten" : next;
        expected.push({ words, name, merges: 1, busy: place, after: place, pair: 1 });
        await close(dialog);
      }
    expect(seen).toEqual(expected);
    expect(errors.filter((error) => !error.includes("ERR_FAILED"))).toEqual([]);
  } finally {
    await page.close();
  }
}, 60_000);

test("the focus stands on the pair after a refused merge and after Retry, and on the button of the menu after the last pair", async () => {
  const { page, reads, merges, review, answerMerges } = await openHeldReview();
  try {
    let refused = true;
    await answerMerges((route) =>
      refused ? route.fulfill({ status: 409, json: { message: "Contacts changed" } }) : route.fulfill({ json: malin }),
    );
    const { dialog, merge } = await review(pairs);
    const idle = () => dialog.locator('[data-slot="foot"] [aria-busy="true"]').waitFor({ state: "detached" });
    // refused, and the read brings the same entries: whoever was on the pair is still there
    await merge.click();
    await reads.waits();
    await dialog.locator("input:checked").and(dialog.locator("input:enabled")).focus();
    await reads.letGo({ list: pairs });
    await idle();
    expect(await focused(page)).toBe(keyOf(pairs[0]!));
    // refused, and an entry has changed: the same people, asked anew
    await looked(dialog);
    await merge.click();
    await reads.letGo({ list: [{ ...pairs[0]!, first: { ...malin, updatedAt: later } }, pairs[1]!] });
    await idle();
    expect(await focused(page)).toBe(keyOf(pairs[0]!));
    // merged, but the list does not come, twice
    refused = false;
    await looked(dialog);
    await merge.click();
    await reads.letGo({ list: [], fails: true });
    const retry = dialog.getByRole("button", { name: "Erneut laden" });
    await retry.waitFor();
    expect(await focused(page)).toBe(keyOf(pairs[0]!));
    await retry.click();
    await reads.letGo({ list: [], fails: true });
    await retry.waitFor();
    expect(await focused(page)).toBe(keyOf(pairs[0]!));
    await retry.focus();
    await page.keyboard.press("Enter");
    await reads.letGo({ list: pairs.slice(1) });
    await dialog.getByText("2 von 2").waitFor();
    expect(await focused(page)).toBe(keyOf(pairs[1]!));
    // the last pair, with a second tap whose finger went down before the answer
    await looked(dialog);
    const at = await middle(merge);
    await page.touchscreen.tap(...at);
    await reads.waits();
    await reads.answerWith({ list: [] });
    await reads.letGoAt("pointerup");
    await page.touchscreen.tap(...at);
    await pause(page, 1000);
    await dialog.waitFor({ state: "detached" });
    await mergedMessage(page).waitFor();
    await page.getByRole("button", { name: "Aktionen für Studio Nord" }).first().and(page.locator(":focus")).waitFor();
    expect(merges.count).toBe(4);
  } finally {
    await page.close();
  }
}, 30_000);
