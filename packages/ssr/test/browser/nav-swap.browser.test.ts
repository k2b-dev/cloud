import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Window } from "happy-dom";
import { toJSON } from "seroval";
import { render } from "solid-js/web";
import { buildIslands } from "../../src/build";
import { islandIdFromFile } from "../../src/island-id";
import { disposeIslands, mount, mountIslands } from "../../src/mount";
import {
  beginNavigation,
  documentNavigate,
  installPageSwap,
  Link,
  listenPopState,
  navigate,
  navigateTo,
  refreshCurrentPath,
  swapPage,
} from "../../src/nav";
import { cancelPageSwap } from "../../src/nav-history";
import { makeTempRoot } from "../temp-root";

let root: string;
let prefix: string;
let id: string;
let brokenId: string;
let slowId: string;
/** A second slow entry: an evaluated module stays cached, so each test that waits on loading needs its own. */
let laterId: string;
let waitingId: string;
let hangingId: string;
let historyId: string;
let scrollId: string;
let previousLoadingSettings: { disableCSSFileLoading: boolean; handleDisabledFileLoadingAsSuccess: boolean };
let previousScrollY: PropertyDescriptor | undefined;
let uninstall = () => {};
const events: string[] = [];
const lifetime = (event: Event) => {
  if (event instanceof CustomEvent) events.push(event.detail);
};
const wrapper = (label: string, entry = id) =>
  `<solid-island data-id="${entry}"><!--ssr-props:${JSON.stringify(toJSON({ label }))}-->server ${label}</solid-island>`;
const html = (label = "old", content = wrapper(label)) => `<!doctype html><html><head>
  <title>${label}</title><link rel="stylesheet" href="/base.css">
  <script data-ssr-assets="${prefix}" data-ssr-preload="shared.js"></script></head><body>
  <div data-nav-shell="sig" data-nav-scope="/app" data-nav-attributes="data-mode data-obsolete" data-mode="${label}" ${label === "old" ? 'data-obsolete="yes"' : ""}>
  <nav><a href="/app/A">A</a><a href="/app/B">B</a></nav>
  <main data-nav-root class="${label}"><h1>${label}</h1>${content}</main></div></body></html>`;
const response = (body = html("new"), options: ResponseInit = {}, url = "https://example.test/app/new") => {
  const result = new Response(body, { headers: { "content-type": "text/html; charset=utf-8" }, ...options });
  Object.defineProperties(result, { url: { value: url }, redirected: { value: url !== "https://example.test/app/new" } });
  return result;
};
const deferredFetch = (ignoreAbort = false) => {
  const requests: { signal: AbortSignal; aborted: boolean; resolve: (response: Response) => void; reject: (error: Error) => void }[] = [];
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (...[_url, options]: Parameters<typeof fetch>) =>
        new Promise<Response>((resolve, reject) => {
          const signal = options!.signal!;
          const request = { signal, aborted: false, resolve, reject };
          signal.addEventListener(
            "abort",
            () => {
              request.aborted = true;
              if (!ignoreAbort) reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
          requests.push(request);
        }),
      { preconnect: fetch.preconnect },
    ),
  );
  return requests;
};
const click = (href: string, attributes = "", options: MouseEventInit = {}) => {
  const anchor = document.createElement("a");
  anchor.href = href;
  if (attributes) {
    const template = document.createElement("template");
    template.innerHTML = `<a ${attributes}></a>`;
    for (const attr of template.content.firstElementChild!.attributes) anchor.setAttribute(attr.name, attr.value);
  }
  document.body.append(anchor);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...options });
  anchor.dispatchEvent(event);
  anchor.remove();
  return event;
};
let assign: ReturnType<typeof spyOn<Location, "assign">>;
let replace: ReturnType<typeof spyOn<Location, "replace">>;
let report: ReturnType<typeof spyOn<Console, "error">>;
beforeAll(async () => {
  root = makeTempRoot(".ssr-nav-swap-");
  prefix = join(root, "_ssr");
  const file = join(root, "Page.island.tsx");
  // Island ids come from the file's path below its root, and every file of this runner shares one island registry: a
  // name another test file registers (island-errors has a working Broken) would count as loaded and skip this import.
  const broken = join(root, "SwapBroken.island.tsx");
  const slow = join(root, "Slow.island.tsx");
  writeFileSync(
    file,
    `import { onMount, onCleanup } from "solid-js";
    export default function Page(props) {
      onMount(() => {
        const listener = () => {};
        window.addEventListener("resize", listener);
        document.addEventListener("nav-probe", listener);
        window.dispatchEvent(new CustomEvent("nav-lifetime", {detail: "mount:" + props.label}));
        onCleanup(() => {
          window.removeEventListener("resize", listener);
          document.removeEventListener("nav-probe", listener);
          window.dispatchEvent(new CustomEvent("nav-lifetime", {detail: "cleanup:" + props.label}));
        });
      });
      return <b>{props.label}</b>;
    }`,
  );
  writeFileSync(broken, `throw new Error("entry evaluation failed"); export default () => <b>unreachable</b>;`);
  writeFileSync(
    slow,
    `await new Promise(resolve => {
    window.addEventListener("nav-module-release", resolve, { once: true });
    window.dispatchEvent(new Event("nav-module-loading"));
  }); export default () => <b>slow mounted</b>;`,
  );
  slowId = islandIdFromFile(slow, root);
  const later = join(root, "Later.island.tsx");
  writeFileSync(later, readFileSync(slow, "utf8"));
  laterId = islandIdFromFile(later, root);
  const waiting = join(root, "Waiting.island.tsx");
  writeFileSync(waiting, readFileSync(slow, "utf8"));
  waitingId = islandIdFromFile(waiting, root);
  const hanging = join(root, "Hanging.island.tsx");
  writeFileSync(hanging, readFileSync(slow, "utf8"));
  hangingId = islandIdFromFile(hanging, root);
  const history = join(root, "History.island.tsx");
  writeFileSync(
    history,
    `import { onMount } from "solid-js";
    export default function History() {
      onMount(() => window.history.replaceState({ island: 1 }, ""));
      return <b>island history</b>;
    }`,
  );
  historyId = islandIdFromFile(history, root);
  const scroll = join(root, "Scroll.island.tsx");
  writeFileSync(
    scroll,
    `export default function Scroll(props) {
      return <div data-scroll-preserve="list" style="height: 50px; overflow: auto"><div style="height: 500px">{props.label}</div></div>;
    }`,
  );
  scrollId = islandIdFromFile(scroll, root);
  id = islandIdFromFile(file, root);
  brokenId = islandIdFromFile(broken, root);
  await buildIslands({ pattern: "**/*.island.tsx", cwd: root, outdir: prefix, dev: true, verbose: false });
});
beforeEach(async () => {
  previousScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
  newDocument();
  window.sessionStorage.removeItem(scrollKey);
  const settings = (window as unknown as Window).happyDOM.settings;
  previousLoadingSettings = {
    disableCSSFileLoading: settings.disableCSSFileLoading,
    handleDisabledFileLoadingAsSuccess: settings.handleDisabledFileLoadingAsSuccess,
  };
  settings.disableCSSFileLoading = true;
  settings.handleDisabledFileLoadingAsSuccess = true;
  (window as unknown as Window).happyDOM.setURL("https://example.test/app/old");
  window.history.replaceState(null, "", "/app/old");
  const parsed = new DOMParser().parseFromString(html(), "text/html");
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  assign = spyOn(window.location, "assign").mockImplementation(() => {});
  replace = spyOn(window.location, "replace").mockImplementation(() => {});
  spyOn(window, "scrollTo").mockImplementation(() => {});
  report = spyOn(console, "error").mockImplementation(() => {});
  window.addEventListener("nav-lifetime", lifetime);
  await import(`${prefix}/${id}.js?initial`);
  // A cached entry still uses the shared registry for the next fixture.
  const { mountIslands } = await import("../../src/mount");
  mountIslands(document);
  events.length = 0;
});
afterEach(() => {
  uninstall();
  uninstall = () => {};
  disposeIslands(document);
  window.removeEventListener("nav-lifetime", lifetime);
  document.body.replaceChildren();
  document.head.replaceChildren();
  mock.restore();
  if (previousScrollY) Object.defineProperty(window, "scrollY", previousScrollY);
  else Reflect.deleteProperty(window, "scrollY");
  Object.assign((window as unknown as Window).happyDOM.settings, previousLoadingSettings);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
const install = () => {
  uninstall = installPageSwap();
};

test("without install anchors stay native and programmatic swap loads one document", async () => {
  const fetch = spyOn(globalThis, "fetch");
  expect(click("/app/A").defaultPrevented).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  await swapPage("/app/A");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("https://example.test/app/A");
});

test("install stamps a null-state entry without adding history", () => {
  const before = window.history.length;
  install();
  expect(window.history.state["@k2b/ssr/nav"].page).toMatch(/:1$/);
  expect(window.history.length).toBe(before);
  expect(window.location.pathname).toBe("/app/old");
});

test("install preserves island state while marking the entry", () => {
  window.history.replaceState({ island: 1 }, "");
  install();
  expect(window.history.state).toEqual({ island: 1, "@k2b/ssr/nav": { page: expect.any(String), position: window.history.length - 1 } });
});

const markerKey = "@k2b/ssr/nav";
const scrollKey = "@k2b/ssr/nav:scroll";
const documentKey = Symbol.for("@k2b/ssr/nav-document");
const newDocument = () => {
  const shared: typeof globalThis & { [documentKey]?: WeakMap<Document, unknown> } = globalThis;
  shared[documentKey]?.delete(document);
};
const arrive = (state: unknown, url = "/app/old") => {
  History.prototype.replaceState.call(window.history, state, "", url);
  window.dispatchEvent(new PopStateEvent("popstate", { state }));
};
const swapped = (label: string): Promise<void> =>
  new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (document.querySelector("[data-nav-announcer]")?.textContent !== label) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(document, { subtree: true, childList: true, characterData: true });
  });

