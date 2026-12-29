import { expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { readWidthCookie } from "@k2b/ui/v2";
import type { Page } from "playwright";
import { createComponent } from "solid-js";
import { launchBrowser, settled } from "../../../../../../packages/ui/test/browser";
import type { EditorLaunch, FileEntry } from "../contracts";
import { bases, fixtureNow } from "./start/files-start.fixture";
import { snapshotTitle } from "./trail";
import { createFilesShell } from "./v2/files-shell.fixture";
import type { DirectoryView, WorkspaceSnapshot } from "./workspace-state";

// An open document takes the whole workspace of Files (#7036): no sidebar, head or menu of Files, one way back at every
// moment, and the list as it was afterwards. A stand-in answers the messages of the office editor; like the real one it
// shows its own close button on a large screen only once it has loaded. On a phone it has at its top left an arrow that
// reports the same while a person reads, and a check mark that only ends editing while they edit. It also adds entries of
// its own to the history.
// With CLOUD_FILES_PAGES_SHOTS set to a folder, the pictures stay there.
const shots = process.env.CLOUD_FILES_PAGES_SHOTS;
const { default: Workspace } = await import("./Workspace.island");
const { browserMessages } = await import("./browser-messages");
const { FRAME_WIDTHS } = await import("./v2/FilesFrame");

export const base = bases.find((item) => item.id === "werkstatt")!;
export const folderPath = "Projekte";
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
const drawings = (name: string) => Array.from({ length: 40 }, (_, index) => file(`${name} ${String(index + 10)}.pdf`));
/** The list by name, the documents between drawings: they stand beyond the first page in either direction. */
const items = [...drawings("Aufmaß"), ...documents.map((n) => file(n)), ...drawings("Zeichnung")];
const readOnly = (name: string) => name === "Vorlage.odt";

const listing = (url: URL): DirectoryView => {
  const needle = url.searchParams.get("q")?.toLowerCase() ?? "";
  const found = items.filter((item) => item.name.toLowerCase().includes(needle));
  if (url.searchParams.get("order") === "desc") found.reverse();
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
export const launch = (path: string): EditorLaunch => {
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
const exists = (path: string) => items.some((item) => item.path === path);
/** Why the address of a document is answered without an editor; null when it opens. */
const refused = (path: string) => (unreachable(path) ? "unavailable" : exists(path) ? null : "not_found");

/** What the server reads for an address, as `page.tsx` does. */
export const snapshot = (url: URL): WorkspaceSnapshot => {
  const path = url.searchParams.get("file");
  const editing = url.searchParams.get("view") === "edit" && !!path;
  return {
    source: `${url.pathname}${url.search}`,
    bases: { items: bases, issues: [], editor: { documentFormat: "odf" } },
    selectedId: base.id,
    directory: editing ? null : listing(url),
    editor: editing && !refused(path) ? launch(path) : null,
    errorCode: editing ? refused(path) : null,
    now: fixtureNow,
  };
};
export const addressOf = (params: Record<string, string>) =>
  `/app/filesv2?${new URLSearchParams({ base: base.id, path: folderPath, ...params })}`;
export const documentAddress = (name: string) => addressOf({ file: `${folderPath}/${name}`, view: "edit" });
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
    if (phone || new URLSearchParams(location.search).get("closebutton") === "1") {
      const close = document.createElement("button");
      close.id = "closebutton";
      close.setAttribute("aria-label", phone ? "Pfeil des Editors" : "Dokument schließen");
      close.textContent = phone ? "‹" : "✕";
      close.onclick = () => post("UI_Close", { EverModified: false });
      document.getElementById("bar")[phone ? "prepend" : "append"](close);
      if (phone) {
        const edit = document.createElement("button");
        edit.textContent = "Stift des Editors";
        const mode = (editing) => {
          close.textContent = editing ? "✓" : "‹";
          close.setAttribute("aria-label", editing ? "Haken des Editors" : "Pfeil des Editors");
          close.onclick = editing ? () => mode(false) : () => post("UI_Close", { EverModified: true });
          edit.hidden = editing;
        };
        edit.onclick = () => mode(true);
        document.getElementById("bar").append(edit);
      }
    }
    post("App_LoadingStatus", { Status: "Document_Loaded" });
  };
  window.release = load;
  // as the real editor does while it loads, also without a touch of the person
  for (let step = 1; step <= 3; step++) history.pushState(step, "", "#step" + step);
  post("App_LoadingStatus", { Status: "Frame_Ready" });
</script>`;

export const WIDTHS = [
  [1440, 900],
  [390, 844],
] as const;
const around = '[data-k2-part="Nav"], .k2-ws-side, .k2b-app-workspace__head';
export const frame = ".filesv2-editor iframe";
export const back = (page: Page) => page.getByRole("button", { name: "Zurück zum Ordner", exact: true });

export type DocumentPages = {
  open: (
    width: number,
    height: number,
    cookies?: Record<string, string>,
  ) => Promise<Awaited<ReturnType<Awaited<ReturnType<typeof createFilesShell>>["open"]>> & { loads: string[] }>;
  close: () => Promise<void>;
};
/** The page of Files with the stand-in for the office editor, for every browser test of an open document. */
export const documentPages = async (): Promise<DocumentPages> => {
  const shell = await createFilesShell({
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
  const browser = await launchBrowser();
  return {
    open: async (width, height, cookies) => {
      const session = await shell.open(browser, "start", width, height, cookies);
      const loads: string[] = [];
      await session.page.route("https://office.test/**", (route) => {
        loads.push(route.request().url());
        return route.fulfill({ contentType: "text/html", body: officeEditor });
      });
      return { ...session, loads };
    },
    close: async () => {
      await browser.close();
      shell.close();
    },
  };
};

/** Runs the island over the server's picture of the address the browser shows. */
export const mount = async (page: Page) => {
  await page.addScriptTag({ url: "https://files.test/harness/entry.js", type: "module" });
  await page.waitForFunction(() => typeof window.mountDocumentFiles === "function");
  const url = new URL(page.url());
  await page.evaluate((initial) => window.mountDocumentFiles(initial), snapshot(url.searchParams.has("state") ? new URL(START, url) : url));
  await settled(page);
};
/** Loads an address as the browser does: the server's page first, then the island. */
export const visit = async (page: Page, address: string) => {
  await page.goto(`https://files.test${address}`);
  await mount(page);
};
export const search = (page: Page) => new URL(page.url()).search;
/** Where the page stands in its own history; the editor's frame does not count here. */
export const historyIndex = (page: Page) => page.evaluate(() => window.navigation.currentEntry!.index);
export const scroller = (page: Page) => page.locator(".filesv2-browser__scroll");
export const row = (page: Page, name: string) => page.locator('[role="row"]', { hasText: name }).first();
/** Opens a document from the list: a double click, on a phone a tap and "Edit" in the file's details. */
export const openFromList = async (page: Page, name: string, phone: boolean) => {
  if (!phone) return row(page, name).dblclick();
  await row(page, name).click();
  await page.getByRole("button", { name: "Bearbeiten", exact: true }).click();
};
export const shoot = async (page: Page, name: string, width: number) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}-light-${width}.png`) });
};
/** The document fills the workspace from edge to edge (up to its hairline), and nothing of Files stands around it. */
export const expectWholeWorkspace = async (page: Page) => {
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
export const escapeKeepsIt = async (page: Page) => {
  const before = page.url();
  await page.keyboard.press("Escape");
  await settled(page);
  expect(page.url()).toBe(before);
};

/** An order that is not the default, and a type filter. */
export const SORTED = { sort: "name", order: "desc", type: "files" };
export const rowNames = (page: Page) => page.locator('.filesv2-browser__scroll [role="row"]').allTextContents();
/** Opens the list's second page, scrolls down and remembers what the list shows. */
export const scrolledList = async (page: Page, name: string) => {
  await page.getByRole("button", { name: /Mehr laden/ }).click();
  await row(page, name).waitFor();
  await row(page, name).scrollIntoViewIfNeeded();
  await settled(page);
  return { search: search(page), rows: await rowNames(page), top: await scroller(page).evaluate((element) => element.scrollTop) };
};
export type List = Awaited<ReturnType<typeof scrolledList>>;
/**
 * The list is back as it was: the same address, order, pages and scroll position, with the file selected. A phone
 * returns to the selected file's details, from where the document was opened, and the list stands behind them.
 */
export const expectSameList = async (page: Page, name: string, list: List, phone: boolean) => {
  await page.waitForFunction(() => !location.search.includes("view=edit"));
  const now = new URLSearchParams(search(page));
  for (const [key, value] of new URLSearchParams(list.search)) if (key !== "file") expect([key, now.get(key)]).toEqual([key, value]);
  expect([now.get("order"), now.get("type"), now.get("pages")]).toEqual(["desc", "files", "2"]);
  expect(now.get("file")).toBe(`${folderPath}/${name}`);
  if (phone) {
    await page.getByRole("button", { name: "Bearbeiten", exact: true }).waitFor();
    await leaveDetails(page);
  } else expect(await row(page, name).getAttribute("aria-selected")).toBe("true");
  await row(page, name).waitFor();
  expect(await rowNames(page)).toEqual(list.rows);
  await page.waitForFunction((top) => Math.abs(document.querySelector(".filesv2-browser__scroll")!.scrollTop - top) <= 1, list.top);
};
/** The editor's own way back: its close button, on a phone its arrow. */
export const editorWayBack = (page: Page, phone: boolean) =>
  page.frameLocator(frame).getByRole("button", { name: phone ? "Pfeil des Editors" : "Dokument schließen" });
/** The editor's own close button, and on a phone the folder in the shell's bar. */
export const pressWayBack = (page: Page, phone: boolean) =>
  phone ? page.locator(".layout-header-up").click() : editorWayBack(page, false).click();
/** Lets the loaded page's editor finish loading. */
export const finishLoading = async (page: Page) => {
  await page.frameLocator(frame).locator("#bar").waitFor();
  await page
    .frameLocator(frame)
    .locator("body")
    .evaluate(() => (window as unknown as { release(): void }).release());
  await back(page).waitFor({ state: "detached" });
};
/** Opens a document from the sorted list and waits until its editor has loaded. */
export const openLoaded = async (page: Page, name: string, phone: boolean) => {
  await visit(page, addressOf(SORTED));
  const list = await scrolledList(page, name);
  await openFromList(page, name, phone);
  await finishLoading(page);
  return list;
};
/**
 * Back in the browser steps through the entries the editor added before it reaches the page: a page hears nothing of
 * those steps. Three of them here, then one for the document.
 */
export const backUntilLeft = async (page: Page) => {
  for (let press = 1; press <= 4; press++) {
    expect(new URL(page.url()).searchParams.get("view")).toBe("edit");
    await page.evaluate(() => history.back());
    await settled(page);
  }
  await page.waitForFunction(() => !location.search.includes("view=edit"));
};
/** A phone's way from a file's details to the list behind them: the link that names the folder. */
export const leaveDetails = (page: Page) => page.getByRole("link", { name: folderPath, exact: true }).first().click();
