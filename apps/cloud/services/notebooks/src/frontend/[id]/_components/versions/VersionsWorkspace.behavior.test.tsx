import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import type { SidebarFilter } from "../../../../lib/sidebar-filter";
import { buildNoteUrl, buildVersionsUrl } from "../../../params";
import { notesContext, sampleNotes } from "../../notes/notes-list.fixture";
import type { NoteVersion } from "./VersionsWorkspace";

const swapPage = mock((_href: string) => {});
const load = async () => {
  const dom = createDomTestHarness();
  try {
    const nav = await import("@k2b/ssr/nav");
    mock.module("@k2b/ssr/nav", () => ({ ...nav, swapPage }));
    const { default: VersionsWorkspace } = await import("./VersionsWorkspace");
    const notice = await import("./restore-notice");
    const { toast } = await import("@k2b/ui");
    return { VersionsWorkspace, ...notice, toast };
  } finally {
    dom.cleanup();
  }
};
const loaded = isServer ? undefined : await load();
const base = notesContext(sampleNotes(3));
const ctx = { ...base, notebook: { ...base.notebook, id: "Book01" } };
const PAGE_GLOBALS = ["NodeFilter", "HTMLInputElement", "CSS"] as const;
/** The v2 toasts on the page, by their words. */
const toasts = (document: Document) => [...document.querySelectorAll('[data-k2-part="Toast"] li')].map((toast) => toast.textContent ?? "");

/** Waits for a condition; the test's own timeout bounds it. */
const waitFor = async (condition: () => boolean) => {
  while (!condition()) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

const flush = async () => {
  await Promise.resolve();
  await Bun.sleep(20);
};

describe("version history pagination", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("the note's tinted head: its name as the page's h1, its meta line, three facts and the note's views", async () => {
    const dom = createDomTestHarness();
    const { VersionsWorkspace } = loaded!;
    const person = (id: string, displayName: string) => ({ kind: "user" as const, id, displayName, avatarHash: null });
    const dispose = render(
      () =>
        createComponent(VersionsWorkspace, {
          ctx,
          noteId: "Note01",
          noteTitle: "Runbook",
          isLocked: false,
          currentContentMd: "Current",
          dateConfig: { locale: "en", timeZone: "UTC" },
          initialVersions: [
            {
              id: "Version01",
              noteId: "Note01",
              createdBy: null,
              createdAt: "2026-08-11T10:00:00.000Z",
              contributors: [person("u1", "Ada Renz"), person("u2", "Jonas Kern")],
            },
            {
              id: "Version02",
              noteId: "Note01",
              createdBy: null,
              createdAt: "2026-08-10T10:00:00.000Z",
              contributors: [person("u1", "Ada Renz")],
            },
          ],
          initialTotal: 2,
          initialVersionId: null,
        }),
      dom.root,
    );
    try {
      const head = dom.root.querySelector('[data-slot="head"] .nb-vhead');
      expect(head).not.toBeNull();
      // the page has no other h1: the note's name heads it
      expect([...dom.root.querySelectorAll("h1")].map((title) => title.textContent)).toEqual(["Runbook"]);
      expect(head?.querySelector(".nb-ometa")?.textContent).toBe(ctx.notebook.name);
      expect(head?.querySelectorAll(".nb-facts").length).toBe(0);
      const views = [...(head?.querySelectorAll("nav a") ?? [])];
      expect(
        views.map((view) => [view.textContent?.replace(/\s+/g, " ").trim(), view.getAttribute("href"), view.getAttribute("aria-current")]),
      ).toEqual([
        ["Note", buildNoteUrl("Book01", "Note01"), null],
        ["Versions 2", buildVersionsUrl("Book01", "Note01"), "page"],
      ]);
    } finally {
      dispose();
      dom.cleanup();
    }
  });

  test("keeps existing versions and shows a retryable error at the list's end for an invalid next page", async () => {
    const dom = createDomTestHarness();
    const { VersionsWorkspace } = loaded!;
    delegateEvents(["click"], dom.document);
    globalThis.fetch = Object.assign(
      () =>
        Promise.resolve(
          Response.json({
            data: [],
            pagination: { page: 1, per_page: 20, total: 21, total_pages: 2, has_next: true },
          }),
        ),
      { preconnect: globalThis.fetch.preconnect },
    );
    const dispose = render(
      () =>
        createComponent(VersionsWorkspace, {
          ctx,
          noteId: "note-1",
          noteTitle: "Runbook",
          isLocked: false,
          currentContentMd: "Current",
          dateConfig: { locale: "en", timeZone: "Europe/Berlin" },
          initialVersions: [
            {
              id: "version-1",
              noteId: "note-1",
              createdBy: null,
              createdAt: "2026-08-11T10:00:00.000Z",
            },
          ],
          initialTotal: 21,
          initialVersionId: null,
        }),
      dom.root,
    );

    try {
      // the list's end is in view, so the next page loads by itself; the invalid page fails at the end, with its retry
      await waitFor(() => dom.document.body.textContent?.includes("Couldn't load more entries.") ?? false);
      expect(dom.document.querySelectorAll(".nb-versions .k2-event")).toHaveLength(1);
      expect(dom.document.querySelector(".nb-versions .k2-virtual-end button")).not.toBeNull();
      expect([...dom.document.querySelectorAll("button")].some((button) => button.textContent?.includes("Load more"))).toBe(false);
      expect(dom.document.querySelector(".nb-vhead .nb-otabs em")?.textContent).toBe("21");
    } finally {
      dispose();
      dom.cleanup();
    }
  });
});

