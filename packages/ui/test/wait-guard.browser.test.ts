import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, waitInPage, waitInPageAsync } from "../test/browser";

// `waitForFunction` calls its condition once per try and takes a promise for a yes, so the browser of the tests refuses
// one and every other answer that is not a plain value, in whatever form the condition is written (#6799).

const html = `<!doctype html><title>Ready then fetch(it)</title><main data-async="">Docs</main>
<script>
  window.ready = true;
  window.values = [1, 2];
  window.harness = { save: () => Promise.resolve(false), text: () => "a" };
  setTimeout(() => { window.done = true; }, 100);
</script>`;

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === "/strict")
        return new Response(html.replace(/<script>[\s\S]*<\/script>/, ""), {
          headers: { "content-type": "text/html", "content-security-policy": "default-src 'self'" },
        });
      return new Response(pathname === "/popup" ? '<!doctype html><a href="/docs/async" target="_blank">Open</a>' : html, {
        headers: { "content-type": "text/html" },
      });
    },
  });
  browser = await launchBrowser();
}, launchHookMs);

afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

const withPage = async (run: (page: Page) => Promise<void>, path = "/") => {
  const page = await browser.newPage();
  try {
    await page.goto(new URL(path, server.url).href);
    await run(page);
  } finally {
    await page.close();
  }
};

