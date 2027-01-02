import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GeoMapSnapshotManifestSchema } from "@k2b/cloud/contracts/geo-snapshot";
import type { Browser, Page } from "playwright";
import { launchBrowser, settled } from "../../../../../../../packages/ui/test/browser";
import { notebookMapRevision, parseNotebookMapBlocks } from "../../lib/map-blocks";
import { createNotebookMapFixtureServer } from "./notebook-maps.browser-server";

declare global {
  interface Window {
    notebookEditorFixture: { markdown(): string; typePrefix(): void; undo(): void; redo(): void; remoteChange(): void; dispose(): void };
  }
}
let browser: Browser;
let fixture: Awaited<ReturnType<typeof createNotebookMapFixtureServer>>;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  fixture = await createNotebookMapFixtureServer();
  server = fixture.server;
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await fixture?.dispose();
});
// A timed-out snapshot must not continue against another case's fixture state.
afterEach(async () => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});
const first = (page: Page) => page.locator("figure.notebook-map").first();
async function open(query = "", width = 1440) {
  const context = await browser.newContext({ viewport: { width, height: 1000 } });
  const page = await context.newPage();
  // Snapshot readiness needs animation frames and MapLibre render events; remote WebKit
  // may throttle a newly created background page. Activate it before capture starts.
  await page.bringToFront();
  await page.goto(`${server.url}${query}`);
  await page
    .locator(query.includes("pdf=") ? ".notebook-map-export__preview" : "figure.notebook-map[data-map-enhanced]")
    .first()
    .waitFor();
  return { context, page };
}

test("saved pins have synchronized keyboard selection and safe note, heading and website links", async () => {
  const { context, page } = await open();
  try {
    const list = first(page).getByRole("listbox", { name: "Pins", exact: true });
    await list.focus();
    await page.keyboard.press("End");
    expect(await list.locator('[aria-selected="true"]').innerText()).toContain("Glacis-Park");
    await page.keyboard.press("Home");
    expect(await list.locator('[aria-selected="true"]').innerText()).toContain("Münster");
    expect(await first(page).getByRole("link", { name: "Picknick Samstag" }).getAttribute("href")).toContain("#heading-picknick");
    expect(await first(page).getByRole("link", { name: "Website" }).getAttribute("href")).toBe("https://example.org/museum");
    await first(page).getByRole("button", { name: "Kartenaktionen", exact: true }).click();
    await page.getByRole("menuitem", { name: "Als Liste", exact: true }).click();
    expect(await first(page).locator(".k2b-map-view").count()).toBe(0);
    expect(await first(page).locator(".notebook-map__source").innerText()).toContain("Geoapify");
  } finally {
    await context.close();
  }
});

test("the map block is a still tile that opens the full map with the pins, their links and the list selection", async () => {
  const { context, page } = await open();
  try {
    const list = first(page).getByRole("listbox", { name: "Pins", exact: true });
    await list.focus();
    await page.keyboard.press("End");
    const tile = first(page).locator(".k2b-map-tile__open");
    expect(await tile.getAttribute("aria-label")).toMatch(/^Karte öffnen: /);
    expect(await first(page).locator(".k2b-map-tile button.k2b-map-view__pin").count()).toBe(0);
    await tile.click();
    const dialog = page.locator("dialog[open]");
    await dialog.locator(".k2b-map-dialog").waitFor();
    // The pin chosen in the note's list is the one the full map shows.
    expect(await dialog.locator('.k2b-map-dialog__place[aria-selected="true"]').innerText()).toContain("Glacis-Park");
    await dialog.locator(".k2b-map-dialog__place", { hasText: "Museum Ulm" }).click();
    const website = dialog.locator(".k2b-map-dialog__detail").getByRole("link", { name: "Website" });
    expect(await website.getAttribute("href")).toBe("https://example.org/museum");
    expect(await website.getAttribute("target")).toBe("_blank");
    await dialog.locator(".k2b-map-dialog__place", { hasText: "Münster" }).click();
    expect(await dialog.locator(".k2b-map-dialog__detail").getByRole("link", { name: "Münster besteigen" }).getAttribute("href")).toContain(
      "/notes/Note01",
    );
    // A note block has no stable id: nothing in the URL names the map, and Back closes it onto the tile.
    expect(new URL(page.url()).searchParams.has("map")).toBe(false);
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    await page.waitForFunction(() => document.activeElement?.classList.contains("k2b-map-tile__open"));
    expect(await list.locator('[aria-selected="true"]').innerText()).toContain("Münster");
  } finally {
    await context.close();
  }
});

