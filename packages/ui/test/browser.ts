import { existsSync, readdirSync, readFileSync } from "node:fs";
import {
  type Browser,
  type BrowserContext,
  type Cookie,
  chromium,
  errors,
  type LaunchOptions,
  type Locator,
  type Page,
  type Request,
  webkit,
} from "playwright";
import { settled } from "../src/v2/testing/settled";
import { launchBudgetMs, launchHookMs } from "./browser-budget";
import { limitBrowserTests } from "./browser-test-limit";
import { ownerlessError, ownerlessGuard, ownerlessMarker } from "./ownerless-guard";
import { ownerlessRatchet } from "./ownerless-known";
import { guardWaits } from "./wait-guard";

/**
 * The engine that Playwright tests run in, chosen with `TEST_BROWSER`:
 * `chromium` (the default) or `webkit`, the engine of Safari and of every
 * browser on iOS.
 */
export const browserName: "chromium" | "webkit" = (() => {
  const name = process.env.TEST_BROWSER?.trim() || "chromium";
  if (name !== "chromium" && name !== "webkit") throw new Error(`TEST_BROWSER must be "chromium" or "webkit", got "${name}".`);
  return name;
})();

limitBrowserTests();

// A warm scene at least this long tells a runner that is too slow.
const slowSceneMs = 2500;

/**
 * Names a runner too slow for browser tests, from the warm-up scenes after the first, which pays the engine's one-time costs.
 * A warm scene opens a page, draws real `@k2b/ui` surfaces and works one dialog, like the steps of one test, and takes about
 * 1 s on a normal runner. When even the fastest takes 2.5 s, tests fail one by one at the limits of their steps, often 5 s,
 * and read as hangs in the code they cover (#3526).
 */
export const slowRunnerError = (warmSceneMs: number[]): string | undefined => {
  const fastest = Math.min(...warmSceneMs);
  if (!warmSceneMs.length || fastest < slowSceneMs) return undefined;
  return `${browserName} needed at least ${Math.round(fastest)} ms for each warm-up scene after the first, ${slowSceneMs / 1000} s or more; a normal runner needs about 1 s. This runner is too slow for browser tests, so no suite runs.`;
};

/**
 * The order of the warm-up: every scene, then the verdict on their times, then the map only on a runner that is quick enough.
 * The map comes last because a very slow runner does not reach its end within the warm-up's time limit, and that limit would
 * then speak for the machine (#6799). A scene returns its own time, so a scene that never ends gives no verdict at all.
 */
export const warmUp = async (scenes: (() => Promise<number>)[], map: () => Promise<void>): Promise<string | undefined> => {
  const sceneMs: number[] = [];
  for (const scene of scenes) sceneMs.push(await scene());
  const slow = slowRunnerError(sceneMs.slice(1));
  if (!slow) await map();
  return slow;
};

// A close has to fit into a hook of 5 s, the shortest that a file gives it. Graceful close and kill each get 2 s of one
// deadline, which leaves 1 s for the rest of the hook; a launch still pending after 4 s reports before the hook fails (#1473).
const gracefulCloseMs = 2000;
const killWaitMs = 2000;
// A kill sent with the deadline nearly or already past still gets this long to take effect before it counts as failed.
const killFloorMs = 500;
// Once its process group has no living members, the browser is closed; Playwright then only removes the profile, which can take
// seconds on a busy runner. That cleanup finishes in the background instead of using up the hook's last second.
const profileWaitMs = 250;
const slowLaunchMs = 4000;
const processPollMs = 25;

export { launchBudgetMs, launchHookMs };

/** The process of a browser that this test process launched: the leader of its own process group. */
type BrowserProcess = { pid: number; kill: () => Promise<unknown> };

type StartedBrowser = {
  browser: Browser;
  process?: BrowserProcess;
  closing?: Promise<void>;
  closeCalled?: number;
  disconnected?: number;
  pending?: Set<() => string>;
  /** Closed by the launcher itself (a replacement, or its own close), not by the test. */
  retired?: boolean;
};

const field = (value: unknown, key: string): unknown =>
  (typeof value === "object" || typeof value === "function") && value !== null ? Reflect.get(value, key) : undefined;

/**
 * Playwright offers no public handle on the process of a launched browser. Reach it the way Playwright's own
 * ElectronApplication.process() does, through the in-process connection. A Playwright upgrade that changes this
 * fails every local launch here, never a close later (#1473).
 */
const browserProcessOf = (browser: Browser): BrowserProcess => {
  const connection = field(browser, "_connection");
  const toImpl = field(connection, "toImpl");
  const implementation = typeof toImpl === "function" ? toImpl.call(connection, browser) : undefined;
  const browserProcess = field(field(implementation, "options"), "browserProcess");
  const pid = field(field(browserProcess, "process"), "pid");
  const kill = field(browserProcess, "kill");
  if (typeof pid !== "number" || typeof kill !== "function") {
    throw new Error("launchBrowser: Playwright no longer exposes the process of a launched browser; bounded close needs it (#1473).");
  }
  return { pid, kill: async () => kill.call(browserProcess) };
};

let lastClose: { durationMs: number; killed: boolean; failedLaunch?: boolean } | undefined;
const previousCloseSummary = () => {
  if (!lastClose) return "no earlier browser";
  if (lastClose.failedLaunch) {
    return `previous launch failed, its cleanup took ${lastClose.durationMs} ms, ${lastClose.killed ? "needed a kill" : "no process left"}`;
  }
  return `previous close took ${lastClose.durationMs} ms, ${lastClose.killed ? "needed a kill" : "no kill needed"}`;
};

