import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { hoverInPlace, launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import { createFilesShell } from "./v2/files-shell.fixture";

// A folder in the real shell (files-leicht v3 and werkstatt-dezember v6): its head, its rows and tiles, and an entry's
// details beside it or, on the phone, as a page of their own.
const { default: Workspace } = await import("./Workspace.island");
const { workspaceApi, workspaceStates } = await import("./v2/files-workspace.fixture");

let browser: Browser;
let shell: Awaited<ReturnType<typeof createFilesShell>>;
beforeAll(async () => {
  shell = await createFilesShell({
    harness: resolve(import.meta.dir, "SidebarFrames.browser-harness.tsx"),
    page: (state) => {
      const page = workspaceStates[state]!();
      return { trail: page.initial.directory?.path.split("/").at(-1) || "Werkstatt", content: () => createComponent(Workspace, page) };
    },
    api: workspaceApi,
  });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  shell?.close();
});

const open = async (state: string, width: number, height: number) => {
  const opened = await shell.open(browser, state, width, height);
  const { page } = opened;
  await page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
  await page.waitForFunction(() => typeof window.mountFilesWorkspace === "function");
  await page.evaluate((name) => {
    const workspace = document.querySelector<HTMLElement>("[data-k2-workspace]")!;
    window.mountFilesWorkspace(workspace.parentElement!, name);
  }, state);
  await settled(page);
  return opened;
};
const head = (page: Page) => page.locator(".filesv2-browser__header");
/** The deeds the head shows, by their words or names. */
const deeds = (page: Page) =>
  head(page).evaluate((element) =>
    [...element.querySelectorAll<HTMLElement>(".fh-order button, .fh-deeds button")]
      .filter((button) => button.getClientRects().length > 0)
      .map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim()),
  );

