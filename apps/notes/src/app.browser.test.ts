import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { Browser, BrowserContext, Locator, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../packages/ui/test/browser";
import { build, packageRoot } from "../scripts/build";
import { contentSecurityPolicy } from "../server/app";

const NOW = Date.parse("2026-10-30T12:00:00.000Z");
const READ_ID = "Read0123456789ABCDEFGH";
const EDIT_ID = "Edit0123456789ABCDEFGH";
let directory: string;
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let errors: string[];
let origin: string;
let fixture: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "notes-browser-"));
  try {
    const outdir = join(directory, "dist");
    await build({ development: false, outdir });
    fixture = join(directory, "notizen.zip");
    // Use the real exporter so the UI receives exactly the supported ZIP format.
    const exporter = Bun.spawn([process.execPath, join(packageRoot, "scripts/fixture-export.ts"), fixture, "--now", String(NOW)], {
      stdout: "ignore",
      stderr: "pipe",
    });
    const diagnostic = await new Response(exporter.stderr).text();
    if ((await exporter.exited) !== 0) throw new Error(`Fixture export failed: ${diagnostic}`);
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        if (pathname.startsWith("/api/")) return Response.json({ code: "unavailable" }, { status: 503 });
        const path = resolve(outdir, `.${decodeURIComponent(pathname)}`);
        if (path !== outdir && !path.startsWith(`${outdir}${sep}`)) return new Response(null, { status: 404 });
        const file = Bun.file(path === outdir ? join(outdir, "index.html") : path);
        return new Response((await file.exists()) ? file : Bun.file(join(outdir, "index.html")), {
          // An offline reload must use the worker, never the browser's HTTP cache.
          headers: { "Cache-Control": "no-store", "Content-Security-Policy": contentSecurityPolicy() },
        });
      },
    });
    origin = server.url.origin;
    browser = await launchBrowser();
  } catch (error) {
    await server?.stop(true);
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}, 30_000);

afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    await server?.stop(true);
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});

/** Only Date moves to the fixed instant; timers and animation frames keep running for real. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0)
        super(RealDate.now() + offset); // real clock: flows from the pinned instant
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset; // real clock: flows from the pinned instant
    }
  }
  globalThis.Date = PinnedDate as DateConstructor;
};

/** Marks the welcome note as done, so a test starts on the empty start page instead of in the welcome note. */
const skipWelcome = () => {
  if (!localStorage.getItem("k2b-notes.preferences"))
    localStorage.setItem("k2b-notes.preferences", JSON.stringify({ welcomeCreated: true }));
};

/** The page's content-policy refusals, which leave no page error behind. */
const recordPolicyViolations = () => {
  const violations: string[] = [];
  Object.assign(window, { policyViolations: violations });
  document.addEventListener("securitypolicyviolation", (event) => {
    violations.push(`${event.violatedDirective} ${event.blockedURI}`);
  });
};
const policyViolations = () => page.evaluate(() => (window as unknown as { policyViolations: string[] }).policyViolations);

/** Light pixels in the middle of a filled box: its check, which the rounded corners cannot fake. */
const checkPixels = async (box: Locator) => {
  const png = (await box.screenshot()).toString("base64");
  return page.evaluate(async (png) => {
    const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(bitmap.width / 4, bitmap.height / 4, bitmap.width / 2, bitmap.height / 2);
    let light = 0;
    for (let index = 0; index < data.length; index += 4)
      if (data[index]! > 200 && data[index + 1]! > 200 && data[index + 2]! > 200) light++;
    return light;
  }, png);
};