test("reinstall keeps the shown page id and swaps an unmarked entry", async () => {
  install();
  spyOn(globalThis, "fetch").mockResolvedValue(response());
  await swapPage("/app/new");
  const page = window.history.state[markerKey].page;
  uninstall();
  install();
  expect(window.history.state[markerKey].page).toBe(page);
  const done = swapped("old");
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("old"), {}, "https://example.test/app/old"));
  arrive({ island: 1 });
  await done;
  expect(window.history.state.island).toBe(1);
  expect(window.history.state[markerKey].page).not.toBe(page);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("rapid A then B aborts A and only B mounts and commits", async () => {
  install();
  const requests = deferredFetch();
  const a = swapPage("/app/A");
  const b = swapPage("/app/B");
  expect(requests[0]!.aborted).toBe(true);
  requests[1]!.resolve(response(html("B"), {}, "https://example.test/app/B"));
  await Promise.all([a, b]);
  expect(window.location.pathname).toBe("/app/B");
  expect(document.title).toBe("B");
  expect(document.querySelector("main b")!.textContent).toBe("B");
  expect(events).toEqual(["cleanup:old", "mount:B"]);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("the shell carries data-nav-pending while any swap is pending, and loses it after the last one", async () => {
  install();
  const shell = document.querySelector("[data-nav-shell]")!;
  const requests = deferredFetch();
  const a = swapPage("/app/A");
  expect(shell.hasAttribute("data-nav-pending")).toBe(true);
  const b = swapPage("/app/B");
  await a;
  expect(shell.hasAttribute("data-nav-pending")).toBe(true);
  requests[1]!.resolve(response(html("B"), {}, "https://example.test/app/B"));
  await b;
  expect(shell.hasAttribute("data-nav-pending")).toBe(false);
  spyOn(globalThis, "fetch").mockResolvedValue(response(html(), { status: 403 }));
  await swapPage("/app/C");
  expect(shell.hasAttribute("data-nav-pending")).toBe(false);
});

test("an uninstall clears data-nav-pending while a module import still waits", async () => {
  install();
  const shell = document.querySelector("[data-nav-shell]")!;
  const loading = Promise.withResolvers<void>();
  const listener = () => loading.resolve();
  window.addEventListener("nav-module-loading", listener, { once: true });
  try {
    spyOn(globalThis, "fetch").mockResolvedValue(response(html("new", wrapper("new", waitingId))));
    const pending = swapPage("/app/waiting");
    await loading.promise;
    expect(shell.hasAttribute("data-nav-pending")).toBe(true);
    uninstall();
    uninstall = () => {};
    expect(shell.hasAttribute("data-nav-pending")).toBe(false);
    window.dispatchEvent(new Event("nav-module-release"));
    await pending;
    expect(shell.hasAttribute("data-nav-pending")).toBe(false);
  } finally {
    window.removeEventListener("nav-module-loading", listener);
    window.dispatchEvent(new Event("nav-module-release"));
  }
});

/** Collects what a host hears of the next fallback. */
const nextFallback = () => {
  const heard: unknown[] = [];
  window.addEventListener("ssr:nav-fallback", (event) => heard.push((event as CustomEvent).detail), { once: true });
  return heard;
};
const failures = [
  ["non-HTML", () => response("plain", { headers: { "content-type": "text/plain" } })],
  ["403", () => response(html(), { status: 403 })],
  ["redirect out of scope", () => response(html(), {}, "https://example.test/login")],
  ["redirect cross-origin", () => response(html(), {}, "https://other.test/app/new")],
  ["signature mismatch", () => response(html("new").replace('data-nav-shell="sig"', 'data-nav-shell="other"'))],
  ["scope mismatch", () => response(html("new").replace('data-nav-scope="/app"', 'data-nav-scope="/"'))],
  [
    "other excluded paths",
    () => response(html("new").replace('data-nav-scope="/app"', 'data-nav-scope="/app" data-nav-exclude="/app/docs"')),
  ],
  ["another text direction", () => response(html("new").replace("<html>", '<html dir="rtl">'))],
  ["module prefix mismatch", () => response(html("new").replace(prefix, `${prefix}/v2`))],
  ["stylesheet set change", () => response(html("new").replace("/base.css", "/other.css"))],
  ["missing root", () => response(html("new").replace("data-nav-root", "data-other-root"))],
  ["missing shell", () => response(html("new").replace("data-nav-shell", "data-other-shell"))],
  ["missing module prefix", () => response(html("new").replace(`data-ssr-assets="${prefix}"`, ""))],
] as const;
test.each(failures)("%s falls back once with the mounted old column and history intact", async (_name, make) => {
  install();
  const old = document.querySelector("main");
  const before = window.history.length;
  const order: string[] = [];
  window.addEventListener("ssr:nav-fallback", (event) => order.push(`reported ${(event as CustomEvent).detail.url}`), { once: true });
  assign.mockImplementation(() => void order.push("loaded"));
  spyOn(globalThis, "fetch").mockResolvedValue(make());
  await swapPage("/app/requested");
  // A host counts the fallback before the document goes away.
  expect(order).toEqual(["reported https://example.test/app/requested", "loaded"]);
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("https://example.test/app/requested");
  expect(replace).not.toHaveBeenCalled();
  expect(document.querySelector("main")).toBe(old);
  expect(old!.querySelector("b")!.textContent).toBe("old");
  expect(events).toEqual([]);
  expect(window.history.length).toBe(before);
  expect(window.location.pathname).toBe("/app/old");
  expect(console.error).not.toHaveBeenCalled();
});

test.each([
  ["status", () => response(html(), { status: 403 })],
  ["type", () => response(html(), { headers: { "content-type": "application/json" } })],
  ["final address", () => response(html(), {}, "https://example.test/login")],
] as const)("a response with a wrong %s is cancelled without reading its body", async (_name, make) => {
  install();
  const result = make();
  const read = spyOn(result, "text");
  const cancel = spyOn(result.body!, "cancel");
  spyOn(globalThis, "fetch").mockResolvedValue(result);
  await swapPage("/app/requested");
  expect(read).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledTimes(1);
});

test.each(["evaluation throw", "404"])("module %s keeps old islands alive until one document load", async (kind) => {
  install();
  const old = document.querySelector("main");
  const atDocumentLoad: { column: Element | null; text: string | null | undefined; events: string[] }[] = [];
  assign.mockImplementation(() => {
    // Navigation catches assign() errors. Capture here and assert outside its
    // catch, so an assertion cannot become a second navigation diagnostic.
    atDocumentLoad.push({ column: document.querySelector("main"), text: old?.querySelector("b")?.textContent, events: [...events] });
  });
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new", wrapper("new", kind === "404" ? "missing" : brokenId))));
  await swapPage("/app/requested");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("https://example.test/app/requested");
  expect(atDocumentLoad).toEqual([{ column: old, text: "old", events: [] }]);
  expect(document.querySelector("main")).toBe(old);
  const message = "[@k2b/ssr/nav] Page swap failed; falling back to document navigation.";
  // Check the full call list so a second error retains its message and cause.
  expect(report.mock.calls).toEqual([
    [
      message,
      expect.objectContaining({ message: expect.stringContaining(kind === "404" ? "Cannot find module" : "entry evaluation failed") }),
    ],
  ]);
});

test.each([
  ["meta", "", { metaKey: true }],
  ["ctrl", "", { ctrlKey: true }],
  ["shift", "", { shiftKey: true }],
  ["alt", "", { altKey: true }],
  ["middle", "", { button: 1 }],
  ["blank", 'target="_blank"', {}],
  ["download", "download", {}],
  ["external", 'rel="external"', {}],
  ["opt-out", "data-nav-document", {}],
] as const)("does not take %s clicks", (_name, attributes, options) => {
  install();
  const fetch = spyOn(globalThis, "fetch");
  expect(click("/app/A", attributes, options).defaultPrevented).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
test.each(["https://other.test/app/A", "/appbox", "/app/old#heading", "#"])("does not take %s", (href) => {
  install();
  const fetch = spyOn(globalThis, "fetch");
  expect(click(href).defaultPrevented).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
test("anchor and document-delegated handlers can prevent the swap; non-Element and SVG targets are ignored", () => {
  install();
  const fetch = spyOn(globalThis, "fetch");
  const anchor = document.querySelector("a")!;
  anchor.addEventListener("click", (event) => event.preventDefault(), { once: true });
  anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  const prevent = (event: Event) => event.preventDefault();
  document.addEventListener("click", prevent, { once: true });
  expect(click("/app/A").defaultPrevented).toBe(true);
  window.dispatchEvent(new MouseEvent("click"));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "a");
  svg.setAttribute("href", "/app/A");
  document.body.append(svg);
  svg.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  expect(fetch).not.toHaveBeenCalled();
});

test("success disposes, mounts, copies attributes, commits history, focuses and announces", async () => {
  install();
  let disposed = 0;
  const dispose = () => {
    disposed++;
  };
  window.addEventListener("ssr:island-dispose", dispose);
  try {
    const before = window.history.length;
    spyOn(globalThis, "fetch").mockResolvedValue(response());
    await swapPage("/app/new");
    expect(document.title).toBe("new");
    expect(window.history.state["@k2b/ssr/nav"].page).toMatch(/:2$/);
    expect(window.history.length).toBe(before + 1);
    expect(document.querySelector("[data-nav-shell]")!.getAttribute("data-mode")).toBe("new");
    expect(document.querySelector("[data-nav-shell]")!.hasAttribute("data-obsolete")).toBe(false);
    expect(document.activeElement).toBe(document.querySelector("main h1"));
    expect(document.activeElement!.getAttribute("tabindex")).toBe("-1");
    const announcer = document.querySelector("[data-nav-announcer]")!;
    expect(announcer.textContent).toBe("new");
    expect([announcer.getAttribute("role"), announcer.getAttribute("aria-live")]).toEqual(["status", "polite"]);
    expect(disposed).toBe(1);
    expect(events).toEqual(["cleanup:old", "mount:new"]);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(document.querySelectorAll('link[rel="modulepreload"]')).toHaveLength(0);
    await swapPage("/app/new", { replace: true });
    expect(window.history.length).toBe(before + 1);
    expect(document.querySelectorAll('link[rel="modulepreload"]')).toHaveLength(0);
  } finally {
    window.removeEventListener("ssr:island-dispose", dispose);
  }
});

test("a swap does not ask beforeunload handlers", async () => {
  install();
  const unload = mock(() => {});
  window.addEventListener("beforeunload", unload);
  try {
    spyOn(globalThis, "fetch").mockResolvedValue(response());
    await swapPage("/app/new");
    expect(document.title).toBe("new");
    expect(unload).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("beforeunload", unload);
  }
});

test("a swap adds, changes and removes the page description", async () => {
  install();
  const shown = () => [...document.querySelectorAll('meta[name="description"]')].map((meta) => meta.getAttribute("content"));
  const fetch = spyOn(globalThis, "fetch");
  try {
    for (const description of ["first", "second", undefined]) {
      const page = html("new").replace("<head>", description ? `<head><meta name="description" content="${description}">` : "<head>");
      fetch.mockResolvedValueOnce(response(page));
      await swapPage("/app/new");
      expect(shown()).toEqual(description ? [description] : []);
    }
  } finally {
    for (const meta of document.querySelectorAll('meta[name="description"]')) meta.remove();
  }
});

test("50 sequential swaps keep listener counts flat and dispose every previous island", async () => {
  install();
  const counts = { window: 0, document: 0 };
  const targets: [keyof typeof counts, EventTarget][] = [
    ["window", window],
    ["document", document],
  ];
  for (const [name, target] of targets) {
    const add = target.addEventListener.bind(target);
    const remove = target.removeEventListener.bind(target);
    spyOn(target, "addEventListener").mockImplementation((...args: Parameters<EventTarget["addEventListener"]>) => {
      counts[name]++;
      add(...args);
    });
    spyOn(target, "removeEventListener").mockImplementation((...args: Parameters<EventTarget["removeEventListener"]>) => {
      counts[name]--;
      remove(...args);
    });
  }
  const baseline = { ...counts };
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async (href: Parameters<typeof fetch>[0]) => response(html(String(href).endsWith("A") ? "A" : "B"), {}, String(href)), {
      preconnect: fetch.preconnect,
    }),
  );
  for (let index = 0; index < 50; index++) {
    await swapPage(`/app/${index % 2 ? "A" : "B"}`);
    expect(counts).toEqual(baseline);
  }
  expect(events.filter((event) => event.startsWith("cleanup:"))).toHaveLength(50);
});

test("same-page popstate stays with islands; cross-page popstate aborts a pending swap", async () => {
  install();
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  expect(reload).not.toHaveBeenCalled();
  const requests = deferredFetch();
  const pending = swapPage("/app/A");
  const done = swapped("B");
  arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/B#section");
  await pending;
  expect(requests[0]!.aborted).toBe(true);
  requests[1]!.resolve(response(html("B"), {}, "https://example.test/app/B"));
  await done;
  expect(window.history.state[markerKey]).toEqual({ page: "other", position: 5 });
  expect(reload).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
});

test("install is idempotent; uninstall removes listeners, live region and pending work", async () => {
  const add = spyOn(window, "addEventListener");
  const remove = spyOn(window, "removeEventListener");
  install();
  expect(installPageSwap()).toBe(uninstall);
  expect(add.mock.calls.filter(([type]) => type === "click" || type === "submit" || type === "popstate")).toHaveLength(5);
  expect(add).toHaveBeenCalledWith("click", expect.any(Function), true);
  expect(add).toHaveBeenCalledWith("submit", expect.any(Function), true);
  expect(document.querySelectorAll("[data-nav-announcer]")).toHaveLength(1);
  const requests = deferredFetch();
  const pending = swapPage("/app/A");
  uninstall();
  await pending;
  expect(requests[0]!.aborted).toBe(true);
  expect(remove.mock.calls.filter(([type]) => type === "click" || type === "submit" || type === "popstate")).toHaveLength(5);
  const capture = add.mock.calls.find(([type, , options]) => type === "click" && options === true)![1];
  expect(remove).toHaveBeenCalledWith("click", capture, true);
  const submit = add.mock.calls.find(([type]) => type === "submit")![1];
  expect(remove).toHaveBeenCalledWith("submit", submit, true);
  const search = add.mock.calls.find(([type, , options]) => type === "submit" && !options)![1];
  expect(remove).toHaveBeenCalledWith("submit", search);
  expect(document.querySelector("[data-nav-announcer]")).toBeNull();
  expect(assign).not.toHaveBeenCalled();
});

test.each(["/app/nested", "/app/nested/child?x=1", "/app/another"])("a nested document scope keeps %s native", (href) => {
  document.querySelector("[data-nav-shell]")!.setAttribute("data-nav-exclude", "/app/nested /app/another");
  const requests = deferredFetch();
  uninstall = installPageSwap({ prefetch: true });
  expect(click(href).defaultPrevented).toBe(false);
  expect(requests).toHaveLength(0);
});

test("a nested document scope ends at a path boundary", () => {
  document.querySelector("[data-nav-shell]")!.setAttribute("data-nav-exclude", "/app/newspaper");
  const requests = deferredFetch();
  uninstall = installPageSwap();
  expect(click("/app/new").defaultPrevented).toBe(true);
  expect(requests).toHaveLength(1);
});

test("a native same-tab link aborts pending work without causing an extra document load", async () => {
  install();
  const requests = deferredFetch();
  const pending = swapPage("/app/A");
  expect(click("/outside").defaultPrevented).toBe(false);
  await pending;
  expect(requests[0]!.aborted).toBe(true);
  expect(assign).not.toHaveBeenCalled();
});

test("a native link that stops propagation prevents a pending swap from committing or loading a document", async () => {
  install();
  const requests = deferredFetch();
  const pending = swapPage("/app/A");
  const anchor = document.createElement("a");
  anchor.href = "/outside";
  anchor.addEventListener("click", (event) => event.stopPropagation());
  document.body.append(anchor);
  anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  const nativeUrl = window.location.href;
  const before = window.history.length;
  const state = window.history.state;
  expect(requests[0]!.signal.aborted).toBe(false);
  requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
  await pending;
  expect(requests[0]!.signal.aborted).toBe(true);
  expect(document.title).toBe("old");
  expect(window.location.href).toBe(nativeUrl);
  expect(window.history.length).toBe(before);
  expect(window.history.state).toEqual(state);
  expect(events).toEqual([]);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("a prevented link that stops propagation lets a pending swap commit", async () => {
  install();
  const requests = deferredFetch();
  const pending = swapPage("/app/A");
  const anchor = document.createElement("a");
  anchor.href = "/outside";
  anchor.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  document.body.append(anchor);
  anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  const before = window.history.length;
  requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
  await pending;
  expect(requests[0]!.signal.aborted).toBe(false);
  expect(document.title).toBe("A");
  expect(window.location.pathname).toBe("/app/A");
  expect(window.history.length).toBe(before + 1);
  expect(events).toEqual(["cleanup:old", "mount:A"]);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("only explicit in-scope GET forms and reset links can replace the current page search", () => {
  install();
  const requests = deferredFetch();
  const form = document.createElement("form");
  form.innerHTML = '<input name="name" value="apple"><input disabled name="skip" value="yes"><button>Go</button>';
  form.setAttribute("data-nav-replace", "");
  form.method = "get";
  form.action = "/app/next";
  document.body.append(form);
  const event = new Event("submit", { bubbles: true, cancelable: true });
  form.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(requests).toHaveLength(1);
  expect(click("/app/next", "data-nav-replace").defaultPrevented).toBe(true);
  expect(requests[0]!.aborted).toBe(true);
  expect(requests).toHaveLength(2);
});

test.each([
  ["plain", "", ""],
  ["post", 'data-nav-replace method="post"', ""],
  ["document", "data-nav-replace data-nav-document", ""],
  ["file", 'data-nav-replace enctype="multipart/form-data"', ""],
  ["dialog", 'data-nav-replace method="dialog"', ""],
  ["external", 'data-nav-replace rel="external"', ""],
  ["target", 'data-nav-replace target="_blank"', ""],
  ["excluded", 'data-nav-replace action="/app/nested"', ""],
  ["out of scope", 'data-nav-replace action="/start"', ""],
  ["other origin", 'data-nav-replace action="https://elsewhere.test/app"', ""],
  ["other method", "data-nav-replace", 'formmethod="post"'],
  ["other place", "data-nav-replace", 'formaction="/app/elsewhere"'],
  ["target override", "data-nav-replace", 'formtarget="_blank"'],
  ["named submitter", "data-nav-replace", 'name="act" value="sort"'],
  ["base target", "data-nav-replace", ""],
  ["handled", "data-nav-replace", ""],
])("a %s form keeps its own submit behavior", (kind, attributes, overrides) => {
  document.querySelector("[data-nav-shell]")!.setAttribute("data-nav-exclude", "/app/nested");
  if (kind === "base target") document.head.insertAdjacentHTML("beforeend", '<base target="_blank">');
  install();
  const requests = deferredFetch();
  const container = document.createElement("div");
  container.innerHTML = `<form ${attributes}><button ${overrides}>Send</button></form>`;
  document.body.append(container);
  const form = container.querySelector("form")!;
  if (kind === "handled") form.addEventListener("submit", (event) => event.preventDefault());
  const event = new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter: form.querySelector("button") });
  form.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(kind === "handled");
  expect(requests).toHaveLength(0);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test.each([false, true])("a native same-tab form submission with stopPropagation=%s stops a pending swap", async (stop) => {
  install();
  const requests = deferredFetch(true);
  const before = window.history.length;
  const state = window.history.state;
  const pending = swapPage("/app/A");
  const form = document.createElement("form");
  if (stop) form.addEventListener("submit", (event) => event.stopPropagation());
  document.body.append(form);
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
  await pending;
  expect(requests[0]!.signal.aborted).toBe(true);
  expect(document.title).toBe("old");
  expect(document.querySelector("main b")!.textContent).toBe("old");
  expect(window.location.href).toBe("https://example.test/app/old");
  expect(window.history.length).toBe(before);
  expect(window.history.state).toEqual(state);
  expect(events).toEqual([]);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test.each(["_self", "_top", "_parent"])("a native form submission to %s stops a pending swap", async (target) => {
  install();
  const requests = deferredFetch(true);
  const pending = swapPage("/app/A");
  const form = document.createElement("form");
  form.target = target;
  document.body.append(form);
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
  await pending;
  expect(document.title).toBe("old");
  expect(window.location.pathname).toBe("/app/old");
});

test.each(["prevented", "_blank", "dialog"])("a %s form submission lets a pending swap commit", async (kind) => {
  install();
  const requests = deferredFetch(true);
  const pending = swapPage("/app/A");
  const form = document.createElement("form");
  if (kind === "_blank") form.target = "_blank";
  else if (kind === "dialog") form.method = "dialog";
  else form.addEventListener("submit", (event) => event.preventDefault());
  document.body.append(form);
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(requests[0]!.signal.aborted).toBe(false);
  requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
  await pending;
  expect(document.title).toBe("A");
  expect(window.location.pathname).toBe("/app/A");
  expect(events).toEqual(["cleanup:old", "mount:A"]);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("an aborted module import can finish later without inserting or mounting its page", async () => {
  install();
  const loading = Promise.withResolvers<void>();
  const listener = () => loading.resolve();
  window.addEventListener("nav-module-loading", listener, { once: true });
  try {
    spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(response(html("A", wrapper("A", slowId)).replace("shared.js", "shared.js shared.js")))
      .mockResolvedValueOnce(response(html("B"), {}, "https://example.test/app/B"));
    const a = swapPage("/app/A");
    await loading.promise;
    expect(document.querySelectorAll('link[rel="modulepreload"][href$="/shared.js"]')).toHaveLength(1);
    expect(document.querySelector("main b")!.textContent).toBe("old");
    await swapPage("/app/B");
    window.dispatchEvent(new Event("nav-module-release"));
    await a;
    expect(window.location.pathname).toBe("/app/B");
    expect(document.querySelector("main b")!.textContent).toBe("B");
    expect(events).toEqual(["cleanup:old", "mount:B"]);
    expect(assign).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("nav-module-loading", listener);
    window.dispatchEvent(new Event("nav-module-release"));
  }
});

test("the first installation's timeout stays and also ends a swap whose module never finishes loading", async () => {
  uninstall = installPageSwap({ timeout: 1_000 });
  expect(installPageSwap({ timeout: 60_000 })).toBe(uninstall);
  const reasons: unknown[] = [];
  window.addEventListener("ssr:nav-fallback", (event) => reasons.push((event as CustomEvent).detail.reason), { once: true });
  const loading = Promise.withResolvers<void>();
  window.addEventListener("nav-module-loading", () => loading.resolve(), { once: true });
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new", wrapper("new", hangingId))));
  jest.useFakeTimers();
  try {
    const pending = swapPage("/app/requested");
    await loading.promise;
    jest.advanceTimersByTime(999);
    expect(reasons).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(reasons).toEqual(["timeout"]);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(document.querySelector("main b")!.textContent).toBe("old");
    window.dispatchEvent(new Event("nav-module-release"));
    await pending;
    expect(assign).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
    window.dispatchEvent(new Event("nav-module-release"));
  }
});

test("a column replaced while modules load falls back once without committing history", async () => {
  install();
  const loading = Promise.withResolvers<void>();
  const listener = () => loading.resolve();
  window.addEventListener("nav-module-loading", listener, { once: true });
  try {
    spyOn(globalThis, "fetch").mockResolvedValue(response(html("new", wrapper("new", laterId))));
    const before = window.history.length;
    const pending = swapPage("/app/requested");
    await loading.promise;
    const replacement = document.createElement("main");
    document.querySelector("main")!.replaceWith(replacement);
    const reported = nextFallback();
    window.dispatchEvent(new Event("nav-module-release"));
    await pending;
    expect(reported).toEqual([{ reason: "commit", url: "https://example.test/app/requested" }]);
    expect(document.querySelector("main")).toBe(replacement);
    expect(window.history.length).toBe(before);
    expect(window.location.pathname).toBe("/app/old");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("https://example.test/app/requested");
  } finally {
    window.removeEventListener("nav-module-loading", listener);
    window.dispatchEvent(new Event("nav-module-release"));
  }
});

test("commit failure after push replaces the requested document exactly once", async () => {
  install();
  spyOn(globalThis, "fetch").mockResolvedValue(response());
  spyOn(window, "scrollTo").mockImplementation(() => {
    throw new Error("commit scroll failed");
  });
  const before = window.history.length;
  const reported = nextFallback();
  await swapPage("/app/requested");
  expect(reported).toEqual([{ reason: "commit", url: "https://example.test/app/requested" }]);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).toHaveBeenCalledTimes(1);
  expect(replace).toHaveBeenCalledWith("https://example.test/app/requested");
  expect(window.history.length).toBe(before + 1);
});

test("a history write that the browser refuses loads the document and reports history-limit", async () => {
  install();
  spyOn(globalThis, "fetch").mockResolvedValue(response());
  // The saved original: nav's own writes go past the wrapper.
  const writes: { push: History["pushState"] } = Reflect.get(window.history, Symbol.for("@k2b/ssr/nav-history"));
  spyOn(writes, "push").mockImplementation(() => {
    throw new DOMException("Attempt to use history.pushState() more than 100 times per 10 seconds", "SecurityError");
  });
  const reported = nextFallback();
  await swapPage("/app/requested");
  expect(reported).toEqual([{ reason: "history-limit", url: "https://example.test/app/requested" }]);
  expect(assign.mock.calls).toEqual([["https://example.test/app/requested"]]);
});

test.each(["shell", "root", "scope", "origin", "scope boundary"])(
  "programmatic %s ineligibility loads the resolved URL once",
  async (kind) => {
    install();
    if (kind === "shell") document.querySelector("[data-nav-shell]")!.removeAttribute("data-nav-shell");
    if (kind === "root") document.querySelector("[data-nav-root]")!.removeAttribute("data-nav-root");
    if (kind === "scope") document.querySelector("[data-nav-shell]")!.removeAttribute("data-nav-scope");
    const href = kind === "origin" ? "https://other.test/app/A" : kind === "scope boundary" ? "/appbox" : "A";
    const fetch = spyOn(globalThis, "fetch");
    const reported = mock(() => {});
    window.addEventListener("ssr:nav-fallback", reported);
    await swapPage(href, { replace: true });
    window.removeEventListener("ssr:nav-fallback", reported);
    // Nothing failed: a page outside the scope is no fallback for a host to count.
    expect(reported).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(new URL(href, "https://example.test/app/old").href);
  },
);

test("in-scope clicks are prevented and same-URL clicks replace history", async () => {
  install();
  const requests = deferredFetch();
  const before = window.history.length;
  expect(click("/app/old").defaultPrevented).toBe(true);
  const committed = swapped("new");
  requests[0]!.resolve(response(html("new"), {}, "https://example.test/app/old"));
  await committed;
  expect(window.history.length).toBe(before);
  expect(document.querySelector("main b")!.textContent).toBe("new");
  expect(assign).not.toHaveBeenCalled();
});

test("a programmatic swap of the current address replaces by default and can explicitly add an entry", async () => {
  install();
  const before = window.history.length;
  const requests = deferredFetch();
  const retry = swapPage("/app/old");
  requests[0]!.resolve(response(html("retried"), {}, "https://example.test/app/old"));
  await retry;
  expect(document.querySelector("main b")!.textContent).toBe("retried");
  expect(window.history.length).toBe(before);
  const visit = swapPage(window.location.href, { replace: false });
  requests[1]!.resolve(response(html("revisited"), {}, "https://example.test/app/old"));
  await visit;
  expect(document.querySelector("main b")!.textContent).toBe("revisited");
  expect(window.history.length).toBe(before + 1);
});

test.each(["fetch", "body read"])("a thrown %s failure preserves the column and falls back once", async (phase) => {
  install();
  const old = document.querySelector("main");
  const fetch = spyOn(globalThis, "fetch");
  if (phase === "fetch") fetch.mockRejectedValue(new Error("network failed"));
  else {
    const result = response();
    spyOn(result, "text").mockRejectedValue(new Error("body read failed"));
    fetch.mockResolvedValue(result);
  }
  await swapPage("/app/requested");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("https://example.test/app/requested");
  expect(document.querySelector("main")).toBe(old);
  expect(events).toEqual([]);
  expect(console.error).toHaveBeenCalledTimes(1);
});

test("a stale body read cannot commit after the next page", async () => {
  install();
  const reading = Promise.withResolvers<void>();
  const body = Promise.withResolvers<string>();
  const result = response();
  spyOn(result, "text").mockImplementation(() => {
    reading.resolve();
    return body.promise;
  });
  spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(result)
    .mockResolvedValueOnce(response(html("B"), {}, "https://example.test/app/B"));
  const a = swapPage("/app/A");
  await reading.promise;
  await swapPage("/app/B");
  body.resolve(html("A"));
  await a;
  expect(document.title).toBe("B");
  expect(events).toEqual(["cleanup:old", "mount:B"]);
  expect(assign).not.toHaveBeenCalled();
});

test.each(["/app", "/app/", "/app/x", "/app?x"])("scope accepts %s at a path boundary", async (href) => {
  install();
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(response(html("new"), {}, new URL(href, document.baseURI).href));
  await swapPage(href);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(new URL(href, "https://example.test/app/old").href, {
    credentials: "same-origin",
    signal: expect.any(AbortSignal),
    headers: { Accept: "text/html" },
  });
  expect(document.title).toBe("new");
  expect(assign).not.toHaveBeenCalled();
});

test("root scope, absent prefixes without wrappers, and the same stylesheet spelled absolute are compatible", async () => {
  install();
  document.querySelector("[data-nav-shell]")!.setAttribute("data-nav-scope", "/");
  document.querySelector("script[data-ssr-assets]")!.remove();
  const next = html("new", "")
    .replace('data-nav-scope="/app"', 'data-nav-scope="/"')
    .replace(`<script data-ssr-assets="${prefix}" data-ssr-preload="shared.js"></script>`, "")
    .replace('<link rel="stylesheet" href="/base.css">', '<link rel="stylesheet" href="https://example.test/base.css">');
  spyOn(globalThis, "fetch").mockResolvedValue(response(next, {}, "https://example.test/elsewhere"));
  await swapPage("/elsewhere");
  expect(window.location.pathname).toBe("/elsewhere");
  expect(assign).not.toHaveBeenCalled();
});

test("redirect commits the final path and query with the requested hash and focuses the root without headings", async () => {
  install();
  const next = html("new", '<p id="destination">target</p>').replace("<h1>new</h1>", "");
  spyOn(globalThis, "fetch").mockResolvedValue(response(next, {}, "https://example.test/app/final?x=1#ignored"));
  const scroll = spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  await swapPage("/app/requested#destination");
  expect(window.location.href).toBe("https://example.test/app/final?x=1#destination");
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(document.querySelector("main"));
  expect(document.activeElement!.getAttribute("tabindex")).toBe("-1");
  expect(assign).not.toHaveBeenCalled();
});

test("programmatic swap never rejects even when the browser refuses document navigation", async () => {
  assign.mockImplementation(() => {
    throw new Error("navigation refused");
  });
  await expect(swapPage("/app/A")).resolves.toBeUndefined();
  expect(assign).toHaveBeenCalledTimes(1);
  expect(console.error).toHaveBeenCalledTimes(1);
});

test("independent module copies share one document installation", async () => {
  install();
  const copy = await import(join(import.meta.dir, "../../src/nav-swap.ts?second-copy"));
  expect(copy.installPageSwap()).toBe(uninstall);
  expect(document.querySelectorAll("[data-nav-announcer]")).toHaveLength(1);
});

test.each(["replace root", "uninstall"])("disposal can %s without committing the requested page", async (action) => {
  install();
  const before = window.history.length;
  const oldUrl = window.location.href;
  const replacement = document.createElement("main");
  const dispose = () => {
    if (action === "uninstall") uninstall();
    else document.querySelector("main")!.replaceWith(replacement);
  };
  window.addEventListener("ssr:island-dispose", dispose, { once: true });
  try {
    spyOn(globalThis, "fetch").mockResolvedValue(response());
    const reported = nextFallback();
    await swapPage("/app/requested");
    expect(reported).toEqual([{ reason: "commit", url: "https://example.test/app/requested" }]);
    // Application cleanup invalidates ownership before history, title or the root may commit.
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("https://example.test/app/requested");
    expect(replace).not.toHaveBeenCalled();
    expect(window.history.length).toBe(before);
    expect(window.location.href).toBe(oldUrl);
    expect(document.title).toBe("old");
    expect(events).toEqual(["cleanup:old"]);
    if (action === "replace root") expect(document.querySelector("main")).toBe(replacement);
  } finally {
    window.removeEventListener("ssr:island-dispose", dispose);
  }
});

test("a swap that a cleanup starts cannot stop the commit and then loads its document", async () => {
  install();
  const requests = deferredFetch();
  let b = Promise.resolve();
  const dispose = () => {
    b = swapPage("/app/B");
  };
  window.addEventListener("ssr:island-dispose", dispose, { once: true });
  try {
    const a = swapPage("/app/A");
    requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
    await a;
    // A commits completely: no disposed column is left waiting for B.
    expect(requests).toHaveLength(2);
    expect(window.location.pathname).toBe("/app/A");
    expect(document.title).toBe("A");
    expect(document.querySelector("main b")!.textContent).toBe("A");
    requests[1]!.resolve(response(html("B"), {}, "https://example.test/app/B"));
    await b;
    // B captured the column A replaced, so it cannot swap and loads its document once.
    expect(window.location.pathname).toBe("/app/A");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("https://example.test/app/B");
    expect(replace).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("ssr:island-dispose", dispose);
  }
});

test.each(["navigate", "Link push"])("newer %s cancels a pending swap and keeps the island URL", async (kind) => {
  install();
  const old = document.querySelector("main");
  const requests = deferredFetch(true);
  const pending = swapPage("/app/A");
  const linkRoot = document.createElement("div");
  document.querySelector("nav")!.append(linkRoot);
  let dispose = () => {};
  try {
    if (kind === "navigate") navigate("/app/island");
    else {
      dispose = render(() => Link({ href: "/app/island", onNavigate: ({ push }) => push(), children: "island" }), linkRoot);
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      linkRoot.querySelector("a")!.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(requests[0]!.signal.aborted).toBe(true);
    expect(window.location.pathname).toBe("/app/island");
    requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
    await pending;
    expect(window.location.href).toBe("https://example.test/app/island");
    expect(document.querySelector("main")).toBe(old);
    expect(old!.querySelector("b")!.textContent).toBe("old");
    expect(document.title).toBe("old");
    expect(events).toEqual([]);
    expect(assign).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  } finally {
    dispose();
    linkRoot.remove();
  }
});

test.each([
  ["documentNavigate", () => documentNavigate("/x"), "/x"],
  ["navigateTo", () => navigateTo("/y"), "/y"],
] as const)("%s aborts a pending swap and produces only its own document load", async (_name, go, href) => {
  install();
  const requests = deferredFetch(true);
  const pending = swapPage("/app/A");
  go();
  expect(requests[0]!.signal.aborted).toBe(true);
  requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
  await pending;
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith(href);
  expect(replace).not.toHaveBeenCalled();
  expect(window.location.pathname).toBe("/app/old");
  expect(document.title).toBe("old");
  expect(document.querySelector("main b")!.textContent).toBe("old");
  expect(events).toEqual([]);
});

test("refreshCurrentPath in the scope aborts a pending swap and updates the shown page in place, without a document load", async () => {
  install();
  const requests = deferredFetch(true);
  const pending = swapPage("/app/A");
  const refreshed = refreshCurrentPath();
  expect(requests[0]!.signal.aborted).toBe(true);
  requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
  requests[1]!.resolve(response(html("refreshed"), {}, "https://example.test/app/old"));
  // The page stays, so what its islands opened stays open: @k2b/ui closes every dialog on this event.
  const disposed = mock(() => {});
  window.addEventListener("ssr:island-dispose", disposed);
  await Promise.all([pending, refreshed]);
  window.removeEventListener("ssr:island-dispose", disposed);
  expect(events).toEqual(["cleanup:old", "mount:refreshed"]);
  expect(disposed).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  expect(window.location.pathname).toBe("/app/old");
  expect(document.title).toBe("refreshed");
  expect(document.querySelector("main b")!.textContent).toBe("refreshed");
});

test("a late refresh cannot dispose an island loading the next selection", async () => {
  install();
  const requests = deferredFetch();
  const selection = beginNavigation();
  try {
    expect(await refreshCurrentPath()).toBe("loaded");
    expect(selection.signal.aborted).toBe(false);
    expect(requests).toHaveLength(0);
    expect(assign).not.toHaveBeenCalled();
  } finally {
    selection.finish();
  }
});

test("refreshCurrentPath without a swap reloads the same document even at an anchor", async () => {
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  window.history.replaceState(null, "", "/app/old?q=mail#message");
  expect(await refreshCurrentPath()).toBe("loaded");
  expect(reload).toHaveBeenCalledTimes(1);
  expect(assign).not.toHaveBeenCalled();
  expect(window.location.href).toBe("https://example.test/app/old?q=mail#message");
});

test("a malformed hash escape commits without document navigation", async () => {
  install();
  spyOn(globalThis, "fetch").mockResolvedValue(response());
  await swapPage("/app/new#%");
  expect(window.location.href).toBe("https://example.test/app/new#%");
  expect(document.title).toBe("new");
  expect(document.querySelector("main b")!.textContent).toBe("new");
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("a late commit failure replaces even when a new island replaces history state", async () => {
  install();
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new", wrapper("new", historyId))));
  const focus = spyOn(HTMLElement.prototype, "focus").mockImplementation(() => {
    throw new Error("commit focus failed");
  });
  const before = window.history.length;
  await swapPage("/app/requested");
  expect(window.history.state).toEqual({ island: 1, [markerKey]: { page: expect.any(String), position: expect.any(Number) } });
  expect(window.history.length).toBe(before + 1);
  expect(focus).toHaveBeenCalledTimes(1);
  expect(console.error).toHaveBeenCalledTimes(1);
  expect(replace).toHaveBeenCalledTimes(1);
  expect(replace).toHaveBeenCalledWith("https://example.test/app/requested");
  expect(assign).not.toHaveBeenCalled();
});

test("base target blank keeps an in-scope click native without fetching", () => {
  install();
  const base = document.createElement("base");
  base.target = "_blank";
  document.head.prepend(base);
  const fetch = spyOn(globalThis, "fetch");
  expect(click("/app/A").defaultPrevented).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test.each(["_top", "_parent"])("a native %s click aborts a pending swap", async (target) => {
  install();
  const requests = deferredFetch(true);
  const pending = swapPage("/app/A");
  expect(click("/app/B", `target="${target}"`).defaultPrevented).toBe(false);
  expect(requests).toHaveLength(1);
  expect(requests[0]!.signal.aborted).toBe(true);
  // Happy DOM applies the native target navigation itself; the late swap must leave that URL alone.
  const nativeUrl = window.location.href;
  requests[0]!.resolve(response(html("A"), {}, "https://example.test/app/A"));
  await pending;
  expect(window.location.href).toBe(nativeUrl);
  expect(document.title).toBe("old");
  expect(document.querySelector("main b")!.textContent).toBe("old");
  expect(events).toEqual([]);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("both page bases resolve relative stylesheets while history commits an absolute same-origin URL", async () => {
  install();
  const base = document.createElement("base");
  base.href = "https://other.test/";
  document.head.prepend(base);
  document.querySelector('link[rel="stylesheet"]')!.setAttribute("href", "base.css");
  const next = html("new").replace("<head>", '<head><base href="https://other.test/">').replace('href="/base.css"', 'href="base.css"');
  spyOn(globalThis, "fetch").mockResolvedValue(response(next));
  await swapPage("https://example.test/app/new");
  // Happy DOM resolves relative history URLs against location instead of <base>; require the browser-safe absolute input.
  expect(window.history.state[markerKey]).toEqual({ page: expect.any(String), position: window.history.length - 1 });
  expect(window.location.href).toBe("https://example.test/app/new");
  expect(document.title).toBe("new");
  expect(document.querySelector("main b")!.textContent).toBe("new");
  expect(events).toEqual(["cleanup:old", "mount:new"]);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("a composed click reaches an anchor inside a shell shadow root", async () => {
  install();
  const requests = deferredFetch();
  const host = document.createElement("div");
  document.querySelector("[data-nav-shell]")!.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const anchor = document.createElement("a");
  anchor.href = "/app/shadow";
  shadow.append(anchor);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, button: 0 });
  // Happy DOM keeps the inner target across shadow boundaries; model the host that a window listener sees in a browser.
  Object.defineProperty(event, "target", { get: () => host });
  anchor.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(requests).toHaveLength(1);
  expect(globalThis.fetch).toHaveBeenCalledWith("https://example.test/app/shadow", {
    credentials: "same-origin",
    signal: requests[0]!.signal,
    headers: { Accept: "text/html" },
  });
  requests[0]!.resolve(response(html("shadow"), {}, "https://example.test/app/shadow"));
  // Join the click-started swap through its synchronous commit's last observable step.
  await new Promise<void>((resolve) => {
    const focus = HTMLElement.prototype.focus;
    spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options) {
      focus.call(this, options);
      resolve();
    });
  });
  expect(window.location.pathname).toBe("/app/shadow");
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("scroll preserve shows the current page again where it was, window and keyed regions included", async () => {
  install();
  spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response(html("list-old", wrapper("list-old", scrollId)), {}, "https://example.test/app/list-old"))
    .mockResolvedValueOnce(response(html("list-new", wrapper("list-new", scrollId)), {}, "https://example.test/app/list-old"));
  await swapPage("/app/list-old");
  const before = window.history.length;
  document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!.scrollTop = 125;
  Object.defineProperty(window, "scrollY", { configurable: true, value: 640 });
  (window.scrollTo as unknown as ReturnType<typeof spyOn>).mockClear();
  await swapPage("/app/list-old", { replace: true, scroll: "preserve" });
  const next = document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!;
  expect(next.textContent).toBe("list-new");
  expect(next.scrollTop).toBe(125);
  expect(window.scrollTo).toHaveBeenCalledWith(0, 640);
  expect(window.scrollTo).not.toHaveBeenCalledWith(0, 0);
  expect(window.history.length).toBe(before);
  expect(assign).not.toHaveBeenCalled();
});

test("a keyed region created by an island restores its scroll after the new island mounts", async () => {
  install();
  spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(response(html("list-old", wrapper("list-old", scrollId)), {}, "https://example.test/app/list-old"))
    .mockResolvedValueOnce(response(html("list-new", wrapper("list-new", scrollId)), {}, "https://example.test/app/list-new"));
  await swapPage("/app/list-old");
  const old = document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!;
  old.scrollTop = 125;
  expect(old.scrollTop).toBe(125);
  await swapPage("/app/list-new");
  const next = document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!;
  expect(next).not.toBe(old);
  expect(old.isConnected).toBe(false);
  expect(next.textContent).toBe("list-new");
  // The response contains only a wrapper: this region exists only after mountIslands, so 125 proves restoration ran later.
  expect(next.scrollTop).toBe(125);
  expect(window.location.pathname).toBe("/app/list-new");
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("a valid swap page served as JSON falls back solely on its content type", async () => {
  install();
  const before = window.history.length;
  const old = document.querySelector("main");
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new"), { headers: { "content-type": "application/json" } }));
  await swapPage("/app/new");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("https://example.test/app/new");
  expect(replace).not.toHaveBeenCalled();
  expect(window.history.length).toBe(before);
  expect(window.location.pathname).toBe("/app/old");
  expect(document.title).toBe("old");
  expect(document.querySelector("main")).toBe(old);
  expect(events).toEqual([]);
});

test("a fetch ignoring abort cannot read or commit A after B has committed", async () => {
  install();
  const requests = deferredFetch(true);
  const a = swapPage("/app/A");
  const b = swapPage("/app/B");
  expect(requests[0]!.signal.aborted).toBe(true);
  requests[1]!.resolve(response(html("B"), {}, "https://example.test/app/B"));
  await b;
  const column = document.querySelector("main");
  const before = window.history.length;
  const stale = response(html("A"), {}, "https://example.test/app/A");
  const read = spyOn(stale, "text");
  requests[0]!.resolve(stale);
  await a;
  // This isolates the post-fetch guard; later stale checks could hide its removal if we checked only the final DOM.
  expect(read).not.toHaveBeenCalled();
  expect(window.location.href).toBe("https://example.test/app/B");
  expect(document.title).toBe("B");
  expect(document.querySelector("main")).toBe(column);
  expect(column!.querySelector("b")!.textContent).toBe("B");
  expect(window.history.length).toBe(before);
  expect(events).toEqual(["cleanup:old", "mount:B"]);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test.each([
  ["rel=EXTERNAL", 'rel="EXTERNAL"', false],
  ["target=_SELF", 'target="_SELF"', true],
] as const)("normalizes %s", (_name, attributes, taken) => {
  install();
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(() => new Promise<Response>(() => {}), { preconnect: globalThis.fetch.preconnect }),
  );
  expect(click("/app/A", attributes).defaultPrevented).toBe(taken);
  expect(fetch).toHaveBeenCalledTimes(taken ? 1 : 0);
});

test("an explicit empty target stays in this tab under <base target>", () => {
  install();
  const base = document.createElement("base");
  base.target = "_blank";
  document.head.append(base);
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(() => new Promise<Response>(() => {}), { preconnect: globalThis.fetch.preconnect }),
  );
  expect(click("/app/A", 'target=""').defaultPrevented).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test.each(['href="/assets/"', 'target="_blank"'])("a fetched page with another <base> loads as a document (%s)", async (attribute) => {
  install();
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new").replace("<head>", `<head><base ${attribute}>`)));
  await swapPage("/app/new");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("https://example.test/app/new");
  expect(document.title).toBe("old");
});

test("an enhanced Link cancels a pending swap when it takes the click, before its handler loads", async () => {
  install();
  const requests = deferredFetch();
  const loaded = Promise.withResolvers<void>();
  const linkRoot = document.createElement("div");
  document.querySelector("nav")!.append(linkRoot);
  const dispose = render(
    () =>
      Link({
        href: "/app/island",
        onNavigate: async ({ push }) => {
          await loaded.promise;
          push();
        },
        children: "island",
      }),
    linkRoot,
  );
  try {
    const pending = swapPage("/app/A");
    linkRoot.querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(requests[0]!.aborted).toBe(true);
    await pending;
    loaded.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(window.location.pathname).toBe("/app/island");
    expect(document.querySelector("main b")!.textContent).toBe("old");
    expect(assign).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

test.each([
  [
    "order",
    '<link rel="stylesheet" href="/second.css"><link rel="stylesheet" href="/base.css">',
    '<link rel="stylesheet" href="/base.css"><link rel="stylesheet" href="/second.css">',
  ],
  ["media", '<link rel="stylesheet" href="/base.css">', '<link rel="stylesheet" href="/base.css" media="print">'],
] as const)("a stylesheet %s change loads the document", async (_name, current, fetched) => {
  install();
  document.head.querySelector('link[rel="stylesheet"]')!.outerHTML = current;
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new").replace('<link rel="stylesheet" href="/base.css">', fetched)));
  await swapPage("/app/new");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("https://example.test/app/new");
  expect(document.title).toBe("old");
});

test("relative head stylesheets keep where they loaded after a swap into another directory", async () => {
  document.querySelector('link[rel="stylesheet"]')!.setAttribute("href", "theme.css");
  install();
  const page = (label: string, href: string) => html(label).replace('href="/base.css"', `href="${href}"`);
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(response(page("new", "../theme.css"), {}, "https://example.test/app/sub/new"));
  await swapPage("/app/sub/new");
  expect(window.location.pathname).toBe("/app/sub/new");
  // The kept sheet is still /app/theme.css: `theme.css` from here would be /app/sub/theme.css.
  fetch.mockResolvedValue(response(page("other", "theme.css"), {}, "https://example.test/app/sub/other"));
  await swapPage("/app/sub/other");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("https://example.test/app/sub/other");
  expect(document.title).toBe("new");
});

test("an early 403 on the current URL with a hash reloads without changing history", async () => {
  install();
  window.history.replaceState(window.history.state, "", "/app/old#section");
  const before = window.history.length;
  const href = window.location.href;
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  spyOn(globalThis, "fetch").mockResolvedValue(response("", { status: 403 }, href));
  await swapPage(href);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(window.location.href).toBe(href);
  expect(window.history.length).toBe(before);
  expect(document.title).toBe("old");
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test.each([false, true])("an early 403 for a different hash reloads with replace=%s", async (replaceEntry) => {
  install();
  window.history.replaceState(window.history.state, "", "/app/old#old");
  const before = window.history.length;
  const page = window.history.state[markerKey].page;
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  spyOn(globalThis, "fetch").mockResolvedValue(response("", { status: 403 }, "https://example.test/app/old#new"));
  await swapPage("/app/old#new", { replace: replaceEntry });
  expect(reload).toHaveBeenCalledTimes(1);
  expect(window.location.hash).toBe("#new");
  expect(window.history.length).toBe(before + (replaceEntry ? 0 : 1));
  expect(window.history.state[markerKey].page).toBe(page);
  expect(document.title).toBe("old");
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("a commit failure on a URL with a hash reloads it, since replacing it would only scroll", async () => {
  install();
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new"), {}, "https://example.test/app/requested"));
  spyOn(window, "scrollTo").mockImplementation(() => {
    throw new Error("commit scroll failed");
  });
  const before = window.history.length;
  await swapPage("/app/requested#section");
  expect(reload).toHaveBeenCalledTimes(1);
  expect(window.location.href).toBe("https://example.test/app/requested#section");
  expect(window.history.length).toBe(before + 1);
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("a relative <base> that resolves elsewhere on the fetched page loads the document", async () => {
  install();
  const base = document.createElement("base");
  base.setAttribute("href", "assets/");
  document.head.prepend(base);
  // Same attribute on both pages, but the fetched page sits in another directory.
  const next = html("new").replace("<head>", '<head><base href="assets/">');
  spyOn(globalThis, "fetch").mockResolvedValue(response(next, {}, "https://example.test/app/sub/new"));
  await swapPage("/app/sub/new");
  expect(assign).toHaveBeenCalledTimes(1);
  expect(assign).toHaveBeenCalledWith("https://example.test/app/sub/new");
  expect(document.title).toBe("old");
});

test("a same-page hash link stays native and aborts a pending swap", async () => {
  install();
  const requests = deferredFetch();
  const pending = swapPage("/app/A");
  expect(click("/app/old#heading").defaultPrevented).toBe(false);
  await pending;
  expect(requests[0]!.aborted).toBe(true);
  expect(document.title).toBe("old");
  expect(assign).not.toHaveBeenCalled();
});

test.each(["native", "stopped", "prevented"])("a %s hash-link popstate checks the click before stamping", async (kind) => {
  install();
  spyOn(globalThis, "fetch").mockResolvedValue(response());
  await swapPage("/app/new");
  const current = window.history.state[markerKey];
  const requests = deferredFetch();
  const anchor = document.createElement("a");
  anchor.href = "#later";
  anchor.addEventListener("click", (event) => {
    if (kind === "stopped") event.stopPropagation();
    if (kind === "prevented") event.preventDefault();
  });
  document.body.append(anchor);
  anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  // Happy DOM needs native fragment history and its null-state popstate emulated.
  arrive(null, "/app/new#later");
  expect(requests).toHaveLength(kind === "prevented" ? 1 : 0);
  expect(window.history.state).toEqual(
    kind === "prevented" ? null : { [markerKey]: { page: current.page, position: current.position + 1 } },
  );
});

test("a deferred navigate() commit that a newer swap overtook does not push its URL", async () => {
  install();
  const pending: (() => void | Promise<void>)[] = [];
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: (callback: () => void | Promise<void>) => pending.push(callback),
  });
  try {
    navigate("/app/old?tab=2");
    spyOn(globalThis, "fetch").mockResolvedValue(response());
    await swapPage("/app/new");
    expect(pending).toHaveLength(1);
    await pending[0]!();
    expect(window.location.pathname).toBe("/app/new");
    expect(window.location.search).toBe("");
    expect(window.history.state["@k2b/ssr/nav"].page).toMatch(/:2$/);
    // A navigate() from the new page still commits after its own deferral.
    navigate("/app/new?tab=3");
    await pending[1]!();
    expect(`${window.location.pathname}${window.location.search}`).toBe("/app/new?tab=3");
  } finally {
    Reflect.deleteProperty(document, "startViewTransition");
  }
});

test("an async Link handler that a newer swap overtook neither moves history nor loads a document", async () => {
  install();
  const linkRoot = document.createElement("div");
  document.querySelector("nav")!.append(linkRoot);
  const steps = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let calls = 0;
  const dispose = render(
    () =>
      Link({
        href: "/app/old?tab=2",
        onNavigate: async ({ push, replaceWith, fallback }) => {
          const step = steps[calls++]!;
          await step.promise;
          if (calls === 1) push();
          else if (calls === 2) replaceWith();
          else fallback();
          if (calls === 3) throw new Error("late handler failed");
        },
        children: "tab",
      }),
    linkRoot,
  );
  const activate = () =>
    linkRoot.querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  try {
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => response(), { preconnect: fetch.preconnect }));
    for (const step of steps) {
      activate();
      await swapPage("/app/new");
      expect(document.title).toBe("new");
      const before = window.history.length;
      step.resolve();
      for (let tick = 0; tick < 5; tick++) await Promise.resolve();
      expect(`${window.location.pathname}${window.location.search}`).toBe("/app/new");
      expect(window.history.length).toBe(before);
    }
    expect(assign).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  } finally {
    dispose();
  }
});

test.each([null, undefined, { island: 1 }, Object.assign(Object.create(null), { island: 1 })])(
  "history writes merge plain or empty state without mutating it: %j",
  (value: unknown) => {
    install();
    const initial = window.history.state[markerKey];
    window.history.pushState(value, "", "/app/old?tab=1");
    expect(window.history.state).toEqual({ ...(value ?? {}), [markerKey]: { page: initial.page, position: initial.position + 1 } });
    window.history.replaceState(value, "", "/app/old?tab=2");
    expect(window.history.state[markerKey]).toEqual({ page: initial.page, position: initial.position + 1 });
    if (value && typeof value === "object") expect(Object.hasOwn(value, markerKey)).toBe(false);
  },
);

test.each(
  [
    [],
    "state",
    12,
    false,
    new Map([["island", 1]]),
    new Date("2026-10-20T00:00:00Z"),
    new (class State {
      island = 1;
    })(),
  ].map((value) => [value]),
)("non-plain state passes through without a marker: %j", (value) => {
  // Compare with native storage too: Happy DOM normalizes false to null.
  History.prototype.replaceState.call(window.history, value, "");
  const native = window.history.state;
  install();
  window.history.pushState(value, "", "/app/old?tab=1");
  expect(window.history.state).toEqual(native);
  expect(Object.hasOwn(Object(window.history.state), markerKey)).toBe(false);
  window.history.replaceState(value, "", "/app/old?tab=2");
  expect(window.history.state).toEqual(native);
});

test("push overwrites a copied or caller-provided marker; replace preserves the entry's marker and scroll", () => {
  const existing = { page: "existing", position: 17, scroll: { window: { x: 0, y: 22 }, regions: [] } };
  window.history.replaceState({ [markerKey]: existing, island: 1 }, "");
  install();
  const value = { island: 2, [markerKey]: { page: "fake", position: 99 } };
  window.history.replaceState(value, "");
  expect(window.history.state).toEqual({ island: 2, [markerKey]: existing });
  window.history.pushState(value, "");
  expect(window.history.state).toEqual({ island: 2, [markerKey]: { page: "existing", position: 18 } });
  expect(value[markerKey]).toEqual({ page: "fake", position: 99 });
});

test("wrappers are own properties installed once and stay inert after uninstall", () => {
  install();
  const { pushState, replaceState } = window.history;
  expect(Object.hasOwn(window.history, "pushState")).toBe(true);
  expect(Object.hasOwn(window.history, "replaceState")).toBe(true);
  installPageSwap();
  expect(window.history.pushState).toBe(pushState);
  uninstall();
  window.history.pushState(null, "", "/app/old?tab=1");
  expect(window.history.state).toBeNull();
  window.history.replaceState({ island: 1 }, "");
  expect(window.history.state).toEqual({ island: 1 });
  install();
  expect(window.history.pushState).toBe(pushState);
  expect(window.history.replaceState).toBe(replaceState);
});

test("scroll restoration is manual for the whole install and restores the previous setting", () => {
  window.history.scrollRestoration = "auto";
  install();
  expect(String(window.history.scrollRestoration)).toBe("manual");
  uninstall();
  expect(String(window.history.scrollRestoration)).toBe("auto");
  window.history.scrollRestoration = "manual";
  install();
  uninstall();
  expect(String(window.history.scrollRestoration)).toBe("manual");
  window.history.scrollRestoration = "auto";
});

test("history helpers tolerate a swap installed by an older copy", () => {
  const swapKey = Symbol.for("@k2b/ssr/nav-swap");
  const shared: typeof globalThis & { [swapKey]?: { started: number } } = globalThis;
  shared[swapKey] = { started: 0 };
  const handler = mock();
  const stop = listenPopState(handler);
  try {
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    expect(handler).toHaveBeenCalledTimes(1);
    expect(() => cancelPageSwap()).not.toThrow();
  } finally {
    stop();
    delete shared[swapKey];
  }
});

test("listenPopState installed before nav handles same-page entries and hides cross-page entries", async () => {
  const handler = mock(() => {});
  const stop = listenPopState(handler);
  try {
    install();
    const entry = window.history.state;
    window.dispatchEvent(new PopStateEvent("popstate", { state: entry }));
    expect(handler).toHaveBeenCalledTimes(1);
    const fetch = spyOn(globalThis, "fetch").mockResolvedValue(response());
    const done = swapped("new");
    arrive({ [markerKey]: { page: "other", position: 12 } }, "/app/new");
    await done;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

test("a page back from the back-forward cache drops the swap it left pending", async () => {
  install();
  const requests = deferredFetch(true);
  const pending = swapPage("/app/requested");
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  requests[0]!.resolve(response());
  await pending;
  expect(window.location.pathname).toBe("/app/old");
  expect(document.querySelector("main b")!.textContent).toBe("old");
  expect(assign).not.toHaveBeenCalled();
});

test("the pageshow of a normal load leaves a pending swap alone", async () => {
  install();
  const requests = deferredFetch(true);
  const pending = swapPage("/app/new");
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
  requests[0]!.resolve(response());
  await pending;
  expect(document.title).toBe("new");
});

test.each([
  ["a foreign", { [markerKey]: { page: "cached", position: 3 } }],
  ["an unmarked", null],
])("persisted pageshow on %s entry starts a traversal swap", async (_kind, state) => {
  install();
  const shown = window.history.state[markerKey].page;
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(response());
  History.prototype.replaceState.call(window.history, state, "", "/app/new");
  const done = swapped("new");
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  await done;
  expect(fetch).toHaveBeenCalledTimes(1);
  if (state) expect(window.history.state).toEqual(state);
  else expect(window.history.state[markerKey].page).not.toBe(shown);
});

test("an unpatched unmarked push swaps on popstate and gains a new page id", async () => {
  install();
  const before = window.history.state[markerKey].page;
  History.prototype.pushState.call(window.history, null, "", "/app/new");
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(response());
  const done = swapped("new");
  window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  await done;
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(window.history.state[markerKey].page).not.toBe(before);
});

test.each([
  "old-string",
  { page: "", position: 1 },
  { page: "other", position: "1" },
  { page: "other", position: NaN },
  { page: "other", position: -1 },
  { page: "other", position: 1.5 },
  { page: "other", position: 1, scroll: { window: { x: 0, y: 0 }, regions: [{}] } },
])("invalid marker fails safe on traversal: %j", async (invalid) => {
  install();
  spyOn(globalThis, "fetch").mockResolvedValue(response());
  const done = swapped("new");
  arrive({ [markerKey]: invalid }, "/app/new");
  await done;
  const { page, position } = window.history.state[markerKey];
  expect(page).not.toBe(typeof invalid === "object" && invalid && "page" in invalid ? invalid.page : invalid);
  expect(Number.isSafeInteger(position) && position >= 0).toBe(true);
});

test.each(["push", "replace to another URL"])("an island %s during a traversal fetch drops it without reload", async (mode) => {
  install();
  const requests = deferredFetch(true);
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new");
  if (mode === "push") window.history.pushState(null, "", "/app/new");
  else window.history.replaceState({}, "", "/app/new?moved");
  const result = response();
  const read = spyOn(result, "text");
  requests[0]!.resolve(result);
  // The fetch continuation is queued before this continuation.
  await Promise.resolve();
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  expect(document.title).toBe("old");
  expect(reload).not.toHaveBeenCalled();
  expect(assign).not.toHaveBeenCalled();
});

test("an island replace that keeps the arriving URL still lets the traversal commit", async () => {
  install();
  const requests = deferredFetch(true);
  const done = swapped("new");
  arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new");
  window.history.replaceState({ island: 1 }, "", "/app/new");
  requests[0]!.resolve(response());
  await done;
  expect(window.history.state).toEqual({ island: 1, [markerKey]: { page: "other", position: 5 } });
});

test("a traversal redirect inside scope reloads the arriving URL without changing history", async () => {
  install();
  const done = Promise.withResolvers<void>();
  const reload = spyOn(window.location, "reload").mockImplementation(() => done.resolve());
  const redirected = response(html("redirected"), {}, "https://example.test/app/redirected");
  const read = spyOn(redirected, "text");
  spyOn(globalThis, "fetch").mockResolvedValue(redirected);
  const before = window.history.length;
  arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new#section");
  await done.promise;
  expect(reload).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
  expect(window.history.length).toBe(before);
  expect(window.location.href).toBe("https://example.test/app/new#section");
  expect(document.title).toBe("old");
});

test("pagehide persists scroll; reload restores window and keyed regions", () => {
  const snapshot = { window: { x: 0, y: 220 }, regions: [{ key: "list", x: 0, y: 80 }] };
  document.querySelector("main")!.insertAdjacentHTML("beforeend", '<div data-scroll-preserve="list"></div>');
  const region = document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!;
  region.scrollTop = 80;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => 220 });
  install();
  window.dispatchEvent(new Event("pagehide"));
  expect(window.history.state[markerKey].scroll).toEqual(snapshot);
  const page = window.history.state[markerKey].page;
  uninstall();
  newDocument();
  region.scrollTop = 0;
  const timing = { name: window.location.href, entryType: "navigation", startTime: 0, duration: 0, type: "reload", toJSON: () => ({}) };
  spyOn(window.performance, "getEntriesByType").mockReturnValue([timing]);
  install();
  expect(window.history.state[markerKey].page).toBe(page);
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 220);
  expect(region.scrollTop).toBe(80);
});

test("reinstall skips reload restoration and keeps in-memory departure scroll", () => {
  const stale = { window: { x: 0, y: 20 }, regions: [] };
  window.history.replaceState({ [markerKey]: { page: "remount", position: 4, scroll: stale } }, "");
  window.sessionStorage.setItem(scrollKey, JSON.stringify([["remount:4", stale]]));
  let y = 460;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  install();
  const entry = window.history.state;
  window.history.pushState(null, "", "/app/old?tab=2");
  // Both persisted sources predate this document's departure snapshot.
  History.prototype.replaceState.call(window.history, { [markerKey]: { ...window.history.state[markerKey], scroll: stale } }, "");
  uninstall();
  y = 0;
  const timing = { name: window.location.href, entryType: "navigation", startTime: 0, duration: 0, type: "reload", toJSON: () => ({}) };
  spyOn(window.performance, "getEntriesByType").mockReturnValue([timing]);
  const scroll = spyOn(window, "scrollTo");
  scroll.mockClear();
  install();
  const replays = scroll.mock.calls.length;
  arrive(entry);
  expect(scroll).toHaveBeenLastCalledWith(0, 460);
  expect(replays).toBe(0);
});

test.each(["swap", "push", "pagehide", "traversal"])("%s saves the shown entry after a dialog-only Back hidden from nav", async (mode) => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { key: "page", index: 0 }, entries: () => [] });
  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
  let y = 120;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  try {
    install();
    const page = window.history.state;
    window.history.pushState({ dialog: true }, "");
    navigation.currentEntry = { key: "dialog", index: 1 };
    navigation.dispatchEvent(
      Object.assign(new Event("navigate"), { navigationType: "traverse", destination: { key: "page" }, hashChange: false }),
    );
    // dialog-core consumes this popstate before nav; the Navigation API still reports its departure.
    History.prototype.replaceState.call(window.history, page, "");
    navigation.currentEntry = { key: "page", index: 0 };
    y = 460;
    if (mode === "pagehide") {
      window.dispatchEvent(new Event("pagehide"));
      expect(window.history.state[markerKey].scroll?.window.y).toBe(460);
      return;
    }
    if (mode === "push") {
      window.history.pushState(null, "", "/app/old?tab=1");
      // The marker of the shown entry counts, not the dialog that nav still tracks.
      expect(window.history.state[markerKey].position).toBe(page[markerKey].position + 1);
    } else {
      spyOn(globalThis, "fetch").mockResolvedValue(response());
      if (mode === "swap") await swapPage("/app/new");
      else {
        navigation.dispatchEvent(
          Object.assign(new Event("navigate"), { navigationType: "traverse", destination: { key: "other" }, hashChange: false }),
        );
        navigation.currentEntry = { key: "other", index: 1 };
        const done = swapped("new");
        arrive({ [markerKey]: { page: "other", position: 1 } }, "/app/new");
        await done;
      }
      spyOn(globalThis, "fetch").mockResolvedValue(response(html("old"), {}, "https://example.test/app/old"));
    }
    y = 0;
    const done = mode === "push" ? Promise.resolve() : swapped("old");
    arrive(page);
    await done;
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 460);
  } finally {
    uninstall();
    Reflect.deleteProperty(window, "navigation");
  }
});

test("departure snapshots survive pagehide and a reload before Forward", async () => {
  document.querySelector("main")!.insertAdjacentHTML("beforeend", '<div data-scroll-preserve="list"></div>');
  document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!.scrollTop = 60;
  let y = 130;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  install();
  const a = window.history.state;
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new", wrapper("new", scrollId))));
  await swapPage("/app/new");
  const b = {
    ...window.history.state,
    [markerKey]: { ...window.history.state[markerKey], scroll: { window: { x: 0, y: 20 }, regions: [{ key: "list", x: 0, y: 10 }] } },
  };
  y = 690;
  document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!.scrollTop = 90;
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("old", wrapper("old", scrollId)), {}, "https://example.test/app/old"));
  const back = swapped("old");
  arrive(a);
  await back;
  y = 130;
  window.dispatchEvent(new Event("pagehide"));
  uninstall();
  newDocument();
  y = 0;
  document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!.scrollTop = 0;
  const timing = { name: window.location.href, entryType: "navigation", startTime: 0, duration: 0, type: "reload", toJSON: () => ({}) };
  spyOn(window.performance, "getEntriesByType").mockReturnValue([timing]);
  install();
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 130);
  expect(document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!.scrollTop).toBe(60);
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new", wrapper("new", scrollId))));
  const forward = swapped("new");
  arrive(b, "/app/new");
  await forward;
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 690);
  expect(document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!.scrollTop).toBe(90);
});

test.each(["{", "null", "{}", '[null, [12, {}], ["bad", {}], ["bad-window", {"window":{"x":0,"y":"12"},"regions":[]}]]'])(
  "malformed stored scroll is ignored: %s",
  (stored) => {
    window.sessionStorage.setItem(scrollKey, stored);
    install();
    const entry = window.history.state[markerKey];
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(window.sessionStorage.getItem(scrollKey)!)).toEqual([
      [`${entry.page}:${entry.position}`, { window: { x: 0, y: 0 }, regions: [] }],
    ]);
  },
);

test("malformed stored snapshots do not drop the valid ones beside them", () => {
  const valid = { window: { x: 0, y: 15 }, regions: [{ key: "list", x: 0, y: 5 }] };
  const at = '"window":{"x":0,"y":1}';
  const malformed = [
    `null`,
    `["short"]`,
    `[5,{${at},"regions":[]}]`,
    `["long",{${at},"regions":[]},1]`,
    `["nothing",null]`,
    `["no-window",{"regions":[]}]`,
    `["no-x",{"window":{"y":1},"regions":[]}]`,
    `["infinite-x",{"window":{"x":1e999,"y":1},"regions":[]}]`,
    `["infinite-y",{"window":{"x":0,"y":1e999},"regions":[]}]`,
    `["regions-object",{${at},"regions":{}}]`,
    `["region-null",{${at},"regions":[null]}]`,
    `["region-without-key",{${at},"regions":[{"x":0,"y":1}]}]`,
    `["region-empty-key",{${at},"regions":[{"key":"","x":0,"y":1}]}]`,
    `["region-without-y",{${at},"regions":[{"key":"list","x":0}]}]`,
  ];
  window.sessionStorage.setItem(scrollKey, `[${JSON.stringify(["valid:1", valid])},${malformed.join(",")}]`);
  install();
  const entry = window.history.state[markerKey];
  window.dispatchEvent(new Event("pagehide"));
  expect(JSON.parse(window.sessionStorage.getItem(scrollKey)!)).toEqual([
    ["valid:1", valid],
    [`${entry.page}:${entry.position}`, { window: { x: 0, y: 0 }, regions: [] }],
  ]);
});

test.each(["getItem", "setItem"] as const)("unavailable storage (%s) does not break navigation", async (method) => {
  const storage = window.sessionStorage;
  const original = storage[method];
  const blocked = mock(() => {
    throw new DOMException("Storage unavailable", "SecurityError");
  });
  // spyOn() has no effect here: Happy DOM's storage ignores the assignment of a method.
  Object.defineProperty(storage, method, { configurable: true, value: blocked });
  try {
    install();
    window.dispatchEvent(new Event("pagehide"));
    expect(blocked).toHaveBeenCalled();
    expect(window.history.state[markerKey].scroll).toEqual({ window: { x: 0, y: 0 }, regions: [] });
    spyOn(globalThis, "fetch").mockResolvedValue(response());
    await swapPage("/app/new");
    expect(document.title).toBe("new");
  } finally {
    Object.defineProperty(storage, method, { configurable: true, value: original });
  }
});

test("the scroll map keeps the 50 most recently remembered entries, including after loading", () => {
  const snapshot = { window: { x: 0, y: 15 }, regions: [] };
  window.sessionStorage.setItem(scrollKey, JSON.stringify(Array.from({ length: 55 }, (_, index) => [`stored:${index}`, snapshot])));
  install();
  const initial = window.history.state;
  const entry = initial[markerKey];
  window.dispatchEvent(new Event("pagehide"));
  let stored = JSON.parse(window.sessionStorage.getItem(scrollKey)!);
  expect(stored).toHaveLength(50);
  expect(stored[0][0]).toBe("stored:6");
  for (let index = 0; index < 49; index++) window.history.pushState(null, "", `/app/old?tab=${index}`);
  // Revisiting an entry refreshes its recency rather than evicting it on the next push.
  arrive(initial);
  window.history.pushState(null, "", "/app/old?last");
  window.dispatchEvent(new Event("pagehide"));
  stored = JSON.parse(window.sessionStorage.getItem(scrollKey)!);
  expect(stored).toHaveLength(50);
  expect(stored.some(([key]: [string, unknown]) => key.startsWith("stored:"))).toBe(false);
  expect(stored.at(-2)[0]).toBe(`${entry.page}:${entry.position}`);
});

test("overlapping Back traversals keep A1's scroll for Forward", async () => {
  install();
  const a0 = window.history.state;
  window.history.pushState(null, "", "/app/old?tab=1");
  let y = 400;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  const a1 = window.history.state;
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("B"), {}, "https://example.test/app/B"));
  await swapPage("/app/B");
  y = 900;
  const requests = deferredFetch(true);
  arrive(a1, "/app/old?tab=1");
  arrive(a0);
  expect(requests[0]!.aborted).toBe(true);
  const done = swapped("old");
  requests[1]!.resolve(response(html("old"), {}, "https://example.test/app/old"));
  await done;
  requests[0]!.resolve(response(html("old"), {}, "https://example.test/app/old?tab=1"));
  await Promise.resolve();
  y = 0;
  arrive(a1, "/app/old?tab=1");
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 400);
  expect(document.title).toBe("old");
  expect(requests).toHaveLength(2);
});

test("a fragment after non-plain island state stays native with the Navigation API", () => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { key: "initial", index: 0 } });
  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
  const handler = mock();
  const stop = listenPopState(handler);
  try {
    install();
    const root = document.querySelector("[data-nav-root]");
    const requests = deferredFetch();
    window.history.pushState("tab-2", "", "/app/old?tab=2");
    expect(window.history.state).toBe("tab-2");
    navigation.currentEntry = { key: "tab", index: 1 };
    navigation.dispatchEvent(
      Object.assign(new Event("navigate"), { navigationType: "push", destination: { key: "fragment" }, hashChange: true }),
    );
    navigation.currentEntry = { key: "fragment", index: 2 };
    History.prototype.pushState.call(window.history, null, "", "/app/old?tab=2#notes");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    expect(requests).toHaveLength(0);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-nav-root]")).toBe(root);
    expect(document.title).toBe("old");
  } finally {
    stop();
    uninstall();
    Reflect.deleteProperty(window, "navigation");
  }
});

test("a fragment navigation during a pending traversal belongs to the arriving page and swaps it", async () => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { key: "initial", index: 3 }, entries: () => [] });
  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
  try {
    install();
    const requests = deferredFetch(true);
    navigation.dispatchEvent(
      Object.assign(new Event("navigate"), { navigationType: "traverse", destination: { key: "arrival" }, hashChange: false }),
    );
    navigation.currentEntry = { key: "arrival", index: 1 };
    arrive({ [markerKey]: { page: "other", position: 1 } }, "/app/new");
    // The hash link in the still-shown old column aborts the pending fetch before its fragment navigation.
    // Happy DOM's own fragment navigation is replaced by the explicit navigate, push, and popstate below.
    const native = (event: Event) => event.preventDefault();
    window.addEventListener("click", native);
    click("/app/new#section");
    window.removeEventListener("click", native);
    expect(requests[0]!.aborted).toBe(true);
    await Promise.resolve();
    navigation.dispatchEvent(
      Object.assign(new Event("navigate"), { navigationType: "push", destination: { key: "fragment" }, hashChange: true }),
    );
    navigation.currentEntry = { key: "fragment", index: 2 };
    History.prototype.pushState.call(window.history, null, "", "/app/new#section");
    const listener = mock();
    const stop = listenPopState(listener);
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    stop();
    expect(requests[0]!.aborted).toBe(true);
    expect(listener).not.toHaveBeenCalled();
    expect(window.history.state[markerKey]).toEqual({ page: "other", position: 2 });
    const done = swapped("new");
    requests[1]!.resolve(response());
    await done;
    expect(window.location.hash).toBe("#section");
    expect(window.history.state[markerKey]).toEqual({ page: "other", position: 2 });
  } finally {
    uninstall();
    Reflect.deleteProperty(window, "navigation");
  }
});

test("a hash that replaces the address keeps the entry's place and fetches nothing", () => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { key: "page", index: 4 }, entries: () => [] });
  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(response());
  try {
    install();
    const page = window.history.state[markerKey];
    // location.replace("#later")
    navigation.dispatchEvent(
      Object.assign(new Event("navigate"), { navigationType: "replace", destination: { key: "page" }, hashChange: true }),
    );
    History.prototype.replaceState.call(window.history, null, "", "/app/old#later");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    expect(window.history.state[markerKey]).toEqual({ page: page.page, position: page.position });
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    uninstall();
    Reflect.deleteProperty(window, "navigation");
  }
});

test("a hash navigation after a dialog Back that nav never saw departs from the page entry", () => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { key: "page", index: 4 }, entries: () => [] });
  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
  const navigate = (navigationType: string, key: string, hashChange: boolean) =>
    navigation.dispatchEvent(Object.assign(new Event("navigate"), { navigationType, destination: { key }, hashChange }));
  try {
    install();
    const page = window.history.state;
    let y = 120;
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
    window.history.pushState({ ...window.history.state, k2bDialog: 1 }, "");
    navigation.currentEntry = { key: "dialog", index: 5 };
    // dialog-core stops this Back before nav sees its popstate.
    navigate("traverse", "page", false);
    navigation.currentEntry = { key: "page", index: 4 };
    History.prototype.replaceState.call(window.history, page, "", "/app/old");
    y = 650;
    navigate("push", "", true);
    navigation.currentEntry = { key: "hash", index: 5 };
    History.prototype.pushState.call(window.history, null, "", "/app/old#later");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    expect(window.history.state[markerKey]).toEqual({ page: page[markerKey].page, position: page[markerKey].position + 1 });
    y = 0;
    navigate("traverse", "page", false);
    navigation.currentEntry = { key: "page", index: 4 };
    arrive(page);
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 650);
  } finally {
    uninstall();
    Reflect.deleteProperty(window, "navigation");
  }
});

