import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { readWidthCookie } from "@k2b/ui/v2";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import type { EditorLaunch, FileEntry } from "../contracts";
import { bases, fixtureNow } from "./start/files-start.fixture";
import { snapshotTitle } from "./trail";
import { createFilesShell } from "./v2/files-shell.fixture";
import type { DirectoryView, WorkspaceSnapshot } from "./workspace-state";

// An open document takes the whole workspace of Files (#7036): no sidebar, head or menu of Files, one way back at every
// moment, and the list as it was afterwards. A stand-in answers the messages of the office editor; like the real one it
// shows its own close button only once it has loaded, and none on a phone.
// With CLOUD_FILES_PAGES_SHOTS set to a folder, the pictures stay there.
const shots = process.env.CLOUD_FILES_PAGES_SHOTS;
const { default: Workspace } = await import("./Workspace.island");
const { browserMessages } = await import("./browser-messages");
const { FRAME_WIDTHS } = await import("./v2/FilesFrame");

const base = bases.find((item) => item.id === "werkstatt")!;
const folderPath = "Projekte";
const PAGE_SIZE = 30;
const file = (name: string, size = 48_000): FileEntry => ({
  name,
  path: `${folderPath}/${name}`,
  directory: false,
  size,
  modified: "2026-12-01T10:00:00Z",
  revision: `r-${name}`,
  actions: { write: true, move: true, share: true },
});
const documents = ["Bericht.odt", "Kalkulation.ods", "Vortrag.odp", "Notizen.md", "Vorlage.odt", "Gesperrt.odt"];
/** The list by name: drawings, then the documents, which so stand beyond the first page. */
const items = [...Array.from({ length: 40 }, (_, index) => file(`Aufmaß ${String(index + 10)}.pdf`)), ...documents.map((n) => file(n))];
const readOnly = (name: string) => name === "Vorlage.odt";

const listing = (url: URL): DirectoryView => {
  const needle = url.searchParams.get("q")?.toLowerCase() ?? "";
  const found = items.filter((item) => item.name.toLowerCase().includes(needle));
  if (url.searchParams.get("direction") === "desc") found.reverse();
  const pages = Number(url.searchParams.get("pages") ?? 1);
  // the server's page holds every loaded page; a call of the mounted page asks for the one after its cursor
  const after = url.searchParams.get("after");
  const shown = after ? found.slice(Number(after), Number(after) + PAGE_SIZE) : found.slice(0, pages * PAGE_SIZE);
  const end = after ? Number(after) + shown.length : shown.length;
  return {
    base,
    path: folderPath,
    items: shown,
    next: end < found.length ? String(end) : null,
    loadedPages: pages,
    ...(needle ? { query: needle, scope: "folder", total: found.length } : {}),
  };
};
const launch = (path: string): EditorLaunch => {
  const entry = items.find((item) => item.path === path)!;
  const shared = { base, entry, canWrite: !readOnly(entry.name), managed: true };
  return path.endsWith(".md")
    ? { ...shared, kind: "markdown" }
    : {
        ...shared,
        action: `https://office.test/browser/cool.html?WOPISrc=${encodeURIComponent(path)}`,
        token: "body.signature",
        tokenTtl: 1_800_000_000_000,
      };
};
/** A storage that does not answer: the document "Gesperrt.odt" cannot be opened. */
const unreachable = (path: string) => path.endsWith("Gesperrt.odt");

/** What the server reads for an address, as `page.tsx` does. */
const snapshot = (url: URL): WorkspaceSnapshot => {
  const path = url.searchParams.get("file");
  const editing = url.searchParams.get("view") === "edit" && !!path;
  return {
    source: `${url.pathname}${url.search}`,
    bases: { items: bases, issues: [], editor: { documentFormat: "odf" } },
    selectedId: base.id,
    directory: editing ? null : listing(url),
    editor: editing && !unreachable(path) ? launch(path) : null,
    errorCode: editing && unreachable(path) ? "unavailable" : null,
    now: fixtureNow,
  };
};
const addressOf = (params: Record<string, string>) => `/app/filesv2?${new URLSearchParams({ base: base.id, path: folderPath, ...params })}`;
const documentAddress = (name: string) => addressOf({ file: `${folderPath}/${name}`, view: "edit" });
const START = addressOf({});

