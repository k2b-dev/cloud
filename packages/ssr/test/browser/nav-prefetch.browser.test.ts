import { afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { installPrefetch, PREFETCH_INTENT_MS, PREFETCH_LIMIT, PREFETCH_TTL_MS, type Prefetcher } from "../../src/nav-prefetch";

type Request = { url: string; headers: Headers; signal: AbortSignal; resolve: (response: Response) => void };
let requests: Request[] = [];
let answer: "now" | "held" = "now";
let arrived: () => void = () => {};
const page = (label: string) =>
  new Response(`<!doctype html><title>${label}</title><main data-nav-root><h1>${label}</h1></main>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
let prefetcher: Prefetcher;
let warmed: string[] = [];

beforeAll(() => {
  // No request leaves the test: the prefetcher wraps this stand-in when it first installs.
  XMLHttpRequest.prototype.send = () => {};
  // The prefetcher wraps whatever fetch is installed when it first installs; route it through one test double.
  window.fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const url = String(input instanceof Request ? input.url : input);
        const signal = init?.signal ?? new AbortController().signal;
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        requests.push({ url, headers: new Headers(init?.headers), signal, resolve });
        arrived();
        if (answer === "now") resolve(page(new URL(url, location.href).pathname));
      }),
    { preconnect: fetch.preconnect },
  );
});
beforeEach(() => {
  requests = [];
  answer = "now";
  warmed = [];
  prefetcher = installPrefetch(
    (anchor) => (anchor.hasAttribute("data-skip") ? undefined : { url: new URL(anchor.href), scope: "/app" }),
    () => true,
    (fetched) => warmed.push(fetched.title),
  );
});
afterEach(() => {
  prefetcher.uninstall();
  document.body.replaceChildren();
});

const link = (path: string, attributes = "") => {
  const template = document.createElement("template");
  template.innerHTML = `<a href="${path}" ${attributes}>${path}</a>`;
  const anchor = template.content.firstElementChild as HTMLAnchorElement;
  document.body.append(anchor);
  return anchor;
};
const press = (anchor: HTMLAnchorElement, pointerType = "touch") =>
  anchor.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, button: 0, pointerType }));
const nextRequest = () => new Promise<void>((resolve) => (arrived = resolve));
const taken = async (path: string, scope = "/app") => {
  const result = prefetcher.take(new URL(path, location.href).href, scope);
  return result ? await result.page : undefined;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a press prefetches at once with a purpose header, and the swap takes the parsed page once", async () => {
  press(link("/app/a"));
  expect(requests.map((request) => new URL(request.url).pathname)).toEqual(["/app/a"]);
  expect(requests[0]!.headers.get("purpose")).toBe("prefetch");
  expect(requests[0]!.headers.get("accept")).toBe("text/html");
  const loaded = await taken("/app/a#part");
  expect(loaded?.status).toBe(200);
  expect(loaded?.document?.querySelector("h1")?.textContent).toBe("/app/a");
  expect(warmed).toEqual(["/app/a"]);
  expect(await taken("/app/a")).toBeUndefined();
});

test("resting the mouse prefetches after the intent delay; leaving earlier prefetches nothing", async () => {
  const anchor = link("/app/rest");
  const started = performance.now();
  const request = nextRequest();
  anchor.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  await request;
  expect(performance.now() - started).toBeGreaterThanOrEqual(PREFETCH_INTENT_MS - 5);
  expect(requests).toHaveLength(1);

  const passed = link("/app/passed");
  passed.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  passed.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
  // fixed wait: nothing observable happens when no prefetch starts; wait out the intent delay twice.
  await new Promise((resolve) => setTimeout(resolve, PREFETCH_INTENT_MS * 2));
  expect(requests).toHaveLength(1);
});

test("keyboard focus prefetches after the intent delay", async () => {
  const anchor = link("/app/focus");
  const request = nextRequest();
  anchor.focus();
  await request;
  expect(new URL(requests[0]!.url).pathname).toBe("/app/focus");
});

test("the cache keeps the newest pages up to its limit and drops the oldest", async () => {
  const paths = Array.from({ length: PREFETCH_LIMIT + 2 }, (_, index) => `/app/p${index}`);
  for (const path of paths) {
    press(link(path));
    await settle();
  }
  expect(requests).toHaveLength(paths.length);
  expect(await taken(paths[0]!)).toBeUndefined();
  expect(await taken(paths[1]!)).toBeUndefined();
  for (const path of paths.slice(2)) expect((await taken(path))?.status).toBe(200);
});

test("a fresh page is not fetched again, and a newer intent aborts the unfinished prefetch", async () => {
  const done = link("/app/done");
  press(done);
  await settle();
  press(done);
  expect(requests).toHaveLength(1);

  answer = "held";
  press(link("/app/first"));
  press(link("/app/second"));
  expect(requests.map((request) => [new URL(request.url).pathname, request.signal.aborted])).toEqual([
    ["/app/done", false],
    ["/app/first", true],
    ["/app/second", false],
  ]);
  requests[2]!.resolve(page("/app/second"));
  expect(await taken("/app/first")).toBeUndefined();
  expect((await taken("/app/second"))?.status).toBe(200);
});

test("a prefetched page expires after its lifetime", async () => {
  press(link("/app/old"));
  await settle();
  const now = performance.now();
  const clock = spyOn(performance, "now").mockReturnValue(now + PREFETCH_TTL_MS + 1);
  try {
    expect(await taken("/app/old")).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});

test("a request that may change server state drops every prefetched page, also one still loading", async () => {
  press(link("/app/a"));
  await settle();
  await fetch("/api/read");
  expect((await taken("/app/a"))?.status).toBe(200);

  press(link("/app/b"));
  await settle();
  answer = "held";
  press(link("/app/c"));
  const write = fetch("/api/write", { method: "POST" });
  expect(await taken("/app/b")).toBeUndefined();
  expect(requests.find((request) => request.url.endsWith("/app/c"))?.signal.aborted).toBe(true);
  expect(await taken("/app/c")).toBeUndefined();

  // A prefetch made while the write runs may still show the state before it: the answer drops it again.
  answer = "now";
  press(link("/app/d"));
  await settle();
  requests.find((request) => request.url.endsWith("/api/write"))!.resolve(new Response("{}"));
  await write;
  await settle();
  expect(await taken("/app/d")).toBeUndefined();
});

test("form submissions and XMLHttpRequest writes drop prefetched pages; reads keep them", async () => {
  press(link("/app/a"));
  await settle();
  const read = new XMLHttpRequest();
  read.open("GET", "/api/read");
  read.send();
  expect((await taken("/app/a"))?.status).toBe(200);

  press(link("/app/b"));
  await settle();
  const form = document.createElement("form");
  document.body.append(form);
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(await taken("/app/b")).toBeUndefined();

  press(link("/app/c"));
  await settle();
  const xhr = new XMLHttpRequest();
  xhr.open("DELETE", "/api/item");
  xhr.send();
  expect(await taken("/app/c")).toBeUndefined();
});

test("data saver and 2G connections prefetch nothing", async () => {
  for (const connection of [{ saveData: true }, { effectiveType: "2g" }, { effectiveType: "slow-2g" }]) {
    Object.defineProperty(navigator, "connection", { value: connection, configurable: true });
    try {
      press(link("/app/thrifty"));
    } finally {
      Reflect.deleteProperty(navigator, "connection");
    }
  }
  expect(requests).toEqual([]);
});

test("links the target refuses, other buttons, and another scope at the swap get no prefetched page", async () => {
  press(link("/app/skip", "data-skip"));
  link("/app/right").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 2, pointerType: "mouse" }));
  expect(requests).toEqual([]);
  press(link("/app/scoped"));
  await settle();
  expect(await taken("/app/scoped", "/other")).toBeUndefined();
});

test("uninstalling stops listening and drops what it fetched", async () => {
  answer = "held";
  press(link("/app/pending"));
  prefetcher.uninstall();
  expect(requests[0]!.signal.aborted).toBe(true);
  press(link("/app/after"));
  expect(requests).toHaveLength(1);
});