test.each([
  ["a push", () => window.history.pushState(null, "", "/app/old?tab=B")],
  [
    "Back within the page",
    () => {
      const first = window.history.state;
      window.history.pushState(null, "", "/app/old?tab=B");
      arrive(first);
    },
  ],
  [
    "a jump to a fragment",
    () => {
      click("/app/old#part");
      History.prototype.pushState.call(window.history, null, "", "/app/old#part");
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    },
  ],
])("while a traversal loads, the scroll belongs to the entry that the page shows after %s", (_name, move) => {
  install();
  let y = 0;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  move();
  const { page, position } = window.history.state[markerKey];
  deferredFetch(true);
  arrive({ [markerKey]: { page: "other", position: position + 5 } }, "/app/other");
  y = 640;
  window.dispatchEvent(new Event("pagehide"));
  const stored = new Map<string, { window: { y: number } }>(JSON.parse(window.sessionStorage.getItem(scrollKey)!));
  expect(stored.get(`${page}:${position}`)?.window.y).toBe(640);
});

test("scrolling the shown page while a traversal loads keeps that scroll for Forward", async () => {
  install();
  let y = 0;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  const a = window.history.state;
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("B"), {}, "https://example.test/app/B"));
  await swapPage("/app/B");
  const b = window.history.state;
  y = 500;
  const requests = deferredFetch(true);
  arrive(a);
  y = 800;
  const back = swapped("old");
  requests[0]!.resolve(response(html("old"), {}, "https://example.test/app/old"));
  await back;
  y = 0;
  const forward = swapped("B");
  arrive(b, "/app/B");
  requests[1]!.resolve(response(html("B"), {}, "https://example.test/app/B"));
  await forward;
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 800);
});

