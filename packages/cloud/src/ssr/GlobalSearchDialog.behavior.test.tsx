import { describe, expect, test } from "bun:test";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
};

const waitFor = async (condition: () => boolean, label: string) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const searchResponse = (title: string) =>
  Response.json({
    query: title.toLowerCase(),
    count: 1,
    apps: [{ id: "notebooks", name: "Notebooks", icon: "ti ti-notebook" }],
    items: [
      {
        appId: "notebooks",
        appName: "Notebooks",
        appIcon: "ti ti-notebook",
        readable: true,
        ref: { type: "notebooks.note", id: title.toLowerCase() },
        title,
        href: `/app/notebooks/${title.toLowerCase()}`,
        preview: `${title} preview`,
      },
    ],
  });

const commandCatalogResponse = () => Response.json({ protocolVersion: 2, apps: [], page: { hasMore: false } });

const catalogResponse = () =>
  Response.json({
    query: "",
    count: 0,
    apps: [{ id: "notebooks", name: "Notebooks", icon: "ti ti-notebook" }],
    items: [],
  });

test("context commands replace their catalog entry and expose only the active shortcut", async () => {
  if (isServer) return;
  const dom = createDomTestHarness();
  const originalFetch = globalThis.fetch;
  const command = {
    localId: "note.compose",
    title: "New note",
    description: "Choose a notebook",
    keywords: [],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    path: "/app/notebooks",
  };
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) =>
      String(input).includes("/capabilities/v1/catalog")
        ? Response.json({
            protocolVersion: 2,
            apps: [
              {
                appId: "notebooks",
                appName: "Notebooks",
                appDescription: "",
                appIcon: "ti ti-notebook",
                manifest: {
                  protocolVersion: 2,
                  appId: "notebooks",
                  manifestHash: "0".repeat(64),
                  types: [],
                  queries: [],
                  actions: [],
                  commands: [command, { ...command, localId: "other", title: "Another action" }],
                },
              },
            ],
            page: { hasMore: false },
          })
        : catalogResponse(),
    { preconnect: originalFetch.preconnect },
  );
  // The palette offers Commands only from apps in the person's navigation, which the layout renders as shell data.
  const shell = dom.document.createElement("script");
  shell.id = "cloud-shell-data";
  shell.type = "application/json";
  shell.textContent = JSON.stringify({ apps: [{ id: "notebooks" }] });
  dom.document.body.append(shell);
  const { registerContextAwareCommand } = await import("../browser/command-bridge");
  const remove = registerContextAwareCommand({
    id: "notebooks.note.compose",
    title: "New note",
    description: "Daily Journal",
    shortcut: "ctrl+alt+n",
    action: () => {},
  });
  const { default: GlobalSearchDialog } = await import("./GlobalSearchDialog");
  delegateEvents(["input", "click", "keydown"]);
  const dispose = render(() => <GlobalSearchDialog close={() => {}} />, dom.root);
  try {
    const input = dom.root.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.value = ">";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => dom.root.textContent?.includes("Another action") ?? false, "catalog commands");
    const notes = () => Array.from(dom.root.querySelectorAll('[role="option"]')).filter((row) => row.textContent?.includes("New note"));
    expect(notes()).toHaveLength(1);
    expect(notes()[0]?.textContent).toContain("Daily Journal");
    expect(notes()[0]?.querySelector("kbd")?.textContent).toContain("N");
    remove();
    await waitFor(() => notes()[0]?.textContent?.includes("Choose a notebook") ?? false, "global command after context cleanup");
    expect(notes()).toHaveLength(1);
    expect(notes()[0]?.querySelector("kbd")).toBeNull();
  } finally {
    dispose();
    remove();
    globalThis.fetch = originalFetch;
    dom.cleanup();
  }
});