/** Bounds a wait while keeping a handler on any late rejection (#1473). */
const within = async (promise: Promise<unknown>, timeoutMs: number): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** The process ended while the list was read, or it belongs to another user. */
const unlisted = (error: unknown) => ["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(String(field(error, "code")));

/** Whether a member of `group` has not ended, from Linux's process list. Reading it starts no process. */
const livingInProc = (group: number, proc: string): boolean =>
  readdirSync(proc).some((name) => {
    if (!/^\d+$/.test(name)) return false;
    let stat: string;
    try {
      stat = readFileSync(`${proc}/${name}/stat`, "utf8");
    } catch (error) {
      if (unlisted(error)) return false;
      throw error;
    }
    // "pid (name) state ppid pgrp …", and the name may hold spaces and parentheses.
    const [state = "", , pgrp] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return Number(pgrp) === group && !/^[ZXx]/.test(state);
  });

/** The same from `ps`, for systems without `/proc`. It blocks this process while it runs, so it ends at `deadline`. */
const livingInPs = (group: number, deadline: number, ps: string[]): boolean => {
  const began = Date.now();
  const failed = (reason: string, cause?: unknown) =>
    new Error(`Cannot inspect browser process group ${group}: ps ${reason} after ${Date.now() - began} ms`, { cause });
  const run = () => {
    try {
      return Bun.spawnSync([...ps, "-eo", "pid=,pgid=,stat="], {
        stdout: "pipe",
        stderr: "pipe",
        timeout: Math.max(killFloorMs, deadline - began),
        killSignal: "SIGKILL",
      });
    } catch (error) {
      throw failed(`could not start (${error instanceof Error ? error.message : String(error)})`, error);
    }
  };
  const result = run();
  if (result.exitedDueToTimeout) throw failed("did not finish");
  if (result.exitCode !== 0) {
    const ended = result.signalCode ? `was ended by ${result.signalCode}` : `exited with code ${result.exitCode}`;
    throw failed(`${ended} (${result.stderr.toString().trim() || "no error output"})`);
  }
  return result.stdout
    .toString()
    .trim()
    .split("\n")
    .some((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
      return match !== null && Number(match[2]) === group && !/^[ZX]/.test(match[3]!);
    });
};

/** Whether the process group `pid` still has a member that has not ended. Tests stand in another system with `proc` and `ps`. */
export const processGroupAlive = (pid: number, { proc = "/proc", ps = ["ps"], deadline = Date.now() + killWaitMs } = {}): boolean => {
  try {
    process.kill(-pid, 0);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
  // Signal 0 also succeeds for a group made up only of zombies. They have exited and released their resources;
  // only their parent can reap them. Inspect every group member: a living orphan still counts after its leader exits.
  return existsSync(`${proc}/self/stat`) ? livingInProc(pid, proc) : livingInPs(pid, deadline, ps);
};

/**
 * Kills the browser's process group and waits until no living member is left; its leader exiting alone is not enough (#1473).
 * It waits at most `killWaitMs` and not past `deadline`, the end of the whole close, but always `killFloorMs`.
 */
export const killProcessGroup = async (
  browserProcess: BrowserProcess,
  gracefulMs: number,
  { deadline = Date.now() + killWaitMs, proc }: { deadline?: number; proc?: string } = {},
): Promise<number> => {
  const { pid } = browserProcess;
  const started = Date.now();
  const until = Math.max(started + killFloorMs, Math.min(deadline, started + killWaitMs));
  // Playwright's kill() also removes the profile, but it signals nothing once the leader has exited, so signal the
  // group directly too. A live group keeps its id from being reused, so the signal reaches only this browser.
  const killing = browserProcess.kill().catch(() => {});
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
  let alive = processGroupAlive(pid, { deadline: until, proc });
  while (alive && Date.now() < until) {
    await Bun.sleep(processPollMs);
    alive = processGroupAlive(pid, { deadline: until, proc });
  }
  if (alive) {
    throw new Error(
      `launchBrowser: ${browserName} process group ${pid} still alive after the kill; graceful wait ${gracefulMs} ms, kill wait ${Date.now() - started} ms`,
    );
  }
  await within(killing, Math.min(profileWaitMs, Math.max(0, until - Date.now())));
  return Date.now() - started;
};

/** Closes one started browser within the hook budget; concurrent callers share one close (#1473). */
const closeStarted = (
  started: StartedBrowser,
  options: Parameters<Browser["close"]>[0] | undefined,
  gracefulMs: number,
  deadline: number,
): Promise<void> => {
  started.closing ??= (async () => {
    const began = Date.now();
    let killed = false;
    let failure: { error: unknown } | undefined;
    try {
      const finished = await within(started.browser.close(options), gracefulMs).catch((error: unknown) => {
        failure = { error };
        return false;
      });
      const waitedMs = Date.now() - began;
      const browserProcess = started.process;
      if (browserProcess && (!finished || processGroupAlive(browserProcess.pid, { deadline }))) {
        killed = true;
        const killMs = await killProcessGroup(browserProcess, waitedMs, { deadline });
        // Children that outlive a finished close by a few milliseconds are routine; only a hung or failed close is news.
        if (!finished) {
          const reason = failure ? `failed after ${waitedMs} ms` : `did not finish within ${gracefulMs} ms`;
          console.error(
            `launchBrowser: ${browserName} close ${reason}; killed process group ${browserProcess.pid}, gone after ${killMs} ms`,
          );
        }
      } else if (!finished && !failure) {
        console.error(`launchBrowser: ${browserName} remote close did not finish within ${gracefulMs} ms`);
      }
      if (failure) throw failure.error;
    } finally {
      lastClose = { durationMs: Date.now() - began, killed };
    }
  })();
  return started.closing;
};

// Each local launch carries its own mark in the browser's environment, so a failed launch finds exactly its own processes.
const launchMark = "CLOUD_TEST_BROWSER_LAUNCH";
let launches = 0;

/**
 * The process groups that the launch `mark` left behind: children of this test process that lead their own group and carry
 * the mark in their environment, read from `/proc`. Without `/proc`, nothing is found.
 */
const launchLeftovers = (mark: string): number[] => {
  const result = Bun.spawnSync(["ps", "-eo", "pid=,ppid=,pgid=,stat="], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`Cannot list the processes of the failed launch: ${result.stderr.toString()}`);
  return result.stdout
    .toString()
    .trim()
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line);
      if (!match || Number(match[2]) !== process.pid || match[1] !== match[3] || /^[ZX]/.test(match[4]!)) return [];
      try {
        return readFileSync(`/proc/${match[1]}/environ`, "utf8").split("\0").includes(`${launchMark}=${mark}`) ? [Number(match[1])] : [];
      } catch {
        return [];
      }
    });
};

/**
 * After a launch timeout, Playwright 1.65 closes the browser in the background and can wait 30 s before it kills it, beside the
 * next launch. Kill the failed launch's own process groups now, within the kill budget, and note the failure for the next launch (#3874).
 */