test.each([
  ["the patched pushState", () => window.history.pushState([], "", "/app/new")],
  // Only the entry's key tells this one apart: nav's wrapper never sees the push.
  ["a push nav does not see", () => History.prototype.pushState.call(window.history, [], "", "/app/new")],
])("a newer unmarked entry at the same URL drops a traversal to an unmarked entry (%s)", async (_name, push) => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { key: "initial", index: 2 } });
  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
  try {
    install();
    const requests = deferredFetch(true);
    const reload = spyOn(window.location, "reload").mockImplementation(() => {});
    navigation.currentEntry = { key: "unmarked", index: 1 };
    arrive(null, "/app/new");
    navigation.currentEntry = { key: "newer", index: 2 };
    push();
    const result = response();
    const read = spyOn(result, "text");
    requests[0]!.resolve(result);
    await Promise.resolve();
    await Promise.resolve();
    expect(read).not.toHaveBeenCalled();
    expect(document.title).toBe("old");
    expect(reload).not.toHaveBeenCalled();
  } finally {
    uninstall();
    Reflect.deleteProperty(window, "navigation");
  }
});

test("a same-URL replace during a traversal to an unmarked entry keeps it unmarked and lets it commit", async () => {
  install();
  const shownPage = window.history.state[markerKey].page;
  const requests = deferredFetch(true);
  arrive(null, "/app/new");
  window.history.replaceState({ island: 1 }, "");
  expect(window.history.state).toEqual({ island: 1 });
  const done = swapped("new");
  requests[0]!.resolve(response());
  await done;
  expect(window.history.state.island).toBe(1);
  expect(window.history.state[markerKey].page).not.toBe(shownPage);
});

