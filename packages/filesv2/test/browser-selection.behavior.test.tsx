import { afterEach, expect, mock, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../ui/test/dom";
import type { DirectoryResult, FileEntry } from "../src/contracts";
import { browserWithUploads } from "./browser-with-uploads";
import { env, page } from "./history-fixtures";

const shareRequests: Array<{ resolve: (response: Response) => void }> = [];
const branchRequests: Array<{ input: unknown; signal: AbortSignal; resolve: (response: Response) => void }> = [];
const favoriteRequests: Array<{ input: unknown; resolve: (response: Response) => void }> = [];
const requests: Array<{ signal: AbortSignal; input: unknown; resolve: (response: Response) => void }> = [];
mock.module("../src/api/client", () => ({
  apiClient: {
    shares: { $get: () => new Promise<Response>((resolve) => shareRequests.push({ resolve })) },
    activity: { $get: async () => Response.json(page([])) },
    bases: {
      ":baseId": {
        entries: {
          $get: (input: unknown, options: { init: { signal: AbortSignal } }) =>
            new Promise<Response>((resolve) => branchRequests.push({ input, signal: options.init.signal, resolve })),
        },
        favorite: { $post: (input: unknown) => new Promise<Response>((resolve) => favoriteRequests.push({ input, resolve })) },
        entry: {
          $get: (input: unknown, options: { init: { signal: AbortSignal } }) =>
            new Promise<Response>((resolve) => requests.push({ input, signal: options.init.signal, resolve })),
        },
      },
    },
  },
}));
const initial: DirectoryResult = {
  base: {
    id: "home",
    name: "Home",
    area: "cloud",
    kind: "users",
    status: "existing",
    reason: null,
    indexEnabled: false,
    versioningEnabled: false,
  },
  path: "",
  items: ["A.txt", "B.txt"].map((name) => ({ name, path: name, directory: false, size: 3, modified: "2026-09-18T00:00:00Z" })),
  next: null,
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
let cleanup = () => {};
afterEach(() => {
  cleanup();
  requests.length = 0;
  favoriteRequests.length = 0;
  branchRequests.length = 0;
  shareRequests.length = 0;
});

test("view changes preserve selection; superseded details cannot replace current content; navigation clears selection", async () => {
  const dom = createDomTestHarness();
  const Browser = await browserWithUploads();
  const [directory, setDirectory] = createSignal(initial);
  const [source, setSource] = createSignal("/app/filesv2?base=home");
  const dispose = render(
    () => <Browser directory={directory()} bases={[initial.base]} source={source()} onNavigate={async () => {}} />,
    dom.root,
  );
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  expect(requests).toHaveLength(0);
  const rows = [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")];
  const header = dom.root.querySelector(".filesv2-browser__header")!;
  const headerBlocks = header.childElementCount;
  rows[0]!.click();
  await flush();
  expect(requests).toHaveLength(1);
  // Selecting a folder must not grow the header; a shifted list breaks the second click of a double-click.
  expect(header.childElementCount).toBe(headerBlocks);
  rows[1]!.click();
  await flush();
  expect(requests).toHaveLength(2);
  expect(requests[0]!.signal.aborted).toBeTrue();
  requests[1]!.resolve(Response.json({ base: initial.base, entry: initial.items[1] }));
  await flush();
  requests[0]!.resolve(Response.json({ base: initial.base, entry: initial.items[0] }));
  await flush();
  expect(dom.root.querySelector("h2")?.textContent).toBe("B.txt");
  expect(dom.window.location.search).toContain("file=B.txt");
  // The location names the containing folder, without repeating the file name.
  expect([...dom.root.querySelectorAll("span.break-all")].some((node) => node.textContent === "Personal")).toBeTrue();
  [...dom.root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes("Grid"))!.click();
  await flush();
  expect(dom.root.querySelector('.k2b-file-grid__item[aria-selected="true"]')?.textContent).toContain("B.txt");
  expect(requests).toHaveLength(2);
  // A new page never writes its old selected path into the new URL.
  setDirectory({ ...initial, path: "A", items: [] });
  setSource("/app/filesv2?base=home&path=A");
  await flush();
  expect(dom.root.querySelector("h2")?.textContent).not.toBe("B.txt");
  expect(dom.root.textContent).toContain("This folder is empty");
});

test("favorite action is beside primary actions, suppresses duplicate requests and cannot leak across bases", async () => {
  const dom = createDomTestHarness();
  const { default: FileInspector } = await import("../src/frontend/FileInspector");
  const [base, setBase] = createSignal(initial.base);
  const entry = initial.items[0]!;
  const noop = () => {};
  const dispose = render(
    () => (
      <FileInspector
        base={base()}
        selected={[entry]}
        paths={[entry.path]}
        initial={{ base: initial.base, entry, favorite: false }}
        onClose={noop}
        onOpen={noop}
        onDownload={noop}
        onRename={noop}
        onDuplicate={noop}
        onMove={noop}
        onCopy={noop}
        onTrash={noop}
        onChanged={noop}
      />
    ),
    dom.root,
  );
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  const button = () => dom.root.querySelector<HTMLButtonElement>(".filesv2-favorite")!;
  expect(button().getAttribute("aria-pressed")).toBe("false");
  expect(button().parentElement?.parentElement?.textContent).toContain("Download");
  button().click();
  button().click();
  await flush();
  expect(favoriteRequests).toHaveLength(1);
  expect(button().disabled).toBe(true);
  setBase({ ...initial.base, id: "other-home" });
  await flush();
  requests[0]!.resolve(Response.json({ base: base(), entry, favorite: false }));
  favoriteRequests[0]!.resolve(Response.json({ favorite: true }));
  await flush();
  expect(button().getAttribute("aria-pressed")).toBe("false");
  expect(button().getAttribute("data-favorite")).toBeNull();
  button().click();
  await flush();
  favoriteRequests[1]!.resolve(Response.json({ favorite: true }));
  await flush();
  expect(button().getAttribute("aria-pressed")).toBe("true");
  expect(button().querySelector(".ti-star")).not.toBeNull();
  expect(button().querySelector(".ti-star-filled")).toBeNull();
  expect(button().querySelector(".ti-x")).not.toBeNull();
  expect(button().getAttribute("aria-label")).toBe("Remove from favorites");
  button().click();
  await flush();
  favoriteRequests[2]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
  await flush();
  expect(button().getAttribute("aria-pressed")).toBe("true");
});

test("a folder lists its contents, files before images, and keeps rarer commands in its menu", async () => {
  const dom = createDomTestHarness();
  const { default: FileInspector } = await import("../src/frontend/FileInspector");
  const folder = { name: "Fotos", path: "Fotos", directory: true, size: 0, modified: "2026-09-18T00:00:00Z" };
  const opened: string[] = [];
  const trashed: string[] = [];
  const noop = () => {};
  const dispose = render(
    () => (
      <FileInspector
        base={initial.base}
        selected={[folder]}
        paths={[folder.path]}
        initial={{ base: initial.base, entry: folder, favorite: false }}
        onClose={noop}
        onOpen={(entry) => opened.push(entry.path)}
        onOpenDirectory={(path) => opened.push(path)}
        onPreview={noop}
        onDownload={noop}
        onRename={noop}
        onDuplicate={noop}
        onMove={noop}
        onCopy={noop}
        onTrash={(entry) => trashed.push(entry.path)}
        onChanged={noop}
      />
    ),
    dom.root,
  );
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  // The header starts with the folder's name; no type word stands above it.
  expect(dom.root.querySelector(".k2b-detail-panel__heading h2")?.textContent).toBe("Fotos");
  expect(dom.root.querySelector(".k2b-detail-panel__kind")).toBeNull();
  // The first page fails: the section says so and retries; the rest of the panel stays usable.
  expect(branchRequests).toHaveLength(1);
  expect(branchRequests[0]!.input).toEqual({ param: { baseId: "home" }, query: { path: "Fotos" } });
  branchRequests[0]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
  await flush();
  const retry = [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Try again"));
  expect(retry).toBeDefined();
  retry!.click();
  await flush();
  expect(branchRequests).toHaveLength(2);
  const entry = (name: string) => ({ name, path: `Fotos/${name}`, directory: false, size: 2048, modified: "2026-09-18T00:00:00Z" });
  const items = ["a.jpg", "b.jpg", "Plan.pdf", "c.png", "Notes.txt", "Liste.xlsx", "d.jpg"].map(entry);
  branchRequests[1]!.resolve(Response.json({ base: initial.base, path: "Fotos", items, next: null }));
  await flush();
  const names = () => [...dom.root.querySelectorAll(".k2b-file-grid__name")].map((name) => name.textContent);
  // The short list shows the first five in the full list's order: files first, then images.
  expect(names()).toEqual(["Plan.pdf", "Notes.txt", "Liste.xlsx", "a.jpg", "b.jpg"]);
  expect(dom.root.textContent).toContain("Show all 7");
  dom.root.querySelector<HTMLButtonElement>(".k2b-file-grid__open")?.click();
  expect(opened).toEqual(["Fotos/Plan.pdf"]);
  [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === "Personal")!.click();
  expect(opened).toEqual(["Fotos/Plan.pdf", ""]);
  // Rename, move, trash and the other rarer commands stay one click away in "More actions".
  const menu = [...dom.root.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent?.trim());
  expect(menu).toEqual(["Rename", "Duplicate", "Move to…", "Copy to…", "Move to trash"]);
  [...dom.root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].at(-1)!.click();
  expect(trashed).toEqual(["Fotos"]);
  // Every section carries its icon (UI-27), and the technical details are the shared properties under "More about".
  const sections = [...dom.root.querySelectorAll(".k2b-section")];
  expect(sections.length).toBeGreaterThan(2);
  for (const section of sections) expect(section.querySelector(".k2b-section__icon i")).not.toBeNull();
  expect(dom.root.querySelector(".k2b-detail-panel__group-title")?.textContent).toBe("More about this folder");
  expect(dom.root.querySelector(".k2b-detail-properties")?.textContent).toContain("Cloud storage");
});

test("a failed branch retries in place without closing its parent", async () => {
  const dom = createDomTestHarness();
  const Browser = await browserWithUploads();
  const folder = { name: "Docs", path: "Docs", directory: true, size: 0, modified: "2026-01-01T00:00:00Z" };
  const directory = { ...initial, items: [folder] };
  const dispose = render(() => <Browser directory={directory} bases={[directory.base]} onNavigate={async () => {}} />, dom.root);
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  [...dom.root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes("Tree"))!.click();
  await flush();
  dom.root.querySelector<HTMLButtonElement>(".filesv2-list__disclosure")!.click();
  await flush();
  branchRequests[0]!.resolve(Response.json({}, { status: 503 }));
  await flush();
  const retry = dom.root.querySelector<HTMLButtonElement>(".filesv2-list__row--more button")!;
  expect(retry.textContent).toContain("Try again");
  retry.click();
  await flush();
  branchRequests[1]!.resolve(
    Response.json({ ...directory, path: "Docs", items: [{ ...folder, name: "Child", path: "Docs/Child" }], next: null }),
  );
  await flush();
  expect(dom.root.textContent).toContain("Child");
  expect(dom.root.querySelector(".filesv2-list__row--more")).toBeNull();
});

test("tree branches cannot cross full cloud base identities or accept a superseded branch response", async () => {
  const dom = createDomTestHarness();
  const Browser = await browserWithUploads();
  const folder = { name: "Docs", path: "Docs", directory: true, size: 0, modified: "2026-01-01T00:00:00Z" };
  const first = { ...initial, base: { ...initial.base, id: "cloud:groups:first" }, items: [folder] };
  const [directory, setDirectory] = createSignal(first);
  const dispose = render(() => <Browser directory={directory()} bases={[directory().base]} onNavigate={async () => {}} />, dom.root);
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  [...dom.root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes("Tree"))!.click();
  await flush();
  dom.root.querySelector<HTMLButtonElement>(".filesv2-list__disclosure")!.click();
  await flush();
  expect(branchRequests).toHaveLength(1);
  setDirectory({ ...first, base: { ...first.base, id: "cloud:groups:second" } });
  await flush();
  expect(branchRequests[0]!.signal.aborted).toBe(true);
  [...dom.root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes("Tree"))!.click();
  await flush();
  dom.root.querySelector<HTMLButtonElement>(".filesv2-list__disclosure")!.click();
  await flush();
  expect(branchRequests.length).toBeGreaterThanOrEqual(2);
  const current = branchRequests.at(-1)!;
  current.resolve(
    Response.json({ ...directory(), path: "Docs", items: [{ ...folder, name: "Current", path: "Docs/Current" }], next: null }),
  );
  await flush();
  branchRequests[0]!.resolve(
    Response.json({ ...first, path: "Docs", items: [{ ...folder, name: "Old private file", path: "Docs/Old" }], next: null }),
  );
  await flush();
  expect(dom.root.textContent).toContain("Current");
  expect(dom.root.textContent).not.toContain("Old private file");
  setDirectory({ ...directory(), base: { ...directory().base, locationKey: "rebound-root" } });
  await flush();
  expect(dom.root.textContent).not.toContain("Current");
  dom.root.querySelector<HTMLButtonElement>(".filesv2-list__disclosure")!.click();
  await flush();
  expect(branchRequests.at(-1)).not.toBe(current);
});

test("tree navigation keeps loaded ancestors and current files through folder changes and refreshes", async () => {
  const dom = createDomTestHarness();
  const Browser = await browserWithUploads();
  const folders = ["Bilder", "Finanzen"].map((name) => ({ name, path: name, directory: true, size: 0, modified: "2026-01-01T00:00:00Z" }));
  const root = { ...initial, items: folders };
  const [directory, setDirectory] = createSignal<DirectoryResult>(root);
  const dispose = render(
    () => (
      <Browser
        directory={directory()}
        bases={[initial.base]}
        source={`/app/filesv2?base=home&path=${directory().path}`}
        onNavigate={async () => {}}
      />
    ),
    dom.root,
  );
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  [...dom.root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes("Tree"))!.click();
  await flush();
  const names = () => [...dom.root.querySelectorAll(".filesv2-list__name")].map((node) => node.textContent);
  for (const path of ["Bilder", "Finanzen", "Bilder"]) {
    setDirectory({ ...initial, path, items: [{ ...initial.items[0]!, name: `${path}.txt`, path: `${path}/${path}.txt` }] });
    await flush();
    expect(names()).toContain("Bilder");
    expect(names()).toContain("Finanzen");
    expect(names()).toContain(`${path}.txt`);
    expect(branchRequests).toHaveLength(0);
  }
  setDirectory({ ...directory(), items: [{ ...initial.items[0]!, name: "External.txt", path: "Bilder/External.txt" }] });
  await flush();
  expect(names()).toContain("External.txt");
  expect(names()).not.toContain("Bilder.txt");
  expect(names()).toContain("Finanzen.txt");
});

test("a slow or failed tree root never hides the loaded folder and can be retried", async () => {
  const dom = createDomTestHarness();
  const Browser = await browserWithUploads();
  const current = { ...initial, path: "Bilder", items: [{ ...initial.items[0]!, path: "Bilder/A.txt" }] };
  const dispose = render(() => <Browser directory={current} bases={[initial.base]} onNavigate={async () => {}} />, dom.root);
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  [...dom.root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes("Tree"))!.click();
  await flush();
  expect(dom.root.querySelector(".filesv2-list__name")?.textContent).toBe("A.txt");
  expect(dom.root.textContent).toContain("Loading files");
  branchRequests[0]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
  await flush();
  expect(dom.root.textContent).toContain("The folder tree could not be loaded");
  expect(dom.root.querySelector(".filesv2-list__name")?.textContent).toBe("A.txt");
  [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Try again")!.click();
  await flush();
  // The current folder can also be absent from a filtered or paginated root page.
  branchRequests[1]!.resolve(Response.json({ ...initial, items: [], next: "root-page-2" }));
  await flush();
  expect(dom.root.querySelector(".filesv2-list__name")?.textContent).toBe("A.txt");
  expect(dom.root.textContent).not.toContain("Loading files");
  expect(dom.root.textContent).not.toContain("The folder tree could not be loaded");
});

test("tree query changes reject late ancestor replies and navigation supersedes a pending child", async () => {
  const dom = createDomTestHarness();
  const Browser = await browserWithUploads();
  const folder = { name: "Bilder", path: "Bilder", directory: true, size: 0, modified: "2026-01-01T00:00:00Z" };
  const current = { ...initial, path: "Bilder", items: [{ ...initial.items[0]!, path: "Bilder/A.txt" }] };
  const [directory, setDirectory] = createSignal<DirectoryResult>(current);
  const [source, setSource] = createSignal("/app/filesv2?base=home&path=Bilder&sort=name");
  const dispose = render(
    () => <Browser directory={directory()} source={source()} bases={[initial.base]} onNavigate={async () => {}} />,
    dom.root,
  );
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  [...dom.root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((button) => button.textContent?.includes("Tree"))!.click();
  await flush();
  const old = branchRequests[0]!;
  setSource("/app/filesv2?base=home&path=Bilder&sort=modified&order=desc");
  await flush();
  expect(old.signal.aborted).toBe(true);
  const fresh = branchRequests.at(-1)!;
  fresh.resolve(Response.json({ ...initial, items: [folder] }));
  await flush();
  old.resolve(Response.json({ ...initial, items: [{ ...folder, name: "Stale root", path: "stale" }] }));
  await flush();
  expect(dom.root.textContent).not.toContain("Stale root");
  expect(dom.root.querySelectorAll(".filesv2-list__row")).toHaveLength(2);
  const other = { ...folder, name: "Finanzen", path: "Finanzen" };
  setDirectory({ ...initial, items: [folder, other] });
  await flush();
  const row = [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")].find(
    (node) => node.querySelector(".filesv2-list__name")?.textContent === "Finanzen",
  )!;
  row.querySelector<HTMLButtonElement>(".filesv2-list__disclosure")!.click();
  await flush();
  const child = branchRequests.at(-1)!;
  setDirectory({ ...initial, path: "Finanzen", items: [{ ...initial.items[0]!, name: "Latest.txt", path: "Finanzen/Latest.txt" }] });
  await flush();
  expect(child.signal.aborted).toBe(true);
  child.resolve(Response.json({ ...initial, path: "Finanzen", items: [] }));
  await flush();
  expect(dom.root.textContent).toContain("Latest.txt");
});

test("list and tree mark their active row with one class; checked rows in select mode are selected, not active", async () => {
  const dom = createDomTestHarness();
  const Browser = await browserWithUploads();
  const folder = (path: string) => ({ name: path.split("/").at(-1)!, path, directory: true, size: 0, modified: "2026-01-01T00:00:00Z" });
  const current: DirectoryResult = {
    ...initial,
    path: "Projects",
    items: [folder("Projects/Drafts"), { ...initial.items[0]!, name: "Notes.md", path: "Projects/Notes.md" }],
  };
  const dispose = render(
    () => <Browser directory={current} bases={[initial.base]} source="/app/filesv2?base=home&path=Projects" onNavigate={async () => {}} />,
    dom.root,
  );
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  const row = (name: string) =>
    [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")].find(
      (node) => node.querySelector(".filesv2-list__name")?.textContent === name,
    )!;
  const active = () => [...dom.root.querySelectorAll(".filesv2-list__row--active .filesv2-list__name")].map((node) => node.textContent);
  const icon = (name: string) => row(name).querySelector(".filesv2-list__cell--icon i")!.classList;
  const button = (text: string) =>
    [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === text)!;
  expect(active()).toEqual([]);
  expect(icon("Drafts").contains("ti-folder")).toBeTrue();

  // List: the entry whose details are open is the active row; a folder opens its icon like the tree's current folder.
  row("Notes.md").click();
  await flush();
  expect(active()).toEqual(["Notes.md"]);
  row("Drafts").querySelector<HTMLButtonElement>('[aria-label="Details: Drafts"]')!.click();
  await flush();
  expect(active()).toEqual(["Drafts"]);
  expect(row("Drafts").getAttribute("aria-selected")).toBe("true");
  expect(icon("Drafts").contains("ti-folder-open")).toBeTrue();

  // Select mode: checked rows stay selected for assistive technology and the fill, but none is active.
  button("Select").click();
  await flush();
  row("Notes.md").click();
  await flush();
  expect(dom.root.querySelector('[role="grid"]')?.getAttribute("data-selecting")).toBe("true");
  expect(row("Notes.md").getAttribute("aria-selected")).toBe("true");
  expect(active()).toEqual([]);
  expect(icon("Drafts").contains("ti-folder-open")).toBeFalse();
  dom.root.querySelector<HTMLButtonElement>('.filesv2-selection-pill [aria-label="Clear selection"]')!.click();
  await flush();

  // Tree: the current folder carries the same class next to its location marker.
  [...dom.root.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((node) => node.textContent?.includes("Tree"))!.click();
  await flush();
  branchRequests[0]!.resolve(Response.json({ ...initial, items: [folder("Archive"), folder("Projects")] }));
  await flush();
  expect(active()).toEqual(["Projects"]);
  expect(row("Projects").getAttribute("aria-current")).toBe("location");
  expect(icon("Projects").contains("ti-folder-open")).toBeTrue();
  expect(row("Archive").classList.contains("filesv2-list__row--active")).toBeFalse();
});

test("outside select mode Shift+Arrow moves the one active row; in select mode it still extends the range", async () => {
  const dom = createDomTestHarness();
  const Browser = await browserWithUploads();
  const items = ["A.txt", "B.txt", "C.txt"].map((name) => ({ ...initial.items[0]!, name, path: name }));
  const dispose = render(
    () => <Browser directory={{ ...initial, items }} bases={[initial.base]} source="/app/filesv2?base=home" onNavigate={async () => {}} />,
    dom.root,
  );
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  const row = (name: string) =>
    [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")].find(
      (node) => node.querySelector(".filesv2-list__name")?.textContent === name,
    )!;
  const names = (selector: string) => [...dom.root.querySelectorAll(`${selector} .filesv2-list__name`)].map((node) => node.textContent);
  const shiftDown = (name: string) => {
    const event = new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true, cancelable: true });
    row(name).dispatchEvent(event);
    return event;
  };

  row("A.txt").click();
  await flush();
  expect(shiftDown("A.txt").defaultPrevented).toBeTrue();
  await flush();
  shiftDown("B.txt");
  await flush();
  expect(names(".filesv2-list__row--active")).toEqual(["C.txt"]);
  expect(names('.filesv2-list__row[aria-selected="true"]')).toEqual(["C.txt"]);

  [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === "Select")!.click();
  await flush();
  row("A.txt").click();
  await flush();
  shiftDown("A.txt");
  await flush();
  expect(names('.filesv2-list__row[aria-selected="true"]')).toEqual(["A.txt", "B.txt"]);
  expect(names(".filesv2-list__row--active")).toEqual([]);
});

test("inspector commands retain their permissions and busy state beside history", async () => {
  const dom = createDomTestHarness();
  const { default: FileInspector } = await import("../src/frontend/FileInspector");
  const calls: string[] = [];
  const noop = () => {};
  const [busy, setBusy] = createSignal(false);
  const record = (name: string) => () => void calls.push(name);
  const show = (file: FileEntry) =>
    render(
      () => (
        <FileInspector
          base={initial.base}
          selected={[file]}
          paths={[file.path]}
          initial={{ base: initial.base, entry: file, favorite: false }}
          busy={busy()}
          onClose={noop}
          onOpen={record("open")}
          onPreview={noop}
          onDownload={record("download")}
          onRename={record("rename")}
          onDuplicate={record("duplicate")}
          onMove={record("move")}
          onCopy={record("copy")}
          onTrash={record("trash")}
          onShare={record("share")}
          onShareInbox={record("inbox")}
          onChanged={noop}
        />
      ),
      dom.root,
    );
  let dispose = show(initial.items[0]!);
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  await flush();
  const commands = () => [...dom.root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const command = (label: string) => commands().find((item) => item.textContent?.trim() === label)!;
  for (const label of ["Rename", "Duplicate", "Move to…", "Copy to…", "Move to trash"]) command(label).click();
  expect(calls).toEqual(["rename", "duplicate", "move", "copy", "trash"]);
  setBusy(true);
  await flush();
  expect(commands().map((item) => [item.textContent?.trim(), item.disabled])).toEqual([
    ["Open in new tab", true],
    ["Rename", true],
    ["Duplicate", true],
    ["Move to…", true],
    ["Copy to…", true],
    ["Move to trash", true],
  ]);
  const primary = [...dom.root.querySelectorAll<HTMLButtonElement>(".k2b-detail-panel__primary-actions button")];
  // The preview stands in the panel, so Download leads and no second "Preview" repeats it.
  expect(primary.some((item) => item.textContent?.trim() === "Preview")).toBe(false);
  expect(primary[0]?.textContent?.trim()).toBe("Download");
  for (const label of ["Download", "Share"]) expect(primary.find((item) => item.textContent?.trim() === label)?.disabled).toBe(true);
  expect(dom.root.querySelector<HTMLButtonElement>(".filesv2-favorite")?.disabled).toBe(true);
  setBusy(false);
  dispose();
  dispose = show({ ...initial.items[0]!, actions: { write: false, move: false, share: false } });
  await flush();
  expect(command("Rename").disabled).toBe(true);
  expect(command("Move to…").disabled).toBe(true);
  expect(command("Move to trash").disabled).toBe(true);
  expect(command("Duplicate").disabled).toBe(false);
  expect(command("Copy to…").disabled).toBe(false);
  expect(dom.root.querySelector(".k2b-detail-panel__primary-actions")?.textContent).not.toContain("Share");
});

test.each(["initial", "continuation"])(
  "inspector %s share retry keeps its group, alert and label without an initial-loading line",
  async (failure) => {
    const dom = createDomTestHarness();
    const { default: FileInspector } = await import("../src/frontend/FileInspector");
    const file = initial.items[0]!;
    const noop = () => {};
    const dispose = render(
      () => (
        <FileInspector
          base={initial.base}
          selected={[file]}
          paths={[file.path]}
          initial={{ base: initial.base, entry: file }}
          onClose={noop}
          onOpen={noop}
          onPreview={noop}
          onDownload={noop}
          onRename={noop}
          onDuplicate={noop}
          onMove={noop}
          onCopy={noop}
          onTrash={noop}
          onChanged={noop}
          history={{ env, actions: {}, activityHref: () => "/app/filesv2/activity" }}
        />
      ),
      dom.root,
    );
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    await flush();
    expect(shareRequests).toHaveLength(1);
    if (failure === "continuation") {
      shareRequests[0]!.resolve(Response.json({ items: [], next: "next" }));
      await flush();
      dom.root.querySelector<HTMLButtonElement>('[role="group"][aria-label="Public link"] button')!.click();
      await flush();
    }
    const failedRequest = shareRequests.length - 1;
    shareRequests[failedRequest]!.resolve(Response.json({ message: "Offline" }, { status: 503 }));
    await flush();
    const group = dom.root.querySelector('[role="group"][aria-label="Public link"]')!;
    expect(group).not.toBeNull();
    const alert = group.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    const retry = group.querySelector<HTMLButtonElement>("button")!;
    expect(retry.textContent?.trim()).toBe("Try again");
    retry.click();
    await flush();
    expect(shareRequests).toHaveLength(failedRequest + 2);
    expect(retry.disabled).toBe(true);
    expect(retry.textContent?.trim()).toBe("Try again");
    expect(group.querySelector('[role="alert"]')).toBe(alert);
    expect(group.querySelector('[role="status"]')).toBeNull();
    shareRequests.at(-1)!.resolve(Response.json({ items: [], next: null }));
    await flush();
    expect(dom.root.contains(group)).toBe(false);
  },
);
