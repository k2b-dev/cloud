import { afterEach, beforeAll, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { installPrefetch, type LoadedPage, PREFETCH_TTL_MS, type Prefetcher, type TakenPage } from "../../src/nav-prefetch";

type Request = { url: string; headers: Headers; signal: AbortSignal; resolve: (response: Response) => void };
let requests: Request[] = [];
let answer: "now" | "held" = "now";
/** The session generation the test server renders pages under; undefined sends no header. */
let rendered: string | undefined = "g1";
const page = (label: string) =>
  new Response(`<!doctype html><title>${label}</title><main data-nav-root><h1>${label}</h1></main>`, {
    headers: { "content-type": "text/html; charset=utf-8", ...(rendered ? { "Nav-Generation": rendered } : {}) },
  });
let prefetcher: Prefetcher;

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
        if (answer === "now") resolve(page(new URL(url, location.href).pathname));
      }),
    { preconnect: fetch.preconnect },
  );
});
beforeEach(() => {
  requests = [];
  answer = "now";
  prefetcher = installPrefetch(
    (anchor) => (anchor.hasAttribute("data-skip") ? undefined : { url: new URL(anchor.href), scope: "/app" }),
    () => true,
    "sg",
  );
  rendered = "g1";
  document.cookie = "sg=g1; path=/";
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
  links.set(path, anchor);
  return anchor;
};
const press = (anchor: HTMLAnchorElement, init: PointerEventInit = {}) =>
  anchor.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, composed: true, button: 0, isPrimary: true, pointerType: "touch", ...init }),
  );
/** The link created last for each path: its activation is the one that may take the request. */
const links = new Map<string, HTMLAnchorElement>();
const take = (path: string, scope = "/app", anchor = links.get(path.split("#")[0]!)!) =>
  prefetcher.take(anchor, new URL(path, location.href).href, scope);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
/** Whether the swap would refuse this taken answer at its commit. */
const stale = async (taken: TakenPage | undefined): Promise<boolean | undefined> => {
  if (!taken) return undefined;
  const loaded: LoadedPage = await taken.page;
  return taken.stale(loaded);
};

test("a press starts the click's request at once with a purpose header, and only that click takes it, once", async () => {
  press(link("/app/a"));
  expect(requests.map((request) => new URL(request.url).pathname)).toEqual(["/app/a"]);
  expect(requests[0]!.headers.get("purpose")).toBe("prefetch");
  expect(requests[0]!.headers.get("accept")).toBe("text/html");
  const taken = take("/app/a#part");
  expect((await taken?.page)?.text).toContain("<h1>/app/a</h1>");
  expect(await stale(taken)).toBe(false);
  expect(take("/app/a")).toBeUndefined();
});

test("hover and focus fetch nothing: a page fetched on intent would bypass the server's check at the click", async () => {
  const anchor = link("/app/rest");
  anchor.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
  anchor.focus();
  await settle();
  expect(requests).toEqual([]);
});

test("a newer press, a cancelled press, or a click elsewhere drops the early request", async () => {
  answer = "held";
  press(link("/app/first"));
  press(link("/app/second"));
  expect(requests.map((request) => [new URL(request.url).pathname, request.signal.aborted])).toEqual([
    ["/app/first", true],
    ["/app/second", false],
  ]);
  window.dispatchEvent(new PointerEvent("pointercancel"));
  expect(requests[1]!.signal.aborted).toBe(true);
  expect(take("/app/second")).toBeUndefined();

  press(link("/app/third"));
  expect(take("/app/other")).toBeUndefined();
  expect(requests[2]!.signal.aborted).toBe(true);
  expect(take("/app/third")).toBeUndefined();
});