const killFailedLaunch = async (mark: string): Promise<string> => {
  const began = Date.now();
  let killed = false;
  try {
    const groups = launchLeftovers(mark);
    for (const pid of groups) {
      killed = true;
      await killProcessGroup({ pid, kill: async () => {} }, 0);
    }
    return groups.length ? `; killed its process group ${groups.join(", ")}, gone after ${Date.now() - began} ms` : "";
  } catch (error) {
    return `; ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    lastClose = { durationMs: Date.now() - began, killed, failedLaunch: true };
  }
};

const start = async (options: LaunchOptions): Promise<StartedBrowser> => {
  const type = browserName === "webkit" ? webkit : chromium;
  const endpoint = process.env.TEST_BROWSER_ENDPOINT?.trim();
  const began = Date.now();
  const previous = previousCloseSummary();
  const timeout = options.timeout ?? launchBudgetMs;
  const mark = `${process.pid}-${++launches}`;
  let slow = false;
  const timer = setTimeout(() => {
    slow = true;
    console.error(`launchBrowser: ${browserName} launch still pending after ${slowLaunchMs} ms; ${previous}`);
  }, slowLaunchMs);
  try {
    let started: StartedBrowser;
    if (endpoint) {
      started = {
        browser: await type.connect(endpoint, {
          timeout,
          headers: { "x-playwright-launch-options": JSON.stringify(options) },
        }),
      };
    } else {
      const env =
        options.env ?? Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
      const browser = await type.launch({ ...options, timeout, env: { ...env, [launchMark]: mark } });
      try {
        started = { browser, process: browserProcessOf(browser) };
      } catch (error) {
        await browser.close().catch(() => {});
        throw error;
      }
    }
    if (slow) console.error(`launchBrowser: ${browserName} launch completed after ${Date.now() - began} ms; ${previous}`);
    return started;
  } catch (error) {
    const failedMs = Date.now() - began;
    const cleanup = endpoint ? "" : await killFailedLaunch(mark);
    const diagnosis = `launchBrowser: ${browserName} launch failed after ${failedMs} ms of its ${timeout} ms budget; ${previous}${cleanup}`;
    if (!(error instanceof Error)) throw new Error(`${String(error)}\n\n${diagnosis}`, { cause: error });
    error.message += `\n\n${diagnosis}`;
    throw error;
  } finally {
    clearTimeout(timer);
  }
};

const tolerateKilledBrowserOnClose = (context: BrowserContext): BrowserContext => {
  const close = context.close.bind(context);
  context.close = async (options) => {
    try {
      await close(options);
    } catch (error) {
      if (context.browser()?.isConnected() === false) return;
      // A browser that Bun is killing can answer before it reports itself disconnected: Chromium then no longer
      // knows the context. A context that no longer exists is closed, so the test reports the step that hung (#1367).
      if (error instanceof Error && error.message.includes("Failed to find context")) return;
      throw error;
    }
  };
  return context;
};

const probeMainThread = async (page: Page): Promise<string> => {
  const closed = () => page.isClosed() || page.context().browser()?.isConnected() === false;
  if (closed()) return "Main thread: page or browser is closed";
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      page
        .evaluate(() => {
          // The document's own clock tells a page that reached an event late from an event the test never received.
          // Its entry names the document's own load, also after history moved to another address.
          const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
          const at = (time: number) => (time ? `${Math.round(time)} ms` : "not yet");
          const now = `now ${Math.round(performance.now())} ms`;
          // What the page itself fetched and holds, apart from the test's view of the network: a module script whose
          // imports the page never asked for stalls DOMContentLoaded with nothing open (#4707).
          const fetched = (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
            .slice(-10)
            .map((resource) => `${resource.name} ${at(resource.responseEnd)}`);
          const scripts = Array.from(document.scripts).map((script) => `${script.src || "inline"} (${script.type || "classic"})`);
          return {
            state: document.readyState,
            // An enhanced link moves history only from inside its view transition's update.
            transition: Boolean((document as Document & { activeViewTransition?: unknown }).activeViewTransition),
            timing: entry
              ? `Page timing of ${entry.name}: response ${at(entry.responseEnd)}, DOMContentLoaded ${at(entry.domContentLoadedEventStart)}, load ${at(entry.loadEventStart)}, ${now}`
              : `Page timing of ${location.href}: no navigation entry, ${now}`,
            resources: fetched.length ? `Page resources (its own timing):\n${fetched.join("\n")}` : "Page resources (its own timing): none",
            scripts: scripts.length ? `Page scripts: ${scripts.join(", ")}` : "Page scripts: none",
          };
        })
        .then(
          ({ state, transition, timing, resources, scripts }) =>
            `Main thread: answered in ${Date.now() - started} ms, readyState ${state}, view transition ${transition ? "active" : "none"}\n${timing}\n${resources}\n${scripts}`,
        ),
      new Promise<string>((resolve) => {
        // Before a commit, Chromium holds page.evaluate until the pending navigation ends, so silence alone does not prove a blocked page there.
        timer = setTimeout(
          () =>
            resolve(
              "Main thread: did not answer within 2 s (a blocked page, or a browser that holds scripts until the pending navigation commits)",
            ),
          2000,
        );
      }),
    ]);
  } catch (error) {
    return closed() ? "Main thread: page or browser is closed" : `Main thread: probe failed (${String(error)})`;
  } finally {
    clearTimeout(timer);
  }
};

const webkitInternalError = "WebKit encountered an internal error";
const webkitInternalErrorHint =
  "WebKit internal error: WebKit fails every open load this way when its network process ends, for example in a crash, " +
  "or when the context is offline. In CI, the webkit job lists crashed processes at its end.";

type NavigationRecord = {
  open: Map<Request, string>;
  failed: string[];
  responses: string[];
  committed?: string;
  status?: number;
  domcontentloaded: boolean;
  load: boolean;
};

const explainedPages = new WeakSet<Page>();
/**
 * Per page, since it opened: its documents and scripts whose request failed or was answered with 400 and above, the
 * last 20 of each, and those still loading. A page whose client never boots loses this evidence once its navigation
 * has succeeded; waitInPage() names it (#4402, #1016). Fonts, images and data reads stay out: fixtures answer many of
 * them with 404 on purpose.
 */
const bootEvidence = new WeakMap<Page, { failed: string[]; refused: string[]; loading: Map<Request, string> }>();
/** Per page, the URL it showed when each of its running goto, reload, goBack, and goForward calls started. */
const testNavigations = new WeakMap<Page, Set<{ from: string }>>();

/** What a test server saw of each request: when it arrived, and the status it answered with, if any. */
type ServerEntry = { method: string; url: string; received: number; answered?: number; status?: number };
const testServers = new Map<string, ServerEntry[]>();

/**
 * Records what a test server receives and answers, so a navigation that times out says whether its open request
 * reached the server. Wrap the server's `fetch` with `record`, call `listen` with the server's URL once it listens, and
 * `stop` when it stops. The log keeps the last 100 requests.
 */
export const recordTestServer = () => {
  const log: ServerEntry[] = [];
  let origin: string | undefined;
  return {
    record:
      <A extends unknown[], R>(fetch: (request: globalThis.Request, ...rest: A) => R | Promise<R>) =>
      async (request: globalThis.Request, ...rest: A): Promise<R> => {
        const entry: ServerEntry = { method: request.method, url: request.url, received: Date.now() };
        log.push(entry);
        if (log.length > 100) log.shift();
        const response = await fetch(request, ...rest);
        entry.answered = Date.now();
        if (response instanceof Response) entry.status = response.status;
        return response;
      },
    listen: (url: URL | string) => {
      origin = new URL(url).origin;
      testServers.set(origin, log);
    },
    stop: () => {
      if (origin && testServers.get(origin) === log) testServers.delete(origin);
    },
  };
};

/** The recorded server's view of one open request, or nothing for a server that records nothing. */
const serverView = (line: string, since: number): string | undefined => {
  const [method, url] = line.split(" ");
  if (!method || !url) return undefined;
  const log = testServers.get(new URL(url).origin);
  if (!log) return undefined;
  const entry = log.findLast((candidate) => candidate.method === method && candidate.url === url && candidate.received >= since);
  if (!entry) return `  test server: never received ${method} ${url}`;
  const at = entry.received - since;
  return entry.answered === undefined
    ? `  test server: received it ${at} ms in, never answered`
    : `  test server: received it ${at} ms in, answered ${entry.status ?? "without a Response"} after ${entry.answered - entry.received} ms`;
};
const explainNavigations = (page: Page): Page => {
  if (explainedPages.has(page)) return page;
  explainedPages.add(page);
  guardWaits(page);
  const evidence = { failed: [] as string[], refused: [] as string[], loading: new Map<Request, string>() };
  bootEvidence.set(page, evidence);
  const keep = (list: string[], line: string) => {
    list.push(line);
    if (list.length > 20) list.shift();
  };
  const code = (request: Request) => request.resourceType() === "script" || request.resourceType() === "document";
  page.on("request", (request) => {
    if (code(request)) evidence.loading.set(request, `${request.method()} ${request.url()}`);
  });
  page.on("requestfinished", (request) => {
    evidence.loading.delete(request);
  });
  page.on("requestfailed", (request) => {
    evidence.loading.delete(request);
    if (code(request)) keep(evidence.failed, `${request.method()} ${request.url()}: ${request.failure()?.errorText ?? "no error text"}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400 && code(response.request()))
      keep(evidence.refused, `${response.status()} ${response.request().method()} ${response.url()}`);
  });
  const records = new Set<NavigationRecord>();
  const navigations = new Set<{ from: string }>();
  testNavigations.set(page, navigations);
  // Keep listeners until the page dies: failing channel calls rewrite a shared closed error (#1367).
  page.on("request", (request) => {
    for (const record of records) record.open.set(request, `${request.method()} ${request.url()}`);
  });
  page.on("requestfinished", (request) => {
    for (const record of records) record.open.delete(request);
  });
  page.on("requestfailed", (request) => {
    for (const record of records) {
      record.failed.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText ?? "no error text"}`);
      record.open.delete(request);
    }
  });
  page.on("response", (response) => {
    const request = response.request();
    for (const record of records) {
      record.responses.push(`${response.status()} ${request.method()} ${response.url()}`);
      if (record.responses.length > 5) record.responses.shift();
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) record.status = response.status();
    }
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) for (const record of records) record.committed = frame.url();
  });
  page.on("domcontentloaded", () => {
    for (const record of records) record.domcontentloaded = true;
  });
  page.on("load", () => {
    for (const record of records) record.load = true;
  });

  // `navigation` marks a navigation the test starts, during which pageErrors() ignores WebKit's refused loads.
  const explained = async <T>(name: string, call: () => Promise<T>, navigation = true): Promise<T> => {
    const started = Date.now();
    const before = page.url();
    const record: NavigationRecord = {
      open: new Map(),
      failed: [],
      responses: [],
      domcontentloaded: false,
      load: false,
    };
    records.add(record);
    const navigationEntry = { from: before };
    if (navigation) navigations.add(navigationEntry);
    try {
      try {
        return await call();
      } finally {
        records.delete(record);
        navigations.delete(navigationEntry);
      }
    } catch (error) {
      // Every failure carries the evidence. Bun's test timeout can kill the browser before Playwright's own timeout;
      // the navigation then fails as TargetClosedError, or in Chromium as net::ERR_ABORTED before the page reports closed.
      const shared = !(error instanceof Error) || error.name === "TargetClosedError";
      const closed = shared || page.isClosed() || page.context().browser()?.isConnected() === false;
      const message = error instanceof Error ? error.message : String(error);
      const { open, failed, responses, committed, status, domcontentloaded, load } = record;
      const pending = [...open.values()];
      const now = page.url();
      const lines = [
        "Navigation diagnosis:",
        `${name} waited ${Date.now() - started} ms`,
        `URL before: ${before}`,
        `URL now: ${now}`,
        committed === undefined ? `No document committed; page still shows ${now}` : `Document committed at ${committed}`,
        status === undefined ? "Navigation response: none" : `Navigation response status: ${status}`,
        `DOMContentLoaded: ${domcontentloaded ? "fired" : "did not fire"}`,
        `load: ${load ? "fired" : "did not fire"}`,
        responses.length === 0 ? "Responses: none" : "Responses:",
        ...responses,
        pending.length === 0 ? "Requests still open: none" : "Requests still open:",
        ...pending.slice(0, 10).flatMap((line) => [line, serverView(line, started) ?? []].flat()),
        ...(pending.length > 10 ? [`and ${pending.length - 10} more`] : []),
        ...(failed.length > 0
          ? ["Requests failed:", ...failed.slice(0, 10), ...(failed.length > 10 ? [`and ${failed.length - 10} more`] : [])]
          : []),
        ...(failed.some((line) => line.endsWith(`: ${webkitInternalError}`)) ? [webkitInternalErrorHint] : []),
        closed ? "Main thread: page or browser is closed" : await probeMainThread(page),
      ];
      const diagnosis = lines.join("\n");
      // A closed connection rejects every call with one shared error, so that one is wrapped, never changed.
      if (shared || !(error instanceof Error)) throw new Error(`${message}\n\n${diagnosis}`, { cause: error });
      error.message += `\n\n${diagnosis}`;
      throw error;
    }
  };

  const goto = page.goto.bind(page);
  page.goto = (url, options) => explained("goto", () => goto(url, options));
  // A click on an enhanced link changes the address later, so a wait for it explains itself too.
  const waitForURL = page.waitForURL.bind(page);
  page.waitForURL = (url, options) => explained("waitForURL", () => waitForURL(url, options), false);
  const reload = page.reload.bind(page);
  page.reload = (options) => explained("reload", () => reload(options));
  const goBack = page.goBack.bind(page);
  page.goBack = (options) => explained("goBack", () => goBack(options));
  const goForward = page.goForward.bind(page);
  page.goForward = (options) => explained("goForward", () => goForward(options));
  return page;
};

// Cloud's shell reads the capability catalog on its own, for example to discover file providers while the page is
// idle. Whether that read happens before a test ends depends on timing, and a fixture that does not serve it answers
// 404, counts it as its own request, or sees it refused by a navigation (#2075). So every page answers it in the page
// with an empty catalog, before any request, unless the file launches with `serveShellCatalog: true`.
const answerShellCatalog = () => {
  window.fetch = new Proxy(window.fetch, {
    apply: (network, self, args: Parameters<typeof fetch>) => {
      const [input, init] = args;
      const request = input instanceof Request ? input : undefined;
      // Resolved like fetch resolves it; an address fetch cannot parse stays fetch's own error.
      const url = URL.parse(request?.url ?? String(input), document.baseURI);
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
      if (url?.origin !== location.origin || url.pathname !== "/api/capabilities/v1/catalog" || method !== "GET")
        return Reflect.apply(network, self, args);
      return Promise.resolve(Response.json({ protocolVersion: 2, apps: [], page: { hasMore: false } }));
    },
  });
};

// A test can spend most of its deadline setting up the context, then be cut off just as newPage starts (#6316).
// Keep the context's timings, but never count time between calls or another page's work as part of this opening.
type ContextSetup = { began: number; completed: string[]; closed?: number; pageClosed?: number };
const traceOpening = (started: StartedBrowser, step: string, context?: ContextSetup) => {
  let since = performance.now();
  const setup: ContextSetup = context ?? { began: since, completed: [] };
  const finish = () => setup.completed.push(`${step} took ${Math.round(performance.now() - since)} ms`);
  const next = (name: string) => {
    finish();
    step = name;
    since = performance.now();
  };
  const diagnosis = () => {
    const at = (time: number) => `at ${Math.round(time - setup.began)} ms`;
    return [
      `Browser setup (${browserName}): ${step} pending for ${Math.round(performance.now() - since)} ms`,
      ...setup.completed,
      started.closeCalled === undefined ? "browser.close not called" : `browser.close called ${at(started.closeCalled)}`,
      setup.pageClosed === undefined ? undefined : `page closed ${at(setup.pageClosed)}`,
      setup.closed === undefined ? undefined : `context closed ${at(setup.closed)}`,
      started.disconnected === undefined ? "no browser disconnect observed" : `browser disconnected ${at(started.disconnected)}`,
    ]
      .filter(Boolean)
      .join("\n");
  };
  return { setup, finish, next, diagnosis };
};
type Opening = ReturnType<typeof traceOpening>;

// When the machine gets or loses a network address, for example because a Docker network starts, Chromium ends
// requests that are on their way with this error, also ones to 127.0.0.1. No start option turns that off: on Linux, its
// NetworkChangeNotifier watches the addresses in every case. So the test fails on the spot and says why, before the
// page without its stylesheet or script fails it with something else (#6799). Contexts that were open then are closed,
// so the rest of the test ends instead of running beside the next one.
const networkChanged = "net::ERR_NETWORK_CHANGED";
const cutOff = new WeakSet<BrowserContext>();
const failOnNetworkChange = (context: BrowserContext) =>
  context.on("requestfailed", (request) => {
    if (request.failure()?.errorText !== networkChanged || cutOff.has(context)) return;
    // One change ends requests in several contexts at once; only the first of them fails the test.
    const open = context.browser()?.contexts() ?? [context];
    for (const each of open) cutOff.add(each);
    const error = new Error(
      `${request.url()} did not arrive (${networkChanged}): the network of this machine changed while the test ran. ` +
        "The machine is the cause, not the change under test.",
    );
    // Thrown outside every call, so Bun fails the running test now.
    queueMicrotask(() => {
      for (const each of open) void each.close().catch(() => {});
      throw error;
    });
  });

const wrapContext = async (
  context: BrowserContext,
  opening: Opening,
  servesShellCatalog: boolean,
  openPage: (call: () => Promise<Page>) => Promise<Page>,
  crashed: (page: Page) => void,
): Promise<BrowserContext> => {
  tolerateKilledBrowserOnClose(context);
  context.once("close", () => {
    opening.setup.closed = performance.now();
  });
  if (!servesShellCatalog) {
    opening.next("context.addInitScript(answerShellCatalog)");
    await context.addInitScript(answerShellCatalog);
  }
  // before the page's own scripts: Solid's warning about a computation without an owner becomes a page error
  opening.next("context.addInitScript(ownerlessGuard)");
  await context.addInitScript(ownerlessGuard);
  // every memo outside an owner counts for the ratchet, whoever collects the page's errors, also one a popup's first
  // script makes before its page is announced (`ownerless-known.ts`)
  context.on("console", (message) => {
    const text = message.text();
    if (text.startsWith(ownerlessMarker)) ownerlessRatchet.found(text.slice(ownerlessMarker.length).trim());
  });
  failOnNetworkChange(context);
  const watch = (page: Page) => {
    page.once("crash", () => crashed(page));
    explainNavigations(page);
  };
  context.on("page", watch);
  for (const page of context.pages()) watch(page);
  const newPage = context.newPage.bind(context);
  context.newPage = async () => explainNavigations(await openPage(newPage));
  return context;
};

/**
 * Starts the browser in the engine `TEST_BROWSER` selects, or connects to
 * `TEST_BROWSER_ENDPOINT`, the WebSocket address of a `playwright run-server`.
 * Bun's timeout cleanup kills the shared browser. Replace it on the next
 * newPage() or newContext() so one failing test fails only itself (#1254).
 * Pages or contexts kept across tests die with their browser; open them per
 * test, not in beforeAll.
 * Closing a page or context of a killed browser succeeds, so the late error of
 * a timed-out test names the step that hung, not its cleanup (#1355).
 * Navigation timeouts and navigations cut off by a closed browser carry document, request, load, and main-thread evidence (#1367).
 * Failed requests carry their error, and WebKit's internal error names a crashed network process as one cause (#1431).
 * A condition of `waitForFunction` or `waitForURL` that answers with a promise fails the wait (#6799).
 * A request that a change of the machine's network ended fails the running test with a sentence that says so (#6799).
 * Close waits at most 2 s gracefully and 2 s for a killed local process group, both against one deadline; a surviving
 * group fails cleanup. With `/proc`, inspecting the group starts no process, so a slow process start does not add to it.
 * A forced close, a launch pending after 4 s, and a failed launch carry timing evidence (#1473).
 * A launch fails with its own error after `launchBudgetMs`, and a failed local launch kills its own process group first;
 * a hook that launches keeps at least `launchHookMs` (#3874).
 * Opening a page/context also has the existing 20 s launch budget. A crash, an unresponsive opening, or a replacement's own
 * launch timeout/endpoint failure keeps one terminal reason for later opens. A local replacement killed by Bun stays retryable (#5233).
 */
export const launchBrowser = async ({
  serveShellCatalog = false,
  ...options
}: LaunchOptions & {
  /** The test serves Cloud's capability catalog, or fails it on purpose, instead of every page answering it empty. */
  serveShellCatalog?: boolean;
} = {}): Promise<Browser> => {
  // At the close, however the test closes its browser (this proxy or `page.context().browser()`): a file off the list
  // fails on its memos outside an owner, a listed file without any leaves the list (`ownerless-known.ts`). A browser
  // retired for a replacement is no close of the file.
  const checkAtClose = (started: StartedBrowser): StartedBrowser => {
    const own = started.browser.close.bind(started.browser);
    started.browser.once("disconnected", () => {
      started.disconnected = performance.now();
      // An opening stuck outside Playwright may never reject, even when teardown disconnects the browser.
      for (const diagnosis of started.pending ?? []) console.error(diagnosis());
    });
    started.browser.close = async (closeOptions) => {
      started.closeCalled ??= performance.now();
      await own(closeOptions);
      if (!started.retired) ownerlessRatchet.check();
    };
    return started;
  };
  let current = checkAtClose(await start(options));
  let closed = false;
  let replacement: Promise<StartedBrowser> | undefined;
  let unavailable: Error | undefined;
  // Closes of replaced browsers run beside the tests; close() waits for them, so no browser outlives the file (#1473).
  const closes = new Set<Promise<void>>();
  // From close() on, waiting for a replacement, every graceful close and every kill share one deadline.
  let gracefulDeadline: number | undefined;
  const retire = (started: StartedBrowser, closeOptions?: Parameters<Browser["close"]>[0]): void => {
    started.retired = true;
    const gracefulMs = gracefulDeadline === undefined ? gracefulCloseMs : Math.max(0, gracefulDeadline - Date.now());
    const deadline = (gracefulDeadline ?? Date.now() + gracefulMs) + killWaitMs;
    const closing = closeStarted(started, closeOptions, gracefulMs, deadline);
    if (closes.has(closing)) return;
    closes.add(closing);
    closing.catch(() => {});
  };

  const fail = (started: StartedBrowser, reason: string, cause?: unknown): Error => {
    const error = new Error(`launchBrowser: ${browserName} unavailable: ${reason}; later opens in this file fail immediately`, { cause });
    if (!closed && started === current) unavailable ??= error;
    retire(started);
    return unavailable ?? error;
  };

  const bounded = async <T>(
    started: StartedBrowser,
    step: string,
    call: (opening: Opening) => Promise<T>,
    context?: ContextSetup,
  ): Promise<T> => {
    if (unavailable) throw unavailable;
    const opening = traceOpening(started, step, context);
    started.pending ??= new Set();
    started.pending.add(opening.diagnosis);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        call(opening),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(fail(started, `${step} did not answer within ${launchBudgetMs} ms\n${opening.diagnosis()}`)),
            launchBudgetMs,
          );
        }),
      ]);
      if (!context) opening.finish();
      return result;
    } catch (error) {
      if (error === unavailable) throw error;
      // Playwright shares the closed-target error between pending calls. Keep each opening's evidence separate.
      throw new Error(opening.diagnosis(), { cause: error });
    } finally {
      clearTimeout(timer);
      started.pending.delete(opening.diagnosis);
    }
  };

  const replace = (old: StartedBrowser): Promise<StartedBrowser> => {
    if (closed || old !== current) return Promise.resolve(current);
    replacement ??= start(options)
      .then(checkAtClose)
      .then((started) => {
        current = started;
        // The next page never waits for the old browser's teardown.
        retire(old);
        // close() may have run while the replacement was starting.
        if (closed) retire(started);
        return started;
      })
      .catch((error: unknown) => {
        // Bun can kill this local launch when its test times out. That rejects promptly and stays retryable, like a killed page.
        if (error instanceof errors.TimeoutError || process.env.TEST_BROWSER_ENDPOINT?.trim())
          throw fail(old, "replacement launch failed", error);
        throw error;
      })
      .finally(() => {
        replacement = undefined;
      });
    return replacement;
  };

  /**
   * Opens a page or a context in a running browser. A browser that Bun is
   * still killing can report itself connected and fail with a protocol error
   * first, so a failed call alone replaces it and tries once more.
   */
  const open = async <T>(step: string, call: (started: StartedBrowser, opening: Opening) => Promise<T>): Promise<T> => {
    if (unavailable) throw unavailable;
    let started = current;
    if (!closed && !started.browser.isConnected()) started = await replace(started);
    try {
      return await bounded(started, step, (opening) => call(started, opening));
    } catch (error) {
      if (unavailable) throw unavailable;
      if (closed) throw error;
      const next = await replace(started);
      // A test timeout can also kill the replacement during this call; a prompt closed-target rejection must remain retryable.
      return bounded(next, `${step} after replacement`, (opening) => call(next, opening));
    }
  };
  const contextReady = (started: StartedBrowser, context: BrowserContext, opening: Opening): Promise<BrowserContext> =>
    wrapContext(
      context,
      opening,
      serveShellCatalog,
      (call) => bounded(started, "context.newPage", call, opening.setup),
      (page) => {
        if (!closed && started === current) fail(started, `page crashed at ${page.url()}`);
      },
    );
  const newPage: Browser["newPage"] = async (pageOptions) => {
    return open("browser.newPage", async (started, opening) => {
      const page = await started.browser.newPage(pageOptions);
      page.once("close", () => {
        opening.setup.pageClosed = performance.now();
      });
      await contextReady(started, page.context(), opening);
      // The first document exists before the init script, so it gets the answer directly.
      if (!serveShellCatalog) {
        opening.next("page.evaluate(answerShellCatalog)");
        await page.evaluate(answerShellCatalog);
      }
      opening.next("page.addScriptTag(ownerlessGuard)");
      await page.addScriptTag({ content: ownerlessGuard });
      return explainNavigations(page);
    });
  };
  const newContext: Browser["newContext"] = async (contextOptions) =>
    open("browser.newContext", async (started, opening) =>
      contextReady(started, await started.browser.newContext(contextOptions), opening),
    );

  const close: Browser["close"] = async (closeOptions) => {
    closed = true;
    gracefulDeadline ??= Date.now() + gracefulCloseMs;
    // A replacement still starting retires itself once it is up, with what is left of the budget.
    if (replacement) await within(replacement, gracefulDeadline - Date.now()).catch(() => false);
    retire(current, closeOptions);
    await Promise.all(closes);
    ownerlessRatchet.check();
  };

  return new Proxy(current.browser, {
    get(_target, key) {
      if (key === "newPage") return newPage;
      if (key === "newContext") return newContext;
      if (key === "close") return close;
      const value: unknown = Reflect.get(current.browser, key, current.browser);
      return typeof value === "function" ? value.bind(current.browser) : value;
    },
  });
};

/**
 * Presses the middle of `target`, runs `rebuild` while the button is down, and releases at the same point.
 * Use it for every list whose host can rebuild equal items: a row replaced between press and release swallows
 * the click (#2140). `rebuild` gives the page new objects with the same identity, as a host does on any change.
 * Where a host can also drop and rebuild the list's container (a menu that closes and reopens), let `rebuild` do
 * that too and wait until the new container shows before the release.
 */
export const pressAcrossRebuild = async (page: Page, target: Locator, rebuild: () => Promise<unknown>): Promise<void> => {
  await target.waitFor();
  await settled(page);
  const box = await target.boundingBox();
  if (!box) throw new Error("pressAcrossRebuild: the target has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try {
    await rebuild();
  } finally {
    await page.mouse.up();
  }
};

/**
 * The least size a touch target may measure: 44 px, less a hundredth of a pixel. Engines lay boxes out at sub-pixel
 * precision (WebKit in 1/64 px units, and a box inside a scaled or animated layer reads back as a float), so a target
 * that is 44 px by its CSS can measure 43.9999 px (#3917). The rule stays 44 px; the tolerance only absorbs that
 * rounding and is far below one device pixel.
 */
export const touchTargetMin = 44 - 0.01;

/**
 * The controls that give a finger less than 44 × 44 px, each with how far a press from its middle still lands on it.
 * It asks the page what lies under the point, so it sees what a box or a computed style does not: a press area that a
 * container with hidden overflow cuts off, or a neighbour that covers it (#6911).
 */
export const missedByFinger = (controls: Locator): Promise<string[]> =>
  controls.evaluateAll((elements) => {
    if (!elements.length) throw new Error("missedByFinger: no control to measure");
    // half of 44 px, less the half pixel at the edge, which no engine promises to either side
    const enough = 21.5;
    return elements.flatMap((element) => {
      // the window cuts too, but a person scrolls on
      element.scrollIntoView({ block: "center", inline: "center" });
      const { left, top, width, height } = element.getBoundingClientRect();
      const reach = (dx: number, dy: number) => {
        let px = 0;
        while (
          px < enough &&
          element.contains(document.elementFromPoint(left + width / 2 + dx * (px + 0.5), top + height / 2 + dy * (px + 0.5)))
        )
          px += 0.5;
        return px;
      };
      const found = { up: reach(0, -1), down: reach(0, 1), left: reach(-1, 0), right: reach(1, 0) };
      if (Object.values(found).every((px) => px >= enough)) return [];
      const name = element.getAttribute("aria-label") ?? element.textContent?.trim();
      return [
        `${name}: ${Object.entries(found)
          .map(([side, px]) => `${side} ${px}`)
          .join(", ")}`,
      ];
    });
  });

/**
 * What is not the quiet look of a segmented control (#6911) in it or in a copy of it: the chosen value raised in white
 * with a 6 px corner, the others without a fill, on a grey track with an 8 px corner. `values` are the painted values.
 * It reads what the page computes, so it sees a rule of the place around the control that wins over the control's own,
 * also one that only counts on a narrow screen or for a finger. Call it on a settled page, without a pointer on a value.
 */
export const offLook = (values: Locator, theme: "light" | "dark" = "light"): Promise<string[]> =>
  values.evaluateAll((elements, theme) => {
    const chosen = elements.map((element) =>
      element.matches('[aria-checked="true"], [aria-current="true"], [aria-pressed="true"], [data-chosen], :has(> input:checked)'),
    );
    if (!chosen.includes(true)) throw new Error(`offLook: no chosen value among ${elements.length}`);
    const [track, raised, ink, quiet] =
      theme === "light"
        ? ["rgb(236, 238, 241)", "rgb(255, 255, 255)", "rgb(27, 30, 36)", "rgb(98, 102, 111)"]
        : ["rgb(32, 36, 42)", "rgb(62, 68, 78)", "rgb(250, 250, 250)", "rgb(161, 164, 173)"];
    const paint = (element: Element) => {
      const css = getComputedStyle(element);
      return `${css.backgroundColor}, corner ${css.borderTopLeftRadius}, ${css.boxShadow === "none" ? "flat" : "raised"}, edge ${css.borderTopWidth}`;
    };
    const off = (name: string, found: string, expected: string) => (found === expected ? [] : [`${name}: ${found}; expected ${expected}`]);
    return elements.flatMap((element, index) => {
      const name = element.getAttribute("aria-label") ?? element.textContent?.trim() ?? "";
      const value = `${paint(element)}, words ${getComputedStyle(element).color}`;
      return [
        ...(index === 0 ? off("track", paint(element.parentElement!), `${track}, corner 8px, flat, edge 0px`) : []),
        ...(chosen[index]
          ? off(`${name}, chosen`, value, `${raised}, corner 6px, raised, edge 0px, words ${ink}`)
          : off(name, value, `rgba(0, 0, 0, 0), corner 6px, flat, edge 0px, words ${quiet}`)),
      ];
    });
  }, theme);

/**
 * Scrolls a table that draws only the rows in and near its view from the top to its end and returns what `read` makes of
 * each row, by its `aria-rowindex` and in that order. `read` runs in the page, for every drawn row, in the same step that
 * finds the window standing (#6799): a table cannot change a row between the two. It is sent there as its source and sees
 * nothing of the test but `arg`, which goes as JSON.
 *
 * It goes by the rows and not by a distance: each place holds the first row not read yet, or leads back or on to it. A
 * place waits for the frame the table draws it in, for no spacer in view and for that row, as long as the page's time
 * limit, and then fails with the row's number. A place without that row counts only while the table stands where it was
 * sent: a list that still goes back to its own place, as one does right after "Back", is sent there again within the same
 * time limit. It fails at once on a row that the rows in view leave out, on rows without `aria-rowindex` and on a row
 * beyond a positive `aria-rowcount`. The reading ends at the end of the scrolling, with
 * every row up to the count, or, without one (-1 or none), up to the last row drawn there. The table stands where it
 * stood afterwards.
 */
export const readThroughRows = async <Value, Arg = undefined>(
  scroller: Locator,
  read: (row: HTMLTableRowElement, arg: Arg) => Value,
  arg?: Arg,
): Promise<Map<number, Value>> => {
  const page = scroller.page();
  const element = await scroller.elementHandle();
  // `read` goes to the page as its source, with `arg` written beside it
  const reader = await page.evaluateHandle<{ row: (row: HTMLTableRowElement) => Value }>(
    `({ row: (row) => (${read})(row, ${JSON.stringify(arg ?? null)}) })`,
  );
  const start = await scroller.evaluate((view) => view.scrollTop);
  /**
   * Scrolls to `top`; `drawn` turns true in a frame asked for after the one the table's scroll listener asks for. `send`
   * scrolls there once more.
   */
  const scrollTo = (top: number) =>
    scroller.evaluateHandle((view, top) => {
      const frame: { top: number; drawn: boolean; send: () => void } = {
        top,
        drawn: false,
        send: () => {
          frame.drawn = false;
          const before = view.scrollTop;
          const scrolled = () =>
            requestAnimationFrame(() => {
              frame.drawn = true;
            });
          view.addEventListener("scroll", scrolled, { once: true });
          view.scrollTop = top;
          // an offset that stays as it was brings no scroll event and no new window
          if (view.scrollTop === before) {
            view.removeEventListener("scroll", scrolled);
            frame.drawn = true;
          }
        },
      };
      frame.send();
      return frame;
    }, top);
  /** What one look at a standing window says: the end, a failure, or where to look next, with the rows read there. */
  type Step =
    | { done: true }
    | { failure: string }
    | { read: (readonly [number, Value])[]; next: number; to: number }
    | { place: string; next: number; to: number };
  const rows = new Map<number, Value>();
  // the number of the first row not read yet
  let next: number | undefined;
  // the places that led back or on since the last row read: one that comes again would come forever
  const looked = new Set<string>();
  for (let top = 0; ; ) {
    const frame = await scrollTo(top);
    const stood = await page
      .waitForFunction(
        ({ view, frame, reader, wanted }): false | Step => {
          if (!(view instanceof HTMLElement) || !frame.drawn) return false;
          const box = view.getBoundingClientRect();
          const head = view.querySelector("thead");
          const from = Math.max(box.top, head?.getBoundingClientRect().bottom ?? box.top);
          const to = box.top + view.clientTop + view.clientHeight;
          const gap = Array.from(view.querySelectorAll(".k2-virtual-gap")).some((gap) => {
            const rect = gap.getBoundingClientRect();
            return Math.min(rect.bottom, to) - Math.max(rect.top, from) > 1;
          });
          const atEnd = view.scrollTop >= view.scrollHeight - view.clientHeight - 1;
          // The end of the scrolling is as far as the browser lets the table go, so it is not elsewhere than it was sent.
          const elsewhere = Math.abs(view.scrollTop - frame.top) > 1 && !(atEnd && view.scrollTop < frame.top);
          /** Waits for more to show, after sending a table that stands elsewhere there again. */
          const wait = (): false => {
            if (elsewhere) frame.send();
            return false;
          };
          if (gap) return wait();
          if (!view.clientHeight) return { failure: "the table has no view to scroll" };
          const first = (head?.querySelectorAll("tr").length ?? 0) + 1;
          let next = wanted ?? first;
          const count = Number(view.querySelector("table[aria-rowcount]")?.getAttribute("aria-rowcount") ?? -1);
          // a count that names no row beside the head's
          if (count > 0 && count < first) return { done: true };
          const drawn = new Map(
            Array.from(view.querySelectorAll<HTMLTableRowElement>("tbody > tr[aria-rowindex]"), (row) => [
              Number(row.getAttribute("aria-rowindex")),
              row,
            ]),
          );
          if (!drawn.size && view.querySelector("tbody > tr:not(.k2-virtual-gap)"))
            return { failure: "the table's rows have no aria-rowindex" };
          const beyond = [...drawn.keys()].find((index) => count > 0 && index > count);
          if (beyond) return { failure: `row ${beyond} of the table lies beyond its aria-rowcount of ${count}` };
          const half = Math.ceil(view.clientHeight / 2);
          if (drawn.has(next)) {
            const read = Array.from(drawn, ([index, row]) => [index, reader.row(row)] as const);
            while (drawn.has(next)) next++;
            // the last row read goes below the head, so the window there holds the one after it
            const last = view.scrollTop + drawn.get(next - 1)!.getBoundingClientRect().top - from;
            return { read, next, to: last > view.scrollTop ? last : view.scrollTop + half };
          }
          if (atEnd && drawn.size && [...drawn.keys()].every((index) => index < next) && !(count > 0 && next <= count))
            return { done: true };
          // a group's head stays at the top of the view while other rows scroll below it, so it says no place
          const seen = [...drawn].flatMap(([index, row]) => {
            const rect = row.getBoundingClientRect();
            return !row.hasAttribute("data-group") && rect.bottom > from && rect.top < to ? [index] : [];
          });
          const place = `${view.scrollTop} ${seen.join()}`;
          if (seen.some((index) => index < next) && seen.some((index) => index > next))
            return { failure: `row ${next} of the table was not seen` };
          // elsewhere, the rows in view say nothing about the place the table was sent to
          if (elsewhere) return wait();
          if (view.scrollTop > 0 && seen.length && seen[0]! > next) return { place, next, to: Math.max(0, view.scrollTop - half) };
          if (!atEnd && seen.length && seen[0]! < next) return { place, next, to: view.scrollTop + half };
          return false;
        },
        { view: element, frame, reader, wanted: next },
        { polling: "raf" },
      )
      .catch(async (cause: unknown) => {
        if (!(cause instanceof errors.TimeoutError)) throw cause;
        // one read of the handle, which waits for no element; if it fails, the time limit is still what is reported
        const now = await element!
          .evaluate((view) => (view.isConnected ? `stands at offset ${view.scrollTop}` : "is no longer on the page"))
          .catch(() => "cannot be read");
        throw new Error(`readThroughRows: row ${next ?? 2} of the table was not seen: it was sent to offset ${top} and ${now}`, {
          cause,
        });
      });
    const place = await stood.jsonValue();
    await frame.dispose();
    if (!place) continue;
    if ("failure" in place) throw new Error(`readThroughRows: ${place.failure}`);
    if ("done" in place) break;
    if ("read" in place) {
      for (const [index, value] of place.read) rows.set(index, value);
      looked.clear();
    } else {
      if (looked.has(place.place)) throw new Error(`readThroughRows: row ${place.next} of the table was not seen`);
      looked.add(place.place);
    }
    ({ next, to: top } = place);
  }
  await page.waitForFunction((frame) => frame.drawn, await scrollTo(start));
  return new Map([...rows].sort(([a], [b]) => a - b));
};

/**
 * Moves the pointer onto `position` inside `target` without scrolling, after checking that the target is the
 * element there, as `hover()` does. Use it where a test compares boxes in viewport coordinates around a hover:
 * `Locator.hover()` retries a failed actionability check with its own `scrollIntoView` (`block: "end"`, then
 * `"center"` and `"start"`), so one transient retry moves the page and the test measures Playwright, not the
 * page (#3013). Here only the first attempt's scroll happens: a target not fully in view scrolls in once. A view
 * transition, during which `<html>` takes all pointer input, is waited out in the target's frame; any other cover
 * fails at once instead of a retry. A target that a render replaces meanwhile is looked up again, as `hover()`
 * does, without another kind of scroll. Without `position`, the pointer goes to the center of the target's first
 * line box, as with `hover()`. The `hover-in-place` check asks for it wherever a test reads geometry before and
 * after a hover.
 */
export const hoverInPlace = async (target: Locator, position?: { x: number; y: number }): Promise<void> => {
  const replaced = (error: unknown) => error instanceof Error && error.message.includes("Element is not attached to the DOM");
  // Each round looks the target up again; only a target that a render replaced starts another one.
  for (;;) {
    // As hover()'s first attempt: a target that is not fully in view scrolls in once; one in view stays put.
    const scrolled = await target.scrollIntoViewIfNeeded().then(
      () => true,
      (error: unknown) => {
        if (replaced(error)) return false;
        throw error;
      },
    );
    if (!scrolled) continue;
    const hit = await target.evaluate(async (element, offset) => {
      const document = element.ownerDocument as Document & { activeViewTransition?: unknown };
      while (document.activeViewTransition) await new Promise((resolve) => requestAnimationFrame(resolve));
      if (!element.isConnected) return undefined;
      const box = element.getBoundingClientRect();
      // Without a position, as hover(): the center of the first line box, so a wrapped link is hit on its text.
      const first = [...element.getClientRects()].find((rect) => rect.width > 0 && rect.height > 0) ?? box;
      const x = offset ? offset.x : first.x - box.x + first.width / 2;
      const y = offset ? offset.y : first.y - box.y + first.height / 2;
      const top = document.elementFromPoint(box.x + x, box.y + y);
      const name = (node: Element | null) => (node ? `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ""}` : "nothing");
      return { x, y, inside: top !== null && (top === element || element.contains(top)), top: name(top) };
    }, position);
    if (!hit) continue;
    if (!hit.inside) throw new Error(`hoverInPlace: ${hit.top} is at the point, not the target`);
    // The hit test ran in the target's frame; the mouse moves in the page's coordinates, also for a target in a frame.
    const box = await target.boundingBox();
    if (!box) continue;
    await target.page().mouse.move(box.x + hit.x, box.y + hit.y);
    return;
  }
};

// `settled` ships with @k2b/ui/v2/testing, so apps measure their screens after the same wait; tests import it from here.
export { settled };

/** The error of a wait that missed: what it waited for, why it ended, and what the page reported by then. */
const missedWait = (page: Page, what: string, cause: unknown, reported: () => readonly string[]) => {
  const reason = cause instanceof Error ? cause.message : String(cause);
  const evidence = bootEvidence.get(page);
  const loading = [...(evidence?.loading.values() ?? [])];
  const lines = [
    ...(evidence?.failed.length ? [`scripts and documents that failed to load: ${evidence.failed.join(" | ")}`] : []),
    ...(evidence?.refused.length ? [`scripts and documents answered with 400 and above: ${evidence.refused.join(" | ")}`] : []),
    ...(loading.length ? [`scripts and documents still loading: ${loading.join(" | ")}`] : []),
  ];
  const said = reported();
  if (said.length > 0) lines.push(`the page reported: ${said.join(" | ")}`);
  return new Error([`${what}: ${reason}`, ...lines].join("\n"), { cause });
};

/**
 * Waits until `condition` holds in the page. A miss fails with `what`, Playwright's own reason (a timeout, a closed
 * page, a destroyed context; also kept as `cause`) and what the page reported by then, so a red run names its cause
 * (#4121: a hydration wait failed after 362 ms with only empty page errors in its message). A page opened through
 * launchBrowser() also names its scripts and documents that failed to load, were answered with 400 and above, or are
 * still loading since it opened: a client module that never loaded is the usual reason a page never boots (#4402,
 * #4393, #1016). `timeout` bounds the wait below the test's own timeout, so the evidence still reaches the report.
 * `condition` must answer at once; one that returns a promise fails here, use `waitInPageAsync` for it.
 */
export const waitInPage = async (
  page: Page,
  what: string,
  condition: () => unknown,
  reported: () => readonly string[] = () => [],
  { timeout }: { timeout?: number } = {},
) => {
  try {
    await page.waitForFunction(condition, undefined, { timeout });
  } catch (cause) {
    throw missedWait(page, what, cause, reported);
  }
};

/**
 * `waitInPage` for a condition that returns a promise, such as one that reads a service worker, IndexedDB or the
 * server. `waitForFunction` calls its condition once per try and takes a promise for a yes, also when it resolves to
 * `false`, so the pages of `launchBrowser()` refuse one (`wait-guard.ts`). This asks again until the answer is truthy.
 * `arg` goes to the condition, `polling` is the pause between two answers. The wait ends after Playwright's own 30 s at
 * the latest, earlier when the test's time limit closes the browser. It does not survive a navigation.
 */
export const waitInPageAsync = async <Arg = void>(
  page: Page,
  what: string,
  condition: (arg: Arg) => Promise<unknown>,
  { arg, timeout = 30_000, polling = 50 }: { arg?: Arg; timeout?: number; polling?: number } = {},
) => {
  const expired = Promise.withResolvers<never>();
  let over = false;
  const timer = setTimeout(() => {
    over = true;
    expired.reject(new Error(`Timeout ${timeout}ms exceeded`));
  }, timeout);
  const ask = async () => {
    while (!over && !(await page.evaluate(condition as (arg: unknown) => Promise<unknown>, arg)))
      await new Promise((next) => setTimeout(next, polling));
  };
  try {
    await Promise.race([ask(), expired.promise]);
  } catch (cause) {
    throw missedWait(page, what, cause, () => []);
  } finally {
    clearTimeout(timer);
  }
};

/** One stretch in which something was marked. `ms` is how long it lasted, and is missing while it is still there. */
export type Mark = { of: string; ms?: number };

declare global {
  interface Window {
    marks: Mark[];
  }
}

/**
 * Records every element that matches `selector` in `window.marks`: from when it first does until it no longer does,
 * named by its closest `name` attribute. For a state that ends by itself, such as a highlight: it can be over before a
 * slow machine looks for it, so install this before the state starts, with `page.evaluate` or `addInitScript`, and
 * read the marks with `marksOnceOver`.
 */
export const recordMarks = ({ selector, name }: { selector: string; name: string }) => {
  const marks: Mark[] = [];
  const open = new Map<Element, { mark: Mark; since: number }>();
  window.marks = marks;
  new MutationObserver(() => {
    const matching = new Set(document.querySelectorAll(selector));
    for (const [element, { mark, since }] of open) {
      if (matching.has(element)) continue;
      mark.ms = performance.now() - since;
      open.delete(element);
    }
    for (const element of matching) {
      if (open.has(element)) continue;
      const mark: Mark = { of: element.closest(`[${name}]`)?.getAttribute(name) ?? "" };
      marks.push(mark);
      open.set(element, { mark, since: performance.now() });
    }
  }).observe(document, { subtree: true, childList: true, attributes: true });
};

/**
 * Waits until `recordMarks` has seen `count` marks and every one of them is over, and returns what they were on. Fails
 * when one lasted less than `lasting` milliseconds: a state nobody can see is none. A busy machine only makes a mark
 * longer, so give a bound well below the product's own duration.
 */
export const marksOnceOver = async (page: Page, { lasting, count = 1 }: { lasting: number; count?: number }): Promise<string[]> => {
  try {
    await page.waitForFunction(
      (count) => window.marks.length >= count && window.marks.every((mark) => mark.ms !== undefined),
      count,
      // Below the test's own limit, so that the message still reaches the report.
      { timeout: 10_000 },
    );
  } catch (cause) {
    const marks = await page.evaluate(() => window.marks);
    const there = marks.filter((mark) => mark.ms === undefined).map((mark) => mark.of);
    const seen = marks.map((mark) => mark.of).join(", ");
    const what = there.length
      ? `the mark on ${there.join(", ")} is still there`
      : marks.length
        ? `only ${marks.length} of ${count} marks came, on ${seen}`
        : "no mark came";
    throw missedWait(page, `marksOnceOver: ${what}`, cause, () => []);
  }
  const marks = await page.evaluate(() => window.marks);
  for (const { of, ms = 0 } of marks)
    if (ms < lasting) throw new Error(`marksOnceOver: the mark on ${of} lasted ${Math.round(ms)} ms, expected at least ${lasting}`);
  return marks.map((mark) => mark.of);
};

/**
 * Waits until no document view transition is active. Every enhanced link starts one. While it is active, WebKit
 * sends pointer input to `<html>`, so a click is lost, and it can stay active after its own animations ended, so
 * `settled()` may return before it. Await this after a navigation before the next click or Back.
 */
export const viewTransitionEnded = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => !(document as Document & { activeViewTransition?: unknown }).activeViewTransition);
};

/**
 * Runs `change` and reports whether `locator` keeps its element and how much its height changes.
 * A mutation's refresh must keep the elements of the items it keeps: replacement loses focus and hover,
 * flickers, and can leave a box read detached (#1391). Waits before and after; reads boxes in the page.
 */
export const keptThrough = async (
  locator: Locator,
  change: () => Promise<unknown>,
): Promise<{ replaced: boolean; heightChange: number }> => {
  const original = await locator.elementHandle();
  if (!original) throw new Error("The element to keep was not found.");
  try {
    const before = await original.evaluate((element) => element.getBoundingClientRect().height);
    await change();
    const after = await locator.evaluate(
      (element, original) => ({ same: element === original && original.isConnected, height: element.getBoundingClientRect().height }),
      original,
    );
    return { replaced: !after.same, heightChange: after.height - before };
  } finally {
    await original.dispose();
  }
};

/**
 * WebKit stores document.cookie writes asynchronously (#1496); wait until its store agrees with the document.
 * For cookies page scripts write: HttpOnly cookies are invisible to the document.
 */
export const storedCookie = async (page: Page, name: string): Promise<Cookie | undefined> => {
  const deadline = Date.now() + 10_000;
  while (true) {
    const documentValue = await page.evaluate((name) => {
      const prefix = `${name}=`;
      return document.cookie
        .split(";")
        .map((entry) => entry.trimStart())
        .find((entry) => entry.startsWith(prefix))
        ?.slice(prefix.length);
    }, name);
    const cookie = (await page.context().cookies(page.url())).find((entry) => entry.name === name);
    if (cookie?.value === documentValue) return cookie;
    if (Date.now() >= deadline) {
      throw new Error(
        `storedCookie timed out waiting for '${name}'; document.cookie: ${JSON.stringify(documentValue)}; browser store: ${JSON.stringify(cookie?.value)}.`,
      );
    }
  }
};

declare global {
  interface Window {
    [key: `__k2bMostAtOnce${number}`]: { most: number; observer: MutationObserver } | undefined;
  }
}

let mostAtOnceId = 0;

/**
 * Counts the most elements matching `selector` during `change`, which must end with exactly one.
 * Guards against a leaving entity showing beside its restored copy after Undo or a refresh (#1450).
 */
export const mostAtOnce = async (page: Page, selector: string, change: () => Promise<unknown>): Promise<number> => {
  const key = `__k2bMostAtOnce${mostAtOnceId++}` as const;
  try {
    await page.evaluate(
      ({ key, selector }) => {
        const state = {
          most: document.querySelectorAll(selector).length,
          // A duplicate inserted and removed within one task is never painted and is not the subject of this guard.
          observer: new MutationObserver(() => {
            state.most = Math.max(state.most, document.querySelectorAll(selector).length);
          }),
        };
        window[key] = state;
        state.observer.observe(document, { subtree: true, childList: true, attributes: true });
      },
      { key, selector },
    );
    await change();
    try {
      await page.waitForFunction((selector) => document.querySelectorAll(selector).length === 1, selector, { timeout: 10_000 });
    } catch (error) {
      if (!(error instanceof errors.TimeoutError)) throw error;
      const count = await page.evaluate((selector) => document.querySelectorAll(selector).length, selector);
      throw new Error(`mostAtOnce timed out waiting for exactly one element matching '${selector}'; current count: ${count}.`);
    }
    return await page.evaluate(
      async ({ key, selector }) => {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const state = window[key]!;
        state.most = Math.max(state.most, document.querySelectorAll(selector).length);
        return state.most;
      },
      { key, selector },
    );
  } finally {
    // A page that closed took its observer along, and the step that closed it reports why.
    await page
      .evaluate((key) => {
        window[key]?.observer.disconnect();
        delete window[key];
      }, key)
      .catch(() => {});
  }
};

// WebKit refuses a load that a page starts while its main frame waits for the next document, and logs the refusal as
// "Fetch API cannot load <url> due to access control checks." even for a same-origin request whose promise is
// handled. Playwright's WebKit reports that log as a pageerror and splits it at the URL's colon
// (https://github.com/microsoft/playwright/issues/43120). Reading a Blob the page already holds, as `blob.text()` does, is
// such a load too: WebKit gives the Blob a blob: address of its own, and that report names no kind of request.
const refusedLoad = /^(?:(?:Fetch API|XMLHttpRequest|EventSource) cannot load |Cannot load (?=blob:))(\S+) due to access control checks\.$/;
// The development server of @k2b/ssr opens its reload stream when a tab takes over the reload lock: at any moment, also
// after a click that already left the page. It belongs to that server and to no page under test.
const reloadStreamPath = "/_ssr/_reload";

const originOf = (url: string): string | undefined => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

/**
 * Collects the page's errors as `name: message` lines, for `expect(errors).toEqual([])`.
 * Ignores exactly one report: in WebKit, the refused load of a URL with the page's own origin while a goto, reload,
 * goBack, or goForward that the test started is running; the development server's reload stream also at other times. A
 * real CORS failure names another origin; it is reported, as are unhandled rejections, refusals during navigations the
 * page starts itself, and every other error.
 * The page must come from `launchBrowser()`, whose navigation calls this tracks. One list per page: a harness that
 * opens the page registers it at once (`openDemo`), and a later call returns that same list.
 */
const errorsOf = new WeakMap<Page, string[]>();

export const pageErrors = (page: Page): string[] => {
  const known = errorsOf.get(page);
  if (known) return known;
  const navigations = testNavigations.get(page);
  if (!navigations) throw new Error("pageErrors: open the page with launchBrowser(), whose goto, reload, goBack, and goForward it tracks.");
  const errors: string[] = [];
  errorsOf.set(page, errors);
  // a memo outside an owner fails the test that made it, unless its file is on the list (`ownerless-known.ts`)
  page.on("console", (message) => {
    if (message.text().startsWith(ownerlessMarker) && !ownerlessRatchet.known()) errors.push(ownerlessError);
    // a table that replaces the input a person is typing in loses text, so it fails the test (`cell-input-watch.ts`)
    if (message.text().includes("rendered again while a person was typing in it")) errors.push(message.text());
  });
  page.on("pageerror", (error) => {
    // The split at the URL's first colon drops the character after it: a slash, or the "h" of the address in a blob: URL.
    const joined = `${error.name}:${error.name.endsWith(" blob") ? "h" : "/"}${error.message}`;
    const url = browserName === "webkit" ? refusedLoad.exec(joined)?.[1] : undefined;
    if (url === undefined) {
      errors.push(`${error.name}: ${error.message}`);
      return;
    }
    const origin = originOf(url);
    if (origin !== undefined && [...navigations].some((navigation) => originOf(navigation.from) === origin)) return;
    if (origin !== undefined && origin === originOf(page.url()) && new URL(url).pathname === reloadStreamPath) return;
    errors.push(joined);
  });
  return errors;
};