describe("GlobalSearchDialog query lifecycle", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  test("keeps last-good results during refresh and renders one loading indicator", async () => {
    const dom = createDomTestHarness();
    const originalFetch = globalThis.fetch;
    const requests: Array<{ signal: AbortSignal; response: ReturnType<typeof deferred<Response>> }> = [];
    globalThis.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
      if (String(_input).includes("/capabilities/v1/catalog")) return Promise.resolve(commandCatalogResponse());
      // The preview of the active hit asks its reader; without a view the search facts stay.
      if (String(_input).includes("/api/search/preview")) return Promise.resolve(Response.json({ view: null }));
      // nothing opened recently: the empty search lists actions only
      if (String(_input).includes("/api/search/recent")) return Promise.resolve(Response.json({ items: [] }));
      const response = deferred<Response>();
      requests.push({ signal: init?.signal as AbortSignal, response });
      return response.promise;
    }) as typeof fetch;

    const { default: GlobalSearchDialog } = await import("./GlobalSearchDialog");
    delegateEvents(["input", "click", "keydown"]);
    const dispose = render(() => <GlobalSearchDialog close={() => {}} />, dom.root);

    try {
      const input = dom.root.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      await waitFor(() => requests.length === 1, "the app catalog request");
      // without a query the filters say where one can search; the apps hold their place while the catalog loads
      const filters = dom.root.querySelector(".gs-fl")!;
      expect(filters.querySelector(".gs-lab")?.textContent).toBe("Search in");
      expect(filters.querySelectorAll(".gs-chip-skeleton")).toHaveLength(4);
      requests[0]!.response.resolve(catalogResponse());
      await waitFor(() => !filters.querySelector(".gs-chip-skeleton"), "catalog placeholders to clear");
      expect(Array.from(filters.querySelectorAll("button")).map((button) => button.textContent)).toEqual(["Notebooks"]);
      expect(dom.root.querySelector(".gs-fl")).toBe(filters);

      input.value = "alpha";
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }) as unknown as Event);
      await waitFor(() => requests.length === 2, "the first debounced search");
      requests[1]!.response.resolve(searchResponse("Alpha"));
      await waitFor(() => dom.root.textContent?.includes("Alpha preview") ?? false, "the first result");

      input.value = "beta";
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }) as unknown as Event);
      await waitFor(() => requests.length === 3, "the refreshed search");

      expect(dom.root.textContent).toContain("Alpha preview");
      // one loading sign, at the end of the input's line, where it always holds its place
      const spinners = dom.root.querySelectorAll(".gs-spin.is-on");
      expect(spinners).toHaveLength(1);
      expect(spinners[0]?.parentElement?.getAttribute("data-k2-part")).toBe("SearchHead");
      expect(spinners[0]?.getAttribute("role")).toBe("status");

      requests[2]!.response.resolve(searchResponse("Beta"));
      await waitFor(() => dom.root.textContent?.includes("Beta preview") ?? false, "the refreshed result");
      expect(dom.root.textContent).not.toContain("Alpha preview");
      await waitFor(() => !dom.root.querySelector(".gs-spin.is-on"), "the loading sign to go");
    } finally {
      dispose();
      globalThis.fetch = originalFetch;
      dom.cleanup();
    }
  });
});

test("Shift+Mod+Enter and a modified click open a new tab without losing the current search", async () => {
  if (isServer) return;
  const dom = createDomTestHarness();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL) =>
      Promise.resolve(String(input).includes("/capabilities/v1/catalog") ? commandCatalogResponse() : searchResponse("Alpha")),
    { preconnect: originalFetch.preconnect },
  );
  const opened: unknown[][] = [];
  dom.window.open = (...args) => {
    opened.push(args);
    return null;
  };
  let closed = 0;
  const { default: GlobalSearchDialog } = await import("./GlobalSearchDialog");
  delegateEvents(["input", "click", "dblclick", "keydown"]);
  const dispose = render(() => <GlobalSearchDialog close={() => closed++} />, dom.root);
  try {
    const input = dom.root.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.value = "alpha";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => !!dom.root.querySelector('[role="option"]') && !dom.root.querySelector(".gs-spin.is-on"), "fresh results");
    for (const modifier of ["metaKey", "ctrlKey"]) {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, [modifier]: true, bubbles: true, cancelable: true }),
      );
    }
    const row = dom.root.querySelector<HTMLElement>('[role="option"]')!;
    row.dispatchEvent(new MouseEvent("click", { ctrlKey: true, bubbles: true }));
    row.dispatchEvent(new MouseEvent("dblclick", { metaKey: true, bubbles: true }));
    expect(opened).toEqual(Array.from({ length: 4 }, () => ["/app/notebooks/alpha", "_blank", "noopener,noreferrer"]));
    expect(closed).toBe(0);
    expect(input.value).toBe("alpha");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => closed === 1, "normal navigation to close search");
    expect(closed).toBe(1);
  } finally {
    dispose();
    globalThis.fetch = originalFetch;
    dom.cleanup();
  }
});