const api = (url: URL, request: { method: string; body: string | null }): unknown => {
  const route = url.pathname.replace("/api/filesv2", "");
  if (route === "/bases") return { items: bases, issues: [], editor: { documentFormat: "odf" } };
  if (route === "/recent" || route === "/favorites") return [];
  if (route === "/activity") return { items: [], next: null, visibleCount: 0, batches: [], exhausted: true };
  if (route === "/shares") return { items: [], next: null };
  const found = route.match(/^\/bases\/[^/]+\/(\w+)$/)?.[1];
  if (found === "entries" || found === "search") return listing(new URL(`?${url.searchParams}&base=${base.id}`, url));
  const path = url.searchParams.get("path") ?? "";
  if (found === "entry") return { base, entry: items.find((item) => item.path === path), favorite: false };
  const body = request.body ? (JSON.parse(request.body) as { path: string }) : { path: "" };
  if (found === "editor")
    return unreachable(body.path)
      ? Response.json({ message: "Die Ablage ist nicht erreichbar.", code: "unavailable" }, { status: 503 })
      : launch(body.path);
  if (found === "content") return new Response("# Notizen\n\nZwei Termine.\n", { headers: { etag: '"r-1"' } });
  return undefined;
};

/** The office editor's side of the conversation. It keeps loading until a test calls `release()`. */
const officeEditor = `<!doctype html><meta charset="utf-8"><body style="margin:0;font:14px sans-serif;background:#e4e4e7">
<div id="bar" style="display:flex;justify-content:space-between;padding:8px 12px;background:#fff"><span>Datei Bearbeiten Format</span></div>
<div style="margin:24px auto;width:min(80%,640px);height:70vh;background:#fff"></div>
<script>
  const post = (MessageId, Values) => parent.postMessage(JSON.stringify({ MessageId, Values }), "*");
  const phone = Math.min(screen.width, screen.height) < 768;
  const load = () => {
    if (new URLSearchParams(location.search).get("closebutton") === "1" && !phone) {
      const close = document.createElement("button");
      close.id = "closebutton";
      close.setAttribute("aria-label", "Dokument schließen");
      close.textContent = "✕";
      close.onclick = () => post("UI_Close", { EverModified: false });
      document.getElementById("bar").append(close);
    }
    post("App_LoadingStatus", { Status: "Document_Loaded" });
  };
  window.release = load;
  post("App_LoadingStatus", { Status: "Frame_Ready" });
</script>`;

let browser: Browser;
let shell: Awaited<ReturnType<typeof createFilesShell>>;
beforeAll(async () => {
  shell = await createFilesShell({
    harness: resolve(import.meta.dir, "DocumentView.browser-harness.tsx"),
    live: true,
    page: (_state, cookie, url) => {
      const address = url!.searchParams.has("state") ? new URL(START, url) : url!;
      const initial = snapshot(address);
      const trail = snapshotTitle(initial, "Dateien", browserMessages.resolve(["de"]).t, "de");
      return {
        trail: trail.at(-1)!.title,
        title: trail,
        content: () => createComponent(Workspace, { initial, widths: readWidthCookie(cookie, FRAME_WIDTHS) }),
      };
    },
    api,
  });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  shell?.close();
});

const WIDTHS = [
  [1440, 900],
  [390, 844],
] as const;
const around = '[data-k2-part="Nav"], .k2-ws-side, .k2b-app-workspace__head';
const frame = ".filesv2-editor iframe";
const back = (page: Page) => page.getByRole("button", { name: "Zurück zum Ordner", exact: true });