test("place search adds a pin through link confirmation; cancel leaves the document untouched", async () => {
  const { context, page } = await open();
  try {
    const search = first(page).getByRole("combobox", { name: "Ort für einen Pin suchen" });
    await search.fill("Spatz");
    await first(page)
      .getByRole("button", { name: /Ulmer Spatz/ })
      .click();
    await first(page).getByRole("button", { name: "Abbrechen", exact: true }).click();
    expect(await first(page).locator("[data-pin-id]").count()).toBe(4);
    await search.fill("Spatz");
    await first(page)
      .getByRole("button", { name: /Ulmer Spatz/ })
      .click();
    await first(page).getByRole("textbox", { name: "Website-Adresse" }).fill("https://example.org/spatz");
    await first(page).getByRole("button", { name: "Pin hinzufügen", exact: true }).click();
    expect(await first(page).locator("[data-pin-id]").count()).toBe(5);
    const saved = await page.locator("#saved").textContent();
    expect(saved).toContain("https://example.org/spatz");
    expect(saved).toContain("provenance");
  } finally {
    await context.close();
  }
});

test("empty search and empty map have a visible recovery path", async () => {
  const { context, page } = await open("?state=empty");
  try {
    expect(await first(page).locator('.k2b-placeholder[data-variant="inline"]').innerText()).toBe(
      "Noch keine Pins: Suche oben nach einem Ort.",
    );
    const search = first(page).getByRole("combobox", { name: "Ort für einen Pin suchen" });
    await search.fill("Nichts");
    await first(page).getByText("Keine Orte gefunden:", { exact: false }).waitFor();
    await search.fill("Spatz");
    await first(page)
      .getByRole("button", { name: /Ulmer Spatz/ })
      .waitFor();
    await page.keyboard.press("Escape");
    expect(await first(page).locator(".notebook-map__suggestions").count()).toBe(0);
  } finally {
    await context.close();
  }
});

test("read-only maps have no writes and retain saved route and source lists when unavailable", async () => {
  for (const state of ["off", "person", "cloud"]) {
    const { context, page } = await open(`?state=${state}&readonly=1`);
    try {
      expect(await page.locator(".k2b-map-view").count()).toBe(0);
      expect(await first(page).getByRole("combobox").count()).toBe(0);
      expect(await page.locator(".notebook-map__pin").count()).toBe(4);
      expect(await page.getByText("Route: Geoapify · OpenStreetMap", { exact: true }).count()).toBe(1);
      expect(await page.locator('a[href^="/admin"]').count()).toBe(0);
    } finally {
      await context.close();
    }
  }
});

test("route calculation saves the full returned route; stale writes stay visible as conflicts", async () => {
  const { context, page } = await open("?conflict=1");
  try {
    await first(page).getByRole("button", { name: "Kartenaktionen", exact: true }).click();
    await page.getByRole("menuitem", { name: "Route durch die Pins speichern", exact: true }).click();
    await first(page).getByRole("button", { name: "Route durch die Pins speichern", exact: true }).click();
    await first(page).getByRole("alert").waitFor();
    expect(await first(page).getByRole("alert").innerText()).toContain("während der Bearbeitung geändert");
  } finally {
    await context.close();
  }
});

for (const width of [390, 820, 1440]) {
  test(`phone, tablet and dark keep controls and linked rows within the document (${width}px)`, async () => {
    const { context, page } = await open("", width);
    try {
      await page.locator("html").evaluate((root) => root.classList.add("dark"));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow).toBe(false);
      const mapHeight = await first(page)
        .locator(".k2b-map-view")
        .evaluate((element) => element.getBoundingClientRect().height);
      expect(mapHeight).toBe(width === 390 ? 230 : 320);
      const pinsInside = await first(page)
        .locator(".k2b-map-view")
        .evaluate((map) => {
          const box = map.getBoundingClientRect();
          return [...map.querySelectorAll(".k2b-map-view__pin")].every((pin) => {
            const p = pin.getBoundingClientRect();
            return p.left >= box.left && p.right <= box.right && p.top >= box.top && p.bottom <= box.bottom;
          });
        });
      expect(pinsInside).toBe(true);
    } finally {
      await context.close();
    }
  });
}