/** The message of the error that `waiting` fails with. */
const failure = async (waiting: Promise<unknown>): Promise<string> =>
  waiting.then(
    () => "no error",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

const refused = /Answer this wait, at .*wait-guard\.browser\.test\.ts:\d+, with a plain value.*waitInPageAsync/s;
const unreadable = /Write this wait, at .*wait-guard\.browser\.test\.ts:\d+, as a function: a text has to be/s;

const stored = async () => false;
function counted() {
  return new Promise((resolve) => resolve(0));
}
const conditions = {
  stored: async () => false,
  counted() {
    return caches.keys();
  },
};
const again = conditions.stored;

type Harness = Window & {
  done?: boolean;
  ready?: boolean;
  values: number[];
  harness: { save: () => Promise<unknown>; text: () => string };
};

const asynchronous: Record<string, (page: Page) => Promise<unknown>> = {
  "async arrow": (page) => page.waitForFunction(async () => (await fetch("/frames")).ok),
  "async function": (page) =>
    page.waitForFunction(async function () {
      return false;
    }),
  "async truthy answer": (page) => page.waitForFunction(async () => true),
  waitInPage: (page) => waitInPage(page, "stored", async () => false),
  "text that calls an async function": (page) => page.waitForFunction("(async () => false)()"),
  "text that is an async function": (page) => page.waitForFunction("async () => false"),
  "text that calls the browser": (page) => page.waitForFunction("fetch('/ready')"),
  "text with a condition before the call": (page) => page.waitForFunction('window.ready && fetch("/ready")'),
  "text with a new promise": (page) => waitInPage(page, "stored", "new Promise((resolve) => resolve(false))" as unknown as () => unknown),
  "text that is a function": (page) => page.waitForFunction("(() => window.done)"),
  "function that answers with a function": (page) => page.waitForFunction(() => () => false),
  "async generator for waitForURL": (page) => page.waitForURL(async function* () {} as unknown as (url: URL) => boolean),
  "new promise": (page) => page.waitForFunction(() => new Promise((resolve) => resolve(false))),
  "promise that never settles": (page) => page.waitForFunction(() => new Promise(() => {})),
  "promise that rejects": (page) => page.waitForFunction(() => Promise.reject(new Error("no"))),
  "then of a browser call": (page) =>
    page.waitForFunction(() => navigator.serviceWorker.getRegistration().then((registration) => !!registration)),
  "promise on a later return": (page) =>
    page.waitForFunction(() => {
      if ((window as Window & { never?: boolean }).never) return true;
      return Promise.resolve(false);
    }),
  "promise behind a condition": (page) => page.waitForFunction<unknown>(() => (window as unknown as Harness).ready && fetch("/ready")),
  "call of an inner async function": (page) =>
    page.waitForFunction(() => {
      const inner = async () => false;
      return inner();
    }),
  "named async function": (page) => page.waitForFunction(stored),
  "named function that returns a promise": (page) => page.waitForFunction(counted, 1),
  "caches.has": (page) => page.waitForFunction(() => caches.has("x")),
  "service worker registration": (page) => page.waitForFunction(() => window.navigator.serviceWorker.getRegistration()),
  "service worker ready": (page) => page.waitForFunction(() => navigator.serviceWorker.ready),
  "variable that holds a promise": (page) =>
    page.waitForFunction(() => {
      const request = fetch("/x");
      return request;
    }),
  "function called in place": (page) => page.waitForFunction(() => (async () => false)()),
  "member function": (page) => page.waitForFunction(conditions.stored),
  "method shorthand": (page) => page.waitForFunction(conditions.counted),
  "function under another name": (page) => page.waitForFunction(again),
  "call of the application": (page) => page.waitForFunction(() => (window as unknown as Harness).harness.save()),
  "a method of a response": (page) => page.waitForFunction(() => new Response("{}").json()),
  "later assignment": (page) =>
    page.waitForFunction(() => {
      let request: Promise<unknown> | undefined;
      request = fetch("/x");
      return request;
    }),
  "function chosen when the test runs": (page) => page.waitForFunction(server ? async () => false : () => true),
  "object with a then of its own": (page) =>
    page.waitForFunction<unknown>(() => ({ then: (resolve: (value: boolean) => void) => resolve(false) })),
  "object whose then throws": (page) =>
    page.waitForFunction<unknown>(() => ({
      get then(): never {
        throw new Error("own error");
      },
    })),
  "revoked proxy": (page) =>
    page.waitForFunction<unknown>(() => {
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();
      return proxy;
    }),
  "object whose then throws, for waitForURL": (page) =>
    page.waitForURL((() => ({
      get then(): never {
        throw new Error("own error");
      },
    })) as unknown as (url: URL) => boolean),
  frame: (page) => page.mainFrame().waitForFunction(async () => false),
  locator: (page) => page.locator("main").waitForFunction(async () => false),
  waitForURL: (page) => page.waitForURL((async (url: URL) => url.pathname === "/never") as unknown as (url: URL) => boolean),
  "waitForURL of a frame": (page) =>
    page.mainFrame().waitForURL((async (url: URL) => url.pathname === "/never") as unknown as (url: URL) => boolean),
};

describe("a condition that answers with no plain value fails at once", () => {
  test.each(Object.keys(asynchronous))("%s", async (name) => {
    await withPage(async (page) => {
      expect(await failure(asynchronous[name]!(page))).toMatch(refused);
    });
  });

  test("waitForURL on a later address", () =>
    withPage(async (page) => {
      const waiting = failure(page.waitForURL(((url: URL) => url.pathname !== "/" && Promise.resolve(false)) as (url: URL) => boolean));
      await page.evaluate(() => history.pushState(null, "", "/next"));
      expect(await waiting).toMatch(refused);
    }));

  test("on a page that opens by itself, and in a context of its own", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(new URL("/popup", server.url).href);
      const [popup] = await Promise.all([context.waitForEvent("page"), page.getByRole("link").click()]);
      await popup.waitForURL("**/docs/async");
      expect(await failure(popup.waitForFunction(async () => false))).toMatch(refused);
    } finally {
      await context.close();
    }
  });
});

// Texts that the guard cannot read: it cannot say what they answer, so it asks for a function.
const unreadableTexts: Record<string, string> = {
  statements: "const answer = fetch('/x'); answer",
  "async generator function": "async function *f() { yield 1 }",
  "comment in front": "/* wait */ document.title !== ''",
  "line comment in front": "// wait\ndocument.title !== ''",
};