test("without the Navigation API a newer unmarked push at the same URL drops a traversal to an unmarked entry", async () => {
  install();
  const requests = deferredFetch(true);
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  arrive(null, "/app/new");
  window.history.pushState([], "", "/app/new");
  const result = response();
  const read = spyOn(result, "text");
  requests[0]!.resolve(result);
  await Promise.resolve();
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  expect(document.title).toBe("old");
  expect(reload).not.toHaveBeenCalled();
});

test("navigate(replace) that cancels a pending traversal gives the entry to the shown page", async () => {
  install();
  window.history.pushState(null, "", "/app/old?tab=1");
  const a1 = window.history.state;
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("B"), {}, "https://example.test/app/B"));
  await swapPage("/app/B");
  const b = window.history.state[markerKey];
  const requests = deferredFetch(true);
  arrive(a1, "/app/old?tab=1");
  navigate("/app/B?tab=2", { replace: true, viewTransition: false });
  expect(requests[0]!.aborted).toBe(true);
  expect(window.history.state[markerKey]).toEqual({ page: b.page, position: a1[markerKey].position });
});

test("a same-URL replace after a cancelled traversal gives the entry to the shown page", () => {
  install();
  const shown = window.history.state[markerKey];
  const requests = deferredFetch(true);
  arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new");
  cancelPageSwap();
  expect(requests[0]!.aborted).toBe(true);
  window.history.replaceState({ island: 1 }, "");
  expect(window.history.state).toEqual({ island: 1, [markerKey]: { page: shown.page, position: 5 } });
});