test("navigation failure preserves the search; retry waits for the handler and ignores duplicate clicks", async () => {
  if (isServer) return;
  const dom = createDomTestHarness();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) =>
      String(input).includes("/capabilities/v1/catalog") ? commandCatalogResponse() : searchResponse("Alpha"),
    { preconnect: originalFetch.preconnect },
  );
  const { registerSearchNavigation } = await import("../browser/search-navigation");
  const { default: GlobalSearchDialog } = await import("./GlobalSearchDialog");
  let calls = 0;
  let finish!: (value: boolean) => void;
  const stop = registerSearchNavigation(async () => {
    if (++calls === 1) throw new Error("Unsaved content could not be stored");
    return new Promise<boolean>((resolve) => {
      finish = resolve;
    });
  });
  let closed = 0;
  delegateEvents(["input", "click", "dblclick", "keydown"]);
  const dispose = render(() => <GlobalSearchDialog close={() => closed++} />, dom.root);
  try {
    const input = dom.root.querySelector<HTMLInputElement>("input")!;
    input.value = "alpha";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => Boolean(dom.root.querySelector('[role="option"][aria-disabled="false"]')), "result");
    const row = dom.root.querySelector<HTMLElement>('[role="option"]')!;
    // a click selects the hit; a double click opens it
    row.click();
    expect(calls).toBe(0);
    const open = () => row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    open();
    await waitFor(() => Boolean(dom.root.querySelector('[role="alert"]')), "navigation error");
    expect(closed).toBe(0);
    expect(input.value).toBe("alpha");
    open();
    open();
    await Promise.resolve();
    expect(calls).toBe(2);
    expect(closed).toBe(0);
    finish(true);
    await waitFor(() => closed === 1, "navigation completes");
  } finally {
    stop();
    dispose();
    globalThis.fetch = originalFetch;
    dom.cleanup();
  }
});

test("Command new-tab launch reserves a tab before resolution and preserves the palette", async () => {
  if (isServer) return;
  const dom = createDomTestHarness();
  const originalFetch = globalThis.fetch;
  const resolution = deferred<Response>();
  globalThis.fetch = Object.assign(
    (input: RequestInfo | URL) => {
      if (String(input).includes("/capabilities/v1/commands/")) return resolution.promise;
      return Promise.resolve(String(input).includes("/capabilities/v1/catalog") ? commandCatalogResponse() : catalogResponse());
    },
    { preconnect: originalFetch.preconnect },
  );
  const opened: unknown[][] = [];
  const destinations: string[] = [];
  const target = { opener: {}, location: { replace: (href: string) => destinations.push(href) }, close: () => {} };
  dom.window.open = (...args) => {
    opened.push(args);
    return target as unknown as ReturnType<typeof dom.window.open>;
  };
  const { registerContextAwareCommand } = await import("../browser/command-bridge");
  const remove = registerContextAwareCommand({
    id: "compose.current",
    title: "Compose for current item",
    description: "Open the form.",
    action: { command: "demo.compose", input: {} },
  });
  const { default: GlobalSearchDialog } = await import("./GlobalSearchDialog");
  let closed = 0;
  delegateEvents(["input", "click", "keydown"]);
  const dispose = render(() => <GlobalSearchDialog close={() => closed++} />, dom.root);
  try {
    await waitFor(() => Boolean(dom.root.querySelector('[role="option"]')), "context action");
    const input = dom.root.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, metaKey: true, bubbles: true, cancelable: true }));
    expect(opened).toEqual([["about:blank", "_blank"]]);
    expect(target.opener).toBeNull();
    expect(destinations).toEqual([]);
    resolution.resolve(Response.json({ href: "https://configured.example/app/demo?command=demo.compose" }));
    await waitFor(() => destinations.length === 1, "resolved Command link");
    expect(destinations).toEqual(["https://configured.example/app/demo?command=demo.compose"]);
    expect(closed).toBe(0);
  } finally {
    dispose();
    remove();
    globalThis.fetch = originalFetch;
    dom.cleanup();
  }
});

