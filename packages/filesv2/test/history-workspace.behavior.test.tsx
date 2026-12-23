import { afterEach, beforeEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../ui/test/dom";
import type { BaseSummary, DirectoryResult, FileEntry, ShareView } from "../src/contracts";
import type { WorkspaceSnapshot } from "../src/frontend/workspace-state";
import { chain, current, entry, gone, page, snapshot } from "./history-fixtures";

/*
 * The history wired into the real Files workspace: navigation, address state, SSR snapshots, old addresses and the
 * detail. Requests stay pending until a test answers them, so every transition is observed in order.
 */
type ApiRequest = { kind: string; input?: unknown; signal?: AbortSignal; settled?: boolean; resolve: (response: Response) => void };
const apiRequests: ApiRequest[] = [];
if (!isServer) {
  mock.module("@k2b/cloud/browser/search", () => ({ openGlobalSearch: () => {} }));
  const request = (kind: string) => (input?: unknown, options?: { init?: { signal?: AbortSignal } }) =>
    new Promise<Response>((resolve) => {
      const entry: ApiRequest = {
        kind,
        input,
        signal: options?.init?.signal,
        resolve: (response) => {
          entry.settled = true;
          resolve(response);
        },
      };
      apiRequests.push(entry);
    });
  mock.module("../src/api/client", () => ({
    apiClient: {
      bases: {
        $get: request("bases"),
        ":baseId": {
          entries: { $get: request("entries") },
          search: { $get: request("search") },
          entry: { $get: request("entry") },
          versions: {
            $get: request("versions"),
            restore: { $post: request("version-restore") },
            download: { $post: request("version-download") },
            comment: { $post: request("version-comment") },
          },
          trash: { $get: request("trash") },
          thumbnail: { $post: request("thumbnail") },
        },
      },
      entries: { ":id": { $get: request("entry-by-id") } },
      activity: {
        $get: request("activity"),
        ":activityId": {
          chain: { $get: request("chain") },
          recovery: { $get: request("recovery") },
          restore: { $post: request("restore") },
          "move-back": { $post: request("move-back") },
          recheck: { $post: request("recheck") },
        },
      },
      shares: {
        $get: request("shares"),
        ":shareId": { access: { $get: request("share-access") } },
        ":id": { revoke: { $post: request("revoke") } },
      },
      admin: { shares: { ":id": { revoke: { $post: request("admin-revoke") } } } },
      recent: { $get: request("recent") },
      favorites: { $get: request("favorites") },
    },
  }));
}

const load = async () => {
  const dom = createDomTestHarness();
  try {
    return { Workspace: (await import("../src/frontend/Workspace.island")).default };
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const pending = (kind: string) => {
  const found = [...apiRequests].reverse().find((request) => request.kind === kind && !request.settled);
  if (!found) throw new Error(`no pending ${kind} request; saw ${apiRequests.map((request) => request.kind).join(", ")}`);
  return found;
};

// Fictional storage of the approved mockup; the base ID has the canonical shape stable refs require.
const home: BaseSummary = {
  id: "cloud:groups:0b4c9a52-5f7e-4c47-9d2e-6c1f1f0a7b11",
  area: "cloud",
  kind: "groups",
  name: "Team Vertrieb",
  status: "existing",
  reason: null,
  indexEnabled: true,
  versioningEnabled: true,
  stableIds: true,
};
const bases = { items: [home], issues: [], editor: null };
const NOW = "2026-10-20T12:30:00.000Z";
const snapshotOf = (patch: Partial<WorkspaceSnapshot> & Pick<WorkspaceSnapshot, "source">): WorkspaceSnapshot => ({
  bases,
  selectedId: home.id,
  directory: null,
  errorCode: null,
  now: NOW,
  ...patch,
});
// The detail reads its file again after a version list; this answers that read with the state it found.
const confirmEntry = (file: FileEntry) => {
  expect(pending("entry").input).toEqual({ param: { baseId: home.id }, query: { path: file.path } });
  pending("entry").resolve(Response.json({ base: home, entry: file }));
};
const query = (request: ApiRequest) => (request.input as { query?: Record<string, string> } | undefined)?.query ?? {};

describe("Files history in the workspace", () => {
  if (isServer) {
    test.skip("requires the DOM runner", () => {});
    return;
  }
  let cleanup: () => unknown = () => {};
  beforeEach(() => setSystemTime(new Date(NOW)));
  afterEach(async () => {
    await cleanup();
    apiRequests.length = 0;
    setSystemTime();
  });
  const mount = (initial: WorkspaceSnapshot) => {
    const dom = createDomTestHarness();
    dom.window.history.replaceState(null, "", initial.source);
    const dispose = render(() => createComponent(modules!.Workspace, { initial, timeZone: "Europe/Berlin", retentionDays: 365 }), dom.root);
    cleanup = async () => {
      dispose();
      await dom.settlePopupTimers();
      dom.cleanup();
    };
    return dom;
  };
  const button = (root: ParentNode, label: string) =>
    [...root.querySelectorAll<HTMLButtonElement | HTMLAnchorElement>("button, a")].find((element) => element.textContent?.trim() === label);

  const event = '[data-k2-part="Digest.Entry"]';
  const versions = (root: ParentNode) => root.querySelectorAll<HTMLButtonElement>(event + " button[aria-expanded][aria-labelledby]");
  const titlesOf = (root: ParentNode) =>
    [...versions(root)].map((toggle) =>
      document.getElementById(toggle.getAttribute("aria-labelledby")!)?.querySelector('[data-k2-part="Text"]')?.textContent?.trim(),
    );
  const changes = (root: ParentNode) => [...root.querySelectorAll(event)].filter((row) => !row.querySelector("button[aria-expanded]"));
  function currentMetadata(root: ParentNode) {
    const current = root.querySelector<HTMLButtonElement>('button[aria-current="true"]')!;
    return document.getElementById(current.getAttribute("aria-describedby")!)!.textContent;
  }
  async function currentDetails(root: ParentNode) {
    const current = root.querySelector<HTMLButtonElement>('button[aria-current="true"]')!;
    if (current.getAttribute("aria-expanded") !== "true") current.click();
    await flush();
    return document.getElementById(current.getAttribute("aria-controls")!)!;
  }

  test("Activity renders its SSR page without a request and keeps its filters in the address across change and back", async () => {
    const moved = entry({
      action: "item.move",
      before: gone("vertrieb/Kunden/Messe 2026"),
      after: current("vertrieb/Projekte/Messe 2026", { itemId: "7d1e2f3a-4b5c-4d6e-8f90-a1b2c3d4e5f6" }),
    });
    const source = `/app/filesv2?view=activity&base=${encodeURIComponent(home.id)}`;
    const dom = mount(snapshotOf({ source, activity: { filters: { baseId: home.id }, page: page([moved]) } }));
    await flush();
    expect(apiRequests.filter((request) => request.kind !== "entries")).toHaveLength(0);
    const main = () => dom.root.querySelector(".k2-ws-main")!;
    expect(main().textContent).toContain("Lukas Pohl");
    expect(main().textContent).toContain("Messe 2026");
    // Activity is one of the places across all storage, and the open one.
    const activityLink = button(dom.root.querySelector('[data-k2-part="Nav"]')!, "Activity");
    expect(activityLink?.getAttribute("href")).toBe("/app/filesv2?view=activity&who=me");
    expect(activityLink?.getAttribute("aria-current")).toBe("page");

    // Resetting the filters writes the address at once and stays with everyone's changes; the list reloads in place.
    const length = dom.window.history.length;
    main().querySelector<HTMLButtonElement>(".filesv2-history-filters > .filesv2-history-link")!.click();
    await flush();
    expect(dom.window.location.search).toBe("?view=activity");
    expect(dom.window.history.length).toBe(length);
    expect(dom.window.document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
    expect(pending("activity").input).toEqual({ query: {} });
    pending("activity").resolve(Response.json(page([])));
    await flush();
    expect(main().textContent).toContain("No activity yet");
    // "Me" is the other half of the page, one press away.
    button(main(), "Me")!.click();
    await flush();
    expect(dom.window.location.search).toBe("?view=activity&who=me");
    expect(pending("activity").input).toEqual({ query: { actor: "me" } });
    pending("activity").resolve(Response.json(page([])));
    await flush();
    // The files a person opened belong to "Me" too: only without any does the page say that nothing is there.
    expect(main().textContent).not.toContain("No activity of yours yet");
    pending("recent").resolve(Response.json([]));
    await flush();
    expect(main().textContent).toContain("No activity of yours yet");

    expect(dom.window.document.documentElement.hasAttribute("data-nav-pending")).toBe(false);

    // Back to an independent entry with earlier filters loads that address.
    dom.window.history.replaceState(null, "", source);
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await flush();
    pending("bases").resolve(Response.json(bases));
    await flush();
    expect(query(pending("activity"))).toEqual({ baseId: home.id });
    pending("activity").resolve(Response.json(page([moved])));
    await flush();
    expect(main().textContent).toContain("Messe 2026");
    expect(dom.window.location.search).toBe(`?view=activity&base=${encodeURIComponent(home.id)}`);
  });

  for (const sourceKind of ["current", "snapshot"] as const)
    for (const raced of [false, true])
      test(`Activity checks a ${sourceKind} version list with a ${raced ? "changed" : "stable"} revision`, async () => {
        const itemId = "7d1e2f3a-4b5c-4d6e-8f90-a1b2c3d4e5f6";
        const raw = current("vertrieb/Old/Proof.txt", { itemId, directory: false });
        if (raw.visibility !== "full") throw new Error("fixture side must be full");
        const changed = entry({
          action: "file.overwrite",
          after: { ...raw, source: sourceKind, publicBaseId: home.id, revision: "revision-3" },
        });
        const source = "/app/filesv2?view=activity";
        const dom = mount(snapshotOf({ source, activity: { filters: {}, page: page([changed]) } }));
        await flush();
        expect(pending("entry-by-id").input).toEqual({ param: { id: `n:${home.id}:${itemId}` } });
        const file: FileEntry = {
          name: "Proof.txt",
          path: "Current/Proof.txt",
          directory: false,
          size: 24,
          modified: NOW,
          revision: "revision-3",
        };
        pending("entry-by-id").resolve(Response.json({ base: home, entry: file }));
        await flush();
        expect(query(pending("versions"))).toEqual({ path: "Current/Proof.txt" });
        pending("versions").resolve(
          Response.json([
            { id: "saved-2", created: "2026-10-19T12:00:00.000Z", size: 20, pinned: false, comment: null, author: null },
            { id: "saved-1", created: "2026-10-18T12:00:00.000Z", size: 10, pinned: false, comment: null, author: null },
          ]),
        );
        await flush();
        pending("entry-by-id").resolve(Response.json({ base: home, entry: raced ? { ...file, revision: "revision-4" } : file }));
        await flush();
        if (raced) {
          expect(dom.root.textContent).not.toContain("Version 3");
          expect(button(dom.root, "Restore version 2")).toBeUndefined();
          expect(apiRequests.some((item) => item.kind === "version-restore")).toBe(false);
          return;
        }
        expect(dom.root.textContent).toContain("Version 3");
        button(dom.root, "Restore version 2")!.click();
        await flush();
        expect(pending("version-restore").input).toEqual({
          param: { baseId: home.id },
          json: { path: "Current/Proof.txt", id: "saved-2", expectedRevision: "revision-3" },
        });
        pending("version-restore").resolve(Response.json({ code: "revision_conflict", message: "The file changed" }, { status: 409 }));
        await flush();
        expect(dom.root.textContent).toContain("The file changed");
        expect(apiRequests.some((item) => item.kind === "activity")).toBe(false);
      });

  for (const status of [403, 404, 503])
    test(`Activity version evidence handles a snapshot read returning ${status}`, async () => {
      const raw = current("vertrieb/Proof.txt", { itemId: "7d1e2f3a-4b5c-4d6e-8f90-a1b2c3d4e5f6", directory: false });
      if (raw.visibility !== "full") throw new Error("fixture side must be full");
      const changed = entry({ action: "file.overwrite", after: { ...raw, source: "snapshot", publicBaseId: home.id, revision: "r3" } });
      const source = "/app/filesv2?view=activity";
      const dom = mount(snapshotOf({ source, activity: { filters: {}, page: page([changed]) } }));
      await flush();
      pending("entry-by-id").resolve(Response.json({ code: "unavailable", message: "Evidence unavailable" }, { status }));
      await flush();
      const problem = dom.root.querySelector(event + ' [role="alert"]');
      if (status === 503) {
        expect(problem?.textContent).toContain("Evidence unavailable");
        const retry = problem!.querySelector("button")!;
        expect(retry.textContent).toBe("Retry");
        retry.click();
        await flush();
        pending("entry-by-id").resolve(Response.json({ code: "unavailable" }, { status: 404 }));
        await flush();
        expect(dom.root.querySelector(event + ' [role="alert"]')).toBeNull();
      } else {
        expect(problem).toBeNull();
        expect(button(dom.root, "Try again")).toBeUndefined();
      }
      expect(apiRequests.some((request) => request.kind === "versions")).toBe(false);
    });

  test("a failed Activity load keeps its filters beside Try again, and an empty page with more pages claims nothing", async () => {
    const source = `/app/filesv2?view=activity&base=${encodeURIComponent(home.id)}&when=7`;
    const dom = mount(snapshotOf({ source }));
    await flush();
    const main = () => dom.root.querySelector(".k2-ws-main")!;
    expect(query(pending("activity")).baseId).toBe(home.id);
    expect(query(pending("activity")).from).toBe("2026-10-13T12:30:00.000Z");
    pending("activity").resolve(Response.json({ code: "unavailable", message: "Storage unavailable" }, { status: 503 }));
    await flush();
    expect(main().textContent).toContain("The activity could not be loaded");
    expect(dom.window.location.search).toContain("when=7");
    button(main(), "Try again")!.click();
    await flush();
    pending("activity").resolve(Response.json(page([], "cursor-2")));
    await flush();
    // Nothing visible on this page proves nothing about older pages.
    expect(main().textContent).not.toContain("No entries for these filters");
    expect(main().textContent).toContain("Nothing matching so far");
    button(main(), "Load older entries")!.click();
    await flush();
    expect(query(pending("activity")).cursor).toBe("cursor-2");
  });

  test("clearing an ordinary search stays in the current folder's history entry", async () => {
    const directory: DirectoryResult & { query: string } = { base: home, path: "", items: [], next: null, query: "Angebote" };
    const dom = mount(snapshotOf({ source: `/app/filesv2?base=${encodeURIComponent(home.id)}&q=Angebote`, directory }));
    await flush();
    const length = dom.window.history.length;
    dom.root.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!.click();
    await flush();
    expect(dom.window.document.documentElement.hasAttribute("data-nav-pending")).toBe(true);
    pending("bases").resolve(Response.json(bases));
    await flush();
    pending("entries").resolve(Response.json({ base: home, path: "", items: [], next: null }));
    await flush();
    const url = new URL(dom.window.location.href);
    expect(dom.window.document.documentElement.hasAttribute("data-nav-pending")).toBe(false);
    expect(url.searchParams.get("base")).toBe(home.id);
    expect(url.searchParams.has("q")).toBe(false);
    expect(dom.window.history.length).toBe(length);
  });

  test("an empty ordinary search offers the same words in the history", async () => {
    const directory: DirectoryResult & { query: string } = { base: home, path: "", items: [], next: null, query: "Angebote 2025" };
    const dom = mount(snapshotOf({ source: `/app/filesv2?base=${encodeURIComponent(home.id)}&q=Angebote+2025`, directory }));
    await flush();
    const main = () => dom.root.querySelector(".k2-ws-main")!;
    expect(main().textContent).toContain("No matches for “Angebote 2025”");
    const length = dom.window.history.length;
    button(main(), "Search in history")!.click();
    await flush();
    pending("bases").resolve(Response.json(bases));
    await flush();
    expect(dom.window.location.search).toBe("?view=activity&q=Angebote+2025");
    expect(dom.window.history.length).toBe(length + 1);
    expect(query(pending("activity"))).toEqual({ q: "Angebote 2025" });
    const trashed = entry({ action: "item.trash", before: gone("vertrieb/Kunden/Angebote 2025") });
    pending("activity").resolve(Response.json(page([trashed])));
    await flush();
    expect(main().textContent).toContain("1 match in history");
    expect(main().textContent).toContain("In trash");
  });

  test("an old folder address names where the folder went and opens it only after a fresh check", async () => {
    const itemId = "7d1e2f3a-4b5c-4d6e-8f90-a1b2c3d4e5f6";
    const moved = entry({
      action: "item.move",
      via: "agent",
      before: gone("vertrieb/Kunden/Angebote 2025"),
      after: current("vertrieb/Archiv/2025/Angebote 2025", { itemId }),
    });
    const movedChain = chain({ endpoint: { baseId: home.id, path: "Archiv/2025/Angebote 2025", itemId }, certainty: "verified" });
    const source = `/app/filesv2?base=${encodeURIComponent(home.id)}&path=${encodeURIComponent("Kunden/Angebote 2025")}`;
    const dom = mount(snapshotOf({ source, moved: { baseId: home.id, path: "Kunden/Angebote 2025", entry: moved, chain: movedChain } }));
    await flush();
    expect(apiRequests.filter((request) => request.kind !== "entries")).toHaveLength(0);
    const main = () => dom.root.querySelector(".k2b-app-workspace__main")!;
    expect(main().textContent).toContain("This folder has moved");
    expect(main().textContent).not.toContain("Files could not be loaded");
    expect(button(main(), "Try again")).toBeUndefined();
    expect(main().textContent).toContain("Team Vertrieb › Archiv › 2025");
    expect(main().textContent).toContain("Team Vertrieb › Kunden › Angebote 2025");
    expect(button(main(), "View history")!.getAttribute("href")).toBe("/app/filesv2?view=activity&q=Angebote+2025");
    button(main(), "Go there")!.click();
    await flush();
    expect(pending("entry-by-id").input).toEqual({ param: { id: `n:${home.id}:${itemId}` } });
    const folder: FileEntry = { name: "Angebote 2025", path: "Archiv/2025/Angebote 2025", directory: true, size: 0, modified: NOW };
    pending("entry-by-id").resolve(Response.json({ base: home, entry: folder }));
    await flush();
    pending("bases").resolve(Response.json(bases));
    await flush();
    pending("entries").resolve(Response.json({ base: home, path: folder.path, items: [], next: null }));
    await flush();
    expect(new URL(dom.window.location.href).searchParams.get("path")).toBe("Archiv/2025/Angebote 2025");
  });

  for (const leave of ["navigation", "back", "unmount"] as const) {
    for (const denied of [false, true]) {
      test(`a deferred history target cannot override ${leave} or report an obsolete ${denied ? "error" : "result"}`, async () => {
        const { toast } = await import("@k2b/ui");
        const report = spyOn(toast, "error").mockImplementation(() => ({ dismiss: () => {}, update: () => {} }));
        try {
          const oldPath = "Kunden/Angebote";
          const targetPath = "Archiv/Angebote";
          const moved = entry({ action: "item.move", before: gone(`team/${oldPath}`), after: current(`team/${targetPath}`) });
          const source = `/app/filesv2?base=${encodeURIComponent(home.id)}&path=${encodeURIComponent(oldPath)}`;
          const dom = mount(
            snapshotOf({
              source,
              moved: {
                baseId: home.id,
                path: oldPath,
                entry: moved,
                chain: chain({ endpoint: { baseId: home.id, path: targetPath, itemId: null }, certainty: "verified" }),
              },
            }),
          );
          await flush();
          button(dom.root, "Go there")!.click();
          await flush();
          const resolving = pending("entry");
          expect(resolving.signal?.aborted).toBe(false);
          const destination = `/app/filesv2?base=${encodeURIComponent(home.id)}`;
          if (leave === "unmount") {
            await cleanup();
            cleanup = () => {};
          } else {
            if (leave === "back") {
              dom.window.history.replaceState(null, "", destination);
              dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
            } else {
              dom.root.querySelector<HTMLAnchorElement>(`a[href="${destination}"]`)!.click();
            }
            await flush();
            pending("bases").resolve(Response.json(bases));
            await flush();
            pending("entries").resolve(Response.json({ base: home, path: "", items: [], next: null }));
            await flush();
          }
          expect(resolving.signal?.aborted).toBe(true);
          const count = apiRequests.length;
          // The mock deliberately ignores abort, as a transport or a completed response may do.
          resolving.resolve(
            denied
              ? Response.json({ code: "forbidden", message: "Access changed" }, { status: 403 })
              : Response.json({ base: home, entry: { name: "Angebote", path: targetPath, directory: true, size: 0, modified: NOW } }),
          );
          await flush();
          expect(apiRequests).toHaveLength(count);
          expect(report).not.toHaveBeenCalled();
          if (leave !== "unmount") expect(dom.window.location.search).toBe(new URL(destination, "https://files.test").search);
        } finally {
          report.mockRestore();
        }
      });
    }
  }

  test("a client navigation to a vanished folder uses the same history lookup and stays an error without one", async () => {
    const directory = { base: home, path: "", items: [], next: null };
    const dom = mount(snapshotOf({ source: `/app/filesv2?base=${encodeURIComponent(home.id)}`, directory }));
    await flush();
    const old = `/app/filesv2?base=${encodeURIComponent(home.id)}&path=Kunden`;
    dom.window.history.replaceState(null, "", old);
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await flush();
    pending("bases").resolve(Response.json(bases));
    await flush();
    pending("entries").resolve(Response.json({ code: "not_found", message: "Not found" }, { status: 404 }));
    await flush();
    expect(query(pending("activity"))).toEqual({ baseId: home.id, path: "Kunden", scope: "item" });
    // Without an approved relative path, even an apparent ancestor cannot scope the opened old address.
    const ancestor = entry({ action: "item.move", before: snapshot("vertrieb"), after: snapshot("archiv/vertrieb") });
    pending("activity").resolve(Response.json(page([ancestor])));
    await flush();
    expect(apiRequests.some((request) => request.kind === "chain")).toBe(false);
    expect(dom.root.querySelector(".k2b-app-workspace__main")!.textContent).not.toContain("has moved");
  });

  test("SSR and client old-descendant notices agree, pass the old path, and never open the ancestor", async () => {
    const oldPath = "Kunden/Angebote";
    const moved = entry({
      action: "item.move",
      before: gone("opaque/base/Kunden", { directory: true, relativePath: "Kunden" }),
      after: current("opaque/base/Archiv/Kunden", { itemId: "ancestor-id" }),
    });
    const endpoint = { baseId: home.id, path: "Archiv/Kunden/Angebote", itemId: null };
    const movedChain = chain({ endpoint, certainty: "probable" });
    const source = `/app/filesv2?base=${encodeURIComponent(home.id)}&path=${encodeURIComponent(oldPath)}`;
    const dom = mount(snapshotOf({ source, moved: { baseId: home.id, path: oldPath, entry: moved, chain: movedChain } }));
    await flush();
    const notice = () => dom.root.querySelector(".filesv2-history-moved")!;
    const initialText = notice().textContent;
    expect(initialText).toContain("“Angebote” is probably now in Team Vertrieb › Archiv › Kunden");
    expect(apiRequests.filter((request) => request.kind !== "entries")).toHaveLength(0);
    expect(dom.window.location.search).toBe(new URL(source, "https://files.test").search);
    expect(button(notice(), "Move back")).toBeUndefined();
    // Navigate away and back: the browser must ask the same question as SSR, including the descendant path.
    dom.window.history.replaceState(null, "", `/app/filesv2?base=${encodeURIComponent(home.id)}`);
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await flush();
    pending("bases").resolve(Response.json(bases));
    await flush();
    pending("entries").resolve(Response.json({ base: home, path: "", items: [], next: null }));
    await flush();
    dom.window.history.replaceState(null, "", source);
    dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
    await flush();
    pending("bases").resolve(Response.json(bases));
    await flush();
    pending("entries").resolve(Response.json({ code: "not_found", message: "Not found" }, { status: 404 }));
    await flush();
    expect(query(pending("activity"))).toEqual({ baseId: home.id, path: oldPath, scope: "item" });
    pending("activity").resolve(Response.json(page([moved])));
    await flush();
    expect(pending("chain").input).toEqual({ param: { activityId: moved.id }, query: { oldPath } });
    pending("chain").resolve(Response.json(movedChain));
    await flush();
    expect(notice().textContent).toBe(initialText);
    expect(button(dom.root.querySelector(".k2b-app-workspace__main")!, "Try again")).toBeUndefined();
    expect(apiRequests.some((request) => request.kind === "entry-by-id" || request.kind === "entry")).toBe(false);
    expect(dom.window.location.search).toBe(new URL(source, "https://files.test").search);
    button(notice(), "Go there")!.click();
    await flush();
    // Navigation rechecks the child path; the ancestor stable ID never enters an entry request.
    expect(pending("entry").input).toEqual({ param: { baseId: home.id }, query: { path: endpoint.path } });
    expect(apiRequests.some((request) => request.kind === "entry-by-id")).toBe(false);
  });

  test("the file detail combines SSR history and numbered versions and links to this file’s activity", async () => {
    const file: FileEntry = {
      name: "Proof.bin",
      path: "Kunden/Proof.bin",
      directory: false,
      size: 3_400_000,
      modified: NOW,
      revision: "restored",
    };
    const directory = { base: home, path: "Kunden", items: [file], next: null };
    const restored = entry({
      action: "version.restore",
      actor: { kind: "user", userId: "mia", name: "Mia Schulz" },
      after: {
        ...(current(file.path, { directory: false }) as Extract<ReturnType<typeof current>, { visibility: "full" }>),
        versionId: "v-1",
        revision: file.revision ?? null,
      },
    });
    const shared = entry({ action: "share.create", after: current(file.path, { directory: false }), time: "2026-10-17T10:00:00.000Z" });
    const request = { baseId: home.id, path: file.path, scope: "item" as const };
    const source = `/app/filesv2?base=${encodeURIComponent(home.id)}&path=Kunden&file=${encodeURIComponent(file.path)}`;
    const dom = mount(
      snapshotOf({
        source,
        directory,
        detail: { base: home, entry: file },
        history: { source: JSON.stringify(request), page: page([restored, shared]) },
      }),
    );
    await flush();
    expect(apiRequests.some((item) => item.kind === "activity")).toBe(false);
    const inspector = () => dom.root.querySelector("#filesv2-inspector, [id*='filesv2-inspector']")!;
    expect(inspector().textContent).toContain("Mia Schulz");
    // The file facts use the same request timezone as the adjacent versions and history.
    expect(inspector().querySelector(".filesv2-inspector-info time")?.textContent).toBe("Today, 02:30 PM");
    expect(dom.root.querySelector(".filesv2-list__row time")?.textContent).toBe("Today, 02:30 PM");
    expect(button(inspector(), "All activity")!.getAttribute("href")).toBe(
      `/app/filesv2?view=activity&base=${encodeURIComponent(home.id)}&path=Kunden%2FProof.bin`,
    );
    pending("versions").resolve(
      Response.json([
        { id: "v-2", created: "2026-10-19T15:20:00.000Z", size: 1, pinned: false, comment: null, author: null },
        { id: "v-1", created: "2026-10-13T08:30:00.000Z", size: 1, pinned: false, comment: null, author: null },
      ]),
    );
    pending("shares").resolve(Response.json({ items: [], next: null }));
    await flush();
    confirmEntry(file);
    await flush();
    const history = inspector().querySelector(".filesv2-item-history")!;
    expect(currentMetadata(history)).toContain("Mia Schulz · ");
    expect((await currentDetails(history)).textContent).toContain("restored from V1");
    expect([...history.querySelectorAll(event + " time")].map((time) => time.getAttribute("datetime"))).toEqual([
      restored.time,
      "2026-10-19T15:20:00.000Z",
      shared.time,
      "2026-10-13T08:30:00.000Z",
    ]);
  });
  for (const next of [null, "more-children"]) {
    test(`folder count retries a failed read and ${next ? "does not claim a total for an incomplete page" : "counts a complete page exactly"}`, async () => {
      const folder: FileEntry = { name: "Druckdaten", path: "Druckdaten", directory: true, size: 0, modified: NOW };
      const first: FileEntry = { name: "Proof.pdf", path: "Druckdaten/Proof.pdf", directory: false, size: 2, modified: NOW };
      const readme: FileEntry = { name: "README.md", path: "Druckdaten/README.md", directory: false, size: 3, modified: NOW };
      const source = `/app/filesv2?base=${encodeURIComponent(home.id)}&file=Druckdaten`;
      const request = { baseId: home.id, path: folder.path, scope: "folder" as const };
      const dom = mount(
        snapshotOf({
          source,
          directory: { base: home, path: "", items: [folder], next: null },
          detail: { base: home, entry: folder },
          history: { source: JSON.stringify(request), page: page([]) },
        }),
      );
      await flush();
      const inspector = dom.root.querySelector("[id*='filesv2-inspector']")!;
      const contents = [...inspector.querySelectorAll("section")].find(
        (section) => section.querySelector("h3")?.textContent === "Contents",
      )!;
      const count = () => contents.querySelector(".filesv2-detail-section__meta");
      expect(contents.querySelector('[role="status"]')?.textContent).toBe("Loading details…");
      expect(count()).toBeNull();
      expect(query(pending("entries"))).toEqual({ path: folder.path });
      pending("entries").resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
      await flush();
      expect(contents.querySelector('[role="alert"]')?.textContent).toContain(
        "The contents of this folder cannot be loaded right now. The folder itself is up to date.",
      );
      expect(count()).toBeNull();
      button(contents, "Try again")!.click();
      await flush();
      expect(contents.querySelector('[role="status"]')?.textContent).toBe("Loading details…");
      expect(count()).toBeNull();
      pending("entries").resolve(Response.json({ base: home, path: folder.path, items: [first, readme], readme, next }));
      await flush();
      // Only a complete page supplies a total; an incomplete one says that there is more.
      expect(count()?.textContent).toBe(next ? "2+ items" : "2 items");
      expect([...contents.querySelectorAll(".k2b-file-grid__name")].map((name) => name.textContent)).toEqual([first.name, readme.name]);
      expect(contents.querySelector('[role="alert"], [role="status"]')).toBeNull();
      // The response includes the listing endpoint's README lookup; it is not counted twice. No child-page cursor is followed.
      expect(apiRequests.filter((request) => request.kind === "entries")).toHaveLength(2);
      expect(apiRequests.some((request) => request.kind === "versions")).toBe(false);
    });
  }

  test("a stable folder inspector includes a visible child upload and keeps folder scope in Activity after reload", async () => {
    const folder: FileEntry = {
      name: "Kunden",
      path: "Kunden",
      directory: true,
      size: 0,
      modified: NOW,
      resourceId: `n:${home.id}:7d1e2f3a-4b5c-4d6e-8f90-a1b2c3d4e5f6`,
    };
    const child = entry({ action: "file.upload", after: current("team/Kunden/report.pdf", { directory: false }) });
    const source = `/app/filesv2?base=${encodeURIComponent(home.id)}&file=Kunden`;
    const dom = mount(
      snapshotOf({ source, directory: { base: home, path: "", items: [folder], next: null }, detail: { base: home, entry: folder } }),
    );
    await flush();
    const request = { baseId: home.id, path: "Kunden", scope: "folder" };
    expect(query(pending("activity"))).toEqual(request);
    pending("activity").resolve(Response.json(page([child])));
    pending("shares").resolve(Response.json({ items: [], next: null }));
    await flush();
    const inspector = dom.root.querySelector("#filesv2-inspector, [id*='filesv2-inspector']")!;
    expect(inspector.textContent).toContain("uploaded");
    expect(inspector.textContent).toContain("report.pdf");
    const href = button(inspector, "All in Activity")!.getAttribute("href")!;
    expect(new URL(href, "https://files.test").searchParams.get("scope")).toBe("folder");
    await cleanup();
    cleanup = () => {};
    mount(snapshotOf({ source: href }));
    await flush();
    expect(query(pending("activity"))).toEqual(request);
  });

  test("item links preserve server matching, page past 50 and retry a failed page without losing loaded links", async () => {
    const file: FileEntry = { name: "Proof.bin", path: "Kunden/Proof.bin", directory: false, size: 3, modified: NOW };
    const source = `/app/filesv2?base=${encodeURIComponent(home.id)}&path=Kunden&file=${encodeURIComponent(file.path)}`;
    const request = { baseId: home.id, path: file.path, scope: "item" as const };
    const dom = mount(
      snapshotOf({
        source,
        directory: { base: home, path: "Kunden", items: [file], next: null },
        detail: { base: home, entry: file },
        history: { source: JSON.stringify(request), page: page([]) },
      }),
    );
    await flush();
    const inspector = () => dom.root.querySelector("#filesv2-inspector, [id*='filesv2-inspector']")!;
    expect(query(pending("shares"))).toEqual({ baseId: home.id, path: file.path });
    pending("shares").resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
    await flush();
    expect(inspector().querySelector('[role="alert"]')?.textContent).toContain("Access counts not loaded.");
    button(inspector(), "Try again")!.click();
    await flush();
    expect(query(pending("shares"))).toEqual({ baseId: home.id, path: file.path });
    const link = (index: number): ShareView => ({
      id: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      title: `Link ${index}`,
      kind: "download",
      managementMode: "admin",
      passwordProtected: false,
      url: null,
      note: null,
      publicNote: null,
      base: { id: home.id, name: "Team Vertrieb" },
      scope: "Old",
      items: ["Old/Proof.bin"],
      createdBy: "Current creator",
      createdAt: NOW,
      expiresAt: null,
      state: "active",
      accessCount: 0,
      lastAccessedAt: null,
      maxFileSize: 1,
      maxTotalSize: 1,
      showUploadNames: false,
    });
    const after = "10000000-0000-4000-8000-000000000050";
    pending("shares").resolve(Response.json({ items: Array.from({ length: 50 }, (_, i) => link(i + 1)), next: after }));
    await flush();
    expect(inspector().querySelectorAll(".filesv2-share-facts")).toHaveLength(50);
    button(inspector(), "Load more")!.click();
    await flush();
    expect(query(pending("shares"))).toEqual({ baseId: home.id, path: file.path, after });
    pending("shares").resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
    await flush();
    expect(inspector().querySelectorAll(".filesv2-share-facts")).toHaveLength(50);
    button(inspector(), "Try again")!.click();
    await flush();
    expect(query(pending("shares"))).toEqual({ baseId: home.id, path: file.path, after });
    pending("shares").resolve(Response.json({ items: [link(51)], next: null }));
    await flush();
    expect(inspector().querySelectorAll(".filesv2-share-facts")).toHaveLength(51);
    expect(inspector().textContent).toContain("Link 51");
    expect(button(inspector(), "Load more")).toBeUndefined();
    // Management mode came from the service. Both routes still recheck authority on the server.
    const { revokeShare } = await import("../src/frontend/history-api");
    const revoked = revokeShare(link(51), "Failed");
    expect(pending("admin-revoke").input).toEqual({ param: { id: link(51).id } });
    pending("admin-revoke").resolve(Response.json({ ...link(51), state: "revoked" }));
    await revoked;
    const own = { ...link(1), managementMode: "creator" as const };
    const ownRevoke = revokeShare(own, "Failed");
    expect(pending("revoke").input).toEqual({ param: { id: own.id } });
    pending("revoke").resolve(Response.json({ ...own, state: "revoked" }));
    await ownRevoke;
  });
  test("restoring a trashed hit goes through the recovery endpoint and shows a refusal beside the action", async () => {
    const trashed = entry({
      action: "item.trash",
      before: gone("vertrieb/Kunden/Angebote 2025", { directory: true, publicBaseId: home.id }),
    });
    const source = "/app/filesv2?view=activity&q=Angebote+2025";
    const dom = mount(snapshotOf({ source, selectedId: null, activity: { filters: { q: "Angebote 2025" }, page: page([trashed]) } }));
    await flush();
    const main = () => dom.root.querySelector(".k2-ws-main")!;
    expect(pending("recovery").input).toEqual({ param: { activityId: trashed.id } });
    expect(button(main(), "Restore")).toBeUndefined();
    const trash = { baseId: home.id, id: "33333333-3333-4333-8333-333333333333", canRestore: true };
    pending("recovery").resolve(Response.json({ oldLocation: { baseId: home.id, path: "Kunden" }, trash, canMoveBack: false }));
    await flush();
    button(main(), "Restore")!.click();
    await flush();
    expect(pending("restore").input).toEqual({ param: { activityId: trashed.id }, json: {} });
    pending("restore").resolve(Response.json({ code: "forbidden", message: "You may not write to Kunden." }, { status: 403 }));
    await flush();
    expect(main().querySelector('[role="alert"]')?.textContent).toContain("You may not write to Kunden.");
    // The trash of the storage the server named stays one step away: its page of its own on UI v2.
    const assign = spyOn(dom.window.location, "assign").mockImplementation(() => {});
    try {
      button(main(), "Show in trash")!.click();
      await flush();
      // This fixture has no shell. The page swap falls back to the resolved document address.
      expect(assign).toHaveBeenCalledTimes(1);
      expect(assign).toHaveBeenCalledWith(`${dom.window.location.origin}/app/filesv2?base=${encodeURIComponent(home.id)}&view=trash`);
    } finally {
      assign.mockRestore();
    }
  });

  test("an overwrite that produced the current revision restores the newest retained version with the existing endpoint", async () => {
    const file: FileEntry = { name: "Proof.bin", path: "Kunden/Proof.bin", directory: false, size: 1, modified: NOW, revision: "rev-3" };
    const directory = { base: home, path: "Kunden", items: [file], next: null };
    const overwrite = entry({
      action: "file.overwrite",
      via: "office",
      actor: { kind: "user", userId: "mia", name: "Mia Schulz" },
      after: {
        ...(current(file.path, { directory: false }) as Extract<ReturnType<typeof current>, { visibility: "full" }>),
        revision: "rev-3",
      },
    });
    const older = entry({
      action: "file.overwrite",
      after: {
        ...(current(file.path, { directory: false }) as Extract<ReturnType<typeof current>, { visibility: "full" }>),
        revision: "rev-2",
      },
    });
    const request = { baseId: home.id, path: file.path, scope: "item" as const };
    const source = `/app/filesv2?base=${encodeURIComponent(home.id)}&path=Kunden&file=${encodeURIComponent(file.path)}`;
    const dom = mount(
      snapshotOf({
        source,
        directory,
        detail: { base: home, entry: file },
        history: { source: JSON.stringify(request), page: page([overwrite, older]) },
      }),
    );
    await flush();
    const inspector = () => dom.root.querySelector("#filesv2-inspector, [id*='filesv2-inspector']")!;
    // Before the version list arrives, nothing claims a number.
    expect(versions(inspector())).toHaveLength(0);
    pending("versions").resolve(
      Response.json([
        { id: "v-1", created: "2026-10-13T08:30:00.000Z", size: 1, pinned: false, comment: null, author: null },
        { id: "v-2", created: "2026-10-19T15:20:00.000Z", size: 1, pinned: false, comment: null, author: null },
      ]),
    );
    pending("shares").resolve(Response.json({ items: [], next: null }));
    await flush();
    // The list alone claims nothing until the file read after it shows the same revision.
    expect(versions(inspector())).toHaveLength(0);
    confirmEntry(file);
    await flush();
    // A confirmed list needs no second details read.
    expect(apiRequests.filter((item) => item.kind === "entry")).toHaveLength(1);
    expect(inspector().textContent).toContain("Version 3");
    expect(inspector().querySelector(".filesv2-inspector-info")?.textContent).toContain("Mia Schulz");
    const list = inspector().querySelector(".filesv2-item-history")!;
    expect(list.querySelectorAll(event)).toHaveLength(4);
    expect(changes(list)).toHaveLength(1);
    expect(currentMetadata(list)).toContain("Mia Schulz · ");
    expect((await currentDetails(list)).textContent).toContain("updated");
    expect(titlesOf(list)).toHaveLength(3);
    expect(button(list, "Restore")).toBeUndefined();
    versions(list)[1]!.click();
    button(list, "Restore")!.click();
    await flush();
    expect(list.textContent).toContain("Make Version 2 the current file?");
    expect(apiRequests.some((request) => request.kind === "version-restore")).toBe(false);
    button(list, "Restore")!.click();
    await flush();
    expect(pending("version-restore").input).toEqual({
      param: { baseId: home.id },
      json: { path: file.path, id: "v-2", expectedRevision: file.revision },
    });
  });

  test("a failed version list keeps activity and a failed comment refresh disables stale actions until retry", async () => {
    const file: FileEntry = { name: "Proof.bin", path: "Kunden/Proof.bin", directory: false, size: 1, modified: NOW, revision: "rev-3" };
    const { section, titles, rows } = mountDetail(file, "rev-3");
    await flush();
    expect(section().textContent).toContain("Loading details…");
    expect(titles()).toEqual([]);
    pending("shares").resolve(Response.json({ items: [], next: null }));
    pending("versions").resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
    await flush();
    expect(titles()).toEqual([]);
    expect(section().textContent).toContain("Versions not loaded.");
    expect(changes(section())).toHaveLength(1);
    button(section(), "Try again")!.click();
    await flush();
    pending("versions").resolve(Response.json(versionFixtures(2)));
    await flush();
    confirmEntry(file);
    await flush();
    expect(apiRequests.filter((item) => item.kind === "versions")).toHaveLength(2);
    expect(titles()).toEqual(["Version 3", "Version 2", "Version 1"]);
    expect(rows()[0]!.getAttribute("aria-current")).toBe("true");
    const { prompts } = await import("@k2b/ui");
    const form = spyOn(prompts, "form").mockResolvedValue({ comment: "Approved copy" });
    try {
      await commentOn(rows()[1]!);
      expect(pending("version-comment").input).toEqual({
        param: { baseId: home.id },
        json: { path: file.path, id: "v-2", comment: "Approved copy" },
      });
      pending("version-comment").resolve(Response.json({ ok: true }));
      await flush();
      pending("versions").resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
      await flush();
      expect(section().textContent).toContain("Versions not loaded.");
      expect(titles()).toHaveLength(3);
      expect(button(section(), "Download")?.hasAttribute("disabled")).toBe(true);
      expect(section().textContent).not.toContain("Approved copy");
      button(section(), "Try again")!.click();
      await flush();
      expect(button(section(), "Download")?.hasAttribute("disabled")).toBe(true);
      pending("versions").resolve(Response.json(versionFixtures(2).map((v) => ({ ...v, comment: "Approved copy" }))));
      await flush();
      confirmEntry(file);
      await flush();
      expect(section().textContent).not.toContain("Versions not loaded.");
      expect(section().textContent).toContain("Approved copy");
      expect(button(section(), "Download")?.hasAttribute("disabled")).toBe(false);
    } finally {
      form.mockRestore();
    }
  });

  async function commentOn(row: HTMLButtonElement) {
    row.click();
    await flush();
    // Beside "Restore" the rarer deeds of a version stand in one menu.
    row.closest(event)!.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
    await flush();
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.includes("Add comment"))!.click();
    await flush();
  }

  const versionFixtures = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `v-${index + 1}`,
      created: `2026-10-1${index + 1}T08:30:00.000Z`,
      size: index + 1,
      pinned: false,
      comment: null,
      author: null,
    }));
  const mountDetail = (file: FileEntry, revision: string, action: "file.overwrite" | "file.upload" = "file.overwrite") => {
    const raw = current(file.path, { directory: false });
    if (raw.visibility !== "full") throw new Error("fixture side must be full");
    const request = { baseId: home.id, path: file.path, scope: "item" as const };
    const dom = mount(
      snapshotOf({
        source: `/app/filesv2?base=${encodeURIComponent(home.id)}&path=Kunden&file=${encodeURIComponent(file.path)}`,
        directory: { base: home, path: "Kunden", items: [file], next: null, actions: { create: file.actions?.move !== false } },
        detail: { base: home, entry: file },
        history: {
          source: JSON.stringify(request),
          page: page([entry({ action, after: { ...raw, revision } })]),
        },
      }),
    );
    const inspector = () => dom.root.querySelector("#filesv2-inspector, [id*='filesv2-inspector']")!;
    const section = () => inspector().querySelector<HTMLElement>(".filesv2-item-history")!;
    return {
      inspector,
      section,
      titles: () => titlesOf(section()),
      rows: () => versions(section()),
    };
  };

  test("one upload appears once, with its author and no empty versions section", async () => {
    const file: FileEntry = { name: "Proof.bin", path: "Kunden/Proof.bin", directory: false, size: 1, modified: NOW, revision: "first" };
    const { inspector, section, titles, rows } = mountDetail(file, "first", "file.upload");
    await flush();
    pending("shares").resolve(Response.json({ items: [], next: null }));
    pending("versions").resolve(Response.json([]));
    await flush();
    confirmEntry(file);
    await flush();
    expect(titles()).toEqual(["Version 1"]);
    expect(section().querySelectorAll(event)).toHaveLength(1);
    expect(currentMetadata(section())).toContain("Lukas Pohl · ");
    expect((await currentDetails(section())).textContent).toContain("uploaded");
    expect(rows()[0]!.getAttribute("aria-current")).toBe("true");
    expect(button(inspector(), "All activity")).toBeUndefined();
    // The place names the folder and not the file again; what only a developer reads is not on the page.
    expect(inspector().querySelector(".filesv2-inspector-info")?.textContent).toContain("Team Vertrieb / Kunden");
    expect(inspector().querySelector(".filesv2-inspector-info")?.textContent).not.toContain("Proof.bin");
    expect(inspector().textContent).not.toContain("Technical details");
  });

  for (const change of ["revision", "size", "identity"] as const)
    for (const refresh of ["current", "unchanged", "failed"] as const)
      test(`details of R3 never number or restore from the version list of R4 (${change}, ${refresh} details refresh)`, async () => {
        const file: FileEntry = {
          name: "Proof.bin",
          path: "Kunden/Proof.bin",
          directory: false,
          size: 1,
          modified: NOW,
          ...(change === "size" ? {} : { revision: "rev-3" }),
          ...(change === "identity" ? { resourceId: "original-file" } : {}),
        };
        const newer: FileEntry =
          change === "size"
            ? { ...file, size: 2 }
            : change === "identity"
              ? { ...file, resourceId: "replacement-file" }
              : { ...file, size: 2, modified: "2026-10-20T12:31:00.000Z", revision: "rev-4" };
        const { inspector, section, titles } = mountDetail(file, change === "identity" ? "older-revision" : "rev-3");
        await flush();
        pending("shares").resolve(Response.json({ items: [], next: null }));
        // R4 was written after the details were read: the list now saves R3 as v-3.
        pending("versions").resolve(Response.json(versionFixtures(3)));
        await flush();
        confirmEntry(newer);
        await flush();
        expect(inspector().textContent).not.toContain("Version 4");
        expect(titles()).toEqual([]);
        expect(section().textContent).toContain("Loading details…");
        expect(inspector().textContent).not.toContain("4 versions");
        // Exactly one details refresh follows the mismatched list.
        expect(apiRequests.filter((item) => item.kind === "entry")).toHaveLength(2);
        if (refresh === "failed") {
          pending("entry").resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
          await flush();
          // The failed refresh ends in the detail error with its retry, not in a spinner.
          expect(inspector().textContent).toContain("This item is no longer available or you do not have access.");
          expect(inspector().textContent).not.toContain("Version 4");
          button(inspector(), "Try again")!.click();
          await flush();
        } else if (refresh === "unchanged") {
          pending("entry").resolve(Response.json({ base: home, entry: file }));
          await flush();
          // Still no confirmation: a failed list with Try again, never an endless spinner or a guessed number.
          expect(section().textContent).toContain("Versions not loaded.");
          expect(inspector().textContent).not.toContain("Version 4");
          expect(apiRequests.filter((item) => item.kind === "entry")).toHaveLength(2);
          button(section(), "Try again")!.click();
          await flush();
          expect(section().textContent).toContain("Loading details…");
          pending("versions").resolve(Response.json(versionFixtures(3)));
          await flush();
          confirmEntry(newer);
          await flush();
          // A new mismatched list asks the details once more.
          expect(apiRequests.filter((item) => item.kind === "entry")).toHaveLength(4);
        }
        pending("entry").resolve(Response.json({ base: home, entry: newer }));
        await flush();
        // The details show R4, so its list is read and confirmed again.
        pending("versions").resolve(Response.json(versionFixtures(3)));
        await flush();
        confirmEntry(newer);
        await flush();
        expect(titles()[0]).toBe("Version 4");
        // The overwrite that produced R3 stays separate from the current file.
        expect(currentMetadata(section())).not.toContain("Lukas Pohl");
        expect((await currentDetails(section())).textContent).not.toContain("Lukas Pohl");
        expect(changes(section())[0]?.textContent).toContain("Lukas Pohl");
        expect(apiRequests.some((item) => item.kind === "version-restore")).toBe(false);
      });

  test("a reader downloads the selected version by ID and cannot restore over the file or comment", async () => {
    const file: FileEntry = {
      name: "Proof.bin",
      path: "Kunden/Proof.bin",
      directory: false,
      size: 1,
      modified: NOW,
      revision: "rev-3",
      actions: { write: false, move: false, share: false },
    };
    const { section, rows } = mountDetail(file, "rev-3");
    await flush();
    pending("shares").resolve(Response.json({ items: [], next: null }));
    pending("versions").resolve(Response.json(versionFixtures(2)));
    await flush();
    confirmEntry(file);
    await flush();
    rows()[2]!.click();
    await flush();
    expect(button(section(), "Restore")).toBeUndefined();
    expect(section().querySelector('[aria-haspopup="menu"]')).toBeNull();
    expect(section().querySelector('[aria-label="Add comment"]')).toBeNull();
    expect(button(section(), "Restore as new file")).toBeUndefined();
    button(section(), "Download")!.click();
    await flush();
    expect(pending("version-download").input).toEqual({ param: { baseId: home.id }, json: { path: file.path, id: "v-1" } });
    pending("version-download").resolve(Response.json({ code: "forbidden", message: "Denied" }, { status: 403 }));
    await flush();
    expect(section().querySelector('[role="alert"]')?.textContent).toContain("Denied");
    expect(button(section(), "Download")?.hasAttribute("disabled")).toBe(false);
  });

  test("revisionless storage offers restoring a new file but cannot overwrite the current content", async () => {
    const file: FileEntry = { name: "Proof.bin", path: "Kunden/Proof.bin", directory: false, size: 1, modified: NOW };
    const { section } = mountDetail(file, "previous");
    await flush();
    pending("shares").resolve(Response.json({ items: [], next: null }));
    pending("versions").resolve(Response.json(versionFixtures(2)));
    await flush();
    confirmEntry(file);
    await flush();
    versions(section())[1]!.click();
    await flush();
    expect(button(section(), "Restore")).toBeUndefined();
    expect(section().textContent).toContain("Restore as a new file to avoid replacing newer content.");
    expect(button(section(), "Restore as new file")?.hasAttribute("disabled")).toBe(false);
    expect(section().querySelector('[aria-haspopup="menu"]')).toBeNull();
    expect(apiRequests.some((item) => item.kind === "version-restore")).toBe(false);
  });

  test("a failed file read after the version list shows Try again, keeps confirmed rows and disables their actions", async () => {
    const file: FileEntry = { name: "Proof.bin", path: "Kunden/Proof.bin", directory: false, size: 1, modified: NOW, revision: "rev-3" };
    const { section, titles, rows } = mountDetail(file, "rev-3");
    await flush();
    pending("shares").resolve(Response.json({ items: [], next: null }));
    pending("versions").resolve(Response.json(versionFixtures(2)));
    await flush();
    pending("entry").resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
    await flush();
    expect(section().textContent).toContain("Versions not loaded.");
    expect(titles()).toHaveLength(0);
    button(section(), "Try again")!.click();
    await flush();
    pending("versions").resolve(Response.json(versionFixtures(2)));
    await flush();
    confirmEntry(file);
    await flush();
    expect(titles()[0]).toBe("Version 3");
    expect(rows()[0]!.getAttribute("aria-current")).toBe("true");
    const { prompts } = await import("@k2b/ui");
    const form = spyOn(prompts, "form").mockResolvedValue({ comment: "Approved copy" });
    try {
      await commentOn(rows()[1]!);
      pending("version-comment").resolve(Response.json({ ok: true }));
      await flush();
      const commented = versionFixtures(2).map((version) => (version.id === "v-2" ? { ...version, comment: "Approved copy" } : version));
      pending("versions").resolve(Response.json(commented));
      await flush();
      pending("entry").resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
      await flush();
      // The unconfirmed refresh keeps the last confirmed rows, but none of them acts.
      expect(section().textContent).toContain("Versions not loaded.");
      expect(titles()).toHaveLength(3);
      expect(section().textContent).not.toContain("Approved copy");
      expect(button(section(), "Download")?.hasAttribute("disabled")).toBe(true);
      expect(button(section(), "Restore")?.hasAttribute("disabled")).toBe(true);
      button(section(), "Try again")!.click();
      await flush();
      pending("versions").resolve(Response.json(commented));
      await flush();
      confirmEntry(file);
      await flush();
      expect(section().textContent).not.toContain("Versions not loaded.");
      expect(section().textContent).toContain("Approved copy");
      expect(button(section(), "Download")?.hasAttribute("disabled")).toBe(false);
    } finally {
      form.mockRestore();
    }
  });
});