test.each(["preserve", "manual"] as const)(
  "a navigate() push with scroll %s records the departure scroll captured before the island changed the page",
  (scroll) => {
    install();
    const departing = window.history.state;
    let y = 0;
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
    const scrollSnapshot = { window: { x: 0, y: 900 }, regions: [] };
    // Shorter content already clamped the window before the push.
    navigate("/app/old?tab=short", { scrollSnapshot, scroll, viewTransition: false });
    y = 0;
    arrive(departing);
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 900);
  },
);

test("a navigate() that commits later records the scroll from before the island changed the page", async () => {
  install();
  const departing = window.history.state;
  let y = 900;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  const pending: (() => void | Promise<void>)[] = [];
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: (callback: () => void | Promise<void>) => pending.push(callback),
  });
  try {
    navigate("/app/old?tab=short");
    y = 0;
    await pending[0]!();
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
    arrive(departing);
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 900);
  } finally {
    Reflect.deleteProperty(document, "startViewTransition");
  }
});

test("a Link push records the scroll from before its handler changed the page", () => {
  install();
  const departing = window.history.state;
  let y = 900;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  const linkRoot = document.createElement("div");
  document.querySelector("nav")!.append(linkRoot);
  const dispose = render(
    () =>
      Link({
        href: "/app/old?tab=short",
        onNavigate: ({ push }) => {
          y = 0;
          push();
        },
        children: "tab",
      }),
    linkRoot,
  );
  try {
    linkRoot.querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    expect(window.location.search).toBe("?tab=short");
    arrive(departing);
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 900);
  } finally {
    dispose();
  }
});