test("an early request older than its lifetime is not used", async () => {
  press(link("/app/old"));
  const now = performance.now();
  const clock = spyOn(performance, "now").mockReturnValue(now + PREFETCH_TTL_MS + 1);
  try {
    expect(take("/app/old")).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});

test("a write before the click drops the early request; one after the take marks the taken answer stale", async () => {
  press(link("/app/a"));
  await fetch("/api/read");
  expect(await stale(take("/app/a"))).toBe(false);

  answer = "held";
  press(link("/app/b"));
  const write = fetch("/api/write", { method: "POST" });
  expect(requests.find((request) => request.url.endsWith("/app/b"))?.signal.aborted).toBe(true);
  expect(take("/app/b")).toBeUndefined();
  requests.find((request) => request.url.endsWith("/api/write"))!.resolve(new Response("{}"));
  await write;

  // Taken by the click, still loading: a write that starts or ends now must still keep it from committing.
  answer = "now";
  press(link("/app/c"));
  const taken = take("/app/c")!;
  expect(await stale(taken)).toBe(false);
  answer = "held";
  const later = fetch("/api/later", { method: "PATCH" });
  expect(await stale(taken)).toBe(true);
  requests.at(-1)!.resolve(new Response("{}"));
  await later;
});

test("form submissions and XMLHttpRequest writes drop the early request; reads keep it", async () => {
  press(link("/app/a"));
  const read = new XMLHttpRequest();
  read.open("GET", "/api/read");
  read.send();
  expect(await stale(take("/app/a"))).toBe(false);

  press(link("/app/b"));
  const form = document.createElement("form");
  document.body.append(form);
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  expect(take("/app/b")).toBeUndefined();

  press(link("/app/c"));
  const xhr = new XMLHttpRequest();
  xhr.open("DELETE", "/api/item");
  xhr.send();
  expect(take("/app/c")).toBeUndefined();
});

test("an answer from another session generation, or one without any, is never committed", async () => {
  press(link("/app/a"));
  const current = take("/app/a")!;
  expect(await stale(current)).toBe(false);

  // Another tab signed in or out: the server's Set-Cookie changed the shared cookie.
  press(link("/app/b"));
  const before = take("/app/b")!;
  document.cookie = "sg=g2; path=/";
  expect(await stale(before)).toBe(true);

  // A server that names no generation, or a browser without the cookie, never commits an early answer.
  rendered = undefined;
  press(link("/app/c"));
  expect(await stale(take("/app/c"))).toBe(true);
  rendered = "g2";
  document.cookie = "sg=; path=/; max-age=0";
  press(link("/app/d"));
  expect(await stale(take("/app/d"))).toBe(true);
});

test("a page restored from the back-forward cache drops the early request", () => {
  press(link("/app/a"));
  // Happy DOM drops `persisted` from the init dictionary.
  const restored = new Event("pageshow");
  Object.defineProperty(restored, "persisted", { value: true });
  window.dispatchEvent(restored);
  expect(take("/app/a")).toBeUndefined();
});

test("a press with a modifier key starts nothing, and only the pressed link's own activation takes the request", async () => {
  for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) press(link("/app/new-tab"), { [modifier]: true });
  press(link("/app/middle"), { button: 1, pointerType: "mouse" });
  expect(requests).toEqual([]);

  const pressed = link("/app/same");
  press(pressed);
  // Another link to the same page, or swapPage() from code, is another activation.
  expect(take("/app/same", "/app", link("/app/same"))).toBeUndefined();
  expect(requests[0]!.signal.aborted).toBe(true);
  press(pressed);
  expect(await stale(take("/app/same", "/app", pressed))).toBe(false);
});

test("an abandoned press frees its request when its time is up, without waiting for another press", async () => {
  answer = "held";
  jest.useFakeTimers();
  try {
    press(link("/app/long-press"));
    jest.advanceTimersByTime(PREFETCH_TTL_MS - 1);
    expect(requests[0]!.signal.aborted).toBe(false);
    jest.advanceTimersByTime(1);
  } finally {
    jest.useRealTimers();
  }
  expect(requests[0]!.signal.aborted).toBe(true);
});

test("data saver and 2G connections, refused links and other buttons start nothing", async () => {
  for (const connection of [{ saveData: true }, { effectiveType: "2g" }, { effectiveType: "slow-2g" }]) {
    Object.defineProperty(navigator, "connection", { value: connection, configurable: true });
    try {
      press(link("/app/thrifty"));
    } finally {
      Reflect.deleteProperty(navigator, "connection");
    }
  }
  press(link("/app/skip", "data-skip"));
  press(link("/app/right"), { button: 2, pointerType: "mouse" });
  press(link("/app/second-finger"), { isPrimary: false });
  expect(requests).toEqual([]);
  press(link("/app/scoped"));
  expect(take("/app/scoped", "/other")).toBeUndefined();
});

test("uninstalling stops listening and aborts the early request", () => {
  answer = "held";
  press(link("/app/pending"));
  prefetcher.uninstall();
  expect(requests[0]!.signal.aborted).toBe(true);
  press(link("/app/after"));
  expect(requests).toHaveLength(1);
});