for (const width of [1440, 820, 390]) {
  test(`map documents match the approved compact composition without changing ordinary note typography (${width}px)`, async () => {
    const { context, page } = await open("", width);
    try {
      const measured = await page.locator("#notebook-book-content").evaluate((article) => {
        const title = article.querySelector("h1")!;
        const paragraph = article.querySelector("p")!;
        const heading = article.querySelector("h2")!;
        const maps = [...article.querySelectorAll("figure.notebook-map")];
        const firstMap = maps[0]!;
        const titleBox = title.getBoundingClientRect();
        return {
          type: [title, heading, paragraph].map((node) => getComputedStyle(node).fontSize),
          top: titleBox.top - article.getBoundingClientRect().top,
          titleToBody: paragraph.getBoundingClientRect().top - titleBox.bottom,
          bodyToHeading: heading.getBoundingClientRect().top - paragraph.getBoundingClientRect().bottom,
          headingToMap: firstMap.getBoundingClientRect().top - heading.getBoundingClientRect().bottom,
          maps: maps.map((map) => {
            const box = map.querySelector(".k2b-map-view")!.getBoundingClientRect();
            return { width: box.width, height: box.height };
          }),
          searchHeight: firstMap.querySelector(".notebook-map__search")!.getBoundingClientRect().height,
          list: firstMap.querySelector(".notebook-map__pins")!.getBoundingClientRect().height,
          rows: [...firstMap.querySelectorAll(".notebook-map__pin")].map((row) => row.getBoundingClientRect().height),
        };
      });
      expect(measured.type).toEqual(["28px", "19px", "14px"]);
      expect(measured.top).toBe(width === 390 ? 12 : 14);
      expect(measured.titleToBody).toBe(16);
      expect(measured.bodyToHeading).toBe(28);
      expect(measured.headingToMap).toBe(14);
      expect(measured.maps).toEqual([
        { width: width === 390 ? 358 : 696, height: width === 390 ? 230 : 320 },
        { width: width === 390 ? 358 : 696, height: width === 390 ? 200 : 240 },
      ]);
      expect(measured.searchHeight).toBe(38);
      expect(measured.list).toBe(176);
      expect(measured.rows).toEqual([40, 40, 40, 40]);
      const ordinary = await page.locator("#notebook-book-content").evaluate((article) => {
        article.querySelectorAll("figure.notebook-map").forEach((map) => map.remove());
        return ["h1", "h2", "p"].map((selector) => getComputedStyle(article.querySelector(selector)!).fontSize);
      });
      // The title is smaller on the phone.
      expect(ordinary).toEqual([width === 390 ? "26px" : "32px", "19px", "16px"]);
    } finally {
      await context.close();
    }
  });
}

test("style failure keeps saved pins, exposes retry and recovers in place", async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  let failed = true;
  await page.route("**/api/geo/style?**", (route) =>
    failed ? route.fulfill({ status: 503, contentType: "application/json", body: '{"code":"GEO_BUSY"}' }) : route.continue(),
  );
  try {
    await page.goto(server.url.origin);
    await first(page).locator('.k2b-map-view[data-state="error"]').waitFor();
    expect(await first(page).locator(".notebook-map__pin").count()).toBe(4);
    expect(await first(page).locator(".k2b-map-view__pin").count()).toBe(4);
    const before = await first(page).boundingBox();
    failed = false;
    await first(page).getByRole("button", { name: "Erneut versuchen", exact: true }).click();
    await first(page).locator('.k2b-map-view[data-state="ready"]').waitFor();
    expect(await first(page).boundingBox()).toEqual(before);
  } finally {
    await context.close();
  }
});