describe("a text that is not clearly one expression is refused", () => {
  test.each(Object.keys(unreadableTexts))("%s", async (name) => {
    await withPage(async (page) => {
      expect(await failure(page.waitForFunction(unreadableTexts[name]!))).toMatch(unreadable);
    });
  });
});

// The forms of the review of #7189, each with what Playwright does without the guard and what the wait does with it.
// `without` was seen with the `guardWaits` call taken out of `browser.ts`. No row passes with the guard.
const forms: { form: string; condition: string | (() => unknown); without: RegExp; guard: RegExp }[] = [
  {
    form: "function*",
    condition: function* () {
      yield 1;
    },
    without: /SyntaxError/,
    guard: refused,
  },
  {
    form: "async function*",
    condition: async function* () {
      yield 1;
    },
    without: /SyntaxError/,
    guard: refused,
  },
  { form: "text of a class", condition: "class X {}", without: /Timeout 500ms/, guard: unreadable },
  { form: "text of a block behind a comment", condition: "/* a */ {}", without: /Timeout 500ms/, guard: unreadable },
  { form: "text of a generator declaration", condition: "async function* f() { yield 1 }", without: /Timeout 500ms/, guard: unreadable },
  { form: "text of a declaration with a call", condition: "function f() { return 1; } f()", without: /SyntaxError/, guard: unreadable },
];

describe("a wait that fails without the guard fails with it", () => {
  test.each(forms.map((row) => [row.form, row] as const))("%s", async (_form, { condition, guard }) => {
    await withPage(async (page) => {
      expect(await failure(page.waitForFunction(condition as string, undefined, { timeout: 500 }))).toMatch(guard);
    });
  });
});

const correct: Record<string, (page: Page) => Promise<unknown>> = {
  "function by name": (page) => {
    const mounted = () => document.querySelector("main") !== null;
    return page.waitForFunction(mounted);
  },
  "then of a value": (page) =>
    page.waitForFunction(() => (window as unknown as Harness).values.every((value) => (value as { then?: unknown }).then === undefined)),
  "inner async function": (page) =>
    page.waitForFunction(() => {
      const later = async () => 1;
      void later();
      return (window as unknown as Harness).done;
    }),
  text: (page) => page.waitForFunction("window.done === true"),
  "text with a semicolon": (page) => page.waitForFunction("window.done === true;"),
  "text that begins with a regular expression": (page) => page.waitForFunction("/Ready/.test(document.title);"),
  "answers that cannot be turned into a text": async (page) => {
    await page.evaluate("import('data:text/javascript,export const a = 1').then((m) => { window.lib = m })");
    await page.waitForFunction(() => (window as unknown as { lib: object }).lib);
    await page.waitForFunction(() => Object.create(null));
    await page.waitForFunction(() => [Object.create(null), Symbol("a")]);
    await page.waitForFunction(() => /(?<a>Ready)/.exec(document.title)?.groups);
    await page.waitForFunction(() =>
      (Object as unknown as { groupBy: (items: number[], key: () => string) => object }).groupBy([1], () => "a"),
    );
    await page.waitForFunction(() => ({ toString: () => 1, [Symbol.toPrimitive]: () => ({}) }));
    await page.waitForFunction(() => ({
      get [Symbol.toStringTag](): never {
        throw new Error("own error");
      },
    }));
  },
  "the window of a frame from another origin": async (page) => {
    await page.evaluate(() => document.body.append(Object.assign(document.createElement("iframe"), { src: "data:text/html,other" })));
    await page.waitForFunction(() => document.querySelector("iframe")?.contentWindow);
  },
  "text that begins with a parenthesis": (page) => page.waitForFunction("(() => window.done)() === true"),
  "selector with async": (page) => page.waitForFunction('document.querySelector("[data-async]") !== null'),
  "selector of a locator": (page) => page.waitForSelector("[data-async]"),
  "title with then and fetch": (page) => page.waitForFunction('document.title === "Ready then fetch(it)"'),
  argument: (page) => page.waitForFunction(({ ready }) => ready, { ready: 1 }),
  "destructured argument": (page) => page.waitForFunction(({ state: [request] }) => request, { state: [1] }),
  "browser objects": (page) => page.waitForFunction(() => caches !== undefined && navigator.serviceWorker !== undefined),
  "call of the application": (page) => page.waitForFunction(() => (window as unknown as Harness).harness.text() === "a"),
  "compared promise": (page) => page.waitForFunction(() => fetch("/x") !== undefined),
  "argument named like a promise": (page) => page.waitForFunction((stored) => stored === true, true),
  waitInPage: (page) => waitInPage(page, "done", () => (window as unknown as Harness).done),
  waitInPageAsync: (page) => waitInPageAsync(page, "stored", async () => true),
  "frame and locator": async (page) => {
    await page.mainFrame().waitForFunction(() => (window as unknown as Harness).done);
    await page.locator("main").waitForFunction((main) => main.textContent === "Docs");
  },
};