describe("version history restore", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  const { VersionsWorkspace, rememberRestoredVersion, showRestoredVersionNotice, toast } = loaded!;
  const originalFetch = globalThis.fetch;
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const path = "/api/notebooks/Book01/notes/Note01/versions/Version01";
  const messages = {
    versionRestored: "Version restored",
    undo: "Undo",
    restoreUndone: "Restore undone",
    restoreFailed: "Failed to restore content",
  };
  let dom: DomTestHarness;
  let dispose: (() => void) | undefined;
  let requests: Request[];
  let respond: (request: Request) => Promise<Response>;

  beforeEach(() => {
    dom = createDomTestHarness();
    delegateEvents(["click"], dom.document);
    // The page keeps the chosen version in its own address.
    dom.window.history.replaceState(null, "", buildVersionsUrl("Book01", "Note01"));
    Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: dom.window.sessionStorage });
    // The harness binds browser globals one by one; v2 toasts walk their text, menus and links read these too.
    for (const name of PAGE_GLOBALS) Object.defineProperty(globalThis, name, { configurable: true, value: Reflect.get(dom.window, name) });
    swapPage.mockClear();
    requests = [];
    respond = async () => Response.json({ contentMd: "Saved content", yjsSnapshot: "" });
    globalThis.fetch = Object.assign(
      (input: string | URL | Request, init?: RequestInit) => {
        const request = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
        requests.push(request);
        return respond(request);
      },
      { preconnect: originalFetch.preconnect },
    );
  });
  afterEach(() => {
    toast.dismissAll();
    dispose?.();
    dispose = undefined;
    globalThis.fetch = originalFetch;
    if (originalStorage) Object.defineProperty(globalThis, "sessionStorage", originalStorage);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
    for (const name of PAGE_GLOBALS) Reflect.deleteProperty(globalThis, name);
    dom.cleanup();
  });

  const saved = (id: string, createdAt: string): NoteVersion => ({ id, noteId: "Note01", createdBy: null, createdAt });
  const only = [saved("Version01", "2026-08-11T10:00:00.000Z")];
  /**
   * The version history, with Version01 open as the address says (`?version=Version01`), or none open. The note has one
   * version unless `versions` says otherwise.
   */
  const mount = (
    isLocked = false,
    open: string | null = "Version01",
    initialComparison?: string,
    sidebarFilter: SidebarFilter = {},
    versions: NoteVersion[] = only,
  ) => {
    dispose = render(
      () =>
        createComponent(VersionsWorkspace, {
          ctx: { ...ctx, sidebarFilter },
          noteId: "Note01",
          noteTitle: "Runbook",
          isLocked,
          currentContentMd: "Current",
          dateConfig: { locale: "en", timeZone: "UTC" },
          initialVersions: versions,
          initialTotal: versions.length,
          initialVersionId: open,
          initialComparison,
        }),
      dom.root,
    );
  };
  const button = (label: string) =>
    Array.from(dom.root.querySelectorAll<HTMLButtonElement>("button")).find((element) => element.textContent?.trim() === label);
  const primary = () => button("Restore this version");
  const select = async () => {
    await waitFor(() => dom.root.querySelector("article")?.textContent?.trim() === "Saved content");
  };
  const openToasts = () => Array.from(dom.document.querySelectorAll<HTMLElement>("[data-k2b-toast]:not([data-closing])"));
  const hasToast = (message: string, variant: "error" | "success") =>
    openToasts().some(
      (element) =>
        element.dataset.tone === (variant === "error" ? "danger" : "success") &&
        element.querySelector(".k2b-toast__description")?.textContent === message,
    );
  const posts = () => requests.filter((request) => request.method === "POST");

  test("restores the selected version, keeps the action busy until it resolves, and carries Undo to the note", async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    respond = async (request) => (request.method === "POST" ? pending : Response.json({ contentMd: "Saved content", yjsSnapshot: "" }));
    mount();
    await select();
    expect(primary()!.disabled).toBe(false);
    primary()!.click();
    await waitFor(() => posts().length === 1);
    expect(new URL(posts()[0]!.url).pathname).toBe(`${path}/restore`);
    expect(posts()[0]!.method).toBe("POST");
    expect(await posts()[0]!.text()).toBe("");
    // busy, so a second press does nothing, and the copy waits too
    expect(primary()!.getAttribute("aria-busy")).toBe("true");
    primary()!.click();
    expect(button("As new note")!.disabled).toBe(true);
    expect(posts()).toHaveLength(1);
    expect(swapPage).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("notebooks.restoredVersion")).toBeNull();
    release(Response.json({ note: { id: "Note01" }, changed: true, previousVersionId: "Previous01", versionId: "Version01" }));
    await waitFor(() => swapPage.mock.calls.length === 1);
    expect(sessionStorage.getItem("notebooks.restoredVersion")).toBe("Note01 Previous01");
    expect(swapPage).toHaveBeenCalledWith(buildNoteUrl("Book01", "Note01", "write"));
  });

  test("a denied restore shows the server error and enables the action again without navigating", async () => {
    respond = async (request) =>
      request.method === "POST"
        ? Response.json({ message: "Cannot restore locked note" }, { status: 403 })
        : Response.json({ contentMd: "Saved content", yjsSnapshot: "" });
    mount();
    await select();
    primary()!.click();
    await waitFor(
      () => toasts(dom.document).some((text) => text.includes("Cannot restore locked note")) && !primary()!.hasAttribute("aria-busy"),
    );
    expect(primary()!.disabled).toBe(false);
    expect(posts().map((request) => new URL(request.url).pathname)).toEqual([`${path}/restore`]);
    expect(primary()!.hasAttribute("aria-busy")).toBe(false);
    expect(swapPage).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("notebooks.restoredVersion")).toBeNull();
  });

  test("As new note, beside the main action as in the mockup, restores a copy and navigates to its note", async () => {
    respond = async (request) =>
      request.method === "POST" ? Response.json({ id: "Copy01" }) : Response.json({ contentMd: "Saved content", yjsSnapshot: "" });
    mount();
    await select();
    // framed (secondary) beside the primary; the one-entry menu it stood in is gone
    expect(button("As new note")!.dataset.variant).toBeUndefined();
    expect(dom.root.querySelector('button[aria-label="More restore options"]')).toBeNull();
    button("As new note")!.click();
    await waitFor(() => swapPage.mock.calls.length === 1);
    expect(posts().map((request) => ({ path: new URL(request.url).pathname, method: request.method }))).toEqual([
      { path: `${path}/copy`, method: "POST" },
    ]);
    expect(swapPage).toHaveBeenCalledWith(buildNoteUrl("Book01", "Copy01"));
    expect(sessionStorage.getItem("notebooks.restoredVersion")).toBeNull();
  });

  test("a locked note offers only the secondary copy action", async () => {
    respond = async (request) =>
      request.method === "POST" ? Response.json({ id: "Copy01" }) : Response.json({ contentMd: "Saved content", yjsSnapshot: "" });
    mount(true);
    await select();
    expect(primary()).toBeUndefined();
    expect(dom.root.querySelector('button[aria-label="More restore options"]')).toBeNull();
    expect(dom.root.textContent).toContain("Locked");
    // framed (secondary), the way a second deed looks
    expect(button("As new note")!.dataset.variant).toBeUndefined();
    expect(button("As new note")!.disabled).toBe(false);
    button("As new note")!.click();
    await waitFor(() => swapPage.mock.calls.length === 1);
    expect(posts().map((request) => new URL(request.url).pathname)).toEqual([`${path}/copy`]);
    expect(swapPage).toHaveBeenCalledWith(buildNoteUrl("Book01", "Copy01"));
  });

  describe("the comparison", () => {
    const PAGE_100 = "100";
    /** The newest 100 hold an older version that the paged list (only Version01) has not loaded. */
    const hundred = () =>
      Response.json({
        data: [
          { id: "Version01", noteId: "Note01", createdBy: null, createdAt: "2026-08-11T10:00:00.000Z" },
          { id: "Older01", noteId: "Note01", createdBy: null, createdAt: "2026-07-01T10:00:00.000Z" },
        ],
        pagination: { page: 1, per_page: 100, total: 2, total_pages: 1, has_next: false },
      });
    const content = (url: URL) =>
      Response.json({
        createdAt: url.pathname.includes("/Older01/") ? "2026-07-01T10:00:00.000Z" : "2026-08-11T10:00:00.000Z",
        contentMd: url.pathname.includes("/Older01/") ? "Old line" : "Saved content",
        yjsSnapshot: "",
      });
    const hundredRequests = () => requests.filter((request) => new URL(request.url).searchParams.get("per_page") === PAGE_100);
    /** The open comparison menu's entries: radios for the versions, and plain entries after them. */
    const openMenu = async () => {
      button("Change")!.click();
      await waitFor(() =>
        [...dom.document.querySelectorAll('[role="menuitemradio"]')].some((entry) => entry.textContent?.includes("Current note")),
      );
      const live = [...dom.document.querySelectorAll('[role="menuitemradio"]')].find((entry) =>
        entry.textContent?.includes("Current note"),
      )!;
      return live.closest<HTMLElement>('[role="menu"]')!;
    };
    const radios = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];

    test("a comparison from the address stays oldest first while the newest 100 load and omit both versions", async () => {
      const list = Promise.withResolvers<Response>();
      respond = async (request) => {
        const url = new URL(request.url);
        return url.pathname.endsWith("/versions") ? list.promise : content(url);
      };
      mount(false, "Saved02", "Older01");
      await waitFor(() => !!dom.root.querySelector('[data-diff="removed"]'));
      const checkOrder = () => {
        expect(dom.root.querySelector('[data-diff="removed"]')?.textContent).toContain("Old line");
        expect(dom.root.querySelector('[data-diff="added"]')?.textContent).toContain("Saved content");
        expect(dom.root.textContent).not.toContain("Unknown version");
      };
      checkOrder();
      list.resolve(Response.json({ data: [] }));
      await flush();
      checkOrder();
    });

    test("reaches a version of the newest 100 that the list has not loaded, and compares with it", async () => {
      respond = async (request) => {
        const url = new URL(request.url);
        return url.pathname.endsWith("/versions") ? hundred() : content(url);
      };
      mount();
      await select();
      button("Changes")!.click();
      await waitFor(() => hundredRequests().length === 1);
      const list = new URL(hundredRequests()[0]!.url);
      expect(list.pathname).toBe("/api/notebooks/Book01/notes/Note01/versions");
      expect(list.searchParams.get("page")).toBe("1");
      const menu = await openMenu();
      // the live note and the older version; the open one is not offered against itself
      const entries = radios(menu).map((entry) => entry.textContent ?? "");
      expect(entries).toHaveLength(2);
      expect(entries[0]).toContain("Current note");
      expect(entries[1]).toContain("2026");
      radios(menu)[1]!.click();
      const graph = dom.root.querySelector<HTMLAnchorElement>('a[href*="mode=graph"]');
      expect(new URL(graph!.href).searchParams.get("back")).toBe(
        `${buildVersionsUrl("Book01", "Note01")}&version=Version01&compare=Older01`,
      );
      expect(dom.window.location.search).toContain("compare=Older01");
      // older first: the older version's line was removed, the open version's line added
      await waitFor(() => dom.root.textContent?.includes("Old line") ?? false);
      expect(dom.root.textContent).toContain("+1 −1");
      expect(dom.root.querySelector('[data-diff="removed"]')?.textContent).toContain("Old line");
      expect(dom.root.querySelector('[data-diff="added"]')?.textContent).toContain("Saved content");
    });

    test("the sidebar's filter stays in the address between the content, the changes and another comparison", async () => {
      respond = async (request) => {
        const url = new URL(request.url);
        if (url.pathname.endsWith("/tree/list")) return Response.json({ total: 0, offset: 0, items: [] });
        return url.pathname.endsWith("/versions") ? hundred() : content(url);
      };
      dom.window.history.replaceState(null, "", `${buildVersionsUrl("Book01", "Note01", "Version01")}&view=tag&tag=guide`);
      mount(false, "Version01", undefined, { view: "tag", tag: "guide" });
      await select();
      const address = () => Object.fromEntries(new URLSearchParams(dom.window.location.search));
      const open = { mode: "versions", version: "Version01", view: "tag", tag: "guide" };
      button("Changes")!.click();
      expect(address()).toEqual({ ...open, compare: "__current__" });
      await waitFor(() => hundredRequests().length === 1);
      await flush();
      radios(await openMenu())[1]!.click();
      expect(address()).toEqual({ ...open, compare: "Older01" });
      button("Content")!.click();
      expect(address()).toEqual(open);
      const list = dom.root.querySelector<HTMLAnchorElement>('.nb-otabs a[aria-current="page"]')!;
      expect(Object.fromEntries(new URL(list.href, "http://localhost").searchParams)).toEqual({
        mode: "versions",
        view: "tag",
        tag: "guide",
      });
      await dom.settlePopupTimers();
    });

    test("a failed load says so in the menu, and Retry brings the versions", async () => {
      let fail = true;
      respond = async (request) => {
        const url = new URL(request.url);
        if (!url.pathname.endsWith("/versions")) return content(url);
        return fail ? Response.json({ message: "Unavailable" }, { status: 503 }) : hundred();
      };
      mount();
      await select();
      button("Changes")!.click();
      await waitFor(() => hundredRequests().length === 1);
      await flush();
      let menu = await openMenu();
      // the live note stays to choose, and the failure stands after it with its retry
      expect(radios(menu)).toHaveLength(1);
      const entries = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      expect(entries.map((entry) => entry.textContent?.trim())).toEqual(["Failed to load saved versions.", "Retry"]);
      expect(entries[0]!.getAttribute("aria-disabled")).toBe("true");
      fail = false;
      entries[1]!.click();
      await waitFor(() => hundredRequests().length === 2);
      await flush();
      menu = await openMenu();
      expect(radios(menu)).toHaveLength(2);
      // the version Retry brought in can be compared with
      radios(menu)[1]!.click();
      await waitFor(() => dom.root.textContent?.includes("Old line") ?? false);
      expect(dom.root.textContent).toContain("+1 −1");
    });

    test("switching between Content and Changes loads the 100 once", async () => {
      respond = async (request) => {
        const url = new URL(request.url);
        return url.pathname.endsWith("/versions") ? hundred() : content(url);
      };
      mount();
      await select();
      button("Changes")!.click();
      await waitFor(() => hundredRequests().length === 1);
      button("Content")!.click();
      await flush();
      button("Changes")!.click();
      await flush();
      await flush();
      expect(hundredRequests()).toHaveLength(1);
    });
  });

  test("a version opens from its row into the address, and back closes it", async () => {
    mount(false, null, undefined, {}, [...only, saved("Version02", "2026-08-10T10:00:00.000Z")]);
    expect(dom.root.querySelector("article")).toBeNull();
    // the shared nothing-chosen place: its motif and one sentence, no text of the app's own
    const place = dom.root.querySelector("[data-detail-empty]")!;
    expect(place.querySelector("svg.k2-ill")?.getAttribute("data-name")).toBe("preview");
    expect(place.textContent?.trim()).toBe("Nothing selected");
    dom.root.querySelector<HTMLAnchorElement>(".nb-versions .k2-event a.k2-row-open")!.click();
    await select();
    expect(`${dom.window.location.pathname}${dom.window.location.search}`).toBe(
      `${buildVersionsUrl("Book01", "Note01")}&version=Version01`,
    );
    dom.window.history.back();
    await waitFor(() => !dom.root.querySelector("article"));
    expect(dom.window.location.search).not.toContain("version=");
  });

  test("the only version opens by itself without touching the address, until a view of it is chosen", async () => {
    const address = () => `${dom.window.location.pathname}${dom.window.location.search}`;
    const list = buildVersionsUrl("Book01", "Note01");
    mount(false, null);
    // from the first picture on: nothing asks to choose a version
    const detail = () => dom.root.querySelector('[data-k2-part="Pane"][data-detail]')!;
    expect(detail().hasAttribute("data-detail-default")).toBe(true);
    expect(dom.root.querySelector("[data-detail-empty]")).toBeNull();
    await select();
    expect(address()).toBe(list);
    button("Changes")!.click();
    await waitFor(() => address() !== list);
    expect(new URLSearchParams(dom.window.location.search).get("version")).toBe("Version01");
    expect(detail().hasAttribute("data-detail-default")).toBe(false);
  });

  test("a note without a version says so in a title and one sentence over the whole width", () => {
    mount(false, null, undefined, {}, []);
    const empty = dom.root.querySelector('[data-k2-part="Empty"]')!;
    expect(empty.querySelector("svg.k2-ill")?.getAttribute("data-name")).toBe("welcome");
    expect(empty.querySelector("h2")?.textContent).toBe("No versions yet");
    expect(empty.querySelector(".k2-state-text")?.textContent).toBe("They are saved automatically when someone edits the note.");
    expect(dom.root.querySelector("[data-detail-empty], [data-detail]")).toBeNull();
  });

  test("the restored notice appears once and Undo restores the previous version", async () => {
    respond = async () => Response.json({ note: { id: "Note01" }, changed: true, previousVersionId: "Version01", versionId: "Previous01" });
    rememberRestoredVersion("Note01", "Previous01");
    showRestoredVersionNotice({ notebookId: "Book01", noteId: "Note01", t: messages });
    expect(hasToast("Version restored", "success")).toBe(true);
    expect(sessionStorage.getItem("notebooks.restoredVersion")).toBeNull();
    const before = openToasts();
    showRestoredVersionNotice({ notebookId: "Book01", noteId: "Note01", t: messages });
    expect(openToasts()).toEqual(before);
    const undo = Array.from(dom.document.querySelectorAll<HTMLButtonElement>(".k2b-toast__action")).find(
      (element) => element.textContent === "Undo" && !element.closest("[data-closing]"),
    );
    expect(undo).toBeDefined();
    undo!.click();
    undo!.click();
    expect(hasToast("Version restored", "success")).toBe(false);
    await waitFor(() => hasToast("Restore undone", "success"));
    expect(posts().map((request) => ({ path: new URL(request.url).pathname, method: request.method }))).toEqual([
      { path: "/api/notebooks/Book01/notes/Note01/versions/Previous01/restore", method: "POST" },
    ]);
    expect(await posts()[0]!.text()).toBe("");
    expect(swapPage).not.toHaveBeenCalled();
  });

  test("a restored notice does not appear on another note", () => {
    rememberRestoredVersion("Note01", "Previous01");
    showRestoredVersionNotice({ notebookId: "Book01", noteId: "Other01", t: messages });
    expect(openToasts()).toEqual([]);
    expect(posts()).toEqual([]);
  });

  test("Undo reports a server error instead of confirming a failed restore", async () => {
    respond = async () => Response.json({ message: "Cannot restore locked note" }, { status: 403 });
    rememberRestoredVersion("Note01", "Previous01");
    showRestoredVersionNotice({ notebookId: "Book01", noteId: "Note01", t: messages });
    const undo = Array.from(dom.document.querySelectorAll<HTMLButtonElement>(".k2b-toast__action")).find(
      (element) => element.textContent === "Undo" && !element.closest("[data-closing]"),
    );
    undo!.click();
    await waitFor(() => hasToast("Cannot restore locked note", "error"));
    expect(hasToast("Restore undone", "success")).toBe(false);
    expect(posts().map((request) => new URL(request.url).pathname)).toEqual([
      "/api/notebooks/Book01/notes/Note01/versions/Previous01/restore",
    ]);
    expect(swapPage).not.toHaveBeenCalled();
  });
});
