import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright";
import { settled } from "../../../../../../packages/ui/test/browser";
import {
  addressOf,
  back,
  backUntilLeft,
  type DocumentPages,
  documentAddress,
  documentPages,
  editorWayBack,
  escapeKeepsIt,
  expectSameList,
  finishLoading,
  folderPath,
  frame,
  historyIndex,
  launch,
  leaveDetails,
  mount,
  openFromList,
  openLoaded,
  pressWayBack,
  row,
  SORTED,
  scrolledList,
  search,
  shootInto,
  visit,
  WIDTHS,
} from "./DocumentView.browser-fixture";
import { fixtureNow } from "./start/files-start.fixture";

// An open document takes the whole workspace of Files (#7036). What the list does afterwards is in
// DocumentViewList.browser.test.ts.

let pages: DocumentPages;
beforeAll(async () => {
  pages = await documentPages();
}, 120_000);
afterAll(() => pages?.close());
const open = (...args: Parameters<DocumentPages["open"]>) => pages.open(...args);
// With CLOUD_FILES_PAGES_SHOTS set to a folder, the pictures stay there.
const shoot = shootInto(process.env.CLOUD_FILES_PAGES_SHOTS);

const around = '[data-k2-part="Nav"], .k2-ws-side, .k2b-app-workspace__head';
/** The document fills the workspace from edge to edge (up to its hairline), and nothing of Files stands around it. */
const expectWholeWorkspace = async (page: Page) => {
  const found = await page.evaluate((selector) => {
    const box = (element: Element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return [left, top, right, bottom].map(Math.round);
    };
    const main = document.querySelector("main.layout-content-main")!;
    const document_ = main.querySelector('.k2b-app-workspace__main, [class*="filesv2-editor"]')!;
    const [outer, inner] = [box(main), box(document_)];
    return {
      // the sidebar, the phone's Files bar, and the row with the page trail
      around: [...document.querySelectorAll(selector)].filter((element) => element.getClientRects().length).length,
      gap: Math.max(...outer.map((edge, index) => Math.abs(edge - inner[index]!))),
    };
  }, around);
  expect(found.around).toBe(0);
  expect(found.gap).toBeLessThanOrEqual(1);
};

