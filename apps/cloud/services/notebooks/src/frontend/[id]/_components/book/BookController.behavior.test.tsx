import { describe, expect, spyOn, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { publishedDetails } from "../../../../../../../../../scripts/fixtures/panel-references";
import { dispatchWorkspaceEvent } from "../sidebar/workspace-events";
import {
  answerBookState,
  BOOK_PAGER_EVENT,
  BOOK_SNAPSHOT_EVENT,
  type BookMetadata,
  type BookPagerDetail,
  type BookSnapshot,
  requestBookState,
} from "./book-state";

const initial: BookMetadata = {
  href: "/app/notebooks/book01/notes/note01?mode=book",
  title: "First",
  notebookName: "Handbook",
  selectedNoteId: "note01",
  hasNotes: false,
  tags: [],
  canWrite: true,
  locked: false,
  historyIncomplete: false,
  cursor: null,
  head: null,
};
const snapshot = (noteId: string, title = noteId): BookSnapshot => ({
  ...initial,
  href: `/app/notebooks/book01/notes/${noteId}?mode=book`,
  selectedNoteId: noteId,
  title,
  html: `<h1 id="heading">${title}</h1>`,
  head: null,
});
const flush = () => Bun.sleep(20);
// Exercise the event sent by the independently bundled Cloud layout.
const requestSearchNavigation = async (target: { href: string }) => {
  const detail: { target: { href: string }; handled?: Promise<boolean> } = { target };
  window.dispatchEvent(new CustomEvent("cloud.search.navigate", { detail }));
  return (await detail.handled) ?? false;
};

describe("Book controller", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  const mount = async (initialMode = "book", leaving = false) => {
    const dom = createDomTestHarness();
    const current = { ...initial, href: initial.href.replace("mode=book", `mode=${initialMode}`) };
    dom.window.history.replaceState({}, "", current.href);
    const globals = ["HTMLInputElement", "HTMLFormElement", "FormData", "CSS"] as const;
    const previous = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
    globals.forEach((key) => Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: dom.window[key] }));
    dom.root.innerHTML = `<div data-k2-workspace=""><div class="notebook-book-main"><span id="notebook-book-name">Handbook</span>
      <a id="second" href="/app/notebooks/book01/notes/note02?mode=book">Second</a>
      <a id="third" href="/app/notebooks/book01/notes/note03?mode=book">Third</a>
      <a id="toc" href="#heading">TOC</a>
      <a id="write" href="/app/notebooks/book01/notes/note01?mode=write">Write</a>
      <a id="notebook-root" href="/app/notebooks/book01?mode=book">Notebook home</a>
      <div id="notebook-book-history-warning" hidden>Incomplete history</div>
      <article id="notebook-book-content" tabindex="-1" data-print-region><h1 id="heading">First</h1></article><div id="controller"></div></div></div>`;
    const requests: Array<{ href: string; path: string; signal: AbortSignal | null | undefined; resolve: (value: Response) => void }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost");
        // Only the notebook's own requests count: once the preview code loaded, the page's file-provider discovery
        // asks the catalog when idle, at a moment no test controls.
        if (!url.pathname.startsWith("/api/notebooks/")) return Promise.resolve(new Response(null, { status: 404 }));
        return new Promise<Response>((resolve) =>
          requests.push({ href: url.searchParams.get("href")!, path: url.pathname, signal: init?.signal, resolve }),
        );
      },
      { preconnect: originalFetch.preconnect },
    );
    const { default: BookController } = await import("./BookController");
    const opening = leaving ? (await import("@k2b/ssr/nav")).beginNavigation() : undefined;
    const dispose = render(
      () => createComponent(BookController, { notebookId: "book01", initial: current, timeZone: "UTC" }),
      dom.root.querySelector("#controller")!,
    );
    return {
      dom,
      opening,
      requests,
      article: dom.root.querySelector<HTMLElement>("article")!,
      click: (id: string, options: MouseEventInit = {}) => {
        const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...options });
        dom.root.querySelector(`#${id}`)!.dispatchEvent(event);
        return event;
      },
      cleanup: () => {
        opening?.cancel();
        dispose();
        globalThis.fetch = originalFetch;
        globals.forEach((key, index) => {
          const descriptor = previous[index];
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        });
        dom.cleanup();
      },
    };
  };

  test("global search preserves book mode, awaits the loaded article and keeps failed navigation in place", async () => {
    const state = await mount();
    try {
      const first = requestSearchNavigation({ href: "/app/notebooks/book01/notes/note02" });
      await flush();
      expect(state.requests.at(-1)?.href).toBe("/app/notebooks/book01/notes/note02?mode=book");
      expect(state.dom.window.location.pathname).toContain("note01");
      state.requests.at(-1)!.resolve(Response.json(snapshot("note02", "Second")));
      await flush();
      expect(state.article.textContent).toBe("Second");
      expect(await first).toBe(true);
      expect(state.article.textContent).toBe("Second");
      expect(state.dom.window.location.search).toBe("?mode=book");
      const failed = requestSearchNavigation({ href: "/app/notebooks/book01/notes/note03" });
      const rejection = failed.catch((error: unknown) => error);
      await flush();
      state.requests.at(-1)!.resolve(new Response("Unavailable", { status: 503 }));
      await flush();
      expect(await rejection).toBeInstanceOf(Error);
      expect(state.article.textContent).toBe("Second");
      expect(state.dom.window.location.pathname).toContain("note02");
      expect(publishedDetails()).toEqual([{ type: "notebooks.note", id: "note02" }]);
      expect(await requestSearchNavigation({ href: "/app/tools" })).toBe(false);
    } finally {
      state.cleanup();
    }
  });

  test("preserves SSR HTML, loads only navigation targets, and rejects late responses", async () => {
    const app = await mount();
    try {
      await flush();
      expect(app.requests).toHaveLength(0);
      expect(app.article.textContent).toBe("First");
      expect(app.click("second").defaultPrevented).toBe(true);
      await flush();
      expect(app.requests).toHaveLength(1);
      expect(app.click("third").defaultPrevented).toBe(true);
      await flush();
      expect(app.requests).toHaveLength(2);
      expect(app.requests[0]!.signal?.aborted).toBe(true);
      app.requests[1]!.resolve(Response.json({ ...snapshot("note03", "Newest"), historyIncomplete: true }));
      await flush();
      expect(app.article.textContent).toBe("Newest");
      expect(app.article.hasAttribute("data-print-region")).toBe(true);
      expect(app.dom.root.querySelector<HTMLElement>("#notebook-book-history-warning")!.hidden).toBe(false);
      expect(app.dom.root.querySelector("#notebook-book-history-warning")!.hasAttribute("data-print-region")).toBe(true);
      expect(location.pathname).toEndWith("/note03");
      expect(publishedDetails()).toEqual([{ type: "notebooks.note", id: "note03" }]);
      expect(document.activeElement).toBe(app.article);
      app.requests[0]!.resolve(Response.json(snapshot("note02", "Obsolete")));
      await flush();
      expect(app.article.textContent).toBe("Newest");
      expect(location.pathname).toEndWith("/note03");
      expect(publishedDetails()).toEqual([{ type: "notebooks.note", id: "note03" }]);
      expect(app.dom.root.querySelector<HTMLElement>("#notebook-book-history-warning")!.hidden).toBe(false);
      app.click("second");
      await flush();
      app.requests[2]!.resolve(Response.json(snapshot("note02", "Complete note")));
      await flush();
      expect(app.dom.root.querySelector<HTMLElement>("#notebook-book-history-warning")!.hidden).toBe(true);
    } finally {
      app.cleanup();
    }
  });

  test("an island that mounts after the reader moved on shows the page open now", async () => {
    const app = await mount();
    const sent: BookMetadata[] = [];
    const onSnapshot = (event: Event) => sent.push((event as CustomEvent<BookMetadata>).detail);
    const place = (id: string | null, next: string): BookPagerDetail => ({
      selectedNoteId: id,
      pager: { previous: null, next: { id: next, title: next } },
    });
    // the navigation answers with the place it reads from its levels
    let navigation = place("note01", "note02");
    const stop = answerBookState(() => window.dispatchEvent(new CustomEvent(BOOK_PAGER_EVENT, { detail: navigation })));
    let dispose = () => {};
    try {
      // nothing happened yet, so nobody is told anything
      window.addEventListener(BOOK_SNAPSHOT_EVENT, onSnapshot);
      requestBookState();
      expect(sent).toEqual([]);
      app.click("second");
      await flush();
      app.requests.at(-1)!.resolve(Response.json(snapshot("note02", "Second")));
      await flush();
      navigation = place("note02", "note03");
      // both events are gone before the pager's code arrives; it starts from what the page opened with
      const { default: BookPager } = await import("./BookPager");
      const host = document.createElement("div");
      app.dom.root.append(host);
      dispose = render(() => createComponent(BookPager, { notebookId: "book01", initial: place("note01", "note02") }), host);
      await flush();
      expect(host.querySelector(".nb-book-pn-next")?.getAttribute("href")).toContain("/notes/note03");
      expect(sent.at(-1)?.selectedNoteId).toBe("note02");
    } finally {
      dispose();
      stop();
      window.removeEventListener(BOOK_SNAPSHOT_EVENT, onSnapshot);
      app.cleanup();
    }
  });

  test.each(["data-nav-document", 'rel="help EXTERNAL"', 'target="_blank"'])("leaves a link with %s to the browser", async (attributes) => {
    const app = await mount();
    try {
      app.article.innerHTML = `<a id="native" href="/app/notebooks/book01/notes/note02" ${attributes}><span id="label">Second</span></a>`;
      expect(app.click("label").defaultPrevented).toBe(false);
      await flush();
      expect(app.requests).toHaveLength(0);
    } finally {
      app.cleanup();
    }
  });

  test("keeps TOC, modified clicks and mode switches native", async () => {
    const app = await mount();
    try {
      expect(app.click("toc").defaultPrevented).toBe(false);
      expect(app.click("write").defaultPrevented).toBe(false);
      expect(app.click("notebook-root").defaultPrevented).toBe(false);
      expect(app.click("second", { ctrlKey: true }).defaultPrevented).toBe(false);
      await flush();
      expect(app.requests).toHaveLength(0);
    } finally {
      app.cleanup();
    }
  });

  test("opens a note link at its heading, and at the top when the note has no such heading", async () => {
    const app = await mount();
    try {
      const main = app.dom.root.querySelector<HTMLElement>(".notebook-book-main")!;
      const link = (id: string, href: string) => {
        const anchor = app.dom.document.createElement("a");
        anchor.id = id;
        anchor.href = href;
        main.append(anchor);
      };
      link("restore", "/app/notebooks/book01/notes/note02?mode=book#heading-restore");
      link("missing", "/app/notebooks/book01/notes/note03?mode=book#heading-missing");
      link("here-missing", "/app/notebooks/book01/notes/note03?mode=book#heading-gone");
      const scrolledTo: string[] = [];
      const scrollIntoView = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
        scrolledTo.push(this.id);
      });
      const scrollTo = spyOn(main, "scrollTo");
      try {
        expect(app.click("restore").defaultPrevented).toBe(true);
        await flush();
        app.requests.at(-1)!.resolve(
          Response.json({
            ...snapshot("note02", "Second"),
            html: '<h1 id="heading-second">Second</h1><h2 id="heading-restore">Restore</h2>',
          }),
        );
        await flush();
        expect(location.hash).toBe("#heading-restore");
        expect(scrolledTo).toEqual(["heading-restore"]);
        expect(scrollTo).not.toHaveBeenCalledWith(0, 0);

        expect(app.click("missing").defaultPrevented).toBe(true);
        await flush();
        app.requests.at(-1)!.resolve(Response.json(snapshot("note03", "Third")));
        await flush();
        expect(location.pathname).toEndWith("/note03");
        expect(publishedDetails()).toEqual([{ type: "notebooks.note", id: "note03" }]);
        expect(scrolledTo).toEqual(["heading-restore"]);
        expect(scrollTo).toHaveBeenLastCalledWith(0, 0);

        // Within the open note the browser follows the anchor; a heading the note lacks leaves the reader at the top.
        scrollTo.mockClear();
        expect(app.click("here-missing").defaultPrevented).toBe(false);
        expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
        expect(app.requests).toHaveLength(2);
      } finally {
        scrollIntoView.mockRestore();
        scrollTo.mockRestore();
      }
    } finally {
      app.cleanup();
    }
  });

  test("opens attachments in place in the Lightbox: a file and an image", async () => {
    const app = await mount();
    const { dialogCore } = await import("@k2b/ui");
    const content = "/api/notebooks/book01/attachments";
    app.article.innerHTML = `<p><a id="file" href="${content}/Att001/content?v=1">Floor plan</a></p>
      <p><a id="image" class="notebook-book-image-link" href="${content}/Att002/content?v=1"><img alt="Stage" src="${content}/Att002/content?v=1"></a></p>`;
    const lightboxes = () => document.querySelectorAll<HTMLDialogElement>("dialog.k2-lightbox");
    const close = () => lightboxes()[0]?.querySelector<HTMLButtonElement>("button[aria-label='Close']")?.click();
    try {
      expect(app.click("file").defaultPrevented).toBe(true);
      // The preview code loads on the first click; wait for it instead of guessing how long loading takes.
      for (let attempt = 0; attempt < 100 && app.requests.length === 0; attempt++) await flush();
      // The stored type decides the preview, so the click reads it instead of loading another Book page.
      expect(app.requests.map((request) => request.path)).toEqual([`${content}/Att001`]);
      app.requests[0]!.resolve(
        Response.json({ id: "Att001", filename: "Floor_plan.pdf", mimeType: "application/pdf", sizeBytes: 2048, kind: "file" }),
      );
      await flush();
      expect(lightboxes()[0]?.getAttribute("aria-label")).toBe("Floor_plan.pdf");
      close();
      await flush();
      expect(lightboxes()).toHaveLength(0);

      // A double click lands twice before the preview code has loaded, reads the image's stored type once and opens
      // one Lightbox.
      expect(app.click("image").defaultPrevented).toBe(true);
      expect(app.click("image").defaultPrevented).toBe(true);
      // The Lightbox read the PDF itself; only the lookups count here.
      const lookups = () => app.requests.filter((request) => !request.path.endsWith("/content"));
      for (let attempt = 0; attempt < 100 && lookups().length < 2; attempt++) await flush();
      expect(lookups().map((request) => request.path)).toEqual([`${content}/Att001`, `${content}/Att002`]);
      lookups()[1]!.resolve(Response.json({ id: "Att002", filename: "Stage.png", mimeType: "image/png", sizeBytes: 4096, kind: "image" }));
      await flush();
      expect(lightboxes()).toHaveLength(1);
      expect(lightboxes()[0]?.querySelector("img.k2-lightbox-image")?.getAttribute("src")).toBe(`${content}/Att002/content?v=1`);
      expect(lightboxes()[0]?.getAttribute("aria-label")).toBe("Stage.png");
      close();
      await flush();
      expect(location.pathname).toEndWith("/note01");
    } finally {
      while (dialogCore.isOpen()) dialogCore.close();
      app.cleanup();
    }
  });

  test.each([
    ['target="_blank"', ""],
    ["data-nav-document", ""],
    ["", 'formmethod="post"'],
    ["", 'formtarget="_blank"'],
    ["", 'name="download"'],
  ])("leaves a form with %s and a submitter with %s to the browser", async (attributes, overrides) => {
    const app = await mount();
    try {
      app.article.innerHTML = `<form action="/app/notebooks/book01/notes/note02" ${attributes}><button ${overrides}>Second</button></form>`;
      const form = app.article.querySelector("form")!;
      const event = Object.assign(new Event("submit", { bubbles: true, cancelable: true }), { submitter: form.querySelector("button") });
      form.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      await flush();
      expect(app.requests).toHaveLength(0);
    } finally {
      app.cleanup();
    }
  });

  test("loads GET forms of a note without a document navigation and restores popstate", async () => {
    const app = await mount();
    try {
      app.article.innerHTML =
        '<form method="get" action="/app/notebooks/book01/notes/note02"><input name="mode" value="book"><input name="blocks" value="3.2"></form>';
      const submit = new Event("submit", { bubbles: true, cancelable: true });
      app.article.querySelector("form")!.dispatchEvent(submit);
      expect(submit.defaultPrevented).toBe(true);
      await flush();
      expect(app.requests[0]!.href).toBe("/app/notebooks/book01/notes/note02?mode=book&blocks=3.2");
      app.requests[0]!.resolve(
        Response.json({
          ...snapshot("note02"),
          href: app.requests[0]!.href,
          html: "<h1>Query page 2</h1>",
        }),
      );
      await flush();
      expect(location.pathname).toEndWith("/notes/note02");
      expect(app.article.textContent).toBe("Query page 2");
      const state = { notebooksBookScroll: { top: 123, left: 0, windowX: 0, windowY: 0 } };
      history.replaceState(state, "", initial.href);
      const length = history.length;
      window.dispatchEvent(Object.assign(new Event("popstate"), { state }));
      await flush();
      app.requests[1]!.resolve(Response.json(snapshot("note01", "Restored")));
      await flush();
      expect(app.article.textContent).toBe("Restored");
      expect(history.length).toBe(length);
      expect(app.article.closest(".notebook-book-main")!.scrollTop).toBe(123);
    } finally {
      app.cleanup();
    }
  });

  test("retains readable content after a failed load and retries the selected destination", async () => {
    const app = await mount();
    try {
      app.click("second");
      await flush();
      app.requests[0]!.resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
      await flush();
      expect(app.article.textContent).toBe("First");
      expect(location.pathname).toEndWith("/note01");
      expect(app.dom.root.innerHTML).toContain("Retry");
      const retry = Array.from(app.dom.root.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
        button.textContent?.includes("Retry"),
      )!;
      expect(retry).toBeDefined();
      retry.click();
      await flush();
      expect(app.requests[1]!.href).toContain("note02");
      app.requests[1]!.resolve(Response.json(snapshot("note02", "Recovered")));
      await flush();
      expect(app.article.textContent).toBe("Recovered");
    } finally {
      app.cleanup();
    }
  });

  test("comments refresh the initial page, then only the page the reader moved to", async () => {
    const app = await mount();
    const comments = (noteId: string, cursor: string) =>
      dispatchWorkspaceEvent({ v: 1, type: "note.comments.changed", notebookId: "book01", noteId }, cursor);
    try {
      const first = comments("note01", "1-0");
      await flush();
      expect(app.requests).toHaveLength(1);
      expect(app.requests[0]!.href).toBe(initial.href);
      app.requests[0]!.resolve(Response.json(snapshot("note01")));
      await first;

      app.click("second");
      await flush();
      app.requests[1]!.resolve(Response.json(snapshot("note02")));
      await flush();
      await comments("note01", "2-0");
      expect(app.requests).toHaveLength(2);
      const second = comments("note02", "3-0");
      await flush();
      expect(app.requests[2]!.href).toBe(snapshot("note02").href);
      app.requests[2]!.resolve(Response.json(snapshot("note02", "Updated")));
      await second;
      expect(app.article.textContent).toBe("Updated");
    } finally {
      app.cleanup();
    }
  });

  test("acknowledges live events only after the refreshed article and metadata commit", async () => {
    const app = await mount();
    try {
      let metadata: BookMetadata | undefined;
      const onSnapshot = (event: Event) => {
        metadata = (event as CustomEvent<BookMetadata>).detail;
      };
      window.addEventListener(BOOK_SNAPSHOT_EVENT, onSnapshot);
      let covered = false;
      const coverage = dispatchWorkspaceEvent(
        { v: 1, type: "workspace.invalidated", notebookId: "book01", reason: "bulk", scopes: ["tree"] },
        "1-0",
      ).then(() => {
        covered = true;
      });
      await flush();
      expect(covered).toBe(false);
      expect(app.requests).toHaveLength(1);
      app.requests[0]!.resolve(Response.json({ ...snapshot("note01", "Live"), canWrite: false }));
      await coverage;
      expect(app.article.textContent).toBe("Live");
      expect(metadata?.canWrite).toBe(false);
      expect(location.pathname).toEndWith("/note01");
      window.removeEventListener(BOOK_SNAPSHOT_EVENT, onSnapshot);
    } finally {
      app.cleanup();
    }
  });

  test("while others write, what stands under the title keeps its element and the focus, and another note gets its own", async () => {
    const app = await mount();
    const { noteHeadOf } = await import("../head/note-head.fixture");
    const draw = async (noteId: string, markdown: string, html: string) => {
      app.requests.at(-1)!.resolve(Response.json({ ...snapshot(noteId), html, head: noteHeadOf(markdown) }));
      await flush();
    };
    const refresh = () =>
      void dispatchWorkspaceEvent({ v: 1, type: "workspace.invalidated", notebookId: "book01", reason: "bulk", scopes: ["tree"] }, "1-0");
    const under = () => app.article.querySelector<HTMLElement>('[data-nb-part="change"]')!;
    const tags = () => [...app.article.children].map((element) => element.localName);
    try {
      refresh();
      await flush();
      await draw("note01", "# Plan\n\nText", "<h1>Plan</h1><p>Text</p>");
      const button = under();
      button.focus();
      refresh();
      await flush();
      await draw("note01", "Plan\n\nText", "<p>Plan</p><p>Text</p>");
      expect(under() === button).toBe(true);
      expect((app.dom.document.activeElement as unknown) === button).toBe(true);
      expect(tags()).toEqual(["div", "p", "p"]);
      app.click("second");
      await flush();
      await draw("note02", "# Two", "<h1>Two</h1>");
      expect(under() === button).toBe(false);
      expect(tags()).toEqual(["h1", "div"]);
    } finally {
      app.cleanup();
    }
  });

  test("aborts pending work and ignores late replies after unmount", async () => {
    const app = await mount();
    app.click("second");
    await flush();
    const request = app.requests[0]!;
    app.cleanup();
    expect(request.signal?.aborted).toBe(true);
    request.resolve(Response.json(snapshot("note02", "Too late")));
    await flush();
    expect(app.article.textContent).toBe("First");
  });

  test("a chapter requested before Book mounts survives normalization of the reading mode", async () => {
    const app = await mount("write", true);
    try {
      expect(location.search).toBe("?mode=book");
      expect(app.opening?.signal.aborted).toBe(false);
      expect(app.requests).toHaveLength(0);
    } finally {
      app.cleanup();
    }
  });

  test("normalizes a forced Book entry URL before its first live refresh", async () => {
    const app = await mount("write");
    try {
      expect(location.search).toBe("?mode=book");
      const coverage = dispatchWorkspaceEvent(
        { v: 1, type: "workspace.invalidated", notebookId: "book01", reason: "bulk", scopes: ["tree"] },
        "1-0",
      );
      await flush();
      expect(app.requests[0]!.href).toBe(initial.href);
      app.requests[0]!.resolve(Response.json(snapshot("note01", "Current")));
      await coverage;
      expect(app.article.textContent).toBe("Current");
    } finally {
      app.cleanup();
    }
  });

  test("clears stale content and falls back to a document request when access or the note disappears", async () => {
    for (const status of [401, 403, 404]) {
      const app = await mount();
      const fallback = spyOn(window.location, "assign").mockImplementation(() => undefined);
      try {
        app.click("second");
        await flush();
        app.requests[0]!.resolve(Response.json({ message: "Unavailable" }, { status }));
        await flush();
        expect(app.article.textContent).toBe("");
        expect(app.article.hasAttribute("data-print-region")).toBe(false);
        expect(fallback).toHaveBeenCalledWith("http://localhost/app/notebooks/book01/notes/note02?mode=book");
      } finally {
        fallback.mockRestore();
        app.cleanup();
      }
    }
  });
});
