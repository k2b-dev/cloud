import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { createComponent, createRoot } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import { createWorkspaceState, type WorkspaceSnapshot } from "../src/frontend/workspace-state";

const apiRequests: Array<{ kind: string; input?: unknown; signal?: AbortSignal; resolve: (response: Response) => void }> = [];
const searches: unknown[] = [];
if (!isServer) {
  mock.module("@k2b/cloud/browser/search", () => ({ openGlobalSearch: (options: unknown) => searches.push(options) }));
  const request = (kind: string) => (_input?: unknown, options?: { init?: { signal?: AbortSignal } }) =>
    new Promise<Response>((resolve) => apiRequests.push({ kind, input: _input, signal: options?.init?.signal, resolve }));
  mock.module("../src/api/client", () => ({
    apiClient: {
      shares: { $get: request("shares") },
      recent: { $get: request("recent") },
      favorites: { $get: request("favorites") },
      activity: { $get: request("activity") },
      bases: {
        $get: request("bases"),
        ":baseId": { entries: { $get: request("entries") }, trash: { $get: request("trash") }, favorite: { $post: request("favorite") } },
      },
    },
  }));
}

// Load once, after the module mocks and outside any test, so the cold Solid transform of the workspace's source graph
// does not count against the 5 s test timeout. The @k2b/ui browser build needs a document while its modules evaluate.
const load = async () => {
  const dom = createDomTestHarness();
  try {
    return {
      Workspace: (await import("../src/frontend/Workspace.island")).default,
      ui: await import("@k2b/ui"),
      derivePageTrail: (await import("@k2b/cloud/ssr/page-trail")).derivePageTrail,
      snapshotTitle: (await import("../src/frontend/trail")).snapshotTitle,
      PAGE_UP_EVENT: (await import("@k2b/cloud/ssr/layout-runtime")).PAGE_UP_EVENT,
    };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();

const initial: WorkspaceSnapshot = {
  source: "/app/filesv2?base=home",
  bases: { items: [], issues: [], editor: null },
  selectedId: null,
  directory: null,
  errorCode: null,
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
type Request = { source: string; signal: AbortSignal; resolve: (value: WorkspaceSnapshot) => void; reject: (error: Error) => void };

describe("Filesv2 progressive navigation", () => {
  if (isServer) {
    test.skip("requires DOM runner", () => {});
    return;
  }
  let cleanup = () => {};
  afterEach(() => {
    cleanup();
    apiRequests.length = 0;
    searches.length = 0;
  });
  const setup = () => {
    const dom = createDomTestHarness();
    const requests: Request[] = [];
    let dispose!: () => void;
    const controller = createRoot((rootDispose) => {
      dispose = rootDispose;
      return createWorkspaceState({
        initial,
        load: (source, signal) => new Promise((resolve, reject) => requests.push({ source, signal, resolve, reject })),
      });
    });
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    return { controller, requests, dispose };
  };

  for (const path of ["", "A", "A/B", "A/B/C", "A/B/C/D"]) {
    test(`folder depth ${path ? path.split("/").length : 0} has no shell way up before or after in-place navigation`, async () => {
      const dom = createDomTestHarness();
      const { Workspace, ui, derivePageTrail, snapshotTitle } = modules!;
      const base = {
        id: "home",
        name: "Alice",
        area: "cloud" as const,
        kind: "users" as const,
        status: "existing" as const,
        reason: null,
        indexEnabled: false,
        versioningEnabled: false,
      };
      const bases = { items: [base], issues: [], editor: null };
      const directory = (path: string) => ({ base, path, items: [], next: null });
      const source = `/app/filesv2?base=home${path ? `&path=${encodeURIComponent(path)}` : ""}`;
      const snapshot = { ...initial, source, bases, selectedId: base.id, directory: directory(path) };
      dom.window.history.replaceState(null, "", source);
      // Seed the real SSR trail; layout.update must publish subsequent trails, without a fixed provider masking them.
      dom.root.classList.add("cloud-app-canvas");
      dom.root.setAttribute("data-app-base", "/app/filesv2");
      ui.setPageTrail(
        derivePageTrail(
          snapshotTitle(snapshot, "Files", { personal: "Personal", allStorage: "All storage" }, "en"),
          "/app/filesv2",
          "Files",
        ),
      );
      const dispose = render(() => createComponent(Workspace, { initial: snapshot }), dom.root);
      cleanup = () => {
        dispose();
        dom.cleanup();
      };
      const assertTitle = (current: string) => {
        expect(ui.readPageTrail()).toEqual({ title: current.split("/").at(-1) || "Personal", ancestors: [] });
        for (const selector of [
          "[data-k2b-page-trail-up]",
          "[data-k2b-page-trail-link]",
          ".k2b-page-title__back",
          ".k2b-page-title__trail",
        ]) {
          expect(dom.document.querySelector(selector)).toBeNull();
        }
        // The shared head also carries a CSS-hidden fallback h1; the app has exactly one content heading.
        const headings = dom.document.querySelectorAll("h1:not(.k2b-app-workspace__head-heading)");
        expect(headings).toHaveLength(1);
        expect(headings[0]!.textContent).toBe(current.split("/").at(-1) || "Personal");
      };
      await flush();
      assertTitle(path);
      const destination = path ? path.split("/").slice(0, -1).join("/") : "A";
      dom.window.history.replaceState(null, "", `/app/filesv2?base=home${destination ? `&path=${encodeURIComponent(destination)}` : ""}`);
      dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
      for (let round = 0; round < 5; round++) {
        await flush();
        for (const request of apiRequests.splice(0)) {
          const requestedPath = (request.input as { query?: { path?: string } } | undefined)?.query?.path ?? "";
          request.resolve(Response.json(request.kind === "bases" ? bases : directory(requestedPath)));
        }
      }
      await flush();
      assertTitle(destination);
    });
  }

  test("SSR snapshot suppresses initial fetch; history commits only after its matching snapshot", async () => {
    const { controller, requests } = setup();
    await flush();
    expect(requests).toHaveLength(0);
    const commits: string[] = [];
    const source = "/app/filesv2?base=home&path=Documents";
    const completed = controller.navigate(source, () => commits.push(controller.snapshot().source));
    await flush();
    expect(requests).toHaveLength(1);
    expect(controller.pending()).toBe(true);
    expect(commits).toEqual([]);
    requests[0]!.resolve({ ...initial, source });
    await completed;
    expect(commits).toEqual([source]);
    expect(controller.pending()).toBe(false);
    expect(controller.committedSource()).toBe(source);
  });

  test("superseded requests abort and late out-of-order responses never change snapshot or history", async () => {
    const { controller, requests } = setup();
    await flush();
    const commits: string[] = [];
    const first = controller.navigate("/app/filesv2?base=first", () => commits.push("first"));
    await flush();
    const second = controller.navigate("/app/filesv2?base=second", () => commits.push("second"));
    await flush();
    await first;
    expect(requests[0]!.signal.aborted).toBe(true);
    requests[1]!.resolve({ ...initial, source: requests[1]!.source });
    await second;
    requests[0]!.resolve({ ...initial, source: requests[0]!.source });
    await flush();
    expect(commits).toEqual(["second"]);
    expect(controller.snapshot().source).toBe("/app/filesv2?base=second");
  });

  test("failed target rolls back its source without a hidden read; retry reloads and clears the error", async () => {
    const { controller, requests } = setup();
    await flush();
    let commits = 0;
    const target = "/app/filesv2?base=home&path=unavailable";
    const failed = controller.navigate(target, () => commits++);
    await flush();
    requests[0]!.reject(new Error("Directory unavailable"));
    await failed;
    await flush();
    expect(controller.snapshot()).toEqual(initial);
    expect(controller.committedSource()).toBe(initial.source);
    expect(controller.failure()).toEqual({ source: target, message: "Directory unavailable" });
    expect(requests).toHaveLength(1);
    expect(commits).toBe(0);
    const retry = controller.navigate(target, () => commits++);
    await flush();
    expect(requests).toHaveLength(2);
    requests[1]!.resolve({ ...initial, source: target });
    await retry;
    expect(controller.failure()).toBeNull();
    expect(commits).toBe(1);
  });

  test("a shell navigation aborts an outstanding folder change without committing or rolling back its URL", async () => {
    const { controller, requests } = setup();
    const older = new AbortController();
    let writes = 0;
    const write = () => {
      writes++;
    };
    const pending = controller.navigate("/app/filesv2?base=changed", write, write, older.signal);
    await flush();
    older.abort();
    await pending;
    expect(requests[0]!.signal.aborted).toBe(true);
    requests[0]!.resolve({ ...initial, source: "/app/filesv2?base=changed" });
    await flush();
    expect(controller.snapshot()).toEqual(initial);
    expect(controller.pending()).toBe(false);
    expect(controller.failure()).toBeNull();
    expect(writes).toBe(0);
  });

  test("selection-only URLs are retained for a failed history traversal without triggering a read", async () => {
    const { controller, requests } = setup();
    const selected = `${initial.source}&file=report.txt`;
    controller.rememberSource(selected);
    await flush();
    expect(requests).toHaveLength(0);
    let rollback = "";
    const navigation = controller.navigate(
      "/app/filesv2?base=gone",
      () => {},
      () => {
        rollback = controller.committedSource();
      },
    );
    await flush();
    requests[0]!.reject(new Error("Unavailable"));
    await navigation;
    expect(rollback).toBe(selected);
    expect(controller.snapshot()).toEqual(initial);
    expect(requests).toHaveLength(1);
  });

  test("same-target refresh reads again and failed history traversal invokes URL rollback", async () => {
    const { controller, requests } = setup();
    await flush();
    let rolledBack = false;
    const refreshing = controller.navigate(initial.source);
    await flush();
    requests[0]!.resolve({ ...initial });
    await refreshing;
    expect(requests).toHaveLength(1);
    const pop = controller.navigate(
      "/app/filesv2?base=gone",
      () => {},
      () => {
        rolledBack = true;
      },
    );
    await flush();
    requests[1]!.reject(new Error("Access changed"));
    await pop;
    expect(rolledBack).toBe(true);
    expect(controller.committedSource()).toBe(initial.source);
  });

  test("a failed refresh can retry the same committed URL", async () => {
    const { controller, requests } = setup();
    await flush();
    const failed = controller.navigate(initial.source);
    await flush();
    requests[0]!.reject(new Error("Offline"));
    await failed;
    const retry = controller.navigate(initial.source);
    await flush();
    expect(requests).toHaveLength(2);
    requests[1]!.resolve({ ...initial });
    await retry;
    expect(controller.failure()).toBeNull();
  });

  test("dispose aborts outstanding navigation and settles the link callback", async () => {
    const { controller, requests, dispose } = setup();
    await flush();
    const pending = controller.navigate("/app/filesv2?base=other");
    await flush();
    dispose();
    await pending;
    expect(requests[0]!.signal.aborted).toBe(true);
  });
  test("the plain Files address is the start page of its own: the workspace never draws it in place", async () => {
    const dom = createDomTestHarness();
    dom.window.history.replaceState(null, "", initial.source);
    const { Workspace } = modules!;
    const base = {
      id: "home",
      name: "Alice",
      area: "cloud" as const,
      kind: "users" as const,
      status: "existing" as const,
      reason: null,
      indexEnabled: false,
      versioningEnabled: false,
    };
    const bases = { items: [base], issues: [], editor: null };
    const directory = { base, path: "", items: [], next: null };
    const dispose = render(() => createComponent(Workspace, { initial: { ...initial, bases, selectedId: base.id, directory } }), dom.root);
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    await flush();
    for (const request of apiRequests) request.resolve(Response.json(directory));
    await flush();
    apiRequests.length = 0;
    // "Zuletzt" (with the favorites) leads to the start page, also for a single storage; no favorites page any more
    const recent = dom.root.querySelector<HTMLAnchorElement>('[data-k2-part="Nav"] a[href="/app/filesv2"]')!;
    expect(recent.textContent).toContain("Recent");
    expect(dom.root.querySelector('a[href="/app/filesv2?view=favorites"]')).toBeNull();
    // the workspace reads nothing for it: the page of its own loads instead
    const replace = spyOn(dom.window.location, "replace").mockImplementation(() => {});
    dom.window.history.replaceState(null, "", "/app/filesv2");
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await flush();
    expect(apiRequests).toHaveLength(0);
    expect(replace).toHaveBeenCalledWith(new URL("/app/filesv2", dom.window.location.origin).href);
    expect(dom.root.querySelectorAll(".k2b-link-card")).toHaveLength(0);
  });

  test("a failing section stays inside the overview and retries; tiles and the way into storage keep working", async () => {
    const dom = createDomTestHarness();
    dom.window.history.replaceState(null, "", "/app/filesv2");
    const { Workspace } = modules!;
    const base = {
      id: "home",
      name: "Alice",
      area: "cloud" as const,
      kind: "users" as const,
      status: "existing" as const,
      reason: null,
      indexEnabled: false,
      versioningEnabled: false,
    };
    const group = { ...base, id: "ipa", name: "Team", area: "freeipa" as const, kind: "groups" as const };
    const bases = { items: [base, group], issues: [{ area: "freeipa" as const, code: "unavailable" }], editor: null };
    const dispose = render(() => createComponent(Workspace, { initial: { ...initial, source: "/app/filesv2", bases } }), dom.root);
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    await flush();
    // The storage entries come from the bases alone; favorites and "Recently by you" ask for themselves.
    expect(dom.root.querySelectorAll(".k2b-link-card")).toHaveLength(2);
    expect(apiRequests.map((request) => request.kind)).toEqual(["favorites", "activity", "recent"]);
    expect(dom.root.querySelectorAll(".filesv2-overview__skeleton-card")).toHaveLength(6);
    const unavailable = () => Response.json({ code: "unavailable", message: "Storage unavailable" }, { status: 503 });
    apiRequests[0]!.resolve(unavailable());
    apiRequests[1]!.resolve(unavailable());
    apiRequests[2]!.resolve(Response.json([]));
    await flush();
    expect(dom.root.querySelectorAll(".k2b-link-card")).toHaveLength(2);
    const sections = [...dom.root.querySelectorAll(".filesv2-overview__section")];
    expect(sections.map((section) => !!section.querySelector('.k2b-placeholder[data-state="error"]'))).toEqual([true, false, true]);
    for (const section of [sections[0]!, sections[2]!])
      [...section.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Try again"))!.click();
    await flush();
    expect(apiRequests.slice(3).map((request) => request.kind)).toEqual(["favorites", "activity", "recent"]);
    apiRequests[3]!.resolve(Response.json([]));
    apiRequests[4]!.resolve(Response.json({ items: [], next: null, visibleCount: 0, batches: [], exhausted: true }));
    apiRequests[5]!.resolve(Response.json([]));
    await flush();
    expect(dom.root.querySelector('.filesv2-overview .k2b-placeholder[data-state="error"]')).toBeNull();
    expect(sections[0]!.textContent).toContain("No favorites yet.");
    expect(sections[2]!.textContent).toContain("No activity of yours yet.");
    expect(dom.root.querySelectorAll(".k2b-link-card")).toHaveLength(2);
  });

  test("workspace sidebar and folders enhance real hrefs; popstate reloads the matching view", async () => {
    const dom = createDomTestHarness();
    dom.window.history.replaceState(null, "", initial.source);
    const { Workspace } = modules!;
    const base = {
      id: "home",
      area: "cloud" as const,
      kind: "users" as const,
      name: "Alice",
      status: "existing" as const,
      reason: null,
      indexEnabled: false,
      versioningEnabled: false,
    };
    const missing = { ...base, id: "missing", kind: "groups" as const, name: "Missing group", status: "missing" as const };
    const bases = { items: [base, missing], issues: [], editor: null };
    const directory = {
      base,
      path: "",
      items: [{ name: "Documents", path: "Documents", directory: true, size: 0, modified: "2026-09-17T00:00:00Z" }],
      next: null,
    };
    const dispose = render(() => createComponent(Workspace, { initial: { ...initial, bases, selectedId: base.id, directory } }), dom.root);
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    await flush();
    expect(apiRequests).toHaveLength(0);
    const nav = dom.root.querySelector<HTMLElement>('[data-k2-part="Nav"]')!;
    const link = (text: string) =>
      [...dom.root.querySelectorAll<HTMLAnchorElement>("a")].find(
        (entry) => entry.textContent?.includes(text) || entry.getAttribute("aria-label")?.includes(text),
      )!;
    // The sidebar of every Files page: the places across all storage, the storages, and no tree of folders.
    expect(nav.querySelector('[role="tree"]')).toBeNull();
    const heading = nav.querySelector(".k2-nav-title")!;
    expect(heading.textContent).toContain("Files");
    const search = heading.querySelector<HTMLButtonElement>("button")!;
    expect(search.getAttribute("aria-label")).toBe("Search files");
    search.click();
    expect(searches).toEqual([{ query: "", scope: { appId: "filesv2", tag: "file", label: "Files", icon: "ti ti-folders" } }]);
    // A personal storage is identified by its localized label, also for assistive technology.
    const places = [...nav.querySelectorAll<HTMLAnchorElement>("a[href]")].map((entry) => [
      entry.textContent?.trim(),
      entry.getAttribute("href"),
    ]);
    expect(places).toEqual([
      ["Recent", "/app/filesv2"],
      ["Favorites", "/app/filesv2?favorites=all"],
      ["Shares", "/app/filesv2?view=shares"],
      // one's own activity across all storage, even from inside one
      ["Activity", "/app/filesv2?view=activity&who=me"],
      ["Personal", "/app/filesv2?base=home"],
      ["Missing group", "/app/filesv2?base=missing"],
      ["Trash", "/app/filesv2?base=home&view=trash"],
    ]);
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toContain("Personal");
    expect(link("Alice")).toBeUndefined();
    const missingLink = link("Missing group");
    missingLink.click();
    await flush();
    expect(dom.window.location.search).toBe("?base=home");
    apiRequests[0]!.resolve(Response.json(bases));
    await flush();
    expect(dom.window.location.search).toBe("?base=missing");
    const placeholder = dom.root.querySelector(".k2b-app-workspace__main .k2b-placeholder")!;
    expect(placeholder.textContent).toContain("This directory is missing.");
    expect(placeholder.getAttribute("data-variant")).toBe("panel");
    expect(placeholder.parentElement!.className).toContain("items-center justify-center");
    dom.window.history.replaceState(null, "", initial.source);
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await flush();
    apiRequests[1]!.resolve(Response.json(bases));
    await flush();
    apiRequests[2]!.resolve(Response.json(directory));
    await flush();
    [...dom.root.querySelectorAll<HTMLElement>(".filesv2-list__row")]
      .find((row) => row.textContent?.includes("Documents"))!
      .dispatchEvent(new dom.window.MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    await flush();
    expect(dom.window.location.search).toBe("?base=home");
    apiRequests[3]!.resolve(Response.json(bases));
    await flush();
    apiRequests[4]!.resolve(Response.json({ ...directory, path: "Documents", items: [] }));
    await flush();
    // a folder opened from the list keeps the list's order and filter
    expect(dom.window.location.search).toStartWith("?base=home&path=Documents&sort=name");
    expect(dom.root.querySelector(".k2b-app-workspace__main")!.textContent).toContain("Drop files here or choose them.");
    expect(apiRequests.map((request) => request.kind)).toEqual(["bases", "bases", "entries", "bases", "entries"]);
  });
  test("a marked folder is the open place of the sidebar, and leaves it when its star goes, or stays when the server refuses", async () => {
    const dom = createDomTestHarness();
    const source = "/app/filesv2?base=home&path=Documents";
    dom.window.history.replaceState(null, "", source);
    const { Workspace } = modules!;
    const base = {
      id: "home",
      area: "cloud" as const,
      kind: "users" as const,
      name: "Alice",
      status: "existing" as const,
      reason: null,
      indexEnabled: false,
      versioningEnabled: false,
    };
    const bases = { items: [base], issues: [], editor: null };
    const quick = [
      { baseId: "home", path: "Documents", name: "Documents" },
      // a storage the account no longer has takes its folders along
      { baseId: "gone", path: "Old", name: "Old" },
    ];
    const dispose = render(
      () =>
        createComponent(Workspace, {
          initial: { ...initial, source, bases, selectedId: base.id, directory: { base, path: "Documents", items: [], next: null } },
          quick,
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    await flush();
    const nav = () => dom.root.querySelector<HTMLElement>('[data-k2-part="Nav"]')!;
    const marked = () => nav().querySelector<HTMLAnchorElement>('a[href="/app/filesv2?base=home&path=Documents"]');
    expect(marked()?.getAttribute("aria-current")).toBe("page");
    expect(nav().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(nav().textContent).not.toContain("Old");
    const remove = async () => {
      marked()!.closest(".k2-ni-row")!.querySelector<HTMLButtonElement>("button[aria-haspopup]")!.click();
      await flush();
      [...dom.document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.includes("Remove from favorites"))!
        .click();
      await flush();
    };
    await remove();
    expect(apiRequests.map((request) => request.input)).toEqual([
      { param: { baseId: "home" }, json: { path: "Documents", favorite: false } },
    ]);
    expect(marked()).toBeNull();
    apiRequests[0]!.resolve(Response.json({ code: "unavailable", message: "Storage unavailable" }, { status: 503 }));
    await flush();
    expect(marked()?.getAttribute("aria-current")).toBe("page");
  });
  test("failures of enabled areas show a notice next to working storage; no issues and no storage stay quiet", async () => {
    const dom = createDomTestHarness();
    const { Workspace } = modules!;
    const base = {
      id: "ipa",
      area: "freeipa" as const,
      kind: "users" as const,
      name: "Alice",
      status: "existing" as const,
      reason: null,
      indexEnabled: false,
      versioningEnabled: false,
    };
    const directory = { base, path: "", items: [], next: null };
    const notices = () => [...dom.root.querySelectorAll(".k2b-inline-guidance")].map((node) => node.textContent);
    const mount = async (snapshot: Partial<WorkspaceSnapshot>) => {
      dom.window.history.replaceState(null, "", snapshot.source ?? initial.source);
      const dispose = render(() => createComponent(Workspace, { initial: { ...initial, ...snapshot } }), dom.root);
      cleanup = () => {
        dispose();
        dom.cleanup();
      };
      await flush();
      return dispose;
    };
    const source = "/app/filesv2?base=ipa";
    const failing = { items: [base], issues: [{ area: "cloud" as const, code: "local_linux_disabled" }], editor: null };
    let dispose = await mount({ source, bases: failing, selectedId: base.id, directory });
    expect(notices()).toEqual(["Cloud: Personal and group Cloud storage requires local Linux identities to be enabled."]);
    expect(dom.root.textContent).toContain("Drop files here or choose them.");
    dispose();
    dispose = await mount({ source, bases: { items: [base], issues: [], editor: null }, selectedId: base.id, directory });
    expect(notices()).toEqual([]);
    expect(dom.root.textContent).toContain("Drop files here or choose them.");
    dispose();
    await mount({ source: "/app/filesv2" });
    expect(notices()).toEqual([]);
    expect(dom.root.textContent).toContain("Once your administrator has set up storage for you, refresh the page.");
    // nothing is open there, and least of all "Recent"
    const nav = dom.root.querySelector('[data-k2-part="Nav"]')!;
    expect(nav.textContent).toContain("Recent");
    expect(nav.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
    expect(dom.root.textContent).not.toContain("disabled");
  });
  test("the favorites page loads, opens, removes at once and brings a favorite back when removing fails", async () => {
    const dom = createDomTestHarness();
    const { default: FavoritesPage } = await import("../src/frontend/FavoritesPage");
    const { LocaleProvider } = modules!.ui;
    const opened: string[] = [];
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(FavoritesPage, {
              initial: null,
              bases: [{ id: "home", label: "Persönlich" }],
              timeZone: "Europe/Berlin",
              now: "2026-10-20T12:30:00.000Z",
              onOpen: (entry) => opened.push(entry.entry.path),
            });
          },
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    await flush();
    expect(apiRequests.map((request) => request.kind)).toEqual(["favorites"]);
    expect(dom.root.querySelectorAll(".filesv2-favorites__skeleton-row")).toHaveLength(6);
    const make = (path: string) => ({
      base: { id: "home", name: "Home", kind: "users", area: "cloud" },
      entry: { path, name: path.split("/").at(-1), directory: false, size: 1, modified: "2026-10-20T10:00:00.000Z" },
      markedAt: "2026-10-20T10:00:00.000Z",
    });
    apiRequests[0]!.resolve(Response.json([make("Planung/Budget.xlsx"), make("Notizen.md")]));
    await flush();
    expect(dom.root.textContent).toContain("Budget.xlsx");
    expect(dom.root.textContent).toContain("Persönlich / Planung · Heute, 12:00");
    [...dom.root.querySelectorAll<HTMLElement>(".k2b-file-grid__row")]
      .find((row) => row.textContent?.includes("Budget.xlsx"))!
      .querySelector<HTMLButtonElement>(".k2b-file-grid__open")!
      .click();
    expect(opened).toEqual(["Planung/Budget.xlsx"]);
    const star = () => [...dom.root.querySelectorAll<HTMLButtonElement>('button[aria-label="Aus Favoriten entfernen"]')];
    star()[0]!.click();
    await flush();
    // Gone at once; the failed request brings it back.
    expect(dom.root.textContent).not.toContain("Budget.xlsx");
    expect(apiRequests[1]!.kind).toBe("favorite");
    expect(apiRequests[1]!.input).toEqual({ param: { baseId: "home" }, json: { path: "Planung/Budget.xlsx", favorite: false } });
    apiRequests[1]!.resolve(Response.json({ code: "unavailable", message: "Storage unavailable" }, { status: 503 }));
    await flush();
    expect(dom.root.textContent).toContain("Budget.xlsx");
    for (const button of star()) button.click();
    await flush();
    for (const request of apiRequests.slice(2)) request.resolve(Response.json({ favorite: false }));
    await flush();
    expect(dom.root.textContent).toContain("mit dem Stern markierst, erscheinen hier.");
  });

  test("a shares link loads the shares page of its own, which belongs to the account and not to a storage", async () => {
    const dom = createDomTestHarness();
    const { Workspace } = modules!;
    const dispose = render(() => createComponent(Workspace, { initial }), dom.root);
    const replace = spyOn(dom.window.location, "replace").mockImplementation(() => {});
    cleanup = () => {
      replace.mockRestore();
      dispose();
      dom.cleanup();
    };
    await flush();
    dom.window.history.replaceState(null, "", "/app/filesv2?base=removed-group&view=shares");
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await flush();
    expect(replace).toHaveBeenCalledWith(new URL("/app/filesv2?base=removed-group&view=shares", dom.window.location.origin).href);
    expect(apiRequests.map((request) => request.kind)).not.toContain("shares");
  });

  test("a poll reads the open listing alone", async () => {
    const dom = createDomTestHarness();
    Object.defineProperty(dom.document, "visibilityState", { configurable: true, value: "visible" });
    const interval = globalThis.setInterval;
    let poll: (() => void) | undefined;
    const timerSpy = spyOn(globalThis, "setInterval").mockImplementation((handler, delay, ...args) => {
      if (delay === 20_000 && typeof handler === "function") poll = handler;
      return interval(handler, delay, ...args);
    });
    const base = {
      id: "home",
      name: "Home",
      area: "cloud" as const,
      kind: "users" as const,
      status: "existing" as const,
      reason: null,
      indexEnabled: false,
      versioningEnabled: false,
    };
    const folder = { name: "Docs", path: "Docs", directory: true, size: 0, modified: "2026-01-01T00:00:00Z" };
    const bases = { items: [base], issues: [], editor: null };
    const directory = { base, path: "", items: [folder], next: null };
    const { Workspace } = modules!;
    const dispose = render(() => createComponent(Workspace, { initial: { ...initial, bases, selectedId: base.id, directory } }), dom.root);
    cleanup = () => {
      dispose();
      timerSpy.mockRestore();
      dom.cleanup();
    };
    await flush();
    poll!();
    await flush();
    expect(apiRequests.map((request) => [request.kind, request.input])).toEqual([
      ["entries", expect.objectContaining({ param: { baseId: "home" }, query: expect.objectContaining({ path: "", facts: "1" }) })],
    ]);
    apiRequests[0]!.resolve(Response.json(directory));
    await flush();
    expect(apiRequests).toHaveLength(1);
  });

  test("the way up moves between folders in place, so uploads and the editor guard keep working", async () => {
    const dom = createDomTestHarness();
    const source = "/app/filesv2?base=home&path=Documents%2FReports";
    dom.window.history.replaceState(null, "", source);
    const base = {
      id: "home",
      name: "Home",
      area: "cloud" as const,
      kind: "users" as const,
      status: "existing" as const,
      reason: null,
      indexEnabled: false,
      versioningEnabled: false,
    };
    const bases = { items: [base], issues: [], editor: null };
    const directory = (path: string) => ({ base, path, items: [], next: null });
    const { Workspace, PAGE_UP_EVENT } = modules!;
    const dispose = render(
      () =>
        createComponent(Workspace, {
          initial: { ...initial, source, bases, selectedId: base.id, directory: directory("Documents/Reports") },
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    // Every read answers with its own folder, as the server would.
    const serve = async () => {
      for (let round = 0; round < 5; round++) {
        await flush();
        for (const request of apiRequests.splice(0)) {
          const path = (request.input as { query?: { path?: string } } | undefined)?.query?.path ?? "";
          request.resolve(Response.json(request.kind === "bases" ? bases : directory(path)));
        }
      }
    };
    await serve();
    const up = (href: string) => {
      const event = new dom.window.CustomEvent(PAGE_UP_EVENT, { cancelable: true, detail: { href } });
      dom.window.dispatchEvent(event);
      return event;
    };
    // Another app's page is no folder: Cloud loads it.
    expect(up("/app/mail").defaultPrevented).toBe(false);
    expect(up("/app/filesv2?base=home&path=Documents").defaultPrevented).toBe(true);
    await serve();
    expect(dom.window.location.search).toBe("?base=home&path=Documents");
  });

  test("expired listing cursors restart once with the exact global query and visible feedback", async () => {
    const dom = createDomTestHarness();
    const base = {
      id: "home",
      name: "Home",
      area: "cloud" as const,
      kind: "users" as const,
      status: "existing" as const,
      reason: null,
      indexEnabled: false,
      versioningEnabled: false,
    };
    const directory = { base, path: "", items: [], next: null };
    const { Workspace } = modules!;
    const dispose = render(
      () =>
        createComponent(Workspace, {
          initial: { ...initial, bases: { items: [base], issues: [], editor: null }, selectedId: base.id, directory },
        }),
      dom.root,
    );
    cleanup = () => {
      dispose();
      dom.cleanup();
    };
    await flush();
    for (const request of apiRequests) request.resolve(Response.json(directory));
    await flush();
    apiRequests.length = 0;
    dom.window.history.replaceState({}, "", "/app/filesv2?base=home&after=expired&sort=size&order=desc&type=files&groupFolders=false");
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await flush();
    apiRequests[0]!.resolve(Response.json({ items: [base], issues: [], editor: null }));
    await flush();
    expect(apiRequests[1]!.input).toEqual({
      param: { baseId: "home" },
      query: { path: "", after: "expired", facts: "1", sort: "size", order: "desc", type: "files", groupFolders: "false" },
    });
    apiRequests[1]!.resolve(Response.json({ code: "cursor_invalid", message: "Listing changed" }, { status: 409 }));
    await flush();
    expect(apiRequests[2]!.kind).toBe("bases");
    apiRequests[2]!.resolve(Response.json({ items: [base], issues: [], editor: null }));
    await flush();
    expect(apiRequests[3]!.input).toEqual({
      param: { baseId: "home" },
      query: { path: "", after: undefined, facts: "1", sort: "size", order: "desc", type: "files", groupFolders: "false" },
    });
    apiRequests[3]!.resolve(Response.json(directory));
    await flush();
    expect(dom.window.location.search).not.toContain("after=");
    expect(dom.window.location.search).toContain("groupFolders=false");
    expect(dom.root.textContent).toContain("This folder changed. Showing the first page again.");
    expect(apiRequests).toHaveLength(4);
    // The folder holds no file. Until the list without the filter arrives, nothing calls the folder itself empty.
    const reset = [...dom.root.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Reset filters")!;
    reset.click();
    await flush();
    expect(dom.root.textContent).not.toContain("Drop files here");
    expect(apiRequests[4]!.kind).toBe("bases");
    apiRequests[4]!.resolve(Response.json({ items: [base], issues: [], editor: null }));
    await flush();
    apiRequests[5]!.resolve(Response.json(directory));
    await flush();
    expect(dom.window.location.search).not.toContain("type=files");
  });
});