for (const [width, height] of WIDTHS) {
  const phone = width < 600;
  describe(`at ${width} px`, () => {
    for (const name of ["Bericht.odt", "Kalkulation.ods", "Vortrag.odp"]) {
      test(`${name} takes the whole workspace and closing returns to the list as it was`, async () => {
        const { page, context, errors, loads } = await open(width, height);
        try {
          await visit(page, addressOf(SORTED));
          const list = await scrolledList(page, name);
          expect(list.top).toBeGreaterThan(200);
          await shoot(page, `list-${name}`, width);
          const at = await historyIndex(page);
          await openFromList(page, name, phone);
          await page.frameLocator(frame).locator("#bar").waitFor();
          // while it loads: the one way back is Cloud's
          await back(page).waitFor();
          await expectWholeWorkspace(page);
          expect(await page.title()).toBe(name);
          await shoot(page, `loading-${name}`, width);
          await escapeKeepsIt(page);
          await page
            .frameLocator(frame)
            .locator("body")
            .evaluate(() => (window as unknown as { release(): void }).release());
          await back(page).waitFor({ state: "detached" });
          expect(await editorWayBack(page, phone).count()).toBe(1);
          await expectWholeWorkspace(page);
          await escapeKeepsIt(page);
          expect(loads).toHaveLength(1);
          await shoot(page, `open-${name}`, width);
          await pressWayBack(page, phone);
          await expectSameList(page, name, list, phone);
          expect(await page.title()).toBe(folderPath);
          // closing added no entry: the page stands at the list's own one, and Back leaves the folder's view
          expect(await historyIndex(page)).toBe(at);
          // the list's pictures arrive first: WebKit reports one that is cut off by leaving as a page error
          await settled(page);
          await page.goBack();
          expect(search(page)).not.toContain("view=edit");
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);
    }

    test("Back in the browser does what closing does, and a reload keeps the document open", async () => {
      const { page, context, errors, loads } = await open(width, height);
      try {
        const list = await openLoaded(page, "Bericht.odt", phone);
        await backUntilLeft(page);
        await expectSameList(page, "Bericht.odt", list, phone);
        await page.goForward();
        await page.locator(frame).waitFor();
        await page.reload();
        await mount(page);
        await page.locator(frame).waitFor();
        await expectWholeWorkspace(page);
        expect(await page.title()).toBe("Bericht.odt");
        await back(page).click();
        await page.waitForFunction(() => !location.search.includes("view=edit"));
        if (phone) await leaveDetails(page);
        await row(page, "Bericht.odt").waitFor();
        expect(loads.length).toBeGreaterThan(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test("a document opened from a search returns to the search", async () => {
      const { page, context, errors } = await open(width, height);
      try {
        await visit(page, addressOf({ q: "Kalk" }));
        await openFromList(page, "Kalkulation.ods", phone);
        await back(page).waitFor();
        await back(page).click();
        if (phone) await leaveDetails(page);
        await row(page, "Kalkulation.ods").waitFor();
        expect(new URLSearchParams(search(page)).get("q")).toBe("Kalk");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test("an address of a document comes without a sidebar, and its folder takes its place on the way back", async () => {
      const { page, context, errors } = await open(width, height);
      try {
        const response = await page.goto(`https://files.test${documentAddress("Vorlage.odt")}`);
        const html = await response!.text();
        expect(html).not.toContain('data-k2-part="Nav"');
        expect(html).toContain("<title>Vorlage.odt</title>");
        expect(html).toContain("Zurück zum Ordner");
        await settled(page);
        await expectWholeWorkspace(page);
        await mount(page);
        await expectWholeWorkspace(page);
        // opened only to read: the same frame and the same way back
        await back(page).waitFor();
        const at = await historyIndex(page);
        // on a phone the shell's bar leads up to the folder; from a large screen on the page has its own button
        if (phone) await page.locator(".layout-header-up").click();
        else await back(page).click();
        await page.waitForFunction(() => !location.search.includes("view=edit"));
        expect(new URLSearchParams(search(page)).get("file")).toBe(`${folderPath}/Vorlage.odt`);
        expect(search(page)).not.toContain("view=edit");
        expect(await historyIndex(page)).toBe(at);
        // the folder itself; "Vorlage.odt" stands on its second page
        if (phone) await leaveDetails(page);
        await page.getByRole("button", { name: /Mehr laden/ }).waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test("a storage that does not answer keeps the frame, says so and offers a new try and the way back", async () => {
      const { page, context, errors } = await open(width, height);
      try {
        await visit(page, addressOf({}));
        await page.getByRole("button", { name: /Mehr laden/ }).click();
        // from the list the list stays, with the message
        await openFromList(page, "Gesperrt.odt", phone);
        // the list's notice, or on a phone, where the details hide the list, the toast
        await page.getByText("Die Ablage ist nicht erreichbar.").filter({ visible: true }).first().waitFor();
        expect(search(page)).not.toContain("view=edit");
        await visit(page, documentAddress("Gesperrt.odt"));
        await page.getByRole("button", { name: "Erneut versuchen" }).click();
        await settled(page);
        expect(search(page)).toContain("view=edit");
        await page.getByRole("button", { name: "Erneut versuchen" }).waitFor();
        await expectWholeWorkspace(page);
        await shoot(page, "failure", width);
        await back(page).click();
        await page.waitForFunction(() => !location.search.includes("view=edit"));
        if (phone) await leaveDetails(page);
        await page.getByRole("button", { name: /Mehr laden/ }).waitFor();
        expect(errors.filter((error) => !error.includes("503"))).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test("a Markdown document asks before Back and before closing drop what was typed", async () => {
      const { page, context, errors } = await open(width, height);
      try {
        await visit(page, addressOf(SORTED));
        const list = await scrolledList(page, "Notizen.md");
        await openFromList(page, "Notizen.md", phone);
        const editor = page.getByRole("textbox", { name: "Notizen.md" });
        await editor.waitFor();
        await expectWholeWorkspace(page);
        expect(await page.title()).toBe("Notizen.md");
        await shoot(page, "open-markdown", width);
        await escapeKeepsIt(page);
        await editor.click();
        await page.keyboard.type("Neu. ");
        const dialog = page.getByRole("dialog");
        await page.goBack();
        await dialog.waitFor();
        await dialog.getByRole("button", { name: "Abbrechen" }).click();
        await dialog.waitFor({ state: "detached" });
        expect(search(page)).toContain("view=edit");
        expect(await editor.inputValue()).toContain("Neu.");
        // the editor's own close button asks the same, also after a question it answered with staying
        const close = page.getByRole("button", { name: "Schließen", exact: true });
        await close.click();
        await dialog.waitFor();
        await dialog.getByRole("button", { name: "Abbrechen" }).click();
        await dialog.waitFor({ state: "detached" });
        await close.click();
        await dialog.getByRole("button", { name: "Bestätigen" }).click();
        await expectSameList(page, "Notizen.md", list, phone);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  });
}

test("a sidebar narrowed to its signs is as narrow after the document as before", async () => {
  const cookie = { cloud_workspace_filesv2: encodeURIComponent(JSON.stringify({ version: 2, sidebarCollapsed: true })) };
  const { page, context, errors } = await open(1440, 900, cookie);
  try {
    await visit(page, addressOf({}));
    const side = () => page.locator(".k2-ws-side").evaluate((element) => Math.round(element.getBoundingClientRect().width));
    expect(await side()).toBe(56);
    await row(page, "Aufmaß 10.pdf").waitFor();
    await page.getByRole("button", { name: /Mehr laden/ }).click();
    await openFromList(page, "Bericht.odt", false);
    await back(page).waitFor();
    await back(page).click();
    await row(page, "Bericht.odt").waitFor();
    expect(await side()).toBe(56);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

for (const [width, height] of WIDTHS) {
  const phone = width < 600;
  test(`at ${width} px a running upload covers no way back, and theme and list poll keep the editor's frame`, async () => {
    const { page, context, errors, loads } = await open(width, height);
    try {
      // the storage takes the file and never answers: the upload stays running
      await page.route("https://files.test/api/filesv2/bases/*/uploads", () => {});
      await page.clock.install({ time: fixtureNow });
      await visit(page, addressOf(SORTED));
      await page.getByRole("button", { name: /Mehr laden/ }).click();
      await row(page, "Bericht.odt").waitFor();
      await page
        .locator('input[type="file"]')
        .first()
        .setInputFiles({ name: "Skizze.txt", mimeType: "text/plain", buffer: Buffer.from("Skizze") });
      await page.locator(".filesv2-upload").waitFor();
      await openFromList(page, "Bericht.odt", phone);
      await page.frameLocator(frame).locator("#bar").waitFor();
      await back(page).click({ trial: true });
      const element = (await page.locator(frame).elementHandle())!;
      await page
        .frameLocator(frame)
        .locator("body")
        .evaluate(() => (window as unknown as { release(): void }).release());
      await back(page).waitFor({ state: "detached" });
      await page.evaluate(() => document.documentElement.classList.toggle("dark"));
      // past the list's next poll
      await page.clock.fastForward(21_000);
      await settled(page);
      expect(await element.evaluate((kept, selector) => kept === document.querySelector(selector), frame)).toBe(true);
      expect(loads).toHaveLength(1);
      await page.locator(".filesv2-upload").waitFor();
      if (phone) await page.locator(".layout-header-up").click({ trial: true });
      else await editorWayBack(page, false).click({ trial: true });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
}

test("on a phone the editor's arrow closes while reading, its check mark ends editing, and Cloud's way back always closes", async () => {
  const { page, context, errors } = await open(390, 844);
  try {
    const editor = page.frameLocator(frame);
    const pencil = () => editor.getByRole("button", { name: "Stift des Editors" }).click();
    let list = await openLoaded(page, "Bericht.odt", true);
    await editorWayBack(page, true).click();
    await expectSameList(page, "Bericht.odt", list, true);

    list = await openLoaded(page, "Bericht.odt", true);
    await pencil();
    const address = page.url();
    await editor.getByRole("button", { name: "Haken des Editors" }).click();
    await settled(page);
    expect(page.url()).toBe(address);
    await editorWayBack(page, true).click();
    await expectSameList(page, "Bericht.odt", list, true);

    list = await openLoaded(page, "Bericht.odt", true);
    await pencil();
    await editor.getByRole("button", { name: "Haken des Editors" }).waitFor();
    await page.locator(".layout-header-up").click();
    await expectSameList(page, "Bericht.odt", list, true);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 90_000);

test("without the Navigation API one press still brings the list", async () => {
  const { page, context, errors } = await open(1440, 900);
  try {
    await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
    const list = await openLoaded(page, "Bericht.odt", false);
    await pressWayBack(page, false);
    await expectSameList(page, "Bericht.odt", list, false);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

/** The file's name in the tab, and the way up: on a phone Cloud's arrow with the folder's name, else the page's button. */
const expectNamedWayUp = async (page: Page, name: string, folder: string, phone: boolean) => {
  await back(page).waitFor();
  await page.waitForFunction((title) => document.title === title, name);
  if (!phone) return;
  const up = page.locator(".layout-header-up");
  await up.waitFor();
  expect((await up.textContent())!.trim()).toBe(folder);
};
/** The storage's own name, which stands above a file at its top. */
const STORAGE = "Werkstatt";
const UNOPENABLE = [
  { name: "a document that does not exist", folder: folderPath, file: "Fehlt.odt" },
  { name: "a storage that does not answer", folder: folderPath, file: "Gesperrt.odt" },
  { name: "a name that needs encoding", folder: folderPath, file: "Angebot & Plan #1 (50 %) ü?.odt" },
  { name: "a file at the top of a shared storage", folder: "", file: "Fehlt.odt" },
];

for (const [width, height] of WIDTHS) {
  const phone = width < 600;
  describe(`at ${width} px, a document that is not there`, () => {
    for (const { name, folder, file: fileName } of UNOPENABLE) {
      for (const way of phone ? ["Cloud's arrow", "the page's button"] : ["the page's button"]) {
        test(`${name} has its name in the tab, and ${way} leads to its folder, also after a reload`, async () => {
          const { page, context, errors } = await open(width, height);
          try {
            const path = folder ? `${folder}/${fileName}` : fileName;
            await visit(page, addressOf({ path: folder, file: path, view: "edit" }));
            await expectNamedWayUp(page, fileName, folder || STORAGE, phone);
            await page.reload();
            await mount(page);
            await expectNamedWayUp(page, fileName, folder || STORAGE, phone);
            await shoot(page, `missing-${fileName === "Fehlt.odt" ? folder || "top" : fileName.slice(0, 6)}`, width);
            if (way === "Cloud's arrow") await page.locator(".layout-header-up").click();
            else await back(page).click();
            await page.waitForFunction(() => !location.search.includes("view=edit"));
            const now = new URLSearchParams(search(page));
            expect([now.get("path") ?? "", now.get("file")]).toEqual([folder, path]);
            expect(errors.filter((error) => !/40|503/.test(error))).toEqual([]);
          } finally {
            await context.close();
          }
        }, 60_000);
      }
    }

    test("a new try that fails again, or finds the sign-in ended, keeps name and way up, and one that works opens", async () => {
      const { page, context, errors } = await open(width, height);
      try {
        await visit(page, documentAddress("Gesperrt.odt"));
        const retry = page.getByRole("button", { name: "Erneut versuchen" });
        for (const status of [503, 403, 401]) {
          await page.route("https://files.test/api/filesv2/bases/*/editor", (route) =>
            route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ message: `Nein ${status}` }) }),
          );
          await retry.click();
          await settled(page);
          await retry.waitFor();
          await expectNamedWayUp(page, "Gesperrt.odt", folderPath, phone);
          await page.unroute("https://files.test/api/filesv2/bases/*/editor");
        }
        await page.route("https://files.test/api/filesv2/bases/*/editor", (route) =>
          route.fulfill({ contentType: "application/json", body: JSON.stringify(launch(`${folderPath}/Bericht.odt`)) }),
        );
        await retry.click();
        await finishLoading(page);
        expect(await editorWayBack(page, phone).count()).toBe(1);
        expect(errors.filter((error) => !/40|503/.test(error))).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

    test("an editor that gives up after a minute keeps name and way up", async () => {
      const { page, context, errors } = await open(width, height);
      try {
        await page.clock.install({ time: fixtureNow });
        await visit(page, documentAddress("Bericht.odt"));
        await page.frameLocator(frame).locator("#bar").waitFor();
        await page.clock.fastForward(61_000);
        await page.getByRole("button", { name: "Erneut versuchen" }).waitFor();
        await expectNamedWayUp(page, "Bericht.odt", folderPath, phone);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  });
}