test("a non-plain replace during a traversal fetch still lets the traversal commit", async () => {
  install();
  const requests = deferredFetch(true);
  arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new");
  window.history.replaceState([], "");
  const done = swapped("new");
  requests[0]!.resolve(response());
  await done;
  expect(window.history.state).toEqual([]);
  expect(document.title).toBe("new");
});

test("a cleanup replace during a traversal commit keeps the arriving page identity", async () => {
  install();
  const requests = deferredFetch(true);
  const dispose = () => window.history.replaceState({ cleanup: 1 }, "");
  window.addEventListener("ssr:island-dispose", dispose, { once: true });
  try {
    arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new");
    const done = swapped("new");
    requests[0]!.resolve(response());
    await done;
    expect(window.history.state).toEqual({ cleanup: 1, [markerKey]: { page: "other", position: 5 } });
  } finally {
    window.removeEventListener("ssr:island-dispose", dispose);
  }
});

test("a replace to a new URL during a traversal fetch gives the entry to the shown page", async () => {
  install();
  const shown = window.history.state[markerKey].page;
  const requests = deferredFetch(true);
  arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new");
  window.history.replaceState({}, "", "/app/old?edited");
  expect(window.history.state[markerKey]).toEqual({ page: shown, position: 5 });
  const result = response();
  const read = spyOn(result, "text");
  requests[0]!.resolve(result);
  await Promise.resolve();
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  expect(document.title).toBe("old");
});

test("a traversal stays superseded after replaces move the URL away and back", async () => {
  install();
  const requests = deferredFetch(true);
  arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new");
  window.history.replaceState({}, "", "/app/old?edited");
  window.history.replaceState({}, "", "/app/new");
  const result = response();
  const read = spyOn(result, "text");
  requests[0]!.resolve(result);
  await Promise.resolve();
  await Promise.resolve();
  expect(read).not.toHaveBeenCalled();
  expect(document.title).toBe("old");
});

test("an empty replaceState URL keeps a pending traversal to a hashed URL", async () => {
  install();
  const requests = deferredFetch(true);
  arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new#section");
  window.history.replaceState({ island: 1 }, "", "");
  const done = swapped("new");
  requests[0]!.resolve(response());
  await done;
  expect(window.location.hash).toBe("#section");
  expect(window.history.state[markerKey]).toEqual({ page: "other", position: 5 });
});

test("a cross-page traversal is reported as ssr:nav-popstate before nav hides it; a same-page one is not", async () => {
  install();
  const reported: unknown[] = [];
  const report = (event: Event) => reported.push("detail" in event ? event.detail : undefined);
  const raw: Event[] = [];
  const hear = (event: Event) => raw.push(event);
  window.addEventListener("ssr:nav-popstate", report);
  window.addEventListener("popstate", hear);
  try {
    const page = window.history.state;
    window.history.pushState(null, "", "/app/old?tab=1");
    const same = new PopStateEvent("popstate", { state: page });
    History.prototype.replaceState.call(window.history, page, "", "/app/old");
    window.dispatchEvent(same);
    expect(reported).toEqual([]);
    spyOn(globalThis, "fetch").mockResolvedValue(response());
    const done = swapped("new");
    const foreign = { [markerKey]: { page: "other", position: 2 } };
    History.prototype.replaceState.call(window.history, foreign, "", "/app/new");
    const cross = new PopStateEvent("popstate", { state: foreign });
    window.dispatchEvent(cross);
    expect(reported).toEqual([cross]);
    expect(raw).toEqual([same]);
    await done;
  } finally {
    window.removeEventListener("ssr:nav-popstate", report);
    window.removeEventListener("popstate", hear);
  }
});

test("a navigation that an ssr:nav-popstate listener starts wins over the reported traversal", async () => {
  install();
  const requests = deferredFetch(true);
  let later = Promise.resolve();
  const report = () => {
    later = swapPage("/app/B");
  };
  window.addEventListener("ssr:nav-popstate", report, { once: true });
  try {
    arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new");
    expect(requests).toHaveLength(2);
    expect(requests[0]!.aborted).toBe(true);
    expect(requests[1]!.aborted).toBe(false);
    requests[1]!.resolve(response(html("B"), {}, "https://example.test/app/B"));
    await later;
    expect(document.title).toBe("B");
  } finally {
    window.removeEventListener("ssr:nav-popstate", report);
  }
});

test("a marker-dropping replace during a traversal fetch keeps the arriving entry's stored scroll", async () => {
  install();
  const requests = deferredFetch(true);
  const scroll = { window: { x: 0, y: 640 }, regions: [] };
  arrive({ [markerKey]: { page: "other", position: 5, scroll } }, "/app/new");
  window.history.replaceState([], "");
  const done = swapped("new");
  requests[0]!.resolve(response());
  await done;
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 640);
});

test("a bfcache return to an earlier same-page entry keeps that entry's own scroll", () => {
  install();
  const a0 = window.history.state;
  let y = 200;
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  window.history.pushState(null, "", "/app/old?tab=1");
  y = 700;
  window.dispatchEvent(new Event("pagehide"));
  History.prototype.replaceState.call(window.history, a0, "", "/app/old");
  const show = new Event("pageshow");
  Object.defineProperty(show, "persisted", { value: true });
  window.dispatchEvent(show);
  window.dispatchEvent(new PopStateEvent("popstate", { state: a0 }));
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 200);
});

test("pagehide during traversal leaves the arriving entry's saved scroll intact", async () => {
  install();
  const requests = deferredFetch(true);
  const entry = { page: "other", position: 4, scroll: { window: { x: 0, y: 400 }, regions: [] } };
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => 900 });
  arrive({ [markerKey]: entry }, "/app/new");
  window.dispatchEvent(new Event("pagehide"));
  const saved = window.history.state[markerKey];
  const done = swapped("new");
  requests[0]!.resolve(response());
  await done;
  expect(saved).toEqual(entry);
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 400);
});

test.each(["reload", "back_forward"])("%s restores saved region scroll again after all initial islands mount", async (type) => {
  disposeIslands(document);
  document.querySelector("main")!.insertAdjacentHTML("beforeend", wrapper("list", scrollId));
  const snapshot = { window: { x: 0, y: 240 }, regions: [{ key: "list", x: 0, y: 110 }] };
  window.history.replaceState({ [markerKey]: { page: "reloaded", position: 4, scroll: snapshot } }, "");
  const timing = { name: window.location.href, entryType: "navigation", startTime: 0, duration: 0, type, toJSON: () => ({}) };
  spyOn(window.performance, "getEntriesByType").mockReturnValue([timing]);
  install();
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 240);
  mountIslands(document.querySelector("solid-island")!);
  await (window as unknown as Window).happyDOM.waitUntilComplete();
  expect(window.scrollTo).toHaveBeenCalledTimes(1);
  await import(`${prefix}/${scrollId}.js`);
  mountIslands(document);
  await (window as unknown as Window).happyDOM.waitUntilComplete();
  expect(document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')?.scrollTop).toBe(110);
  expect(window.scrollTo).toHaveBeenCalledTimes(2);
});

test("a normal document load starts at the top, whatever scroll its entry holds", () => {
  const snapshot = { window: { x: 0, y: 240 }, regions: [] };
  window.history.replaceState({ [markerKey]: { page: "loaded", position: 4, scroll: snapshot } }, "");
  const timing = { name: window.location.href, entryType: "navigation", startTime: 0, duration: 0, type: "navigate", toJSON: () => ({}) };
  spyOn(window.performance, "getEntriesByType").mockReturnValue([timing]);
  install();
  expect(window.scrollTo).not.toHaveBeenCalled();
});

test("the reload replay notices a last island that renders nothing", async () => {
  disposeIslands(document);
  document.querySelector("main")!.innerHTML =
    `${wrapper("list", scrollId)}<solid-island data-id="nothing"><!--ssr-props:${JSON.stringify(toJSON({}))}--></solid-island>`;
  const snapshot = { window: { x: 0, y: 240 }, regions: [{ key: "list", x: 0, y: 110 }] };
  window.history.replaceState({ [markerKey]: { page: "reloaded", position: 4, scroll: snapshot } }, "");
  const timing = { name: window.location.href, entryType: "navigation", startTime: 0, duration: 0, type: "reload", toJSON: () => ({}) };
  spyOn(window.performance, "getEntriesByType").mockReturnValue([timing]);
  install();
  await import(`${prefix}/${scrollId}.js`);
  mountIslands(document);
  await (window as unknown as Window).happyDOM.waitUntilComplete();
  const region = document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!;
  expect(region.scrollTop).toBe(0);
  mount(() => null, 'solid-island[data-id="nothing"]');
  await (window as unknown as Window).happyDOM.waitUntilComplete();
  expect(region.scrollTop).toBe(110);
});

test.each(["wheel", "touchstart", "keydown", "pointerdown"])("%s before initial islands mount cancels the reload replay", async (input) => {
  const snapshot = { window: { x: 0, y: 240 }, regions: [{ key: "list", x: 0, y: 110 }] };
  const timing = { name: window.location.href, entryType: "navigation", startTime: 0, duration: 0, type: "reload", toJSON: () => ({}) };
  spyOn(window.performance, "getEntriesByType").mockReturnValue([timing]);
  await import(`${prefix}/${scrollId}.js`);
  // The control proves that cancelling input, rather than a missing replay, preserves the person's scroll.
  for (const cancel of [false, true]) {
    newDocument();
    disposeIslands(document);
    document.querySelector("main")!.innerHTML = wrapper("list", scrollId);
    window.history.replaceState({ [markerKey]: { page: "reloaded", position: 4, scroll: snapshot } }, "");
    install();
    if (cancel) window.dispatchEvent(new Event(input));
    mountIslands(document);
    await (window as unknown as Window).happyDOM.waitUntilComplete();
    // The region exists only after mounting, so only the replay can give it the saved position.
    expect(document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!.scrollTop).toBe(cancel ? 0 : 110);
    uninstall();
  }
});

test.each([
  ["navigate() push", () => navigate("/app/old?tab=2", { viewTransition: false })],
  ["navigate() replace", () => navigate("/app/old?tab=2", { replace: true, viewTransition: false })],
  ["raw push", () => window.history.pushState(null, "", "/app/old?tab=2")],
])("a %s before the initial islands mount cancels the reload replay", async (_name, move) => {
  const snapshot = { window: { x: 0, y: 240 }, regions: [{ key: "list", x: 0, y: 110 }] };
  const timing = { name: window.location.href, entryType: "navigation", startTime: 0, duration: 0, type: "reload", toJSON: () => ({}) };
  spyOn(window.performance, "getEntriesByType").mockReturnValue([timing]);
  await import(`${prefix}/${scrollId}.js`);
  disposeIslands(document);
  document.querySelector("main")!.innerHTML = wrapper("list", scrollId);
  window.history.replaceState({ [markerKey]: { page: "reloaded", position: 4, scroll: snapshot } }, "");
  install();
  move();
  const calls = (window.scrollTo as ReturnType<typeof mock>).mock.calls.length;
  mountIslands(document);
  await (window as unknown as Window).happyDOM.waitUntilComplete();
  expect(document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!.scrollTop).toBe(0);
  expect((window.scrollTo as ReturnType<typeof mock>).mock.calls.length).toBe(calls);
});

test("Navigation API supplies base and arriving positions and captures the departing entry before popstate", async () => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { key: "initial", index: 71 }, entries: () => [] });
  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
  try {
    install();
    const initial = window.history.state[markerKey];
    expect(initial.position).toBe(71);
    let y = 310;
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
    navigation.dispatchEvent(
      Object.assign(new Event("navigate"), { navigationType: "traverse", destination: { key: "arrival" }, hashChange: false }),
    );
    navigation.currentEntry = { key: "arrival", index: 65 };
    spyOn(globalThis, "fetch").mockResolvedValue(response());
    const done = swapped("new");
    arrive(null, "/app/new");
    // The shown page scrolls while the arriving page loads; its last snapshot wins.
    y = 990;
    await done;
    expect(window.history.state[markerKey].position).toBe(65);
    const back = swapped("old");
    spyOn(globalThis, "fetch").mockResolvedValue(response(html("old"), {}, "https://example.test/app/old"));
    arrive({ [markerKey]: initial });
    await back;
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 990);
  } finally {
    uninstall();
    Reflect.deleteProperty(window, "navigation");
  }
});

test("a rejected push keeps the tracked position even when the current state is unmarked", () => {
  install();
  const initial = window.history.state[markerKey];
  window.history.replaceState([], "");
  const length = window.history.length;
  expect(() => window.history.pushState(null, "", "https://other.test/")).toThrow(DOMException);
  expect(window.history.length).toBe(length);
  expect(window.history.state).toEqual([]);
  window.history.pushState(null, "", "/app/old?tab=1");
  expect(window.history.state[markerKey]).toEqual({ page: initial.page, position: initial.position + 1 });
});

test.each(["replace", "push", "swap", "replacing swap"])(
  "after a state without a marker, a %s counts on from the tracked entry",
  async (mode) => {
    install();
    const { page } = window.history.state[markerKey];
    window.history.pushState(null, "", "/app/old?tab=1");
    const tab = window.history.state;
    window.history.pushState(null, "", "/app/old?tab=2");
    const next = window.history.state;
    let y = 700;
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
    // The history stays one entry longer than the place of this one, so its length is no position.
    arrive(tab, "/app/old?tab=1");
    window.history.replaceState("filter", "");
    expect(window.history.state).toBe("filter");
    const { position } = tab[markerKey];
    if (mode === "swap" || mode === "replacing swap") {
      const replace = mode === "replacing swap";
      spyOn(globalThis, "fetch").mockResolvedValue(response());
      await swapPage("/app/new", { replace });
      expect(window.history.state[markerKey]).toEqual({ page: expect.any(String), position: position + (replace ? 0 : 1) });
      return;
    }
    if (mode === "push") {
      window.history.pushState(null, "", "/app/old?tab=3");
      expect(window.history.state[markerKey]).toEqual({ page, position: position + 1 });
      return;
    }
    window.history.replaceState({ island: 1 }, "");
    expect(window.history.state[markerKey]).toEqual({ page, position });
    // With the position of tab 2, this entry would take over its scroll.
    y = 50;
    arrive(next, "/app/old?tab=2");
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 700);
  },
);

test("an old uninstall cannot change scroll restoration after a new install", () => {
  window.history.scrollRestoration = "auto";
  install();
  const oldUninstall = uninstall;
  uninstall();
  install();
  oldUninstall();
  expect(String(window.history.scrollRestoration)).toBe("manual");
  uninstall();
  expect(String(window.history.scrollRestoration)).toBe("auto");
});

