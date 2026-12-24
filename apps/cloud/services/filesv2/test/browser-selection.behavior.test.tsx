import { afterEach, expect, mock, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { DirectoryResult, FileEntry } from "../src/contracts";
import { browserWithUploads, fileInspector, openMenu } from "./browser-with-uploads";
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
// the details hand the focus back in a microtask when they leave, which still needs the document
let cleanup = async () => {};
afterEach(async () => {
  await cleanup();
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
  cleanup = async () => {
    dispose();
    await flush();
    await dom.settlePopupTimers();
    dom.cleanup();
  };
  await flush();
  expect(requests).toHaveLength(0);
  const rows = [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")];
  const header = dom.root.querySelector(".filesv2-browser__header")!;
  const headerBlocks = header.childElementCount;
  /** The name in the details. */
  const shown = () => dom.root.querySelector(".filesv2-inspector__name h3")?.textContent;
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
  expect(shown()).toBe("B.txt");
  expect(dom.window.location.search).toContain("file=B.txt");
  // The place names the storage as people call it and not the file again; its technical name is the tooltip.
  expect(dom.root.querySelector<HTMLElement>('[title="Home / B.txt"]')?.textContent).toBe("Personal");
  header.querySelector<HTMLButtonElement>('button[aria-label="Show as tiles"]')!.click();
  await flush();
  expect(dom.root.querySelector('.k2b-file-grid__item[aria-selected="true"]')?.textContent).toContain("B.txt");
  expect(requests).toHaveLength(2);
  // A new page never writes its old selected path into the new URL.
  setDirectory({ ...initial, path: "A", items: [] });
  setSource("/app/filesv2?base=home&path=A");
  await flush();
  expect(shown()).toBeUndefined();
  expect(dom.root.textContent).toContain("Drop files here or choose them.");
});

test("the star stands in the details' head, suppresses duplicate requests and cannot leak across bases", async () => {
  const dom = createDomTestHarness();
  const FileInspector = await fileInspector();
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
        onPreview={noop}
        onNavigate={async () => {}}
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
  cleanup = async () => {
    dispose();
    await flush();
    await dom.settlePopupTimers();
    dom.cleanup();
  };
  await flush();
  const button = () => dom.root.querySelector<HTMLButtonElement>(".filesv2-inspector__head button[aria-pressed]")!;
  expect(button().getAttribute("aria-pressed")).toBe("false");
  expect(button().getAttribute("aria-label")).toBe("Add to favorites");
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
  button().click();
  await flush();
  favoriteRequests[1]!.resolve(Response.json({ favorite: true }));
  await flush();
  expect(button().getAttribute("aria-pressed")).toBe("true");
  expect(button().getAttribute("aria-label")).toBe("Remove from favorites");
  button().click();
  await flush();
  favoriteRequests[2]!.resolve(Response.json({ code: "unavailable", message: "Offline" }, { status: 503 }));
  await flush();
  expect(button().getAttribute("aria-pressed")).toBe("true");
});

test("a folder lists its contents, files before images, and keeps rarer commands in its menu", async () => {
  const dom = createDomTestHarness();
  const FileInspector = await fileInspector();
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
  cleanup = async () => {
    dispose();
    await flush();
    await dom.settlePopupTimers();
    dom.cleanup();
  };
  await flush();
  // Sign, name and kind lead; a folder has no preview to show.
  expect(dom.root.querySelector(".filesv2-inspector__name")?.textContent).toBe("FotosFolder");
  expect(dom.root.querySelector(".filesv2-viewer")).toBeNull();
  // A folder opens first; sharing and saving follow.
  expect([...dom.root.querySelectorAll(".filesv2-inspector__deeds button")].map((button) => button.textContent?.trim())).toEqual([
    "Open",
    "Download",
  ]);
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
  // Rename, move, trash and the other rarer commands stay one click away in "More actions".
  const menu = await openMenu(dom.root, "More actions");
  expect(menu.map((item) => item.textContent?.trim())).toEqual([
    "Open",
    "Details",
    "Rename",
    "Duplicate",
    "Download as ZIP",
    "Move to…",
    "Copy to…",
    "Move to trash",
  ]);
  menu.at(-1)!.click();
  expect(trashed).toEqual(["Fotos"]);
  // What only a developer reads is not on the page; the Cloud ID stays in the menu of an entry that has one.
  expect(dom.root.textContent).not.toContain("Technical details");
});

test("the list distinguishes an active row from checked rows", async () => {
  const dom = createDomTestHarness();
  // the menu of a row places itself with it
  Object.defineProperty(globalThis, "DOMRect", { configurable: true, writable: true, value: dom.window.DOMRect });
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
  cleanup = async () => {
    dispose();
    await flush();
    await dom.settlePopupTimers();
    dom.cleanup();
    Reflect.deleteProperty(globalThis, "DOMRect");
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

  row("Notes.md").click();
  await flush();
  expect(active()).toEqual(["Notes.md"]);
  (await openMenu(row("Drafts"), "Actions for Drafts")).find((item) => item.textContent?.trim() === "Details")!.click();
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
  button("Done").click();
  await flush();
});

test("outside select mode Shift+Arrow moves the one active row; in select mode it still extends the range", async () => {
  const dom = createDomTestHarness();
  const Browser = await browserWithUploads();
  const items = ["A.txt", "B.txt", "C.txt"].map((name) => ({ ...initial.items[0]!, name, path: name }));
  const dispose = render(
    () => <Browser directory={{ ...initial, items }} bases={[initial.base]} source="/app/filesv2?base=home" onNavigate={async () => {}} />,
    dom.root,
  );
  cleanup = async () => {
    dispose();
    await flush();
    await dom.settlePopupTimers();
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
  const FileInspector = await fileInspector();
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
  cleanup = async () => {
    dispose();
    await flush();
    await dom.settlePopupTimers();
    dom.cleanup();
  };
  await flush();
  const commands = () => openMenu(dom.root, "More actions");
  const command = async (label: string) => (await commands()).find((item) => item.textContent?.trim() === label)!;
  const disabled = (item: Element) => item.getAttribute("aria-disabled") === "true";
  for (const label of ["Rename", "Duplicate", "Move to…", "Copy to…", "Move to trash"]) {
    (await command(label)).click();
    await flush();
  }
  expect(calls).toEqual(["rename", "duplicate", "move", "copy", "trash"]);
  setBusy(true);
  await flush();
  expect((await commands()).map((item) => [item.textContent?.trim(), disabled(item)])).toEqual([
    ["Open in new tab", true],
    ["Details", true],
    ["Rename", true],
    ["Duplicate", true],
    ["Download", true],
    ["Share publicly", true],
    ["Move to…", true],
    ["Copy to…", true],
    ["Move to trash", true],
  ]);
  const deeds = () => [...dom.root.querySelectorAll<HTMLButtonElement>(".filesv2-inspector__deeds button")];
  // The preview stands above and opens large itself, so no deed repeats it; the first deed has the app's colour.
  expect(deeds().map((item) => [item.textContent?.trim(), item.getAttribute("data-variant"), item.disabled])).toEqual([
    ["Share", "primary", true],
    ["Download", null, true],
  ]);
  expect(dom.root.querySelector<HTMLButtonElement>(".filesv2-inspector__head button[aria-pressed]")?.disabled).toBe(true);
  setBusy(false);
  dispose();
  dispose = show({ ...initial.items[0]!, actions: { write: false, move: false, share: false } });
  await flush();
  expect(disabled(await command("Rename"))).toBe(true);
  expect(disabled(await command("Move to…"))).toBe(true);
  expect(disabled(await command("Move to trash"))).toBe(true);
  expect(disabled(await command("Duplicate"))).toBe(false);
  expect(disabled(await command("Copy to…"))).toBe(false);
  expect(deeds().map((item) => item.textContent?.trim())).toEqual(["Download"]);
});

test.each(["initial", "continuation"])(
  "inspector %s share retry keeps its group, alert and label without an initial-loading line",
  async (failure) => {
    const dom = createDomTestHarness();
    const FileInspector = await fileInspector();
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
    cleanup = async () => {
      dispose();
      await flush();
      await dom.settlePopupTimers();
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
