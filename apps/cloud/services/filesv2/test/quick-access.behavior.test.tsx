import { afterEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { BaseSummary, FileEntry, OfficeEditorLaunch, QuickPlace } from "../src/contracts";
import type { WorkspaceSnapshot } from "../src/frontend/workspace-state";
import { page } from "./history-fixtures";

// The marked folders of the sidebar with the workspace running: the menu there, the star in the details and what
// happens to a folder itself (renamed, moved, deleted) all tell one story, also after a document was open.
const home: BaseSummary = {
  id: "home",
  name: "Alice",
  area: "cloud",
  kind: "users",
  status: "existing",
  reason: null,
  indexEnabled: false,
  versioningEnabled: false,
};
const entry = (path: string, directory = true): FileEntry => ({
  name: path.split("/").at(-1)!,
  path,
  directory,
  size: directory ? 0 : 755,
  modified: "2026-09-17T00:00:00Z",
});
const place = (path: string, baseId = home.id): QuickPlace => ({ baseId, path, name: path.split("/").at(-1)! });
const launch = (path: string): OfficeEditorLaunch => ({
  base: home,
  entry: entry(path, false),
  action: "http://collabora.test/browser/abc/cool.html?WOPISrc=http%3A%2F%2Fcloud.test%2Fwopi%2Fx",
  token: "body.signature",
  tokenTtl: 1_800_000_000_000,
  canWrite: false,
});

/** The storage and the marks as the server holds them; `hold` keeps the answers of the marks back. */
const server = { entries: [] as FileEntry[], marks: new Set<string>(), refused: new Set<string>(), hold: Promise.resolve() };
const sent: Array<{ kind: string; json: unknown }> = [];
type Input<Json> = { json: Json };
const results = (paths: readonly string[]) =>
  Response.json({ base: home, entries: [], results: paths.map((path) => ({ path, ok: true, entry: entry(path) })) });
/** A folder that leaves its place takes everything below along, with its marks. */
const leave = (paths: readonly string[]) => {
  const left = (path: string) => paths.some((from) => path === from || path.startsWith(`${from}/`));
  server.entries = server.entries.filter((item) => !left(item.path));
  for (const mark of server.marks) if (left(mark)) server.marks.delete(mark);
};
if (!isServer)
  mock.module("../src/api/client", () => ({
    apiClient: {
      activity: { $get: async () => Response.json(page([])) },
      shares: { $get: async () => Response.json({ items: [], next: null }) },
      bases: {
        $get: async () => Response.json({ items: [home], issues: [], editor: { documentFormat: "odf" } }),
        ":baseId": {
          entries: {
            $get: async ({ query }: { query: { path?: string } }) => {
              const path = query.path ?? "";
              return Response.json({
                base: home,
                path,
                items: server.entries.filter((item) => item.path.split("/").slice(0, -1).join("/") === path),
                next: null,
              });
            },
          },
          entry: {
            $get: async ({ query }: { query: { path: string } }) =>
              Response.json({
                base: home,
                entry: server.entries.find((item) => item.path === query.path),
                favorite: server.marks.has(query.path),
              }),
          },
          editor: { $post: async ({ json }: Input<{ path: string }>) => Response.json(launch(json.path)) },
          favorite: {
            $post: async ({ json }: Input<{ path: string; favorite: boolean }>) => {
              sent.push({ kind: "favorite", json });
              await server.hold;
              if (server.refused.has(json.path))
                return Response.json({ code: "unavailable", message: "Storage unavailable" }, { status: 503 });
              if (json.favorite) server.marks.add(json.path);
              else server.marks.delete(json.path);
              return Response.json({ favorite: json.favorite });
            },
          },
          rename: {
            $post: async ({ json }: Input<{ path: string; name: string }>) => {
              sent.push({ kind: "rename", json });
              leave([json.path]);
              server.entries.push(entry(json.name));
              return Response.json({ base: home, entry: entry(json.name) });
            },
          },
          delete: {
            $post: async ({ json }: Input<{ paths: string[] }>) => {
              sent.push({ kind: "delete", json });
              leave(json.paths);
              return results(json.paths);
            },
          },
          move: {
            $post: async ({ json }: Input<{ paths: string[]; folder: string }>) => {
              sent.push({ kind: "move", json });
              leave(json.paths);
              return results(json.paths);
            },
          },
          copy: {
            $post: async ({ json }: Input<{ paths: string[] }>) => {
              sent.push({ kind: "copy", json });
              return results(json.paths);
            },
          },
        },
      },
    },
  }));

// Loaded once, outside any test: the first transform of the workspace's sources would eat a test's time.
const load = async () => {
  const dom = createDomTestHarness();
  try {
    return { Workspace: (await import("../src/frontend/Workspace.island")).default, ui: await import("@k2b/ui") };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();

describe("The quick access of the sidebar", () => {
  if (isServer) {
    test.skip("requires DOM runner", () => {});
    return;
  }
  let cleanup = async () => {};
  afterEach(async () => {
    await cleanup();
    sent.length = 0;
  });
  const mount = async (paths: readonly string[], quick: readonly QuickPlace[] = paths.map((path) => place(path))) => {
    const dom = createDomTestHarness();
    const { Workspace, ui } = modules!;
    server.entries = [
      ...["Archive", "Documents", "Documents/2026", "Documents 2", "Plans", "Plans/Halls"].map((path) => entry(path)),
      entry("Minutes.odt", false),
    ];
    server.marks = new Set(paths);
    server.refused = new Set();
    server.hold = Promise.resolve();
    const source = "/app/filesv2?base=home";
    const initial: WorkspaceSnapshot = {
      source,
      bases: { items: [home], issues: [], editor: { documentFormat: "odf" } },
      selectedId: home.id,
      directory: { base: home, path: "", items: server.entries.filter((item) => !item.path.includes("/")), next: null },
      errorCode: null,
    };
    dom.window.history.replaceState(null, "", source);
    // the open document posts its form to the office server, which no test has
    const submit = dom.window.HTMLFormElement.prototype.submit;
    dom.window.HTMLFormElement.prototype.submit = () => {};
    const dispose = render(() => createComponent(Workspace, { initial, quick }), dom.root);
    cleanup = async () => {
      ui.dialogCore.close();
      dispose();
      // details that close hand the focus back in a microtask, which still needs the document
      for (let tick = 0; tick < 20; tick++) await Promise.resolve();
      dom.window.HTMLFormElement.prototype.submit = submit;
      dom.cleanup();
    };
    // answers arrive in microtasks, a dialog on the next frame
    const settle = async () => {
      for (let round = 0; round < 4; round++) {
        for (let tick = 0; tick < 20; tick++) await Promise.resolve();
        await new Promise((resolve) => dom.window.requestAnimationFrame(() => resolve(undefined)));
      }
    };
    await settle();
    const nav = () => dom.root.querySelector<HTMLElement>('[data-k2-part="Nav"]');
    const links = () => [...(nav()?.querySelectorAll<HTMLAnchorElement>('a[href*="path="]') ?? [])];
    const click = async (element: HTMLElement | null | undefined, what: string) => {
      if (!element) throw new Error(`There is no ${what}.`);
      element.click();
      await settle();
    };
    const item = (label: string, within: ParentNode) =>
      [...within.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) => node.textContent?.trim() === label);
    const row = (name: string) =>
      [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")].find(
        (node) => node.querySelector(".filesv2-list__name")?.textContent?.trim() === name,
      )!;
    const star = () =>
      [...dom.root.querySelectorAll<HTMLElement>(".filesv2-inspector button")].find((button) =>
        ["Add to favorites", "Remove from favorites"].includes(button.getAttribute("aria-label") ?? ""),
      );
    /** Follows the browser's history to an address. */
    const visit = async (address: string) => {
      dom.window.history.replaceState(null, "", address);
      dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
      await settle();
    };
    return {
      dom,
      settle,
      row,
      visit,
      /** The marked folders the sidebar shows, in its order. */
      marked: () => links().map((link) => link.textContent?.trim()),
      /** Takes a folder out in the menu of its entry. */
      remove: async (name: string) => {
        const link = links().find((entry) => entry.textContent?.trim() === name);
        await click(link?.closest(".k2-ni-row")?.querySelector<HTMLElement>("button[aria-haspopup]"), `menu of ${name}`);
        await click(item("Remove from favorites", dom.document), "way to remove a favorite");
      },
      /** Shows the details of an entry of the storage; a click on a folder would open it. */
      details: (name: string) => visit(`/app/filesv2?${new URLSearchParams({ base: home.id, path: "", file: name })}`),
      /** What the star of the open details would do. */
      star: () => star()?.getAttribute("aria-label"),
      pressStar: () => click(star(), "star"),
      /** Runs a command of the open details. */
      command: async (label: string) => {
        const inspector = dom.root.querySelector<HTMLElement>(".filesv2-inspector")!;
        await click(inspector.querySelector<HTMLElement>('button[aria-label="More actions"]'), "menu of the details");
        await click(item(label, inspector) ?? item(label, dom.document), `command ${label}`);
      },
      click,
    };
  };

  test("a folder taken out in the sidebar and marked again stands there again", async () => {
    const files = await mount(["Documents", "Plans"]);
    expect(files.marked()).toEqual(["Documents", "Plans"]);
    await files.remove("Documents");
    expect(files.marked()).toEqual(["Plans"]);
    await files.details("Documents");
    expect(files.star()).toBe("Add to favorites");
    await files.pressStar();
    expect(files.marked()).toEqual(["Documents", "Plans"]);
    expect(sent.map((call) => call.json)).toEqual([
      { path: "Documents", favorite: false },
      { path: "Documents", favorite: true },
    ]);
  });

  test("the star in open details follows what the sidebar does", async () => {
    const files = await mount(["Documents"]);
    await files.details("Documents");
    expect(files.star()).toBe("Remove from favorites");
    await files.remove("Documents");
    expect(files.star()).toBe("Add to favorites");
    await files.pressStar();
    expect(files.star()).toBe("Remove from favorites");
    expect(files.marked()).toEqual(["Documents"]);
    // a refused removal gives the star back as well
    server.refused.add("Documents");
    await files.remove("Documents");
    expect(files.star()).toBe("Remove from favorites");
    expect(files.marked()).toEqual(["Documents"]);
  });

  test("a folder taken out stays away after a document was open", async () => {
    const files = await mount(["Documents", "Plans"]);
    await files.remove("Documents");
    await files.visit("/app/filesv2?base=home&path=&file=Minutes.odt&view=edit");
    // the document takes the whole width: the sidebar, and what it knew, are gone
    expect(files.dom.root.querySelectorAll(".filesv2-editor iframe")).toHaveLength(1);
    expect(files.dom.root.querySelectorAll('[data-k2-part="Nav"]')).toHaveLength(0);
    await files.visit("/app/filesv2?base=home");
    expect(files.row("Documents")).toBeDefined();
    expect(files.marked()).toEqual(["Plans"]);
  });

  test("a folder that is renamed, deleted or moved leaves with the marked folders below it; a copy keeps it", async () => {
    const files = await mount(["Documents/2026", "Documents", "Documents 2", "Plans/Halls", "Plans"]);
    expect(files.marked()).toEqual(["2026", "Documents", "Documents 2", "Halls", "Plans"]);

    await files.details("Documents");
    await files.command("Rename");
    const dialog = files.dom.document.querySelector("dialog")!;
    const name = dialog.querySelector<HTMLInputElement>("input")!;
    name.value = "Papers";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await files.settle();
    // "Documents 2" only starts with the same letters
    expect(files.marked()).toEqual(["Documents 2", "Halls", "Plans"]);

    await files.details("Documents 2");
    await files.command("Move to trash");
    const confirm = [...files.dom.document.querySelectorAll<HTMLElement>("dialog button")].find(
      (button) => button.textContent?.trim() === "Move to trash",
    );
    await files.click(confirm, "confirmation");
    expect(files.marked()).toEqual(["Halls", "Plans"]);

    await files.details("Plans");
    await files.command("Duplicate");
    expect(files.marked()).toEqual(["Halls", "Plans"]);

    const transfer = { effectAllowed: "", dropEffect: "", setData: () => {}, setDragImage: () => {} };
    for (const [target, type] of [
      ["Plans", "dragstart"],
      ["Archive", "dragover"],
      ["Archive", "drop"],
    ] as const) {
      const event = new files.dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: transfer });
      files.row(target).dispatchEvent(event);
      await files.settle();
    }
    expect(files.marked()).toEqual([]);
    expect(sent.map((call) => call.kind)).toEqual(["rename", "delete", "copy", "move"]);
  });

  test("two folders taken out right after each other both reach the server, and only a refused one comes back", async () => {
    const files = await mount(["Documents", "Plans", "Plans/Halls"]);
    const answers = Promise.withResolvers<void>();
    server.hold = answers.promise;
    server.refused.add("Plans");
    await files.remove("Plans");
    await files.remove("Documents");
    expect(files.marked()).toEqual(["Halls"]);
    expect(sent.map((call) => call.json)).toEqual([
      { path: "Plans", favorite: false },
      { path: "Documents", favorite: false },
    ]);
    answers.resolve();
    await files.settle();
    expect(files.marked()).toEqual(["Halls", "Plans"]);
    expect([...server.marks]).toEqual(["Plans", "Plans/Halls"]);
  });

  test("the first twelve folders by name show, without those of a storage that is not there, and the next one moves up", async () => {
    const names = Array.from({ length: 14 }, (_, index) => `Room ${index + 1}`);
    const files = await mount(
      [],
      [
        ...Array.from({ length: 12 }, (_, index) => place(`Attic ${index + 1}`, "gone")),
        // the names stand as a person sorts them, whatever order the server sent
        ...names.toReversed().map((name) => place(name)),
      ],
    );
    const sorted = names.toSorted((a, b) => new Intl.Collator("en").compare(a, b));
    expect(files.marked()).toEqual(sorted.slice(0, 12));
    await files.remove(sorted[2]!);
    expect(files.marked()).toEqual([...sorted.slice(0, 2), ...sorted.slice(3, 13)]);
  });
});