const openContext = async (serviceWorkers: "allow" | "block", firstVisit = false) => {
  context = await browser.newContext({ locale: "de-DE", viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", serviceWorkers });
  context.setDefaultTimeout(5_000);
  context.setDefaultNavigationTimeout(10_000);
  await context.addInitScript(pinPageClock, NOW);
  await context.addInitScript(recordPolicyViolations);
  if (!firstVisit) await context.addInitScript(skipWelcome);
  page = await context.newPage();
  errors = pageErrors(page);
};

// WebKit sends a page's requests through its service worker, where page.route cannot stub them;
// only the offline test needs the worker and gets a context that allows it.
beforeEach(async () => {
  await openContext("block");
});

afterEach(async () => {
  try {
    expect(errors).toEqual([]);
  } finally {
    await context?.close();
  }
});

// Rendered tables contain their own textboxes; target the Markdown editor itself.
const editor = () => page.getByRole("textbox").and(page.locator('[data-language="markdown"]'));
const cards = () => page.getByRole("main").getByRole("link");
const back = () => page.getByRole("banner").getByRole("link", { name: "Notizen", exact: true });

async function importNotes() {
  await page.goto(origin);
  await page.getByRole("textbox", { name: "Neue Notiz", exact: true }).waitFor();
  await page.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
  await page.getByRole("menuitem", { name: "Notizen importieren", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    dialog.getByRole("button", { name: "Datei wählen", exact: true }).click(),
  ]);
  await chooser.setFiles(fixture);
  await dialog.getByRole("button", { name: "9 Notizen importieren", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("9 Notizen in diesem Browser", { exact: true }).waitFor();
}

async function createNote(text: string) {
  await page.goto(origin);
  await page.getByRole("textbox", { name: "Neue Notiz", exact: true }).fill(text);
  await page.waitForURL(/\/n\/[A-Za-z0-9]{22}$/);
  // Wait for the debounced title before testing persistence with a reload.
  await editor().waitFor();
  await page.waitForFunction((text) => document.querySelector('[role="textbox"]')?.getAttribute("aria-label") === text, text);
  return page.url();
}

async function box(locator: Locator) {
  await locator.waitFor();
  const result = await locator.boundingBox();
  if (!result) throw new Error("Visible control has no bounding box");
  return result;
}

// Ticks a consent box where a person presses: the visible box. The real input is a hidden 1px element.
const agree = async (dialog: Locator, name: RegExp) => {
  await dialog.locator(".k2b-check", { hasText: name }).locator(".k2b-check__control").click();
  expect(await dialog.getByRole("checkbox", { name }).isChecked()).toBe(true);
};

describe("k2b notes · Produktions-SPA", () => {
  test("erster Besuch: die Willkommensnotiz öffnet sich im Editor und kommt nach dem Löschen nicht wieder", async () => {
    await context.close();
    await openContext("block", true);
    await page.goto(origin);
    await page.waitForURL(/\/n\/[A-Za-z0-9]{22}$/);
    await page.getByRole("textbox", { name: "Willkommen", exact: true }).waitFor();
    // CodeMirror renders a viewport, so visit the final paragraph before reading it.
    await editor().press("Control+End");
    await settled(page);
    expect(await editor().innerText()).toContain("Tippe / für mehr.");
    await editor().press("Control+Home");
    await settled(page);
    // A real note, rendered like any other: notice, chart from its table, checklist boxes and a tag pill.
    await page.locator(".cm-notice-card-widget").first().waitFor();
    await page.locator(".cm-query-block-preview svg").first().waitFor();
    expect(await page.locator(".custom-list-task-marker").count()).toBe(3);
    // The checked box shows its check under the policy the site ships with, and nothing else was refused.
    expect(await checkPixels(page.locator(".custom-list-task-marker:checked").first())).toBeGreaterThan(3);
    // Zod probes for eval once inside a try/catch; a real eval would also fail as a page error.
    expect((await policyViolations()).filter((violation) => !violation.startsWith("script-src eval"))).toEqual([]);
    // The sum row is computed and stays out of the chart built from the same table.
    await page.locator(".md-formula-ok", { hasText: "183" }).waitFor();
    // The table's `@kaffee` anchor shows as a quiet label, not as raw Markdown.
    await page.locator(".cm-named-block-handle", { hasText: /^kaffee$/ }).waitFor();
    expect(await editor().innerText()).not.toContain("@kaffee");
    // No footer under the editor; the legal pages sit in the note's menu.
    expect(await page.getByRole("contentinfo").count()).toBe(0);
    await page.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
    expect(await page.getByRole("menuitem", { name: "Datenschutz", exact: true }).isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await page.locator(".n-tagpill", { hasText: "#start" }).click();
    await page.waitForURL(`${origin}/?tag=start`);
    await page.getByText("1 Notiz in diesem Browser", { exact: true }).waitFor();
    await page.reload();
    await page.getByText("1 Notiz in diesem Browser", { exact: true }).waitFor();
    // Deleted, the welcome note does not come back; the empty start page opens a plain draft.
    await cards().first().click();
    await page.getByRole("textbox", { name: "Willkommen", exact: true }).waitFor();
    await page.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
    await page.getByRole("menuitem", { name: "Notiz löschen", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Löschen", exact: true }).click();
    // The empty editor can appear behind the dialog before IndexedDB commits the deletion.
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("textbox", { name: "Neue Notiz", exact: true }).waitFor();
    await page.reload();
    await page.getByRole("textbox", { name: "Neue Notiz", exact: true }).waitFor();
    expect(page.url()).toBe(`${origin}/`);
  }, 25_000);

  test("leere Startseite: Entwurf wird gespeichert und bleibt nach Reload und Rückkehr sichtbar", async () => {
    await page.goto(origin);
    const draft = page.getByRole("textbox", { name: "Neue Notiz", exact: true });
    await draft.waitFor();
    expect(
      await draft.evaluate((element) => {
        const copy = element.cloneNode(true);
        if (!(copy instanceof HTMLElement)) throw new Error("Expected an editor element");
        copy.querySelector(".cm-placeholder")?.remove();
        return copy.textContent?.trim();
      }),
    ).toBe("");
    const text = "Mein erster Gedanke";
    await draft.fill(text);
    await page.waitForURL(/\/n\/[A-Za-z0-9]{22}$/);
    await page.getByRole("textbox", { name: text, exact: true }).waitFor();
    await page.reload();
    await page.getByRole("textbox", { name: text, exact: true }).waitFor();
    expect(await editor().innerText()).toBe(text);
    await back().click();
    await page.waitForURL(`${origin}/`);
    await page.getByText("1 Notiz in diesem Browser", { exact: true }).waitFor();
    expect(await cards().count()).toBe(1);
    expect(await cards().first().innerText()).toContain(text);
  }, 20_000);

  test("ZIP importieren: neun Karten plus Weiterschreiben, Tag-Filter überlebt Reload", async () => {
    await importNotes();
    const regularCount = await cards().filter({ hasNotText: "Weiterschreiben" }).count();
    expect(await cards().filter({ hasText: "Weiterschreiben" }).count()).toBe(1);
    await page
      .getByRole("group", { name: "Nach Tag filtern" })
      .getByRole("button", { name: /^verein\s+2$/ })
      .click();
    await page.waitForURL(`${origin}/?tag=verein`);
    expect(await cards().count()).toBe(2);
    await page.reload();
    await page.getByRole("button", { name: /^verein\s+2$/, pressed: true }).waitFor();
    expect(new URL(page.url()).searchParams.get("tag")).toBe("verein");
    expect(await cards().count()).toBe(2);
    expect(await cards().allTextContents()).toEqual(
      expect.arrayContaining([expect.stringContaining("Gartenverein"), expect.stringContaining("Satzungsentwurf")]),
    );
    // The "Weiterschreiben" card stands in for the newest note's own card, as in mockup v4.
    expect(regularCount).toBe(8);
    // A note card is an island: it carries the island shadow of @k2b/ui, like a note card in Notebooks.
    expect(
      await cards()
        .first()
        .evaluate((card) => {
          const probe = document.body.appendChild(document.createElement("div"));
          probe.style.boxShadow = "var(--k2b-shadow-raised)";
          const raised = getComputedStyle(probe).boxShadow;
          probe.remove();
          return raised !== "none" && getComputedStyle(card).boxShadow === raised;
        }),
    ).toBe(true);
  }, 20_000);

  test("Control+K: Volltexttreffer öffnen und eine erfolglose Suche anbieten", async () => {
    await importNotes();
    await page.keyboard.press("Control+k");
    const search = page.getByRole("combobox", { name: "Suchbegriff", exact: true });
    await search.fill("tram");
    await page
      .getByRole("group", { name: "Im Text", exact: true })
      .getByRole("option", { name: /Lissabon im März/ })
      .first()
      .waitFor();
    await search.press("Enter");
    await page.waitForURL(`${origin}/n/lissabon00000000000000`);
    await page.getByRole("textbox", { name: "Lissabon im März", exact: true }).waitFor();
    await page.keyboard.press("Control+k");
    await search.fill("kürbis");
    await page.getByText("Nichts zu „kürbis“", { exact: true }).waitFor();
    expect(await page.getByRole("button", { name: "Notiz „kürbis“ anlegen", exact: true }).isVisible()).toBe(true);
  }, 20_000);

  test("Teilen: Zustimmung, sichtbarer 503-Fehler, Retry mit Links und einmaligem Cloud-Hinweis", async () => {
    await createNote("Eine geteilte Notiz");
    await page.getByRole("button", { name: "Teilen", exact: true }).click();
    const dialog = page.getByRole("dialog");
    const submit = dialog.getByRole("button", { name: "Links erstellen", exact: true });
    expect(await submit.isDisabled()).toBe(true);
    await agree(dialog, /Ich halte mich an die Nutzungsbedingungen/);
    expect(await submit.isDisabled()).toBe(true);
    await agree(dialog, /Ich habe die Datenschutzhinweise gelesen/);
    expect(await submit.isEnabled()).toBe(true);
    const [response] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/api/pads" && response.request().method() === "POST"),
      submit.click(),
    ]);
    expect(response.status()).toBe(503);
    await dialog.getByRole("alert").filter({ hasText: "Hochladen hat nicht geklappt." }).waitFor();
    expect(await dialog.getByText(`/p/${READ_ID}`, { exact: false }).count()).toBe(0);
    expect(READ_ID).toMatch(/^[A-Za-z0-9]{22}$/);
    expect(EDIT_ID).toMatch(/^[A-Za-z0-9]{22}$/);
    await page.route("**/api/pads", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fulfill({ status: 201, json: { readId: READ_ID, editId: EDIT_ID } });
    });
    await dialog.getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await dialog.getByRole("heading", { name: "Notiz ist geteilt", exact: true }).waitFor();
    for (const id of [READ_ID, EDIT_ID])
      expect(await dialog.getByText(`${new URL(origin).host}/p/${id}`, { exact: true }).isVisible()).toBe(true);
    expect(await dialog.getByRole("img", { name: "QR-Code des Bearbeiten-Links", exact: true }).isVisible()).toBe(true);
    expect(await dialog.getByText("Auf dem Handy weiterschreiben", { exact: true }).isVisible()).toBe(true);
    const cloud = dialog.getByRole("link", { name: /Gefällt dir das\? Mit Cloud/ });
    expect(await cloud.isVisible()).toBe(true);
    await dialog.getByRole("button", { name: "Fertig", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.reload();
    await editor().waitFor();
    await page.getByRole("button", { name: "Teilen", exact: true }).click();
    await dialog.getByRole("heading", { name: "Notiz ist geteilt", exact: true }).waitFor();
    expect(await cloud.count()).toBe(0);
  }, 25_000);

  test("Geteilte Notiz: jede Eingabe erreicht das Dokument, kein Editor-Plugin fällt aus", async () => {
    // Writing the record on each keystroke once reconfigured the editor inside its own update; CodeMirror then switched
    // the Yjs binding off and later typing never reached the note.
    const crashes: string[] = [];
    page.on("console", (message) => {
      if (message.text().includes("plugin crashed")) crashes.push(message.text());
    });
    await page.route("**/api/pads", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fulfill({ status: 201, json: { readId: READ_ID, editId: EDIT_ID } });
    });
    await createNote("Geteilt");
    await page.getByRole("button", { name: "Teilen", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await agree(dialog, /Ich halte mich an die Nutzungsbedingungen/);
    await agree(dialog, /Ich habe die Datenschutzhinweise gelesen/);
    await dialog.getByRole("button", { name: "Links erstellen", exact: true }).click();
    await dialog.getByRole("button", { name: "Fertig", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await editor().click();
    await page.keyboard.press("End");
    await page.keyboard.type(" eins");
    await page.keyboard.type(" zwei");
    // The title is derived from the note's Yjs text, so it only changes when typing reached the document.
    await page.waitForFunction(() => document.querySelector('[role="textbox"]')?.getAttribute("aria-label") === "Geteilt eins zwei");
    await page.reload();
    await editor().waitFor();
    await page.waitForFunction(() => document.querySelector(".cm-content")?.textContent?.includes("zwei"), undefined, { timeout: 5_000 });
    expect(crashes).toEqual([]);
  }, 25_000);

  test("Rückgängig: Text in einer Zelle und Text gleich danach in der Notiz sind zwei Schritte", async () => {
    await createNote("Einkauf");
    await editor().fill("Einkauf\n\n| Ware | Menge |\n| --- | --- |\n| Tee | 2 |\n\nEnde");
    const cell = page.locator('.k2b-ste-cell[data-r="1"][data-c="0"]');
    const line = page.locator(".cm-line", { hasText: "Ende" });
    const state = async () => [await cell.innerText(), await line.innerText()].map((text) => text.trim());
    await cell.click();
    await page.keyboard.type("Saft");
    await line.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" gut");
    expect(await state()).toEqual(["Saft", "Ende gut"]);
    for (const expected of [
      ["Saft", "Ende"],
      ["Tee", "Ende"],
    ]) {
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForFunction(
        ([text, last]) =>
          document.querySelector('.k2b-ste-cell[data-r="1"][data-c="0"]')?.textContent?.trim() === text &&
          [...document.querySelectorAll(".cm-line")].some((line) => line.textContent === last),
        expected,
      );
      expect(await state()).toEqual(expected);
    }
  }, 20_000);

  test("Löschen einer geteilten Notiz: mit Server weg, ohne Server ausstehend, ohne Wiederholungsschleife", async () => {
    await importNotes();
    let deletes = 0;
    let serverUp = false;
    await page.route("**/api/pads/*", (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      deletes += 1;
      return serverUp ? route.fulfill({ status: 204 }) : route.fulfill({ status: 503, json: { code: "unavailable" } });
    });
    const remove = async () => {
      await cards().filter({ hasText: "Lissabon im März" }).first().click();
      await page.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
      await page.getByRole("menuitem", { name: "Notiz löschen", exact: true }).click();
      const dialog = page.getByRole("dialog");
      expect(await dialog.getByRole("checkbox", { name: /Auch die geteilte Fassung löschen/ }).isChecked()).toBe(true);
      await dialog.getByRole("button", { name: "Löschen", exact: true }).click();
      await page.getByRole("heading", { name: "Notizen", exact: true }).waitFor();
    };
    // Without the server the note stays as a pending deletion, and nothing retries in a loop.
    await remove();
    await page
      .getByText(/Löschen ausstehend/)
      .first()
      .waitFor();
    await page.waitForTimeout(1_500);
    expect(deletes).toBe(1);
    expect(await cards().filter({ hasText: "Lissabon im März" }).count()).toBe(1);
    // Back online, the retry deletes it once.
    serverUp = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await cards().filter({ hasText: "Lissabon im März" }).first().waitFor({ state: "detached" });
    expect(deletes).toBe(2);
  }, 25_000);

  test("Notizwechsel: Statusbreite und Teilen-Knopf bleiben an ihrem Platz", async () => {
    await importNotes();
    const measurements = [];
    for (const title of ["Lauftraining Herbst", "Lissabon im März", "Gartenverein – Treffen 4. November"]) {
      await cards().filter({ hasText: title }).first().click();
      await page.getByRole("textbox", { name: title, exact: true }).waitFor();
      const status = page.getByRole("banner").getByRole("status");
      await status.waitFor();
      if (title === "Lauftraining Herbst") expect(await status.innerText()).toBe("Nur auf diesem Gerät");
      else await status.filter({ hasText: "Offline · auf diesem Gerät gesichert" }).waitFor();
      await settled(page);
      measurements.push({ status: await box(status), share: await box(page.getByRole("button", { name: "Teilen", exact: true })) });
      await back().click();
      await page.getByRole("heading", { name: "Notizen", exact: true }).waitFor();
    }
    const first = measurements[0]!;
    for (const next of measurements.slice(1)) {
      expect(Math.abs(next.status.width - first.status.width)).toBeLessThanOrEqual(1);
      for (const dimension of ["x", "y", "width", "height"] as const)
        expect(Math.abs(next.share[dimension] - first.share[dimension])).toBeLessThanOrEqual(1);
    }
  }, 20_000);

  test("Fokusrahmen: jedes Textfeld zeigt eine einzige Form, das innere Feld zeichnet nichts", async () => {
    await page.goto(origin);
    const expectOneShape = async (field: Locator) => {
      await field.focus();
      await settled(page);
      const look = await field.evaluate((input) => {
        const inner = getComputedStyle(input);
        const shell = getComputedStyle(input.closest(".k2b-input-shell")!);
        return {
          innerBorder: inner.borderTopWidth,
          innerOutline: inner.outlineStyle,
          innerRadius: inner.borderTopLeftRadius,
          shellBorder: shell.borderTopWidth,
          shellRing: shell.boxShadow,
          shellOutline: shell.outlineStyle,
        };
      });
      expect(look.innerBorder).toBe("0px");
      expect(look.innerOutline).toBe("none");
      expect(look.innerRadius).toBe("0px");
      // The shell draws the 1 px focus edge as one border and the flat focus ring outside it: one shape.
      expect(look.shellBorder).toBe("1px");
      expect(look.shellRing).toMatch(/ 0px 0px 0px 3px$/);
      expect(look.shellOutline).toBe("none");
    };

    await page.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
    await page.getByRole("menuitem", { name: "Einstellungen", exact: true }).click();
    const settings = page.getByRole("dialog");
    await expectOneShape(settings.getByRole("textbox").first());
    await settings.getByRole("button", { name: "Fertig", exact: true }).click();
    await settings.waitFor({ state: "hidden" });

    // The report form opens from the footer of the overview, which needs a note.
    await createNote("Eine Notiz");
    await back().click();
    await page.getByRole("button", { name: "Inhalt melden", exact: true }).click();
    const report = page.getByRole("dialog");
    const fields = report.getByRole("textbox");
    expect(await fields.count()).toBe(3);
    for (const field of await fields.all()) await expectOneShape(field);
  }, 30_000);

  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ])
    test(`Einstellungen ${viewport.width} px: „Alle Daten löschen“ steht links neben „Fertig“ und fragt weiter nach`, async () => {
      await page.setViewportSize(viewport);
      await page.goto(origin);
      await page.getByRole("button", { name: "Weitere Aktionen", exact: true }).click();
      await page.getByRole("menuitem", { name: "Einstellungen", exact: true }).click();
      const dialog = page.getByRole("dialog");
      const clear = await box(dialog.getByRole("button", { name: "Alle Daten löschen", exact: true }));
      const done = await box(dialog.getByRole("button", { name: "Fertig", exact: true }));
      expect(Math.abs(clear.y + clear.height / 2 - (done.y + done.height / 2))).toBeLessThan(1);
      expect(clear.x + clear.width).toBeLessThanOrEqual(done.x);
      expect(done.x + done.width).toBeLessThanOrEqual(viewport.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await dialog.getByRole("button", { name: "Alle Daten löschen", exact: true }).click();
      await page.getByRole("heading", { name: "Alle Daten in diesem Browser löschen", exact: true }).waitFor();
    });

  test("Diagramm: Quelltext ist ein Icon neben Kopieren und Tabelle, derselbe Knopf führt zurück", async () => {
    await context.close();
    await openContext("block", true);
    await page.goto(origin);
    await page.waitForURL(/\/n\/[A-Za-z0-9]{22}$/);
    const group = page.locator(".cm-query-block-widget .notebook-book-chart__actions");
    await group.getByRole("button", { name: "Daten kopieren", exact: true }).waitFor();
    const buttons = group.getByRole("button");
    expect(await buttons.evaluateAll((all) => all.map((button) => button.getAttribute("aria-label")))).toEqual([
      "Daten kopieren",
      "Als Tabelle",
      "Quelltext anzeigen",
    ]);
    const sizes = await Promise.all((await buttons.all()).map(box));
    expect(new Set(sizes.map((size) => `${size.width}×${size.height}×${size.y}`)).size).toBe(1);
    // The widget's `estimatedHeight`: padding, title row, gap and frame. Anything unmeasured makes the note jump on scroll.
    expect((await box(page.locator(".cm-query-block-widget").first())).height).toBe(34 + 28 + 8 + 288);
    const show = page.getByRole("button", { name: "Quelltext anzeigen", exact: true });
    // The icon font is a subset built from the bundle: the glyph has to be in it.
    expect(await show.locator("i.ti-code").evaluate((icon) => getComputedStyle(icon, "::before").content)).not.toBe("none");
    expect(await show.getAttribute("aria-pressed")).toBe("false");
    expect((await show.innerText()).trim()).toBe("");

    await show.click();
    await page.locator(".cm-line", { hasText: ":::chart" }).waitFor();
    expect(await page.locator(".cm-query-block-widget").count()).toBe(0);
    expect(await show.getAttribute("aria-pressed")).toBe("true");

    await show.click();
    await group.getByRole("button", { name: "Daten kopieren", exact: true }).waitFor();
    expect(await page.locator(".cm-line", { hasText: ":::chart" }).count()).toBe(0);
    expect(await show.getAttribute("aria-pressed")).toBe("false");
  });

  test("Offline-Reload: aktiver Service Worker lädt die App und ihre lokalen Notizen", async () => {
    await context.close();
    await openContext("allow");
    await importNotes();
    const previousCount = await cards().count();
    await page.waitForFunction(() => navigator.serviceWorker.controller?.state === "activated", undefined, { timeout: 10_000 });
    await context.setOffline(true);
    try {
      const response = await page.reload();
      expect(response?.fromServiceWorker()).toBe(true);
      await page.getByText("9 Notizen in diesem Browser", { exact: true }).waitFor();
      expect(page.url()).toBe(`${origin}/`);
      expect(await cards().count()).toBe(previousCount);
      for (const title of ["Lauftraining Herbst", "Lissabon im März", "Sauerteig – Notizen"]) {
        expect(await cards().filter({ hasText: title }).first().isVisible()).toBe(true);
      }
      // The editor presentation is part of the offline app, not only the plain editor.
      await cards().filter({ hasText: "Lauftraining Herbst" }).first().click();
      await page.locator(".n-tagpill", { hasText: "#sport" }).waitFor();
      // So is the part with the menus of a table, which the editor loads once a note shows one.
      await editor().click();
      await page.keyboard.press("ControlOrMeta+End");
      await editor().evaluate((element) => {
        const data = new DataTransfer();
        data.setData("text/plain", "\n\n| A |\n| --- |\n| eins |\n| zwei |");
        element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      });
      const cell = (row: number) => page.locator(`.k2b-ste-cell[data-r="${row}"][data-c="0"]`).last();
      await cell(2).click();
      await page.keyboard.press("Alt+ArrowUp");
      await cell(1).getByText("zwei", { exact: true }).waitFor();
    } finally {
      await context.setOffline(false);
    }
  }, 20_000);

  test("Handy 390×844: zwei Kartenspalten, runder Neuerstellen-Knopf und Such-Icon", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await importNotes();
    await settled(page);
    const regular = cards().filter({ hasNotText: "Weiterschreiben" });
    const first = await box(regular.nth(0));
    const second = await box(regular.nth(1));
    const third = await box(regular.nth(2));
    expect(first.width).toBeGreaterThan(140);
    expect(first.width).toBeLessThan(195);
    expect(Math.abs(first.width - second.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(first.y - second.y)).toBeLessThanOrEqual(1);
    expect(second.x).toBeGreaterThan(first.x + first.width);
    expect(Math.abs(third.x - first.x)).toBeLessThanOrEqual(1);
    expect(third.y).toBeGreaterThan(first.y);
    const create = page.getByRole("button", { name: "Neue Notiz", exact: true });
    const fab = await box(create);
    expect(Math.abs(fab.width - fab.height)).toBeLessThanOrEqual(1);
    expect(fab.x + fab.width).toBeGreaterThan(350);
    expect(fab.y + fab.height).toBeGreaterThan(800);
    expect(fab.x + fab.width).toBeLessThanOrEqual(390);
    expect(fab.y + fab.height).toBeLessThanOrEqual(844);
    const radius = await create.evaluate((element) => parseFloat(getComputedStyle(element).borderRadius));
    const search = page.getByRole("button", { name: "Überall suchen", exact: true });
    expect((await box(search)).width).toBeLessThan(60);
    expect((await search.innerText()).trim()).toBe("");
    await search.click();
    await page.getByRole("combobox", { name: "Suchbegriff", exact: true }).waitFor();
    // Mockup v4: a rounded square, 56 px with an 18 px radius.
    expect(radius).toBe(18);
  }, 20_000);

  test("Handy: „Tabelle“ in der Leiste fügt eine Tabelle ein und öffnet in einer Zelle das Tabellenmenü", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await createNote("Sommerfest 2027");
    await editor().click();
    await page.keyboard.press("ControlOrMeta+End");
    const bar = page.locator(".n-accessory");
    const insert = bar.getByRole("button", { name: "Tabelle", exact: true });
    const place = await box(insert);
    await insert.click();
    const header = page.locator('.k2b-ste-cell[data-r="0"][data-c="0"]');
    await page.waitForFunction(() =>
      document.activeElement?.matches('.k2b-ste-table[data-active-r="0"][data-active-c="0"] > .k2b-ste-field'),
    );
    // In a cell the same place opens the shared cell menu, as in Notebooks.
    const menu = bar.getByRole("button", { name: "Tabelle bearbeiten", exact: true });
    expect(await box(menu)).toEqual(place);
    expect(await bar.locator(".ti-dots").count()).toBe(0);
    await menu.click();
    const sheet = page.locator(".k2b-gesture-menu__sheet-menu");
    await sheet.getByRole("menuitemcheckbox", { name: "Kopfzeile" }).waitFor();
    await page.getByRole("button", { name: "Fertig", exact: true }).click();
    await sheet.waitFor({ state: "detached" });
    await page.waitForFunction(() =>
      document.activeElement?.matches('.k2b-ste-table[data-active-r="0"][data-active-c="0"] > .k2b-ste-field'),
    );
    expect(await header.isVisible()).toBe(true);
  }, 20_000);
});