test("search failures preserve the query, show retry and recover after correction", async () => {
  const { context, page } = await open();
  try {
    const search = first(page).getByRole("combobox", { name: "Ort für einen Pin suchen" });
    await search.fill("Fehler");
    await first(page).getByRole("alert").waitFor();
    expect(await search.inputValue()).toBe("Fehler");
    expect(await first(page).getByRole("button", { name: "Erneut versuchen", exact: true }).count()).toBe(1);
    await search.fill("Spatz");
    await first(page)
      .getByRole("button", { name: /Ulmer Spatz/ })
      .waitFor();
    expect(await first(page).getByRole("alert").count()).toBe(0);
  } finally {
    await context.close();
  }
});

test("a long valid address can be saved without throwing or losing its provenance", async () => {
  const { context, page } = await open();
  try {
    await first(page).getByRole("combobox", { name: "Ort für einen Pin suchen" }).fill("Lang");
    await first(page).locator('.notebook-map__suggestions [role="option"] button').click();
    await first(page).getByRole("combobox", { name: "Verknüpfen mit", exact: true }).click();
    await page.getByRole("option", { name: "Ohne Verknüpfung", exact: true }).click();
    await first(page).getByRole("button", { name: "Pin hinzufügen", exact: true }).click();
    await page.waitForFunction(() => !!document.querySelector("#saved")?.textContent);
    const saved = await page.locator("#saved").textContent();
    expect(saved).toContain('"label":"' + "A".repeat(300) + '"');
    expect(saved).toContain("provenance");
  } finally {
    await context.close();
  }
});

test("the actual editor writes only the selected duplicate block to Yjs and supports undo", async () => {
  const { context, page } = await open("?editor=1&theme=dark");
  try {
    await page.locator("figure[data-map-enhanced]").nth(1).waitFor();
    expect(
      await page.locator(".cm-query-block-preview").evaluateAll((previews) => previews.map((preview) => getComputedStyle(preview).padding)),
    ).toEqual(["0px", "0px"]);
    await page.evaluate(() => window.notebookEditorFixture.typePrefix());
    await page.waitForFunction(() => document.querySelectorAll(".cm-query-block-widget figure[data-map-enhanced]").length === 2);
    const before = await page.evaluate(() => window.notebookEditorFixture.markdown());
    const second = page.locator("figure.notebook-map").nth(1);
    await second.getByRole("button", { name: "Kartenaktionen", exact: true }).click();
    await page.getByRole("menuitem", { name: "Pin entfernen", exact: true }).click();
    await page.waitForFunction(() => window.notebookEditorFixture.markdown().includes("savedAt"));
    const changed = await page.evaluate(() => window.notebookEditorFixture.markdown());
    const blocks = changed.split(":::map");
    expect(blocks[1]).toContain('"id":"n1"');
    expect(blocks[2]).not.toContain('"id":"n1"');
    await page.evaluate(() => window.notebookEditorFixture.undo());
    expect(await page.evaluate(() => window.notebookEditorFixture.markdown())).toBe(before);
    await page.evaluate(() => window.notebookEditorFixture.redo());
    expect(await page.evaluate(() => window.notebookEditorFixture.markdown())).toBe(changed);
    expect(fixture.requests.some((path) => path === "/api/geo/style")).toBe(true);
  } finally {
    await context.close();
  }
});

test("a menu, a held button and typed words of a map survive another person's text above it", async () => {
  const { context, page } = await open("?editor=1");
  try {
    const maps = page.locator(".cm-query-block-widget figure[data-map-enhanced]");
    await maps.nth(1).waitFor();
    const second = page.locator("figure.notebook-map").nth(1);
    const actions = second.getByRole("button", { name: "Kartenaktionen", exact: true });
    // Longer than the wait before the editor asks for new drawings, and their answer.
    const someoneWritesAbove = async () => {
      await page.evaluate(() => window.notebookEditorFixture.remoteChange());
      await page.waitForTimeout(600);
    };
    const search = second.getByRole("combobox", { name: "Ort für einen Pin suchen" });
    await search.pressSequentially("Spa");
    await someoneWritesAbove();
    expect(await search.inputValue()).toBe("Spa");
    expect(await search.evaluate((field) => document.activeElement === field)).toBe(true);
    await search.fill("");

    await actions.hover();
    await page.mouse.down();
    await someoneWritesAbove();
    // The text above has moved the button, and the hand follows it.
    await actions.hover();
    await page.mouse.up();
    const remove = page.getByRole("menuitem", { name: "Pin entfernen", exact: true });
    await remove.waitFor();
    await someoneWritesAbove();
    await remove.click();
    await page.waitForFunction(() => window.notebookEditorFixture.markdown().includes("savedAt"));
    const [, other, pressed] = (await page.evaluate(() => window.notebookEditorFixture.markdown())).split(":::map");
    expect(other).toContain('"id":"n1"');
    expect(pressed).not.toContain('"id":"n1"');
  } finally {
    await context.close();
  }
});