for (const [width, height] of [
  [1440, 900],
  [1024, 768],
  [390, 844],
] as const) {
  test(`names longer than the window leave the open folder its room, and pointing at the way up moves nothing at ${width} px`, async () => {
    const { page, context, errors } = await open("ordner-lang", width, height);
    try {
      const measure = () =>
        head(page).evaluate((element) => {
          const bar = element.querySelector(".fh-bar")!;
          const title = element.querySelector("h1")!;
          const box = title.getBoundingClientRect();
          const levels = [...element.querySelectorAll(".fh-level")].filter((level) => level.getClientRects().length > 0);
          return {
            overflow: bar.scrollWidth - bar.clientWidth,
            title: [box.left, box.width].map(Math.round),
            whole: title.scrollWidth <= title.clientWidth,
            // a name, a menu and the sign after them never lie on what follows
            apart: levels.every((level) => level.scrollWidth <= level.clientWidth),
            short: levels
              .flatMap((level) => (level.textContent?.trim() === "Ablage" ? [level.querySelector("a")!] : []))
              .every((name) => name.scrollWidth <= name.clientWidth),
            deeds: Math.round(element.querySelector(".fh-deeds")!.getBoundingClientRect().left),
          };
        });
      const before = await measure();
      expect(before.overflow).toBeLessThanOrEqual(0);
      // The phone names the folder in the shell's bar.
      if (width >= 1024) {
        expect(before).toMatchObject({ whole: true, apart: true });
        if (width === 1440) expect(before.short).toBe(true);
        expect(before.title[1]).toBeGreaterThan(20);
        const up = head(page).getByRole("button", { name: /^Zum übergeordneten Ordner/ });
        await hoverInPlace(up);
        await settled(page);
        expect(await measure()).toEqual(before);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
}

test("the head holds what the drafts show: search, the other view, the rest and New; the phone starts with the order", async () => {
  for (const [width, shown] of [
    [1440, ["In diesem Ordner suchen", "Als Kacheln zeigen", "Weitere Aktionen", "Neu"]],
    [390, ["Sortieren nach: Name", "In diesem Ordner suchen", "Als Kacheln zeigen", "Weitere Aktionen", "Neu", "Auswählen"]],
  ] as const) {
    const { page, context, errors } = await open("ordner", width, 900);
    try {
      expect({ width, deeds: await deeds(page) }).toEqual({ width, deeds: [...shown] });
      const search = head(page).getByRole("button", { name: "In diesem Ordner suchen" });
      const place = await head(page).boundingBox();
      await search.click();
      await settled(page);
      // The ring of the field is whole: nothing that cuts its content off ends closer than the ring reaches.
      expect(
        await page.locator(".filesv2-search").evaluate((field) => {
          const ring = field.getBoundingClientRect();
          const reach = 3;
          const cut: string[] = [];
          for (let place = field.parentElement; place; place = place.parentElement) {
            if (getComputedStyle(place).overflowY === "visible") continue;
            const box = place.getBoundingClientRect();
            if (ring.top - reach < box.top || ring.left - reach < box.left || ring.right + reach > box.right) cut.push(place.className);
          }
          return cut;
        }),
      ).toEqual([]);
      // The field opens under the head, takes the caret, and the head stays where it is.
      expect(await page.evaluate(() => document.activeElement?.closest(".filesv2-search") !== null)).toBe(true);
      expect(await head(page).boundingBox()).toEqual(place);
      const layout = await measureV2Layout(page, { root: "[data-k2-workspace]" });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
}, 60_000);

test("an entry's details name it once, offer few deeds and say who can see it", async () => {
  const { page, context, errors } = await open("ordner-detail", 1440, 900);
  try {
    const details = page.locator(".filesv2-inspector");
    await details.locator(".filesv2-inspector__name").waitFor();
    expect(await details.locator("h2").textContent()).toBe("Vorschau");
    expect(await details.locator(".filesv2-inspector__deeds button").allTextContents()).toEqual(["Teilen", "Herunterladen"]);
    expect(await details.locator(".filesv2-inspector-info").innerText()).toContain("Werkstatt und 1 Link");
    // The place is the folder; the name stands above already.
    const place = details.locator(".filesv2-inspector-info > dd").nth(2);
    expect(await place.innerText()).toBe("Werkstatt / Projekte / Küche Lindqvist");
    // Name, facts and topics start on one edge.
    const edges = await page.evaluate(() =>
      [".filesv2-inspector__sign", ".filesv2-inspector-info > dt", ".filesv2-detail-section h3"].map((selector) =>
        Math.round(document.querySelector(selector)!.getBoundingClientRect().left),
      ),
    );
    expect(new Set(edges).size).toBe(1);
    // The file stands from edge to edge of the column, right below the head; a scroll bar keeps its room.
    const free = await details.locator(".filesv2-viewer").evaluate((viewer) => {
      const body = viewer.closest(".filesv2-inspector__body")!;
      const [outer, own] = [body.getBoundingClientRect(), viewer.getBoundingClientRect()];
      const head = document.querySelector(".filesv2-inspector__head")!.getBoundingClientRect();
      return [own.left - outer.left, outer.left + body.clientWidth - own.right, own.top - head.bottom].map(Math.round);
    });
    expect(free).toEqual([0, 0, 0]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("every version says who made it, how and when, and that change has no second line", async () => {
  const { page, context, errors } = await open("ordner-detail", 1440, 900);
  try {
    const details = page.locator(".filesv2-inspector");
    // the oldest one waits behind the newest four lines
    await details.locator(".filesv2-item-history__more button[aria-expanded]").click();
    const said: string[] = [];
    for (const name of ["Version 3", "Version 2", "Version 1"]) {
      const line = details.locator(".vl", { hasText: name });
      await line.locator(".vl-line").click();
      const person = await line.locator(".vl-detail > div").first().innerText();
      said.push(`${person} | ${await line.locator("time").innerText()}`);
    }
    expect(said).toEqual([
      "Felix Thal · hochgeladen | Heute, 09:42",
      "Felix Thal · hochgeladen | Gestern, 10:12",
      "Jonas Kern · angelegt | 28.11., 16:03",
    ]);
    const history = (await details.locator(".filesv2-detail-section", { hasText: "3 Versionen" }).innerText()).replace(/\s+/g, " ");
    expect(history).not.toContain("hat die Datei");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("an empty folder names itself and offers the files in one sentence, without columns above it", async () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    const { page, context, errors } = await open("ordner-leer", width, height);
    try {
      const pane = page.locator(".filesv2-browser__collection");
      const choose = pane.getByRole("button", { name: "wähle sie aus" });
      await choose.waitFor();
      expect((await pane.innerText()).replace(/\s+/g, " ").trim()).toBe(
        "Dieser Ordner ist leer Ziehe Dateien in den Ordner oder wähle sie aus.",
      );
      expect(await pane.getByRole("columnheader").count()).toBe(0);
      expect(await pane.locator(".k2-ill").getAttribute("data-name")).toBe("folder");
      // The motif stands in the middle of the free place, beside the room kept for a scrollbar.
      const off = await pane.evaluate((element) => {
        const middle = (box: DOMRect) => box.left + box.width / 2;
        return Math.abs(middle(element.getBoundingClientRect()) - middle(element.querySelector(".k2-ill")!.getBoundingClientRect()));
      });
      expect(off).toBeLessThanOrEqual(4);
      const picker = page.waitForEvent("filechooser");
      await choose.click();
      expect((await picker).isMultiple()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
}, 60_000);

test("a workbook in a tile starts with its first cells, and only its page is asked for in full size", async () => {
  const { page, context, errors } = await open("ordner", 1440, 900);
  try {
    // An A4 page with its print margins: the first cell starts 40 px in and 60 px down.
    const sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="566"><rect width="100%" height="100%" fill="#fff"/><rect x="40" y="60" width="50" height="8" fill="#111"/></svg>`;
    const sizes: Record<string, string> = {};
    await page.route(/\/preview\?/, async (route) => {
      const url = new URL(route.request().url());
      const name = url.searchParams.get("path")!.split("/").at(-1)!;
      sizes[name] = url.searchParams.get("size")!;
      await route.fulfill({ contentType: "image/svg+xml", body: sheet });
    });
    await page.locator(".fh-deeds button").nth(1).click();
    const tile = page.locator(".filesv2-grid-wrap .filesv2-thumbnail__page--table");
    await tile.locator("img[data-ready]").waitFor();
    const seen = await tile.evaluate((frame) => {
      const outer = frame.getBoundingClientRect();
      const picture = frame.querySelector("img")!.getBoundingClientRect();
      const scale = picture.width / 400;
      return { width: outer.width, scale, left: picture.left + 40 * scale - outer.left, top: picture.top + 60 * scale - outer.top };
    });
    // The cell stands in the corner, and the page is drawn at least four times as wide as the sheet.
    expect(seen.left).toBeGreaterThan(2);
    expect(seen.left).toBeLessThan(12);
    expect(seen.top).toBeGreaterThan(2);
    expect(seen.top).toBeLessThan(12);
    expect(seen.scale * 400).toBeGreaterThan(seen.width * 4);
    expect({ workbook: sizes["Materialliste.xlsx"], pdf: sizes["Angebot 2026-118.pdf"] }).toEqual({ workbook: "large", pdf: "small" });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("three deeds stay in one row, the first tag starts on the edge, and the place breaks between folders", async () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [360, 780],
  ] as const) {
    const { page, context, errors } = await open("ordner-notiz", width, height);
    try {
      const details = page.locator(".filesv2-inspector");
      await details.locator("[data-file-tags] button").waitFor();
      const seen = await details.evaluate((element) => {
        const boxes = (selector: string) => [...element.querySelectorAll(selector)].map((found) => found.getBoundingClientRect());
        const words = (button: Element) => {
          const range = document.createRange();
          range.selectNodeContents(button);
          return range.getBoundingClientRect().width;
        };
        return {
          rows: new Set(boxes(".filesv2-inspector__deeds > button").map((box) => Math.round(box.top))).size,
          cut: [...element.querySelectorAll(".filesv2-inspector__deeds > button")].some((button) => words(button) > button.clientWidth),
          edges: [".filesv2-inspector__sign", ".filesv2-inspector-info > dt", "[data-file-tags] button > :first-child"].map((selector) =>
            Math.round(boxes(selector)[0]!.left),
          ),
          // One line each: a folder whose name fits is never split.
          steps: boxes(".filesv2-inspector-info__step").map((box) => Math.round(box.height)),
        };
      });
      expect({ width, rows: seen.rows, cut: seen.cut, edges: new Set(seen.edges).size }).toEqual({ width, rows: 1, cut: false, edges: 1 });
      expect(new Set(seen.steps).size).toBe(1);
      expect(seen.steps).toHaveLength(3);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
}, 60_000);

test("on the phone the details are a page: the way back, the star and the rest share one row", async () => {
  const { page, context, errors } = await open("ordner-detail", 390, 844);
  try {
    await page.locator(".filesv2-inspector__name").waitFor();
    // The head of the details would repeat that row.
    await page.locator(".filesv2-inspector__head").waitFor({ state: "hidden" });
    const row = await page.evaluate(() => {
      const visible = (element: Element) => element.getClientRects().length > 0;
      const star = [...document.querySelectorAll('button[aria-label="Zu Favoriten hinzufügen"]')].find(visible)!;
      const back = [...document.querySelectorAll("a, button")].find(
        (element) => visible(element) && element.textContent?.trim() === "Küche Lindqvist",
      )!;
      const middle = (element: Element) => {
        const box = element.getBoundingClientRect();
        return Math.round(box.top + box.height / 2);
      };
      return [middle(star), middle(back)];
    });
    expect(Math.abs(row[0]! - row[1]!)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

/** Two files into the open folder: the first is stored, the second never gets its session, so the queue keeps running. */
const uploadTwo = async (page: Page) => {
  let sessions = 0;
  const session = {
    id: "s1",
    root: "cloud",
    url: "https://files.test/filegate/s1",
    path: "a.txt",
    size: 0,
    chunkSize: 4,
    expires: "2099-01-01T00:00:00Z",
    state: "open",
    uploadedSegments: 0,
    received: 0,
  };
  const entry = { name: "a.txt", path: "Projekte/Küche Lindqvist/a.txt", directory: false, size: 0, modified: "2026-12-02T10:00:00Z" };
  await page.route(/filegate\/s1/, (route) => route.fulfill({ json: session }));
  await page.route(/\/uploads(\/|$)/, async (route) => {
    if (/\/commit$/.test(route.request().url())) return route.fulfill({ json: { base: { id: "werkstatt" }, entry } });
    sessions += 1;
    if (sessions === 1) await route.fulfill({ json: session });
  });
  // The folder now holds the stored file: the page reads it while the second one waits.
  await page.route(/\/entries\?/, async (route) => {
    const folder = workspaceApi(new URL(route.request().url())) as { items: unknown[] };
    await route.fulfill({ json: { ...folder, items: [...folder.items, entry] } });
  });
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles([
      { name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("") },
      { name: "b.bin", mimeType: "application/octet-stream", buffer: Buffer.from("abcdef") },
    ]);
  await page.locator(".filesv2-list__row", { hasText: "a.txt" }).waitFor();
};

test("open details and chosen entries stay while uploaded files join the list", async () => {
  const details = await open("ordner-detail", 1440, 900);
  try {
    await uploadTwo(details.page);
    expect(await details.page.locator(".filesv2-inspector__name h3").textContent()).toBe("Ansicht Front Eiche.jpg");
    // a photo stands whole in the place every file has; nothing of it is cut away
    const photo = details.page.locator(".filesv2-inspector .filesv2-viewer .k2-lightbox-image");
    await photo.waitFor();
    expect(
      await photo.evaluate((picture) => {
        const [own, frame] = [picture.getBoundingClientRect(), picture.closest(".filesv2-viewer")!.getBoundingClientRect()];
        return own.width <= frame.width && own.height <= frame.height;
      }),
    ).toBe(true);
    expect(details.errors).toEqual([]);
  } finally {
    await details.context.close();
  }
  const chosen = await open("ordner", 1440, 900);
  try {
    const { page } = chosen;
    await page.locator(".filesv2-list__head .filesv2-row-menu").click();
    for (const name of ["Angebot 2026-118.pdf", "Ansicht Front Eiche.jpg"])
      await page.locator(".filesv2-list__row", { hasText: name }).click();
    await uploadTwo(page);
    expect(await page.locator('.filesv2-list__row[aria-selected="true"]').count()).toBe(2);
    expect(chosen.errors).toEqual([]);
  } finally {
    await chosen.context.close();
  }
}, 60_000);

test("choosing several keeps the list as wide as it is and says how large the files are", async () => {
  const { page, context, errors } = await open("ordner", 1440, 900);
  try {
    const list = page.locator(".filesv2-list");
    const width = async () => Math.round((await list.boundingBox())!.width);
    const before = await width();
    const count = page.locator(".fh-count");
    expect(await count.textContent()).toBe("13 Einträge");
    await page.locator(".filesv2-list__head .filesv2-row-menu").click();
    for (const name of ["Angebot 2026-118.pdf", "Ansicht Front Eiche.jpg"])
      await page.locator(".filesv2-list__row", { hasText: name }).click();
    await page.getByRole("toolbar").getByText("2 ausgewählt").waitFor();
    expect(await width()).toBe(before);
    expect(await page.locator(".filesv2-inspector").count()).toBe(0);
    expect((await count.textContent())!.replace(/\s/g, " ")).toBe("4,5 MB ausgewählt");
    await page.locator(".filesv2-list__row", { hasText: "Angebote" }).click();
    await page.getByRole("toolbar").getByText("3 ausgewählt").waitFor();
    expect((await count.textContent())!.replace(/\s/g, " ")).toBe("4,5 MB ohne Ordner");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("on the phone starting to choose moves no other button", async () => {
  const { page, context, errors } = await open("ordner", 390, 844);
  try {
    const places = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".fh-order button, .fh-deeds button")]
          .filter((button) => button.getClientRects().length > 0)
          .map((button) => button.getBoundingClientRect())
          .slice(0, -1)
          .map((box) => [Math.round(box.left), Math.round(box.top)]),
      );
    const before = await places();
    await head(page).getByRole("button", { name: "Auswählen", exact: true }).click();
    await head(page).getByRole("button", { name: "Fertig", exact: true }).waitFor();
    expect(await places()).toEqual(before);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("an entry that may only be read says so beside its size, at every width", async () => {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    const { page, context, errors } = await open("ordner", width, height);
    try {
      await page.route(/\/entry\?/, async (route) => {
        const found = workspaceApi(new URL(route.request().url())) as { entry: object };
        await route.fulfill({ json: { ...found, entry: { ...found.entry, actions: { write: false, move: false, share: false } } } });
      });
      await page.locator(".filesv2-list__row", { hasText: "Notizen Kundentermin.md" }).locator(".filesv2-list__name").click();
      const line = page.locator(".filesv2-inspector__name p");
      await line.getByText("Nur lesen").waitFor();
      expect(await page.getByText("Nur lesen").count()).toBe(1);
      expect(await page.locator(".filesv2-inspector__deeds button").first().textContent()).toBe("Öffnen");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
}, 60_000);