const open = async (width: number, height: number, cookies?: Record<string, string>) => {
  const session = await shell.open(browser, "start", width, height, cookies);
  const loads: string[] = [];
  await session.page.route("https://office.test/**", (route) => {
    loads.push(route.request().url());
    return route.fulfill({ contentType: "text/html", body: officeEditor });
  });
  return { ...session, loads };
};
/** Runs the island over the server's picture of the address the browser shows. */
const mount = async (page: Page) => {
  await page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
  await page.waitForFunction(() => typeof window.mountDocumentFiles === "function");
  const url = new URL(page.url());
  await page.evaluate((initial) => window.mountDocumentFiles(initial), snapshot(url.searchParams.has("state") ? new URL(START, url) : url));
  await settled(page);
};
/** Loads an address as the browser does: the server's page first, then the island. */
const visit = async (page: Page, address: string) => {
  await page.goto(`https://files.test${address}`);
  await mount(page);
};
const search = (page: Page) => new URL(page.url()).search;
const historyLength = (page: Page) => page.evaluate(() => history.length);
const scroller = (page: Page) => page.locator(".filesv2-browser__scroll");
const row = (page: Page, name: string) => page.locator('[role="row"]', { hasText: name }).first();
/** Opens a document from the list: a double click, on a phone a tap and "Edit" in the file's details. */
const openFromList = async (page: Page, name: string, phone: boolean) => {
  if (!phone) return row(page, name).dblclick();
  await row(page, name).click();
  await page.getByRole("button", { name: "Bearbeiten", exact: true }).click();
};
const shoot = async (page: Page, name: string, width: number) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}-light-${width}.png`) });
};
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
const escapeKeepsIt = async (page: Page) => {
  const before = page.url();
  await page.keyboard.press("Escape");
  await settled(page);
  expect(page.url()).toBe(before);
};

/** Opens the list's second page sorted, scrolls down and remembers what the list shows. */
const scrolledList = async (page: Page, name: string) => {
  await page.getByRole("button", { name: /Mehr laden/ }).click();
  await row(page, name).waitFor();
  await row(page, name).scrollIntoViewIfNeeded();
  await settled(page);
  return { search: search(page), top: await scroller(page).evaluate((element) => element.scrollTop) };
};
/**
 * The list is back as it was: the same pages, sort and scroll position, with the file selected. A phone returns to the
 * selected file's details, from where the document was opened, and the list stands behind them.
 */
const expectSameList = async (page: Page, name: string, list: { search: string; top: number }, phone: boolean) => {
  await page.waitForFunction(() => !location.search.includes("view=edit"));
  expect(new URLSearchParams(search(page)).get("pages")).toBe("2");
  expect(new URLSearchParams(search(page)).get("file")).toBe(`${folderPath}/${name}`);
  if (phone) {
    await page.getByRole("button", { name: "Bearbeiten", exact: true }).waitFor();
    await leaveDetails(page);
  } else expect(await row(page, name).getAttribute("aria-selected")).toBe("true");
  await row(page, name).waitFor();
  await page.waitForFunction((top) => Math.abs(document.querySelector(".filesv2-browser__scroll")!.scrollTop - top) <= 1, list.top);
};
/** A phone's way from a file's details to the list behind them: the link that names the folder. */
const leaveDetails = (page: Page) => page.getByRole("link", { name: folderPath, exact: true }).first().click();

for (const [width, height] of WIDTHS) {
  const phone = width < 600;
  describe(`at ${width} px`, () => {
    for (const name of ["Bericht.odt", "Kalkulation.ods", "Vortrag.odp"]) {
      test(`${name} takes the whole workspace and closing returns to the list as it was`, async () => {
        const { page, context, errors, loads } = await open(width, height);
        try {
          await visit(page, addressOf({ sort: "name", direction: "asc" }));
          const list = await scrolledList(page, name);
          expect(list.top).toBeGreaterThan(200);
          await shoot(page, `list-${name}`, width);
          const entries = await historyLength(page);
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
          const close = page.frameLocator(frame).getByRole("button", { name: "Dokument schließen" });
          expect(await close.count()).toBe(phone ? 0 : 1);
          await expectWholeWorkspace(page);
          await escapeKeepsIt(page);
          expect(loads).toHaveLength(1);
          await shoot(page, `open-${name}`, width);
          // the editor's own button, and on a phone, where it has none, the folder in the shell's bar
          if (phone) await page.locator(".layout-header-up").click();
          else await close.click();
          await expectSameList(page, name, list, phone);
          expect(await page.title()).toBe(folderPath);
          // one entry for the document, none for closing it: Back now leaves the folder's view, not into the document
          expect(await historyLength(page)).toBe(entries + 1);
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
        await visit(page, addressOf({ sort: "name", direction: "asc" }));
        const list = await scrolledList(page, "Bericht.odt");
        await openFromList(page, "Bericht.odt", phone);
        await page.frameLocator(frame).locator("#bar").waitFor();
        await page.goBack();
        await expectSameList(page, "Bericht.odt", list, phone);
        await page.goForward();
        await page.locator(frame).waitFor();
        await page.reload();
        await mount(page);
        await page.locator(frame).waitFor();
        await expectWholeWorkspace(page);
        expect(await page.title()).toBe("Bericht.odt");
        const entries = await historyLength(page);
        await back(page).click();
        await row(page, "Bericht.odt").waitFor();
        expect(search(page)).not.toContain("view=edit");
        expect(await historyLength(page)).toBe(entries);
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
        const entries = await historyLength(page);
        // on a phone the shell's bar leads up to the folder; from a large screen on the page has its own button
        if (phone) await page.locator(".layout-header-up").click();
        else await back(page).click();
        await page.waitForFunction(() => !location.search.includes("view=edit"));
        expect(new URLSearchParams(search(page)).get("file")).toBe(`${folderPath}/Vorlage.odt`);
        expect(search(page)).not.toContain("view=edit");
        expect(await historyLength(page)).toBe(entries);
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
        await visit(page, addressOf({ sort: "name", direction: "asc" }));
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
      await visit(page, addressOf({ sort: "name", direction: "asc" }));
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
      else await page.frameLocator(frame).getByRole("button", { name: "Dokument schließen" }).click({ trial: true });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
}