test("place pins can link to an authorized note heading through the existing Notebook picker", async () => {
  const { context, page } = await open();
  try {
    await first(page).getByRole("combobox", { name: "Ort für einen Pin suchen" }).fill("Spatz");
    await first(page)
      .getByRole("button", { name: /Ulmer Spatz/ })
      .click();
    await first(page).getByRole("combobox", { name: "Verknüpfen mit", exact: true }).click();
    await page.getByRole("option", { name: "Überschrift", exact: true }).click();
    await first(page).getByRole("button", { name: "Notiz wählen", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Link zu einer Notiz einfügen", exact: true });
    await picker.getByPlaceholder("Notiz zum Verlinken suchen…", { exact: true }).fill("Picknick");
    await picker.getByRole("option", { name: /Picknick Samstag/ }).click();
    await picker.waitFor({ state: "hidden" });
    await first(page).getByRole("combobox", { name: "Überschrift", exact: true }).click();
    await page.getByRole("option", { name: "picknick", exact: true }).click();
    await first(page).getByRole("button", { name: "Pin hinzufügen", exact: true }).click();
    const saved = await page.locator("#saved").textContent();
    expect(saved).toContain('"type":"heading","noteId":"Note01","heading":"heading-picknick"');
    expect(await first(page).locator("[data-pin-id]").last().getByRole("link").getAttribute("href")).toBe(
      "/app/notebooks/Book01/notes/Note01?mode=book#heading-picknick",
    );
  } finally {
    await context.close();
  }
});

test("successful route calculation persists the complete route without recomputing on reading", async () => {
  const { context, page } = await open();
  try {
    await first(page).getByRole("button", { name: "Kartenaktionen", exact: true }).click();
    await page.getByRole("menuitem", { name: "Route durch die Pins speichern", exact: true }).click();
    await first(page).getByRole("button", { name: "Route durch die Pins speichern", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("#saved")?.textContent?.includes("polyline6"));
    const saved = await page.locator("#saved").textContent();
    expect(saved).toContain('"distanceMeters":95000');
    expect(saved).toContain('"legs":');
    expect(saved).toContain('"inputHash":');
    expect(saved).toContain('"computedAt":"2026-10-19T12:00:00.000Z"');
    expect(await first(page).locator(".notebook-map__route-summary").first().innerText()).toContain("95 km");
  } finally {
    await context.close();
  }
});

test("PDF preview waits for complete map PNGs, preserves sources and uploads images with the document revision", async () => {
  const { context, page } = await open("?pdf=1");
  try {
    const preview = page.locator(".notebook-map-export__preview");
    await preview.locator("img.notebook-map__image").nth(1).waitFor();
    // Read the completed preview atomically; remote browsers need one transport
    // round trip for this snapshot, not one for every independent style assertion.
    const rendered = await preview.evaluate((sheet) => {
      const frame = sheet.closest('[role="dialog"]')!;
      const images = [...sheet.querySelectorAll(".notebook-map__image")];
      const print = [...frame.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Drucken");
      // The guidance stands above the sheet, in the dialog's own words.
      const guidance = [...frame.querySelectorAll('[data-k2-part="Text"]')].find((text) => text.textContent?.includes("Im PDF"));
      return {
        count: images.length,
        text: sheet.textContent,
        frameWidth: frame.getBoundingClientRect().width,
        title: document.getElementById(frame.getAttribute("aria-labelledby") ?? "")?.textContent,
        guidanceAbove: !!guidance && guidance.getBoundingClientRect().bottom <= sheet.getBoundingClientRect().top,
        printEnabled: !!print && !print.disabled,
        templateVisible: [...frame.querySelectorAll('[role="combobox"]')].some((node) => node.getBoundingClientRect().height > 0),
        guidanceText: guidance?.textContent,
        sheet: {
          background: getComputedStyle(sheet).backgroundColor,
          width: sheet.getBoundingClientRect().width,
          images: images.map((image) => image.getBoundingClientRect().height),
        },
      };
    });
    expect(rendered.count).toBe(2);
    expect(rendered.text).toContain("OpenMapTiles");
    // The wide v2 dialog; the sheet stands on its 20 px text edges.
    expect(rendered.frameWidth).toBe(720);
    expect(rendered.title).toBe("PDF-Vorschau");
    expect(rendered.guidanceAbove).toBe(true);
    expect(rendered.printEnabled).toBe(true);
    expect(rendered.templateVisible).toBe(false);
    expect(rendered.guidanceText).toContain("Im PDF stehen Karte und Route als Bild.");
    expect(rendered.sheet).toEqual({ background: "rgb(255, 255, 255)", width: 680, images: [186, 150] });
    const download = page.getByRole("button", { name: "PDF laden", exact: true }).last();
    await download.click();
    await page.waitForFunction(() => !document.querySelector(".notebook-map-export__preview"));
    const form = fixture.uploads.at(-1)!;
    const manifest = GeoMapSnapshotManifestSchema.parse(JSON.parse(String(form.get("mapSnapshots"))));
    const input: unknown = JSON.parse(String(form.get("input")));
    if (!input || typeof input !== "object" || !("markdown" in input) || typeof input.markdown !== "string")
      throw new Error("Missing export Markdown");
    expect(manifest.revision).toBe(await notebookMapRevision(input.markdown));
    expect(manifest.images.map(({ id }) => id)).toEqual(parseNotebookMapBlocks(input.markdown).blocks.map(({ line }) => `line-${line}`));
    expect(manifest.images).toHaveLength(2);
    expect(manifest.revision).toMatch(/^[a-f0-9]{64}$/);
    for (const image of manifest.images) {
      const data = form.get(`map-snapshot-${image.id}`);
      expect(data).toBeInstanceOf(Blob);
      if (!(data instanceof Blob)) throw new Error("Missing PNG");
      expect(data.type).toBe("image/png");
      expect(data.size).toBeGreaterThan(1000);
      const header = new DataView(await data.slice(0, 24).arrayBuffer());
      expect(header.getUint32(16)).toBe(image.width);
      expect(header.getUint32(20)).toBe(image.height);
    }
  } finally {
    await context.close();
  }
});

test("phone PDF keeps its guidance visible and the entire document inside a white sheet in dark mode", async () => {
  const { context, page } = await open("?pdf=1&theme=dark", 390);
  try {
    const preview = page.locator(".notebook-map-export__preview");
    await preview.locator(".notebook-map--route img.notebook-map__image").waitFor();
    await page.waitForFunction(() => !document.querySelector('[role="dialog"] button:disabled'));
    const geometry = await preview.evaluate((sheet) => {
      const box = sheet.getBoundingClientRect();
      // The dialog's scrolling content, found as the app finds it: the nearest ancestor that scrolls.
      let body = sheet.parentElement!;
      while (!["auto", "scroll"].includes(getComputedStyle(body).overflowY)) body = body.parentElement!;
      const dialog = sheet.closest('[role="dialog"]')!;
      const guidance = [...dialog.querySelectorAll('[data-k2-part="Text"]')]
        .find((text) => text.textContent?.includes("Im PDF"))!
        .getBoundingClientRect();
      return {
        width: box.width,
        background: getComputedStyle(sheet).backgroundColor,
        color: getComputedStyle(sheet).color,
        bodyScroll: body.scrollTop,
        guidanceInView: guidance.top >= body.getBoundingClientRect().top && guidance.bottom <= body.getBoundingClientRect().bottom,
        containsAllContent: [...sheet.children].every((child) => {
          const childBox = child.getBoundingClientRect();
          return childBox.left >= box.left && childBox.right <= box.right && childBox.bottom <= box.bottom;
        }),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(geometry).toEqual({
      width: 358,
      background: "rgb(255, 255, 255)",
      color: "rgb(24, 24, 27)",
      bodyScroll: 0,
      guidanceInView: true,
      containsAllContent: true,
      overflow: false,
    });
    expect(await page.getByRole("dialog").getByRole("button", { name: "PDF laden", exact: true }).isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    await preview.waitFor({ state: "detached" });
  } finally {
    await context.close();
  }
});

test("ordinary notes retain the existing PDF format-first dialog", async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto(`${server.url}?pdf=1&ordinary=1`);
    const dialog = page.getByRole("dialog", { name: "PDF herunterladen" });
    await dialog.waitFor();
    expect(await dialog.locator("[data-map-document]").count()).toBe(0);
    expect(await dialog.getByRole("combobox", { name: "Vorlage", exact: true }).isVisible()).toBe(true);
    expect(await dialog.getByRole("button", { name: "PDF herunterladen", exact: true }).isVisible()).toBe(true);
    expect(await dialog.getByRole("button", { name: "Drucken", exact: true }).count()).toBe(0);
    expect(await dialog.locator(".notebook-map-export__preview").count()).toBe(0);
    // what the PDF left out takes the room the dialog kept for it: the buttons stay where they were
    const download = dialog.getByRole("button", { name: "PDF herunterladen", exact: true });
    const before = await download.boundingBox();
    await download.click();
    await dialog.locator("[data-pdf-omissions]").waitFor();
    await settled(page);
    expect(await download.boundingBox()).toEqual(before);
    await dialog.getByRole("button", { name: "Schließen", exact: true }).last().click();
    await dialog.waitFor({ state: "detached" });
  } finally {
    await context.close();
  }
});

test("PDF no-key preview keeps lists and sources, offers retry and exports fallback only explicitly", async () => {
  const { context, page } = await open("?pdf=1&state=off");
  try {
    await page.getByRole("button", { name: "Mit Quellenlisten fortfahren", exact: true }).waitFor();
    const preview = page.locator(".notebook-map-export__preview");
    expect(await preview.innerText()).toContain("Münster");
    expect(await preview.innerText()).toContain("Geoapify");
    expect(await preview.locator("img.notebook-map__image").count()).toBe(0);
    expect(await page.getByRole("button", { name: "PDF laden", exact: true }).last().isDisabled()).toBe(true);
    await page.getByRole("button", { name: "Mit Quellenlisten fortfahren", exact: true }).click();
    await page.locator("[data-pdf-omissions]").waitFor();
    expect(await page.locator("[data-pdf-omissions]").isVisible()).toBe(true);
    // The report stands in view above the sheet, not below the preview.
    expect(
      await page.locator("[data-pdf-omissions]").evaluate((report) => {
        const box = report.getBoundingClientRect();
        let body = report.parentElement!;
        while (!["auto", "scroll"].includes(getComputedStyle(body).overflowY)) body = body.parentElement!;
        const scroll = body.getBoundingClientRect();
        const sheet = document.querySelector(".notebook-map-export__preview")!.getBoundingClientRect();
        return box.top >= scroll.top && box.bottom <= scroll.bottom && box.bottom <= sheet.top;
      }),
    ).toBe(true);
    expect(await page.getByRole("button", { name: "Erneut versuchen", exact: true }).last().isVisible()).toBe(true);
    await page.getByRole("button", { name: "Erneut versuchen", exact: true }).last().click();
    await page.getByRole("button", { name: "Mit Quellenlisten fortfahren", exact: true }).waitFor();
  } finally {
    await context.close();
  }
});

test("pending map export gates both actions; closing cancels preparation without an upload", async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/geo/style?**", async (route) => {
    await pending;
    await route.continue().catch(() => {});
  });
  const count = fixture.uploads.length;
  try {
    await page.goto(`${server.url}?pdf=1&theme=dark`);
    await page.locator(".notebook-map-export__preview .k2b-map-view").waitFor();
    expect(
      await page
        .locator(".notebook-map-export__preview .k2b-map-view__attribution")
        .first()
        .evaluate((attribution) => ({
          color: getComputedStyle(attribution).color,
          background: getComputedStyle(attribution).backgroundColor,
        })),
    ).toEqual({ color: "rgb(82, 82, 91)", background: "rgb(255, 255, 255)" });
    expect(
      await page
        .locator(".notebook-map-export__preview .k2b-map-view__pin")
        .first()
        .evaluate((pin) => ({
          color: getComputedStyle(pin).color,
          background: getComputedStyle(pin).backgroundColor,
        })),
    ).toEqual({ color: "rgb(161, 98, 7)", background: "rgb(255, 255, 255)" });
    expect(await page.getByRole("button", { name: "PDF laden", exact: true }).last().isDisabled()).toBe(true);
    expect(await page.getByRole("button", { name: "Drucken", exact: true }).last().isDisabled()).toBe(true);
    expect(
      await page.locator(".notebook-map-export__slot").evaluateAll((slots) => slots.map((slot) => slot.getBoundingClientRect().height)),
    ).toEqual([186, 150]);
    expect(
      await page
        .getByRole("dialog")
        .getByText("Die Kartenbilder entstehen gerade. Drucken und PDF warten, bis sie da sind.", { exact: true })
        .count(),
    ).toBe(1);
    expect(await page.locator("[data-pdf-omissions]").count()).toBe(0);
    await page.getByRole("button", { name: "Abbrechen", exact: true }).last().click();
    await page.locator(".notebook-map-export__preview").waitFor({ state: "detached" });
    release();
    expect(fixture.uploads.length).toBe(count);
  } finally {
    release();
    await context.close();
  }
});

test("Print receives decoded maps and ordinary attachments and removes its temporary document afterward", async () => {
  const { context, page } = await open("?pdf=1&images=1");
  try {
    await page.locator(".notebook-map-export__preview img.notebook-map__image").nth(1).waitFor();
    const preview = page.locator(".notebook-map-export__preview");
    expect(await preview.innerText()).not.toContain("NOTEBOOKBOOKSLOT");
    expect(await preview.getByRole("img", { name: "Fictional attachment", exact: true }).getAttribute("src")).toContain(
      "/attachments/Img001/content",
    );
    await page.evaluate(() => {
      window.print = () => {
        const images = [...document.querySelectorAll<HTMLImageElement>(".notebook-map-print-document img.notebook-map__image")];
        document.body.dataset.printedMaps = String(images.filter((image) => image.complete && image.naturalWidth > 0).length);
        const attachment = document.querySelector<HTMLImageElement>('.notebook-map-print-document img[alt="Fictional attachment"]');
        document.body.dataset.printedAttachment = String(Boolean(attachment?.complete && attachment.naturalWidth > 0));
      };
    });
    await page.getByRole("button", { name: "Drucken", exact: true }).last().click();
    await page.waitForFunction(() => document.body.dataset.printedMaps === "2" && document.body.dataset.printedAttachment === "true");
    expect(await page.locator(".notebook-map-print-document").count()).toBe(0);
  } finally {
    await context.close();
  }
});

test("closing Print while an ordinary image decodes removes the temporary document without printing", async () => {
  const { context, page } = await open("?pdf=1&images=1");
  try {
    await page.locator(".notebook-map-export__preview img.notebook-map__image").nth(1).waitFor();
    await page.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = async function () {
        await decode.call(this);
        if (this.alt === "Fictional attachment" && this.closest(".notebook-map-print-document")) {
          document.body.dataset.printImageDecoding = "true";
          await new Promise<void>((resolve) => document.addEventListener("release-print-image", () => resolve(), { once: true }));
        }
      };
      window.print = () => {
        document.body.dataset.unexpectedPrint = "true";
      };
    });
    await page.getByRole("button", { name: "Drucken", exact: true }).last().click();
    await page.waitForFunction(() => document.body.dataset.printImageDecoding === "true");
    await page.getByRole("button", { name: "Abbrechen", exact: true }).last().click();
    await page.locator(".notebook-map-print-document").waitFor({ state: "detached" });
    expect(await page.evaluate(() => document.body.dataset.unexpectedPrint)).toBeUndefined();
    expect(await page.evaluate(() => document.documentElement.classList.contains("notebook-map-printing"))).toBe(false);
    await page.evaluate(() => document.dispatchEvent(new Event("release-print-image")));
  } finally {
    await context.close();
  }
});
