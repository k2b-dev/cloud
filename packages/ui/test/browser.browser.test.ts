import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type BrowserContext, errors, type Route } from "playwright";
import {
  browserName,
  hoverInPlace,
  killProcessGroup,
  launchBrowser,
  launchBudgetMs,
  pageErrors,
  processGroupAlive,
  recordTestServer,
  settled,
  viewTransitionEnded,
  waitInPage,
  waitInPageAsync,
} from "../test/browser";

if (process.env.UI_BROWSER_RECOVERY_CHILD === "1") {
  await import("./browser-recovery.browser-suite");
} else if (process.env.UI_BROWSER_RECOVERY_CHILD === "network") {
  await import("./browser-network-change.browser-suite");
} else if (process.env.UI_BROWSER_RECOVERY_CHILD === "replacement") {
  await import("./browser-replacement-recovery.browser-suite");
} else {
  let browser: Browser;
  let server: ReturnType<typeof Bun.serve>;
  // Another origin for cross-origin requests: same address, another port.
  let other: ReturnType<typeof Bun.serve>;
  const serve = () =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/hang" || path === "/never" || path === "/_ssr/_reload") return new Promise<Response>(() => {});
        // The next document takes a moment, so the page that a navigation leaves keeps waiting for it.
        if (path === "/next") await Bun.sleep(500);
        // A module script whose import never arrives: the page parses, and DOMContentLoaded waits for the module.
        if (path === "/module")
          return new Response('<!doctype html><script type="module" src="/entry.js"></script>', {
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        if (path === "/entry.js") return new Response('import "/never";', { headers: { "Content-Type": "text/javascript" } });
        return new Response(path === "/stalled" ? '<!doctype html><img src="/never">' : "<!doctype html><p>Start</p>", {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    });
  beforeAll(async () => {
    server = serve();
    other = serve();
    browser = await launchBrowser();
  }, 30_000);
  afterAll(async () => {
    try {
      await browser?.close();
    } finally {
      await Promise.all([server?.stop(true), other?.stop(true)]);
    }
  });

  // A stream that opens again once when it fails, as a live chat does: a navigation cancels the first request, and
  // WebKit refuses the second, which starts while the page waits for the next document (#1579).
  const reconnectingStream = (url: string) => {
    void fetch(url).catch(() => fetch(url).catch(() => {}));
  };

  test("pageErrors() ignores only WebKit's report of a same-origin load that a test's navigation refused", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const errors = pageErrors(page);
      const reported: string[] = [];
      page.on("pageerror", (error) => reported.push(`${error.name}:/${error.message}`));
      const hang = new URL("/hang", server.url).href;
      const refused = `Fetch API cannot load ${hang} due to access control checks.`;
      await page.goto(new URL("/start", server.url).href);
      await page.evaluate(reconnectingStream, hang);
      await page.goto(new URL("/next", server.url).href);
      expect(errors).toEqual([]);
      // WebKit did report the refusal, so a plain pageerror listener fails here.
      expect(reported).toEqual(browserName === "webkit" ? [refused] : []);

      // The same refusal during a navigation the page starts itself is reported.
      await page.evaluate(reconnectingStream, hang);
      await page.evaluate(() => setTimeout(() => location.assign("/next?again")));
      await page.waitForURL(new URL("/next?again", server.url).href);
      expect(errors).toEqual(browserName === "webkit" ? [refused] : []);
    } finally {
      await context.close();
    }
  }, 20_000);

  test("pageErrors() ignores WebKit's refused read of a Blob during a test's navigation, not during one of the page", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const errors = pageErrors(page);
      const reported: string[] = [];
      page.on("pageerror", (error) => reported.push(error.name));
      // The navigation cancels the request, so the page reads what it holds while it waits for its next document.
      const readWhenCancelled = (url: string) => {
        void fetch(url).catch(() => new Blob(["picture"]).text().catch(() => {}));
      };
      const hang = new URL("/hang", server.url).href;
      await page.goto(new URL("/start", server.url).href);
      await page.evaluate(readWhenCancelled, hang);
      await page.goto(new URL("/next", server.url).href);
      expect(errors).toEqual([]);
      // WebKit did report the refused read.
      expect(reported).toEqual(browserName === "webkit" ? ["Cannot load blob"] : []);

      await page.evaluate(readWhenCancelled, hang);
      await page.evaluate(() => setTimeout(() => location.assign("/next?again")));
      await page.waitForURL(new URL("/next?again", server.url).href);
      const refused = expect.stringMatching(/^Cannot load blob:http:\/\/\S+ due to access control checks\.$/);
      expect(errors).toEqual(browserName === "webkit" ? [refused] : []);
    } finally {
      await context.close();
    }
  }, 20_000);

  test("pageErrors() ignores the development server's refused reload stream, also when the page itself navigates", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const errors = pageErrors(page);
      const reported: string[] = [];
      page.on("pageerror", (error) => reported.push(`${error.name}:/${error.message}`));
      // The page is on its way to the next document, as after a click, when a stream opens.
      const leaveWith = (stream: string) => {
        location.assign("/next");
        setTimeout(() => new EventSource(stream), 50);
      };
      const refusalOf = (path: string) => `EventSource cannot load ${new URL(path, server.url).href} due to access control checks.`;
      for (const stream of ["/_ssr/_reload", "/hang"]) {
        await page.goto(new URL("/start", server.url).href);
        await page.evaluate(leaveWith, stream);
        await page.waitForURL(new URL("/next", server.url).href);
      }
      // WebKit reported both; only the application's own stream counts.
      expect(reported).toEqual(browserName === "webkit" ? [refusalOf("/_ssr/_reload"), refusalOf("/hang")] : []);
      expect(errors).toEqual(browserName === "webkit" ? [refusalOf("/hang")] : []);
    } finally {
      await context.close();
    }
  }, 20_000);

  test("pageErrors() reports an unhandled rejection of a failed fetch, also during a test's navigation", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const errors = pageErrors(page);
      await page.route("**/fails", (route) => route.abort());
      await page.goto(new URL("/start", server.url).href);
      const first = page.waitForEvent("pageerror");
      await page.evaluate(() => {
        void fetch("/fails");
      });
      await first;
      const failed = browserName === "webkit" ? "Unhandled Promise Rejection: TypeError: Load failed" : "TypeError: Failed to fetch";
      expect(errors).toEqual([failed]);

      // WebKit rejects the refused second request unhandled; Chromium leaves both requests open until the page goes.
      const hang = new URL("/hang", server.url).href;
      await page.evaluate((url) => {
        void fetch(url).catch(() => fetch(url));
      }, hang);
      await page.goto(new URL("/next", server.url).href);
      expect(errors).toEqual(browserName === "webkit" ? [failed, failed] : [failed]);
    } finally {
      await context.close();
    }
  }, 20_000);

  test("pageErrors() reports an access-control failure without a navigation and one for another origin during it", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const errors = pageErrors(page);
      await page.goto(new URL("/start", server.url).href);
      // The other origin answers without CORS headers.
      const blocked = new URL("/start", other.url).href;
      const reported = browserName === "webkit" ? page.waitForEvent("pageerror") : undefined;
      await page.evaluate(
        (url) =>
          fetch(url).then(
            () => "loaded",
            () => "blocked",
          ),
        blocked,
      );
      await reported;
      const otherHang = new URL("/hang", other.url).href;
      await page.evaluate(reconnectingStream, otherHang);
      await page.goto(new URL("/next", server.url).href);
      expect(errors).toEqual(
        browserName === "webkit"
          ? [
              `Fetch API cannot load ${blocked} due to access control checks.`,
              `Fetch API cannot load ${otherHang} due to access control checks.`,
            ]
          : [],
      );
    } finally {
      await context.close();
    }
  }, 20_000);

  test("settled() waits for transitions and animations to end", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent(`<!doctype html>
        <style>
          #sample { opacity: 0; width: 50px; transition: opacity 200ms linear; }
          @keyframes grow { from { width: 10px; } to { width: 100px; } }
        </style>
        <div id="sample">sample</div>`);
      // settled: the unsettled start values are the subject; start and read in the same browser task.
      const before = await page.evaluate(() => {
        const element = document.querySelector<HTMLDivElement>("#sample")!;
        void getComputedStyle(element).opacity;
        element.style.opacity = "1";
        element.style.animation = "grow 100ms linear";
        const style = getComputedStyle(element);
        return { opacity: style.opacity, width: style.width };
      });
      expect(before).toEqual({ opacity: "0", width: "10px" });
      await settled(page);
      const after = await page.evaluate(() => {
        const style = getComputedStyle(document.querySelector("#sample")!);
        return { opacity: style.opacity, width: style.width };
      });
      expect(after).toEqual({ opacity: "1", width: "50px" });
    } finally {
      await context.close();
    }
  }, 20_000);

  for (const sizeReport of [false, true])
    test(`settled() includes layout motion scheduled ${sizeReport ? "by the first size report" : "for the next frame"}`, async () => {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await page.setContent('<div id="sample">sample</div>');
        await page.evaluate((sizeReport) => {
          const ready = document.fonts.ready;
          let scheduled = false;
          // The helper's first fonts.ready read schedules the animation in the SAME browser task as its snapshot.
          // A paused clock prevents a slow engine from making the old helper pass by missing the entire animation.
          Object.defineProperty(document.fonts, "ready", {
            get() {
              if (!scheduled) {
                scheduled = true;
                const start = () => {
                  const animation = document.querySelector("#sample")!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100 });
                  animation.pause();
                  Object.defineProperty(animation, "playState", { get: () => "running" });
                  Object.defineProperty(animation, "finished", {
                    get() {
                      animation.cancel();
                      return Promise.resolve(animation);
                    },
                  });
                };
                if (sizeReport) {
                  const sizes = new ResizeObserver(() => {
                    sizes.disconnect();
                    requestAnimationFrame(start);
                  });
                  sizes.observe(document.documentElement);
                } else requestAnimationFrame(start);
              }
              return ready;
            },
          });
        }, sizeReport);
        await settled(page);
        expect(
          await page.evaluate(() => document.getAnimations().filter((animation) => animation.timeline === document.timeline).length),
        ).toBe(0);
      } finally {
        await context.close();
      }
    });

  test("settled() reports no resize loop when the fonts become ready inside a resize delivery", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const failures = pageErrors(page);
      await page.setContent('<div id="sample">sample</div>');
      await page.evaluate(() => {
        // The helper's read of fonts.ready starts the page's own observer, whose first delivery then makes the fonts ready.
        let ready: Promise<FontFaceSet> | undefined;
        Object.defineProperty(document.fonts, "ready", {
          get: () =>
            (ready ??= new Promise((resolve) => {
              const sizes = new ResizeObserver(() => {
                sizes.disconnect();
                resolve(document.fonts);
              });
              sizes.observe(document.documentElement);
            })),
        });
      });
      await settled(page);
      expect(failures).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a retried hover() scrolls the page, and hoverInPlace() never does", async () => {
    const context = await browser.newContext({ viewport: { width: 400, height: 600 } });
    try {
      const page = await context.newPage();
      // The target sits in view but on no edge or center line that hover()'s retry scrolls to. A cover takes the
      // first attempt's pointer and goes away with the first scroll, as a transient cover does on a busy machine.
      await page.setContent(`<!doctype html>
        <style>body { margin: 0; height: 3000px; } #target, #cover { position: absolute; top: 1100px; left: 20px; width: 80px; height: 40px; }</style>
        <div id="target"></div><div id="cover"></div>
        <script>
          // The page's own first scroll arms the removal; the next scroll, by hover()'s retry, removes the cover.
          const remove = () => document.getElementById("cover")?.remove();
          addEventListener("scroll", () => addEventListener("scroll", remove, { once: true }), { once: true });
          scrollTo(0, 900);
        </script>`);
      const pageScroll = () => page.evaluate(() => window.scrollY);
      await settled(page);
      expect(await pageScroll()).toBe(900);

      const covered = await hoverInPlace(page.locator("#target"), { x: 5, y: 5 }).then(
        () => "hovered",
        (error: Error) => error.message,
      );
      expect(covered).toBe("hoverInPlace: div#cover is at the point, not the target");
      expect(await pageScroll()).toBe(900);

      await page.locator("#target").hover({ position: { x: 5, y: 5 } });
      expect(await pageScroll()).not.toBe(900);

      await page.evaluate(() => window.scrollTo(0, 900));
      await settled(page);
      const box = await page.locator("#target").boundingBox();
      await hoverInPlace(page.locator("#target"), { x: 5, y: 5 });
      await settled(page);
      expect(await page.evaluate(() => document.querySelector("#target:hover") !== null)).toBe(true);
      expect(await page.locator("#target").boundingBox()).toEqual(box);
    } finally {
      await context.close();
    }
  });

  test("hoverInPlace() waits out a view transition, points at a wrapped link's first line, and moves in frames", async () => {
    const context = await browser.newContext({ viewport: { width: 400, height: 600 } });
    try {
      const page = await context.newPage();
      await page.setContent(`<!doctype html>
        <style>
          body { margin: 0; font: 16px/20px sans-serif; }
          p { margin: 20px; white-space: nowrap; }
          ::view-transition-group(root) { animation-duration: 400ms; }
          iframe { position: absolute; top: 200px; left: 100px; width: 200px; height: 100px; border: 0; }
        </style>
        <p>Some words before <a id="link" href="#">a<br>b</a></p>
        <button id="target" style="position: absolute; top: 120px; left: 20px">Target</button>
        <iframe srcdoc="<button id=inner style='margin: 30px'>Inner</button>"></iframe>`);
      await page.frameLocator("iframe").locator("#inner").waitFor();
      const hovered = (selector: string, frame = page.mainFrame()) =>
        frame.waitForFunction((selector) => document.querySelector(`${selector}:hover`) !== null, selector);

      // The link's box spans two lines whatever the font: "a" ends the first line, "b" starts the second, so the
      // center of the whole box lies between the lines, beside the link's text.
      expect(
        await page.locator("#link").evaluate((element) => {
          const box = element.getBoundingClientRect();
          const center = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return center !== null && element.contains(center);
        }),
      ).toBe(false);
      await hoverInPlace(page.locator("#link"));
      await hovered("#link");

      const started = await page.evaluate(() => {
        const start = (document as Document & { startViewTransition?: (update: () => void) => unknown }).startViewTransition;
        if (!start) return false;
        start.call(document, () => undefined);
        return true;
      });
      if (started)
        expect(await page.evaluate(() => Boolean((document as Document & { activeViewTransition?: unknown }).activeViewTransition))).toBe(
          true,
        );
      await hoverInPlace(page.locator("#target"));
      await hovered("#target");

      const frame = page.frame({ url: "about:srcdoc" });
      if (!frame) throw new Error("Missing frame");
      await hoverInPlace(page.frameLocator("iframe").locator("#inner"));
      await hovered("#inner", frame);
    } finally {
      await context.close();
    }
  });

  test("settled() returns on a page with a scroll-driven and an infinite animation", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent(`<!doctype html>
        <style>
          @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
          @keyframes fade { from { opacity: 0; } to { opacity: 1; } }
          #infinite { animation: spin 100ms linear infinite; }
          #scroller { height: 100px; overflow: auto; }
          #scroll { height: 400px; animation: fade 1s linear; animation-timeline: scroll(); }
        </style>
        <div id="infinite">infinite</div>
        <div id="scroller"><div id="scroll">scroll</div></div>`);
      await settled(page);
      const animations = await page.evaluate(() =>
        document.getAnimations().map((animation) => ({
          documentTimeline: animation.timeline === document.timeline,
          running: animation.playState === "running",
          target: animation.effect instanceof KeyframeEffect ? animation.effect.target?.id : null,
        })),
      );
      expect(animations.some((animation) => animation.target === "infinite" && animation.running)).toBe(true);
      expect(animations.some((animation) => !animation.documentTimeline)).toBe(true);
    } finally {
      await context.close();
    }
  }, 20_000);

  // #4189: under Playwright's clock (`page.clock.install`), requestAnimationFrame runs on fake time, which advances only
  // as the test lets it; a paused clock never shows a frame. settled() waits for real frames, so it still settles.
  test("settled() settles a page whose fake clock is paused", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.clock.install({ time: new Date("2026-11-27T12:00:00Z") });
      await page.setContent(`<!doctype html><p id="text">text</p>`);
      await page.clock.pauseAt(new Date("2026-11-27T12:01:00Z"));
      // before the fix this waited for a frame of the paused fake clock and never returned
      await settled(page);
      expect(await page.locator("#text").textContent()).toBe("text");
    } finally {
      await context.close();
    }
  }, 20_000);

  test("settled() names the animations of a page that keeps animating", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent(`<!doctype html><div id="pulse">pulse</div>
        <script>
          const el = document.querySelector("#pulse");
          const run = () => {
            const a = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100 });
            a.id = "pulse";
            a.finished.then(run, () => {});
          };
          run();
        </script>`);
      let error: unknown;
      try {
        await settled(page);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) throw new Error("Expected settled() to reject the page that keeps animating");
      expect(error.message).toContain("the page kept animating");
      expect(error.message).toContain('"name":"pulse"');
      expect(error.message).toContain("div#pulse");
    } finally {
      await context.close();
    }
  }, 20_000);

  test("settled() marks animating targets under the resting pointer as hovered", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent(`<!doctype html>
        <style>#back { position: fixed; inset: 0 auto auto 0; width: 40px; height: 40px; } #pulse { margin-top: 100px; }</style>
        <a id="back" href="#">Back</a><div id="pulse">pulse</div>
        <script>
          for (const el of document.querySelectorAll("#back, #pulse")) {
            const run = () => el.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 100 }).finished.then(run, () => {});
            run();
          }
        </script>`);
      // Playwright's pointer rests at the top left; moving it there makes that explicit for every engine.
      await page.mouse.move(10, 10);
      let error: unknown;
      try {
        await settled(page);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) throw new Error("Expected settled() to reject the page that keeps animating");
      expect(error.message).toMatch(/"target":"a#back"[^}]*"hovered":true/);
      expect(error.message).toMatch(/"target":"div#pulse"[^}]*"hovered":false/);
    } finally {
      await context.close();
    }
  }, 20_000);

  test("settled() waits for a view transition that starts after a navigation committed", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent(`<!doctype html><style>::view-transition-group(root) { animation-duration: 150ms; }</style>
        <p id="state">before</p>
        <script>
          // A short finite animation ends first; the view transition starts while settled() waits on it.
          document.querySelector("#state").animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 40 });
          setTimeout(() => {
            if (!document.startViewTransition) return void (document.querySelector("#state").textContent = "after");
            document.startViewTransition(() => { document.querySelector("#state").textContent = "after"; });
          }, 30);
        </script>`);
      await settled(page);
      const state = await page.evaluate(() => ({
        text: document.querySelector("#state")?.textContent,
        viewTransitionAnimations: document
          .getAnimations()
          .filter((animation) => animation.timeline === document.timeline)
          .filter((animation) => animation instanceof CSSAnimation && animation.animationName.startsWith("-ua-"))
          .filter((animation) => animation.playState === "running").length,
      }));
      expect(state).toEqual({ text: "after", viewTransitionAnimations: 0 });
    } finally {
      await context.close();
    }
  }, 20_000);

  // Guard for #4121: a wait that cannot finish names Playwright's reason, not only the page's (empty) errors.
  test("waitInPage() fails with Playwright's reason, kept as cause, and what the page reported", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent("<!doctype html><p>never ready</p>");
      const waiting = waitInPage(
        page,
        "the page did not hydrate",
        () => false,
        () => ["TypeError: boom"],
      ).then(
        () => undefined,
        (error: unknown) => error,
      );
      await page.close();
      const error = await waiting;
      if (!(error instanceof Error) || !(error.cause instanceof Error)) throw new Error(`no error with a cause: ${String(error)}`);
      expect(error.message.startsWith("the page did not hydrate: ")).toBe(true);
      expect(error.message).toContain("has been closed");
      expect(error.message).toContain(error.cause.message.split("\n")[0] ?? "");
      expect(error.message.endsWith("\nthe page reported: TypeError: boom")).toBe(true);
    } finally {
      await context.close();
    }
  });

  // Guard for #6799: waitForFunction takes the promise of an asynchronous condition for a yes.
  test("waitInPageAsync() asks until the promise resolves to true, and a miss names what it waited for", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent("<!doctype html><p>asked</p>");
      const asked = () => page.evaluate(() => Number(document.body.dataset.asked));
      await waitInPageAsync(
        page,
        "asked three times",
        async (wanted: number) => {
          const count = Number(document.body.dataset.asked ?? 0) + 1;
          document.body.dataset.asked = String(count);
          return count === wanted;
        },
        { arg: 3, polling: 10 },
      );
      expect(await asked()).toBe(3);
      const error = await waitInPageAsync(page, "the answer never came", async () => false, { timeout: 200, polling: 10 }).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toHaveProperty("message", "the answer never came: Timeout 200ms exceeded");
    } finally {
      await context.close();
    }
  });

  // Guard for #4402 and #4393: a page whose client never booted (a module request that failed, an answer of 404) let
  // the test fail later with "window.mountChat is not a function" or a bare timeout, and the evidence was gone.
  test("waitInPage() names the scripts that failed to load or were answered with 400 and above", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(1_000);
      await page.route("http://boot.test/**", async (route) => {
        const { pathname } = new URL(route.request().url());
        if (pathname === "/client.js") return route.abort();
        if (pathname === "/chunk.js") return route.fulfill({ status: 404, body: "" });
        return route.fulfill({
          contentType: "text/html",
          body: '<!doctype html><script type="module" src="/client.js"></script><script type="module" src="/chunk.js"></script>',
        });
      });
      await page.goto("http://boot.test/");
      const error = await waitInPage(page, "the client defines window.ready", () => Reflect.get(window, "ready") === true).then(
        () => undefined,
        (error: unknown) => error,
      );
      if (!(error instanceof Error)) throw new Error(`waitInPage() did not fail: ${String(error)}`);
      expect(error.message.startsWith("the client defines window.ready: ")).toBe(true);
      expect(error.message).toContain("\nscripts and documents that failed to load: GET http://boot.test/client.js: ");
      expect(error.message).toContain("\nscripts and documents answered with 400 and above: 404 GET http://boot.test/chunk.js");
    } finally {
      await context.close();
    }
  });

  // Guard for #1016: a Kanban island whose module never arrived timed out with a bare "Timeout 15000ms exceeded".
  test("waitInPage() names the scripts still loading and keeps to its own timeout", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const held: Route[] = [];
      await page.route("http://boot.test/**", async (route) => {
        if (new URL(route.request().url()).pathname === "/island.js") return void held.push(route);
        // As a page loads its islands: a dynamic import. The wait starts at DOMContentLoaded, while the island is held.
        return route.fulfill({ contentType: "text/html", body: "<!doctype html><script type=\"module\">import('/island.js')</script>" });
      });
      await page.goto("http://boot.test/", { waitUntil: "domcontentloaded" });
      const started = performance.now();
      const error = await waitInPage(page, "the island rendered", () => Reflect.get(window, "ready") === true, undefined, {
        timeout: 500,
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      if (!(error instanceof Error)) throw new Error(`waitInPage() did not fail: ${String(error)}`);
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(error.message.startsWith("the island rendered: ")).toBe(true);
      expect(error.message).toContain("\nscripts and documents still loading: GET http://boot.test/island.js");
      for (const route of held) await route.abort().catch(() => {});
    } finally {
      await context.close();
    }
  });

  test("viewTransitionEnded() waits for a transition that stays active after its animations stopped", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setContent('<!doctype html><p id="state">before</p>');
      await page.evaluate(() => {
        const transition = document.startViewTransition(() => {
          document.querySelector("#state")!.textContent = "after";
        });
        // settled() does not wait for paused animations, so it returns while this transition is still active.
        void transition.ready.then(() => {
          const own = document
            .getAnimations()
            .filter((animation) => animation.timeline === document.timeline)
            .filter((animation) => animation.effect instanceof KeyframeEffect && animation.effect.pseudoElement);
          for (const animation of own) animation.pause();
          setTimeout(() => {
            for (const animation of own) animation.play();
          }, 300);
        });
      });
      await settled(page);
      expect(await page.evaluate(() => Boolean((document as Document & { activeViewTransition?: unknown }).activeViewTransition))).toBe(
        true,
      );
      await viewTransitionEnded(page);
      expect(
        await page.evaluate(() => ({
          text: document.querySelector("#state")?.textContent,
          active: Boolean((document as Document & { activeViewTransition?: unknown }).activeViewTransition),
        })),
      ).toEqual({ text: "after", active: false });
    } finally {
      await context.close();
    }
  }, 20_000);

  test("every page answers the shell's catalog read without a request, unless the file serves the catalog", async () => {
    const served = { protocolVersion: 2, apps: [], page: { hasMore: true, nextCursor: "fixture" } };
    // The fixture serves a catalog but nothing else, as a test that serves only its own endpoints would.
    const app = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/"
          ? new Response("<!doctype html><p>Start</p>", { headers: { "Content-Type": "text/html; charset=utf-8" } })
          : new URL(request.url).pathname === "/api/capabilities/v1/catalog"
            ? Response.json(served)
            : new Response("Not found", { status: 404 }),
    });
    const read = async (target: Browser) => {
      const context = await target.newContext();
      try {
        const page = await context.newPage();
        const requested: string[] = [];
        page.on("request", (request) => {
          if (new URL(request.url()).pathname.startsWith("/api/")) requested.push(`${request.method()} ${new URL(request.url()).pathname}`);
        });
        await page.goto(app.url.href);
        return {
          catalog: await page.evaluate(() => fetch("/api/capabilities/v1/catalog?limit=25").then((response) => response.json())),
          // Other reads and writes still reach the fixture.
          other: await page.evaluate(async () => [
            (await fetch("/api/capabilities/v1/catalog", { method: "POST" })).status,
            (await fetch("/api/spaces")).status,
          ]),
          requested,
        };
      } finally {
        await context.close();
      }
    };
    const serving = await launchBrowser({ serveShellCatalog: true });
    try {
      expect(await read(browser)).toEqual({
        catalog: { protocolVersion: 2, apps: [], page: { hasMore: false } },
        other: [200, 404],
        requested: ["POST /api/capabilities/v1/catalog", "GET /api/spaces"],
      });
      expect(await read(serving)).toEqual({
        catalog: served,
        other: [200, 404],
        requested: ["GET /api/capabilities/v1/catalog", "POST /api/capabilities/v1/catalog", "GET /api/spaces"],
      });
    } finally {
      await serving.close();
      app.stop(true);
    }
  }, 30_000);

  test("a navigation diagnosis says whether a recorded test server received the open request", async () => {
    const recorder = recordTestServer();
    const app = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: recorder.record((request: Request) =>
        new URL(request.url).pathname === "/silent"
          ? new Promise<Response>(() => {})
          : new Response("<!doctype html><p>Start</p>", { headers: { "Content-Type": "text/html" } }),
      ),
    });
    recorder.listen(app.url);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const silent = new URL("/silent", app.url).href;
      const lost = new URL("/lost", app.url).href;
      // The server holds this one: it arrived and was never answered.
      const held = await page.goto(silent, { timeout: 1500 }).catch((error: unknown) => error);
      expect(held instanceof Error && held.message).toContain(`GET ${silent}\n  test server: received it `);
      expect(held instanceof Error && held.message).toContain("never answered");
      // A route holds this one in the browser: it never reaches the server.
      await page.route("**/lost", () => new Promise<void>(() => {}));
      const missing = await page.goto(lost, { timeout: 1500 }).catch((error: unknown) => error);
      expect(missing instanceof Error && missing.message).toContain(`GET ${lost}\n  test server: never received GET ${lost}`);
    } finally {
      await context.close();
      recorder.stop();
      app.stop(true);
    }
  }, 20_000);

  test("a waitForURL that times out says whether a view transition still holds the address change", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(new URL("/start", server.url).href);
      // Like an enhanced link, the address changes only inside the transition's update, which here never ends.
      await page.evaluate(() => {
        document.startViewTransition?.(() => new Promise<void>(() => {}));
      });
      const error = await page.waitForURL("**/next", { timeout: 1000 }).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(errors.TimeoutError);
      if (!(error instanceof errors.TimeoutError)) throw new Error("Expected a waitForURL timeout");
      expect(error.message).toContain("Navigation diagnosis:");
      expect(error.message).toMatch(/waitForURL waited \d+ ms/);
      expect(error.message).toMatch(/view transition (active|none)/);
      if (await page.evaluate(() => "startViewTransition" in document)) expect(error.message).toContain("view transition active");
    } finally {
      await context.close();
    }
  }, 20_000);

  test("a navigation whose document never answers says it did not commit", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const start = new URL("/start", server.url).href;
      const hang = new URL("/hang", server.url).href;
      expect((await page.goto(start))?.status()).toBe(200);
      const error = await page.goto(hang, { timeout: 1500 }).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(errors.TimeoutError);
      if (!(error instanceof errors.TimeoutError)) throw new Error("Expected a navigation timeout");
      expect(error.message).toContain("Navigation diagnosis:");
      expect(error.message).toMatch(/goto waited \d+ ms/);
      expect(error.message).toContain(`URL before: ${start}`);
      expect(error.message).toContain(`URL now: ${start}`);
      expect(error.message).toContain("Responses:");
      expect(error.message).toContain(`No document committed; page still shows ${start}`);
      expect(error.message).toContain("Navigation response: none");
      expect(error.message).toContain("Requests still open:");
      expect(error.message).toContain(`GET ${hang}`);
      // Chromium holds page.evaluate until a pending navigation commits; WebKit answers from the old document.
      expect(error.message).toContain(browserName === "chromium" ? "Main thread: did not answer within 2 s" : "Main thread: answered in ");
      // The timing WebKit reports then belongs to the old document, which says so by its address.
      if (browserName === "webkit") expect(error.message).toContain(`Page timing of ${start}: response `);
    } finally {
      await context.close();
    }
  }, 20_000);

  test("a committed navigation whose load never fires names the open request", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const stalled = new URL("/stalled", server.url).href;
      const never = new URL("/never", server.url).href;
      const error = await page.goto(stalled, { timeout: 1500 }).catch((error: unknown) => error);
      expect(error).toBeInstanceOf(errors.TimeoutError);
      if (!(error instanceof errors.TimeoutError)) throw new Error("Expected a navigation timeout");
      expect(error.message).toContain("Navigation diagnosis:");
      expect(error.message).toMatch(/goto waited \d+ ms/);
      expect(error.message).toContain("URL before: about:blank");
      expect(error.message).toContain(`URL now: ${stalled}`);
      expect(error.message).toContain(`Responses:\n200 GET ${stalled}`);
      expect(error.message).toContain(`Document committed at ${stalled}`);
      expect(error.message).toContain("Navigation response status: 200");
      expect(error.message).toContain("DOMContentLoaded: fired");
      expect(error.message).toContain("load: did not fire");
      expect(error.message).toContain("Requests still open:");
      expect(error.message).toContain(`GET ${never}`);
      expect(error.message).toContain("Main thread: answered in ");
      expect(error.message).toContain("readyState interactive");
      // The page's own clock: it reached DOMContentLoaded but not load, measured from its navigation start.
      // The address is compared as text, so no character of it needs escaping into a pattern.
      const timing = error.message.split("\n").find((line) => line.startsWith(`Page timing of ${stalled}: `));
      expect(timing?.slice(`Page timing of ${stalled}: `.length)).toMatch(
        /^response \d+ ms, DOMContentLoaded \d+ ms, load not yet, now \d+ ms$/,
      );
    } finally {
      await context.close();
    }
  }, 20_000);

  // #4707: DOMContentLoaded never fired, nothing was open, and the main thread answered. Only the page's own record
  // tells whether it ever asked for the module's import, which the network events alone cannot show.
  test("a module script that holds DOMContentLoaded shows what the page itself fetched and which scripts it holds", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const stalled = new URL("/module", server.url).href;
      const entry = new URL("/entry.js", server.url).href;
      const error = await page.goto(stalled, { timeout: 1500 }).catch((error: unknown) => error);
      if (!(error instanceof errors.TimeoutError)) throw new Error("Expected a navigation timeout");
      expect(error.message).toContain("DOMContentLoaded: did not fire");
      expect(error.message).toContain(`GET ${new URL("/never", server.url).href}`);
      expect(error.message).toContain("readyState interactive");
      expect(error.message).toMatch(new RegExp(`Page resources \\(its own timing\\):\\n${entry.replaceAll(".", "\\.")} \\d+ ms`));
      expect(error.message).toContain(`Page scripts: ${entry} (module)`);
    } finally {
      await context.close();
    }
  }, 20_000);

  test("a failed navigation names each failed request with its error", async () => {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      const start = new URL("/start", server.url).href;
      const offline = new URL("/offline", server.url).href;
      expect((await page.goto(start))?.status()).toBe(200);
      await context.setOffline(true);
      const error = await page.goto(offline).catch((error: unknown) => error);
      if (!(error instanceof Error)) throw new Error("Expected the offline navigation to fail");
      const reason = browserName === "webkit" ? "WebKit encountered an internal error" : "net::ERR_INTERNET_DISCONNECTED";
      expect(error.message).toContain(`Requests failed:\nGET ${offline}: ${reason}`);
      // Offline WebKit fails loads with the error that a crashed network process gives every open load (#1431).
      expect(error.message.includes("WebKit internal error: WebKit fails every open load this way")).toBe(browserName === "webkit");
    } finally {
      await context.close();
    }
  }, 20_000);

  test("a killed process group whose profile cleanup hangs leaves the hook budget at once", async () => {
    // A real process group stands in for the browser; Playwright's kill() also removes the profile and can hang on it.
    // Detached, it leads its own process group, as a launched browser does.
    const group = Bun.spawn(["sleep", "30"], { stdout: "ignore", stderr: "ignore", detached: true });
    const started = performance.now();
    try {
      const killMs = await killProcessGroup({ pid: group.pid, kill: () => new Promise(() => {}) }, 0);
      await group.exited;
      expect(processGroupAlive(group.pid)).toBe(false);
      // It waits a moment for the cleanup, never the whole kill budget, so the rest of the hook keeps its time.
      expect(killMs).toBeLessThan(1000);
      expect(performance.now() - started).toBeLessThan(1000);
    } finally {
      group.kill("SIGKILL");
    }
  });

  test.skipIf(Boolean(process.env.TEST_BROWSER_ENDPOINT?.trim()))(
    "a browser that hangs on close is killed and gone within the hook budget, and the next launch starts at once",
    async () => {
      const childPids = () => {
        const result = Bun.spawnSync(["pgrep", "-P", String(process.pid)]);
        if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(`pgrep failed: ${new TextDecoder().decode(result.stderr)}`);
        return new Set(new TextDecoder().decode(result.stdout).split(/\s+/).filter(Boolean).map(Number));
      };
      let hung: Browser | undefined;
      let next: Browser | undefined;
      let pid: number | undefined;
      try {
        const before = childPids();
        const firstLaunching = performance.now();
        hung = await launchBrowser();
        const firstLaunchMs = performance.now() - firstLaunching;
        const added = [...childPids()].filter((child) => !before.has(child));
        pid = added[0];
        const browserPid = pid;
        expect(added).toHaveLength(1);
        if (browserPid === undefined) throw new Error("The launched browser has no child pid");
        const page = await hung.newPage();
        await page.setContent("<p>ready to close</p>");
        expect(await page.locator("p").textContent()).toBe("ready to close");
        process.kill(-browserPid, "SIGSTOP");

        const lines: string[] = [];
        const originalError = console.error;
        // On Linux the close starts no process: each start blocks this process and counts against the hook (#6830).
        const spawn = spyOn(Bun, "spawnSync");
        const closing = performance.now();
        try {
          console.error = (...args: unknown[]) => {
            lines.push(args.map(String).join(" "));
          };
          await hung.close();
          // Before the restore, which also forgets the recorded calls.
          if (process.platform === "linux") expect(spawn).not.toHaveBeenCalled();
        } finally {
          console.error = originalError;
          spawn.mockRestore();
        }
        const closeMs = performance.now() - closing;
        // It waited the 2 s graceful budget, then killed, all inside Bun's 5 s hook timeout.
        expect(closeMs).toBeGreaterThanOrEqual(1990);
        expect(closeMs).toBeLessThan(5000);
        expect(processGroupAlive(browserPid)).toBe(false);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(
          new RegExp(
            `^launchBrowser: ${browserName} close did not finish within \\d+ ms; killed process group ${browserPid}, gone after \\d+ ms$`,
          ),
        );
        pid = undefined;

        const launching = performance.now();
        next = await launchBrowser();
        // CI's ~25,000 measured launches reached 4.9 s (#3874). Allow a rounded 5 s of startup variation over
        // this runner's first launch; a long wait left by the killed browser must still fail (#5955).
        expect(performance.now() - launching).toBeLessThan(firstLaunchMs + 5_000);
        const nextPage = await next.newPage();
        await nextPage.setContent("<p>ready after the kill</p>");
        expect(await nextPage.locator("p").textContent()).toBe("ready after the kill");
        await next.close();
      } finally {
        try {
          if (pid !== undefined) {
            try {
              process.kill(-pid, "SIGCONT");
              process.kill(-pid, "SIGKILL");
            } catch (error) {
              if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
            }
          }
        } finally {
          await Promise.all([hung?.close(), next?.close()]);
        }
      }
    },
    20_000,
  );

  test.skipIf(Boolean(process.env.TEST_BROWSER_ENDPOINT?.trim()))(
    "a launch that runs out of its budget fails with its own error and leaves no process beside the next launch",
    async () => {
      // A browser that starts and never answers, with a child in its group. It keeps the launch pipes open, so after the
      // timeout Playwright 1.65 waits up to 30 s for its graceful close before it kills it (#3874).
      const dir = await mkdtemp(join(tmpdir(), "ui-hung-launch-"));
      const executable = join(dir, "browser");
      const pidFile = join(dir, "pid");
      await writeFile(executable, `#!/bin/sh\necho $$ > "${pidFile}"\nsleep 60 &\nwait\n`, { mode: 0o755 });
      // Groups that survived a failed launch, killed after the test.
      const living: number[] = [];
      try {
        const failedLaunch = async () => {
          const started = performance.now();
          const error = await launchBrowser({ executablePath: executable, timeout: 1000 }).then(
            () => undefined,
            (failure: unknown) => failure,
          );
          const failedMs = performance.now() - started;
          const group = Number(await readFile(pidFile, "utf8"));
          // Nothing of the failed launch outlives the error: the launch budget, then at most the 2 s kill wait.
          const alive = processGroupAlive(group);
          if (alive) living.push(group);
          expect(alive).toBe(false);
          if (!(error instanceof errors.TimeoutError)) throw new Error(`Expected a launch timeout, got ${String(error)}`);
          expect(failedMs).toBeLessThan(1000 + 2000 + 500);
          return { message: error.message, group };
        };
        const first = await failedLaunch();
        expect(first.message).toMatch(
          new RegExp(
            `\\n\\nlaunchBrowser: ${browserName} launch failed after \\d+ ms of its 1000 ms budget; .+; killed its process group ${first.group}, gone after \\d+ ms$`,
          ),
        );
        // The next launch knows that the one before it failed.
        const second = await failedLaunch();
        expect(second.message).toMatch(
          new RegExp(`; previous launch failed, its cleanup took \\d+ ms, needed a kill; killed its process group ${second.group}, `),
        );
        expect(second.group).not.toBe(first.group);
      } finally {
        for (const group of living) {
          try {
            process.kill(-group, "SIGKILL");
          } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
          }
        }
        await rm(dir, { recursive: true, force: true });
      }
    },
    20_000,
  );

  test("a page cut off by teardown reports the delayed context setup and the pending step", async () => {
    const subject = await launchBrowser();
    try {
      const raw = (await subject.newContext()).browser();
      if (!raw) throw new Error("Expected a browser context");
      const prepared = await raw.newContext();
      raw.newContext = async () => prepared;
      const install = prepared.addInitScript.bind(prepared);
      let scripts = 0;
      prepared.addInitScript = async (...args) => {
        const installed = await install(...args);
        // Delay the last init reply, as in the #6316 reproduction.
        if (++scripts === 2) await Bun.sleep(50);
        return installed;
      };
      const newPage = prepared.newPage.bind(prepared);
      const disconnected = Promise.withResolvers<void>();
      raw.once("disconnected", () => disconnected.resolve());
      prepared.newPage = async () => {
        await disconnected.promise;
        return newPage();
      };
      const context = await subject.newContext();
      const opening = context.newPage().catch((reason: unknown) => reason);
      // Bun runs afterAll while the timed-out test is still awaiting its page.
      const report = spyOn(console, "error").mockImplementation(() => {});
      try {
        await subject.close();
        expect(report).toHaveBeenCalledWith(
          expect.stringMatching(/context.newPage pending for \d+ ms[\s\S]*browser disconnected at \d+ ms/),
        );
      } finally {
        report.mockRestore();
      }
      const error = await opening;
      if (!(error instanceof Error)) throw new Error("Expected the interrupted opening to fail");
      expect(error.message).toMatch(/context.newPage pending for \d+ ms/);
      expect(error.message).toMatch(/browser.newContext took \d+ ms/);
      const delay = /context.addInitScript\(ownerlessGuard\) took (\d+) ms/.exec(error.message);
      expect(Number(delay?.[1])).toBeGreaterThanOrEqual(40);
      expect(error.message).toContain("browser.close called");
      expect(error.message).toContain("context closed");
    } finally {
      await subject.close();
    }
  }, 30_000);

  test("an unresponsive browser opening keeps one reason and never starts another opening", async () => {
    const subject = await launchBrowser();
    const context = await subject.newContext();
    const raw = context.browser();
    if (!raw) throw new Error("Expected a browser context");
    let attempts = 0;
    raw.newContext = () => {
      attempts++;
      return new Promise<BrowserContext>(() => {});
    };
    const schedule = globalThis.setTimeout;
    // Fire only the opening deadline immediately, without spending 20 s or racing real browser startup.
    const immediateOpening = Object.assign((...args: Parameters<typeof setTimeout>) => {
      const [callback, ms, ...parameters] = args;
      return schedule(callback, ms === launchBudgetMs ? 0 : ms, ...parameters);
    }, schedule);
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(immediateOpening);
    try {
      const error = await subject.newContext().catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) throw new Error("Expected the named opening failure");
      expect(error.message).toContain(`browser.newContext did not answer within ${launchBudgetMs} ms`);
      expect(await subject.newContext().catch((reason: unknown) => reason)).toBe(error);
      expect(await subject.newPage().catch((reason: unknown) => reason)).toBe(error);
      expect(attempts).toBe(1);
    } finally {
      timer.mockRestore();
      await subject.close();
    }
  }, 30_000);

  test("a browser that stops answering ends the steps that wait for it, and later tests fail at once", async () => {
    const intervals = spyOn(globalThis, "setInterval");
    const report = spyOn(console, "error").mockImplementation(() => {});
    const subject = await launchBrowser();
    try {
      const beat = intervals.mock.calls.find(([, ms]) => ms === launchBudgetMs / 4)?.[0];
      if (typeof beat !== "function") throw new Error("Expected the launcher to look after its browser");
      const context = await subject.newContext();
      const page = await context.newPage();
      const step = page.evaluate(() => new Promise(() => {})).catch((reason: unknown) => reason);
      // An answer starts the count anew, however often it is asked.
      for (let n = 0; n < 10; n++) {
        beat();
        await context.cookies();
      }
      expect(report).not.toHaveBeenCalled();
      const question = spyOn(context, "cookies").mockImplementation(() => new Promise(() => {}));
      for (let n = 0; n < 4; n++) beat();
      expect(report).not.toHaveBeenCalled();
      beat();
      expect(question).toHaveBeenCalledTimes(1);
      const said = `the browser did not answer for ${launchBudgetMs} ms; later opens in this file fail immediately`;
      expect(report).toHaveBeenCalledWith(expect.stringContaining(said));
      expect(String(await step)).toContain("closed");
      const later = await subject.newPage().catch((reason: unknown) => reason);
      expect(String(later)).toContain(said);
      expect(await subject.newContext().catch((reason: unknown) => reason)).toBe(later);
    } finally {
      intervals.mockRestore();
      report.mockRestore();
      await subject.close();
    }
  }, 30_000);

  test("a crashed page keeps its reason for later tests instead of opening another page", async () => {
    const subject = await launchBrowser();
    try {
      const page = await subject.newPage();
      // Exercise Playwright's crash event without deliberately crashing a native process on the shared VM.
      const emit: unknown = Reflect.get(page, "emit");
      if (typeof emit !== "function") throw new Error("Playwright no longer exposes the page event emitter");
      emit.call(page, "crash", page);
      const error = await subject.newContext().catch((reason: unknown) => reason);
      if (!(error instanceof Error)) throw new Error("Expected the page crash failure");
      expect(error.message).toContain("page crashed at about:blank");
      expect(await subject.newPage().catch((reason: unknown) => reason)).toBe(error);
    } finally {
      await subject.close();
    }
  }, 30_000);

  test("a failed browser replacement is tried once and keeps its original connection failure", async () => {
    const subject = await launchBrowser();
    const endpoint = process.env.TEST_BROWSER_ENDPOINT;
    let requests = 0;
    const refuses = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        requests++;
        return new Response("replacement unavailable", { status: 503 });
      },
    });
    try {
      const context = await subject.newContext();
      const raw = context.browser();
      if (!raw) throw new Error("Expected a browser context");
      await raw.close();
      process.env.TEST_BROWSER_ENDPOINT = `ws://127.0.0.1:${refuses.port}`;
      const error = await subject.newContext().catch((reason: unknown) => reason);
      if (!(error instanceof Error)) throw new Error("Expected the replacement failure");
      expect(error.message).toContain("replacement launch failed");
      expect(error.cause).toBeInstanceOf(Error);
      expect(String(error.cause)).toContain("503");
      expect(requests).toBe(1);
      expect(await subject.newContext().catch((reason: unknown) => reason)).toBe(error);
      expect(await subject.newPage().catch((reason: unknown) => reason)).toBe(error);
      expect(requests).toBe(1);
    } finally {
      if (endpoint === undefined) delete process.env.TEST_BROWSER_ENDPOINT;
      else process.env.TEST_BROWSER_ENDPOINT = endpoint;
      try {
        await subject.close();
      } finally {
        await refuses.stop(true);
      }
    }
  }, 30_000);

  test(`the shared ${browserName} browser recovers after a test times out`, async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, UI_BROWSER_RECOVERY_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const output = `${stdout}\n${stderr}`;
    // A piped `bun test` lists only failing tests by name; the summary counts the passing ones.
    const failed = Array.from(output.matchAll(/^\(fail\) (.*?) \[[^\]\r\n]*\]\r?$/gm), (match) => match[1]);
    const passed = Number(/^ (\d+) pass\r?$/m.exec(output)?.[1] ?? 0);
    expect({ code, failed, passed }, output).toEqual({
      code: 1,
      failed: ["a test that hangs waiting on its page", "a test that hangs in a navigation"],
      passed: 3,
    });
    expect(output).toContain("Navigation diagnosis:");
    expect(output).toMatch(/goto waited \d+ ms/);
    // A killed browser can fail the open document request before the report, so it is open or failed.
    expect(output).toMatch(/Requests (still open|failed):\r?\nGET http:\/\/127\.0\.0\.1:\d+\/hang/);
    expect(output).toMatch(/URL before: http:\/\/127\.0\.0\.1:\d+\/start/);
    expect(output).not.toContain("removeListener");
    if (!process.env.TEST_BROWSER_ENDPOINT?.trim()) {
      // Prove Bun killed the local browser. If Bun stops killing subprocesses,
      // revisit the launcher comment about timeout cleanup.
      expect(output).toMatch(/killed \d+ dangling process/);
      // The hung step rejects after the timeout. Its error names what it waited for, not a failed close in the
      // test's cleanup (#1355).
      expect(output).toContain("waiting for locator('#never')");
      expect(output).not.toContain("close: Target page, context or browser has been closed");
    }
  }, 60_000);

  test(`a ${browserName} test says that a change of the machine's network took a file from its page`, async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, UI_BROWSER_RECOVERY_CHILD: "network" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const output = `${stdout}\n${stderr}`;
    const failed = Array.from(output.matchAll(/^\(fail\) (.*?) \[[^\]\r\n]*\]\r?$/gm), (match) => match[1]);
    const passed = Number(/^ (\d+) pass\r?$/m.exec(output)?.[1] ?? 0);
    expect({ code, failed, passed }, output).toEqual({
      code: 1,
      failed: ["a page that lost its stylesheet to a network change", "a context that lost its stylesheet to a network change"],
      passed: 2,
    });
    const sentence =
      /http:\/\/page\.test\/(app|more)\.css did not arrive \(net::ERR_NETWORK_CHANGED\): the network of this machine changed while the test ran\. The machine is the cause, not the change under test\./;
    // The sentence is the first thing that each failed test reports.
    expect(output.slice(0, output.indexOf("(fail) "))).toMatch(sentence);
    expect(output.slice(0, output.indexOf("(fail) "))).not.toContain("expect(received)");
  }, 30_000);

  test.skipIf(Boolean(process.env.TEST_BROWSER_ENDPOINT?.trim()))(
    `the shared ${browserName} browser recovers when a test timeout kills its replacement launch`,
    async () => {
      const child = Bun.spawn([process.execPath, "test", import.meta.path], {
        env: { ...process.env, UI_BROWSER_RECOVERY_CHILD: "replacement" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      const output = `${stdout}\n${stderr}`;
      const failed = Array.from(output.matchAll(/^\(fail\) (.*?) \[[^\]\r\n]*\]\r?$/gm), (match) => match[1]);
      const passed = Number(/^ (\d+) pass\r?$/m.exec(output)?.[1] ?? 0);
      expect({ code, failed, passed }, output).toEqual({
        code: 1,
        failed: ["a test that times out during its replacement launch"],
        passed: 1,
      });
      expect(output).toMatch(/killed \d+ dangling process/);
    },
    60_000,
  );
}