test.each(failures)("a traversal's %s failure reloads only the arriving entry", async (_name, make) => {
  install();
  const done = Promise.withResolvers<void>();
  const reload = spyOn(window.location, "reload").mockImplementation(() => done.resolve());
  spyOn(globalThis, "fetch").mockResolvedValue(make());
  const before = window.history.length;
  arrive({ [markerKey]: { page: "other", position: 7 } }, "/app/new");
  await done.promise;
  expect(reload).toHaveBeenCalledTimes(1);
  expect(window.history.length).toBe(before);
  expect(document.title).toBe("old");
  expect(assign).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

test("a late failure after marking an unmarked traversal still reloads", async () => {
  install();
  const done = Promise.withResolvers<void>();
  const reload = spyOn(window.location, "reload").mockImplementation(() => done.resolve());
  spyOn(globalThis, "fetch").mockResolvedValue(response());
  spyOn(HTMLElement.prototype, "focus").mockImplementation(() => {
    throw new Error("focus failed");
  });
  arrive(null, "/app/new");
  await done.promise;
  expect(window.history.state[markerKey]).toEqual({ page: expect.any(String), position: expect.any(Number) });
  expect(reload).toHaveBeenCalledTimes(1);
});

test("same-page traversal restores window before the island and leaves region scroll to it", () => {
  const snapshot = { window: { x: 0, y: 130 }, regions: [{ key: "list", x: 0, y: 90 }] };
  window.history.replaceState({ [markerKey]: { page: "same", position: 3, scroll: snapshot } }, "");
  install();
  window.history.pushState(null, "", "/app/old?tab=1");
  document.querySelector("main")!.insertAdjacentHTML("beforeend", '<div data-scroll-preserve="list"></div>');
  const region = document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')!;
  region.scrollTop = 12;
  const stop = listenPopState(() => {
    // The departure map takes precedence over the older persisted snapshot.
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
    expect(region.scrollTop).toBe(12);
    window.scrollTo(0, 777);
  });
  try {
    arrive({ [markerKey]: { page: "same", position: 3, scroll: snapshot } });
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 777);
  } finally {
    stop();
  }
});

const clampedCases = ["none", "scroll", "sideways", "navigate"];
test.each(clampedCases)("a clamped same-page restore retries after the island renders (island: %p)", async (island) => {
  // Clamped to the top, the retry guard cannot tell a newer navigation from no change.
  let max = island === "navigate" ? 0 : 300;
  let x = 0;
  let y = 0;
  const previousScrollX = Object.getOwnPropertyDescriptor(window, "scrollX");
  Object.defineProperty(window, "scrollX", { configurable: true, get: () => x });
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  spyOn(window, "scrollTo").mockImplementation(((left: number, top: number) => {
    x = left;
    y = Math.min(top, max);
  }) as typeof window.scrollTo);
  install();
  const tall = window.history.state;
  y = 900;
  window.history.pushState(null, "", "/app/old?tab=short");
  y = 0;
  const stop = listenPopState(() => {
    // The island renders the taller entry synchronously in its handler.
    max = 2000;
    if (island === "scroll") window.scrollTo(0, 50);
    if (island === "sideways") window.scrollTo(40, y);
  });
  try {
    arrive(tall);
    // A newer navigation in the same frame owns the scroll; navigate(replace) keeps the entry and its top position.
    if (island === "navigate") navigate("/app/old?tab=edited", { replace: true, viewTransition: false });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect([x, y]).toEqual({ none: [0, 900], scroll: [0, 50], sideways: [40, 300], navigate: [0, 0] }[island]!);
  } finally {
    stop();
    if (previousScrollX) Object.defineProperty(window, "scrollX", previousScrollX);
    else Reflect.deleteProperty(window, "scrollX");
  }
});

test("a cleanup that moves history during a traversal commit loads where it went", async () => {
  install();
  const reload = spyOn(window.location, "reload").mockImplementation(() => {});
  const requests = deferredFetch(true);
  const reported: unknown[] = [];
  const report = (event: Event) => reported.push({ ...(event as CustomEvent).detail, reloads: reload.mock.calls.length });
  window.addEventListener("ssr:nav-fallback", report);
  const dispose = () => navigate("/app/new?moved", { viewTransition: false });
  window.addEventListener("ssr:island-dispose", dispose, { once: true });
  try {
    arrive({ [markerKey]: { page: "other", position: 5 } }, "/app/new");
    const disposed = new Promise((resolve) => window.addEventListener("ssr:island-dispose", resolve, { once: true }));
    requests[0]!.resolve(response());
    await disposed;
    await Promise.resolve();
    expect(window.location.search).toBe("?moved");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reported).toEqual([{ reason: "history", url: window.location.href, reloads: 0 }]);
    expect(document.title).toBe("old");
  } finally {
    window.removeEventListener("ssr:nav-fallback", report);
    window.removeEventListener("ssr:island-dispose", dispose);
  }
});

test("a traversal restores stored window and region scroll after mounting the new island", async () => {
  install();
  const snapshot = { window: { x: 0, y: 240 }, regions: [{ key: "list", x: 0, y: 110 }] };
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new", wrapper("new", scrollId))));
  const done = swapped("new");
  arrive({ [markerKey]: { page: "other", position: 4, scroll: snapshot } }, "/app/new");
  await done;
  expect(document.querySelector<HTMLElement>('[data-scroll-preserve="list"]')?.scrollTop).toBe(110);
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 240);
});

test.each([false, true])("page-owned regions start at the top on a swap (replace: %p)", async (replace) => {
  const content = '<div data-scroll-preserve="page" data-scroll-page></div><div data-scroll-preserve="shared"></div>';
  document.querySelector("[data-nav-root]")!.insertAdjacentHTML("beforeend", content);
  document.querySelector<HTMLElement>('[data-scroll-preserve="page"]')!.scrollTop = 240;
  document.querySelector<HTMLElement>('[data-scroll-preserve="shared"]')!.scrollTop = 80;
  install();
  spyOn(globalThis, "fetch").mockResolvedValue(response(html("new", content)));
  await swapPage("/app/new", { replace });
  expect(document.querySelector<HTMLElement>('[data-scroll-preserve="page"]')?.scrollTop).toBe(0);
  expect(document.querySelector<HTMLElement>('[data-scroll-preserve="shared"]')?.scrollTop).toBe(80);
  expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
  if (!replace) {
    spyOn(globalThis, "fetch").mockResolvedValue(response(html("old", content), {}, "https://example.test/app/old"));
    const back = swapped("old");
    window.history.back();
    await back;
    expect(document.querySelector<HTMLElement>('[data-scroll-preserve="page"]')?.scrollTop).toBe(240);
    expect(document.querySelector<HTMLElement>('[data-scroll-preserve="shared"]')?.scrollTop).toBe(80);
  }
});

test("committed swap signal follows mount, scroll, focus and announcement for click, replace and Back", async () => {
  install();
  const signals: Element[] = [];
  const swapped = (event: Event) => {
    if (!(event instanceof CustomEvent)) throw new Error("Expected a custom event");
    signals.push(event.detail.root);
    expect(event.detail.root).toBe(document.querySelector("[data-nav-root]"));
    expect(document.querySelector("solid-island b")?.textContent).toBe(document.title);
    expect(document.activeElement).toBe(document.querySelector("h1"));
    expect(document.querySelector("[data-nav-announcer]")?.textContent).toBe(document.title);
    expect(window.scrollTo).toHaveBeenCalled();
  };
  window.addEventListener("ssr:nav-swapped", swapped);
  const done = () => new Promise<void>((resolve) => window.addEventListener("ssr:nav-swapped", () => resolve(), { once: true }));
  try {
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => response(), { preconnect: fetch.preconnect }));
    const clicked = done();
    click("/app/new");
    await clicked;
    expect(signals).toHaveLength(1);
    await swapPage("/app/new", { replace: true });
    expect(signals).toHaveLength(2);
    spyOn(globalThis, "fetch").mockResolvedValue(response(html("old"), {}, "https://example.test/app/old"));
    const back = done();
    window.history.back();
    await back;
    expect(signals).toHaveLength(3);
  } finally {
    window.removeEventListener("ssr:nav-swapped", swapped);
  }
});

test("fallback emits no committed swap signal", async () => {
  install();
  const swapped = mock(() => {});
  window.addEventListener("ssr:nav-swapped", swapped);
  try {
    spyOn(globalThis, "fetch").mockResolvedValue(response("forbidden", { status: 403 }));
    await swapPage("/app/new");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(swapped).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("ssr:nav-swapped", swapped);
  }
});

const asyncScrollFixture = () => {
  const region = document.createElement("div");
  region.dataset.scrollPreserve = "async-list";
  document.querySelector("[data-nav-root]")!.append(region);
  install();
  const first = window.history.state;
  region.scrollTop = 240;
  window.history.pushState(null, "", "/app/old?tab=B");
  const second = window.history.state;
  region.scrollTop = 400;
  const completions: Array<() => void> = [];
  const stop = listenPopState(({ deferScrollRestore }) => completions.push(deferScrollRestore()));
  return { region, first, second, completions, stop };
};

test("deferred traversal scroll restores the saved entry after a late DOM commit, once", () => {
  const f = asyncScrollFixture();
  try {
    arrive(f.first, "/app/old");
    expect(f.region.scrollTop).toBe(400);
    const replacement = f.region.cloneNode() as HTMLElement;
    f.region.replaceWith(replacement);
    replacement.scrollTop = 0;
    f.completions[0]!();
    expect(replacement.scrollTop).toBe(240);
    replacement.scrollTop = 60;
    f.completions[0]!();
    expect(replacement.scrollTop).toBe(60);
    arrive(f.second, "/app/old?tab=B");
    f.completions[1]!();
    expect(replacement.scrollTop).toBe(400);
  } finally {
    f.stop();
  }
});

test("deferred traversal scroll keeps the target snapshot through another traversal before commit", () => {
  const f = asyncScrollFixture();
  try {
    arrive(f.first, "/app/old");
    arrive(f.second, "/app/old?tab=B");
    f.completions[0]!(); // stale completion cannot restore A onto B
    expect(f.region.scrollTop).toBe(400);
    f.completions[1]!();
    arrive(f.first, "/app/old");
    f.region.scrollTop = 0;
    f.completions[2]!();
    expect(f.region.scrollTop).toBe(240); // A was never rendered during the first traversal
  } finally {
    f.stop();
  }
});

test("deferred traversal scroll rejects an old completion even after returning to the same entry", () => {
  const f = asyncScrollFixture();
  try {
    arrive(f.first, "/app/old");
    arrive(f.second, "/app/old?tab=B");
    f.completions[1]!();
    arrive(f.first, "/app/old");
    f.region.scrollTop = 0;
    f.completions[0]!();
    expect(f.region.scrollTop).toBe(0);
    f.completions[2]!();
    expect(f.region.scrollTop).toBe(240);
  } finally {
    f.stop();
  }
});

test("Back and Forward reuse the passive wheel listener until the shared installation ends", () => {
  const add = spyOn(window, "addEventListener");
  const remove = spyOn(window, "removeEventListener");
  const f = asyncScrollFixture();
  try {
    expect(installPageSwap()).toBe(uninstall);
    arrive(f.first);
    f.completions[0]!();
    expect(f.region.scrollTop).toBe(240);
    arrive(f.second, "/app/old?tab=B");
    window.dispatchEvent(new Event("wheel"));
    f.region.scrollTop = 90;
    f.completions[1]!();
    expect(f.region.scrollTop).toBe(90);
    const listeners = add.mock.calls.filter(([type]) => type === "wheel");
    expect(listeners).toHaveLength(1);
    expect(listeners[0]![2]).toEqual({ capture: true, passive: true });
    expect(remove.mock.calls.filter(([type]) => type === "wheel")).toHaveLength(0);
    uninstall();
    expect(remove.mock.calls.filter(([type]) => type === "wheel")).toEqual([["wheel", listeners[0]![1], true]]);
  } finally {
    f.stop();
  }
});

test.each(["push", "replace", "helper", "wheel", "touchstart", "keydown", "pointerdown", "uninstall"])(
  "deferred traversal scroll yields to %s",
  (intent) => {
    const f = asyncScrollFixture();
    try {
      arrive(f.first, "/app/old");
      if (intent === "push") window.history.pushState(null, "", "/app/old?new");
      if (intent === "replace") window.history.replaceState(null, "", "/app/old?new");
      if (intent === "helper") cancelPageSwap();
      if (["wheel", "touchstart", "keydown", "pointerdown"].includes(intent)) window.dispatchEvent(new Event(intent));
      if (intent === "uninstall") uninstall();
      f.region.scrollTop = 70;
      f.completions[0]!();
      expect(f.region.scrollTop).toBe(70);
    } finally {
      f.stop();
    }
  },
);

test("deferred traversal scroll survives a same-URL state replace and persists its target before a pending reload", () => {
  const f = asyncScrollFixture();
  try {
    arrive(f.first, "/app/old");
    window.history.replaceState({ application: true }, "");
    window.dispatchEvent(new Event("pagehide"));
    expect(window.history.state[markerKey].scroll.regions.find((r: { key: string }) => r.key === "async-list").y).toBe(240);
    f.region.scrollTop = 0;
    f.completions[0]!();
    expect(f.region.scrollTop).toBe(240);
  } finally {
    f.stop();
  }
});

test("deferred traversal scroll without an installed owner is inert", () => {
  let complete = () => {};
  const stop = listenPopState(({ deferScrollRestore }) => {
    complete = deferScrollRestore();
  });
  try {
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(() => complete()).not.toThrow();
  } finally {
    stop();
  }
});

test.each([false, true])("deferred traversal scroll yields to an unprevented native form (prevented: %p)", (prevented) => {
  const f = asyncScrollFixture();
  const form = document.createElement("form");
  document.body.append(form);
  form.addEventListener("submit", (event) => {
    event.stopPropagation();
    if (prevented) event.preventDefault();
  });
  try {
    arrive(f.first, "/app/old");
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    f.region.scrollTop = 70;
    f.completions[0]!();
    expect(f.region.scrollTop).toBe(prevented ? 240 : 70);
  } finally {
    f.stop();
    form.remove();
  }
});

test.each([false, true])("deferred traversal scroll yields to native Navigation API events (prevented: %p)", (prevented) => {
  const navigation = Object.assign(new EventTarget(), { currentEntry: { key: "current", index: 1 } });
  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
  const f = asyncScrollFixture();
  try {
    arrive(f.first, "/app/old");
    if (prevented) navigation.addEventListener("navigate", (event) => event.preventDefault(), { once: true });
    navigation.dispatchEvent(
      Object.assign(new Event("navigate", { cancelable: true }), {
        navigationType: "push",
        hashChange: false,
        destination: { key: "new-document", sameDocument: false },
      }),
    );
    f.region.scrollTop = 70;
    f.completions[0]!();
    expect(f.region.scrollTop).toBe(prevented ? 240 : 70);
  } finally {
    f.stop();
    uninstall();
    Reflect.deleteProperty(window, "navigation");
  }
});

test("deferred traversal scroll ignores forms targeting another window", () => {
  const f = asyncScrollFixture();
  const form = document.createElement("form");
  form.target = "_blank";
  document.body.append(form);
  try {
    arrive(f.first, "/app/old");
    form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    f.region.scrollTop = 70;
    f.completions[0]!();
    expect(f.region.scrollTop).toBe(240);
  } finally {
    f.stop();
    form.remove();
  }
});