test("search actions replace scope and command text in place, keep focus and never open a tab", async () => {
  if (isServer) return;
  const dom = createDomTestHarness();
  const originalFetch = globalThis.fetch;
  const originalOpen = window.open;
  let opened = 0;
  window.open = () => {
    opened++;
    return null;
  };
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return String(input).includes("/capabilities/v1/catalog") ? commandCatalogResponse() : catalogResponse();
    },
    { preconnect: originalFetch.preconnect },
  );
  const { createSignal } = await import("solid-js");
  const { registerGlobalSearchHost } = await import("../browser/search-bridge");
  const { registerContextAwareCommand } = await import("../browser/commands");
  const { default: GlobalSearchDialog } = await import("./GlobalSearchDialog");
  const [request, setRequest] = createSignal<import("../browser/search-bridge").GlobalSearchOptions>({});
  const stopHost = registerGlobalSearchHost((options) => setRequest({ ...options }));
  const stopCommand = registerContextAwareCommand({
    id: "assistant.search",
    title: "Search chats",
    description: "Find chat content",
    action: { search: { scope: { ref: { type: "assistant.chat", id: "Chat01" }, label: "Planning" } } },
  });
  let closes = 0;
  delegateEvents(["input", "click", "keydown"]);
  const dispose = render(
    () => (
      <GlobalSearchDialog
        request={request()}
        close={() => {
          closes++;
        }}
      />
    ),
    dom.root,
  );
  try {
    const input = dom.root.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    input.focus();
    input.value = ">Search chats";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => Boolean(dom.root.querySelector('[role="option"]')), "search action");
    // a search action has no address: a new tab does nothing
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, ctrlKey: true, bubbles: true }));
    await Bun.sleep(10);
    expect(opened).toBe(0);
    expect(input.value).toBe(">Search chats");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitFor(() => input.value === "", "in-place scope switch");
    expect(closes).toBe(0);
    expect(dom.root.querySelector('input[role="combobox"]')).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(dom.root.querySelector(".gs-scope")?.textContent).toContain("Planning");
    await waitFor(() => requests.some((url) => url.includes("scope_id=Chat01")), "scoped request");
    dom.root.querySelector<HTMLButtonElement>(".gs-scope button")!.click();
    await waitFor(() => !dom.root.querySelector(".gs-scope"), "scope removed");
    expect(closes).toBe(0);
  } finally {
    dispose();
    stopCommand();
    stopHost();
    window.open = originalOpen;
    globalThis.fetch = originalFetch;
    dom.cleanup();
  }
});

test("empty palette favors the selected object and drops its actions when the object closes", async () => {
  if (isServer) return;
  const dom = createDomTestHarness();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => (String(input).includes("/capabilities/v1/catalog") ? commandCatalogResponse() : catalogResponse()),
    { preconnect: originalFetch.preconnect },
  );
  const { registerContextAwareCommand } = await import("../browser/command-bridge");
  const page = ["Search notebook", "New note", "Open overview"].map((title) =>
    registerContextAwareCommand({ id: title, title, description: "Page action", action: () => {} }),
  );
  const selection = registerContextAwareCommand({
    id: "selected",
    title: "Edit selected note",
    description: "Current note",
    scope: "selection",
    shortcut: "e",
    action: () => {},
  });
  const { default: GlobalSearchDialog } = await import("./GlobalSearchDialog");
  const dispose = render(() => <GlobalSearchDialog close={() => {}} />, dom.root);
  try {
    const rows = () => Array.from(dom.root.querySelectorAll('[role="option"]'));
    await waitFor(() => rows().length === 3, "three suggested actions");
    expect(rows()[0]?.textContent).toContain("Edit selected note");
    expect(rows()[0]?.querySelector("kbd")?.textContent).toBe("E");
    expect(rows().some((row) => row.textContent?.includes("Open overview"))).toBe(false);
    selection();
    await waitFor(() => rows()[0]?.textContent?.includes("Search notebook") ?? false, "page actions after selection closes");
    expect(rows().some((row) => row.textContent?.includes("Edit selected note"))).toBe(false);
  } finally {
    dispose();
    selection();
    page.forEach((stop) => stop());
    globalThis.fetch = originalFetch;
    dom.cleanup();
  }
});