describe("a condition that answers without a promise is left alone", () => {
  test.each(Object.keys(correct))("%s", async (name) => {
    await withPage(async (page) => {
      await correct[name]!(page);
    });
  });

  test("waitForURL with a glob, a text, and a function", () =>
    withPage(async (page) => {
      for (const path of ["/docs/async", "/await", "/async-tasks"]) {
        const byGlob = page.waitForURL(`**${path}`);
        const byBareObject = page.waitForURL((url) => (url.pathname === path ? Object.create(null) : false));
        const byFunction = page.waitForURL((url) => url.pathname === path);
        const byFrame = page.mainFrame().waitForURL((url) => url.pathname === path);
        await page.evaluate((path) => history.pushState(null, "", path), path);
        await Promise.all([byGlob, byBareObject, byFunction, byFrame, page.waitForURL(new URL(path, server.url).href)]);
      }
    }));

  test("returns the handle of the answer, takes a handle, polls, and survives a navigation", () =>
    withPage(async (page) => {
      const main = await page.waitForFunction(() => document.querySelector("main"));
      expect(await main.evaluate((element) => element?.textContent)).toBe("Docs");
      await page.waitForFunction((element) => element?.textContent === "Docs", main, { polling: 10 });
      const waiting = page.waitForFunction(() => location.pathname === "/docs" && (window as unknown as Harness).done, undefined, {
        polling: 20,
      });
      await page.goto(new URL("/docs", server.url).href);
      await waiting;
    }));

  test("keeps the errors of Playwright with the line of the test", () =>
    withPage(async (page) => {
      const late = await page.waitForFunction(() => false, undefined, { timeout: 100 }).catch((error: Error) => error);
      expect(late).toMatchObject({ name: "TimeoutError" });
      expect((late as Error).message).toContain("waitForFunction: Timeout 100ms exceeded.");
      expect((late as Error).stack).toContain("wait-guard.browser.test.ts:");
      const thrown = await failure(
        page.waitForFunction(() => {
          throw new Error("broken condition");
        }),
      );
      expect(thrown).toContain("waitForFunction: Error: broken condition");
      expect(await failure(page.waitForFunction("missing.value"))).toContain("missing");
      expect(await failure(page.waitForURL(() => false, { timeout: 100 }))).toContain("Timeout 100ms exceeded.");
    }));

  test("works on a page with a strict Content Security Policy", () =>
    withPage(async (page) => {
      await page.waitForFunction(() => document.querySelector("main") !== null);
      await page.waitForFunction("document.querySelector('main') !== null");
      const later = page.waitForFunction(() => document.querySelector("aside") !== null);
      await page.evaluate(() => setTimeout(() => document.body.append(document.createElement("aside")), 50));
      await later;
      expect(await failure(page.waitForFunction(async () => false))).toMatch(refused);
    }, "/strict"));
});
