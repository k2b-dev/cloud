import type { Frame, Page } from "playwright";

// `waitForFunction` calls its condition once per try and takes a promise for a yes: the wait ends when that one answer
// arrives, also with `false`. `waitForURL` does the same with a function. So both want a plain value: a promise, a
// function, a class or a generator is a yes that has waited for nothing (#6799).

/** What the page throws; the test process turns it into the message, with the line of the test. */
const marker = "k2-wait-answered-with-a-promise";

/**
 * Whether `value` is no plain value. It also runs in the page, as its source. A generator is known by its prototypes:
 * asking the value for its kind would run its own code. Reading `then` is what Playwright does too; a value that throws
 * there is refused, so no error of its own comes out of the guard.
 */
const unfit = (value: unknown): boolean => {
  if (typeof value === "function") return true;
  if (typeof value !== "object" || value === null) return false;
  try {
    return (
      typeof Reflect.get(value, "then") === "function" ||
      [function* () {}, async function* () {}].some((make) =>
        Object.prototype.isPrototypeOf.call(Object.getPrototypeOf(make.prototype), value),
      )
    );
  } catch {
    return true;
  }
};

/** Runs in the page: the answer, if it is plain. A refused promise that rejects must not reach the page's errors. */
const plain = `(value) => {
  if (!(${unfit})(value)) return value;
  try {
    value.then(() => {}, () => {});
  } catch {}
  throw new Error("${marker}");
}`;

const parses = (body: string): boolean => {
  try {
    new Function(body);
    return true;
  } catch {
    return false;
  }
};

/**
 * The condition with `plain` around its answer, or `undefined` for a text the guard cannot check. A text goes in only
 * when it means the same as a program, as Playwright evaluates it, and as an expression.
 */
const guarded = (source: string, isFunction: boolean): string | undefined => {
  const text = source.trim();
  if (isFunction) {
    const method = text.startsWith("async ") ? `async function ${text.slice("async ".length)}` : `function ${text}`;
    const condition = [text, method].find((candidate) => parses(`(${candidate}\n)`));
    // Not serializable, such as a native function: Playwright's own error says so.
    if (!condition) return source;
    return `(() => { const k2Condition = (${condition}\n), k2Plain = ${plain}; return (...k2Args) => k2Plain(k2Condition(...k2Args)); })()`;
  }
  const expression = text.replace(/;+$/, "");
  const ambiguous = /^(\/[/*]|<!--|\{|(async\s+)?function\b|(class|let)\b)/.test(expression);
  if (ambiguous || !parses(expression) || !parses(`return (${expression}\n);`)) return undefined;
  return `(${plain})((${expression}\n))`;
};

const here = (at: string | undefined) => (at ? `, at ${at},` : "");

/** The wait answered with something that is a yes although nothing was waited for. */
const answered = (at: string | undefined) =>
  `Answer this wait${here(at)} with a plain value, not a promise, a function or a generator; ` +
  "for a promise, use waitInPageAsync from packages/ui/test/browser.ts.";

/** The guard cannot tell what the text means, so it never reaches the page. */
const unreadable = (at: string | undefined) =>
  `Write this wait${here(at)} as a function: a text has to be one expression, with a semicolon at its very end at most, ` +
  'that begins with no comment, "{", "function", "async function", "class" or "let".';

/** The helpers between a test and Playwright, whose lines say nothing about which wait it is. */
const helper = /\/test\/(?:browser|wait-guard)\.ts$/;

type Send = (object: unknown, method: string, params: Record<string, unknown>, options: Options) => Promise<unknown>;
type Options = { frames?: { file: string; line: number }[] };

const guardedConnections = new WeakSet<object>();
const guardedFrames = new WeakSet<object>();

/**
 * Every `waitForFunction` of a page, its frames and its locators is one message of the page's connection to the browser.
 * Changing it there leaves Playwright's own errors as they are: it has read the test's call stack by then. Playwright
 * offers no public handle for this, so an upgrade that moves it fails every page here, never silently.
 */
const guardConditions = (page: Page) => {
  const connection: unknown = Reflect.get(page, "_connection");
  const send: unknown = typeof connection === "object" && connection ? Reflect.get(connection, "sendMessageToServer") : undefined;
  if (typeof connection !== "object" || !connection || typeof send !== "function") {
    throw new Error("launchBrowser: Playwright no longer exposes its connection; the guard of waitForFunction needs it (#6799).");
  }
  if (guardedConnections.has(connection)) return;
  guardedConnections.add(connection);
  const guardedSend: Send = async (object, method, params, options) => {
    if (method !== "waitForFunction") return send.call(connection, object, method, params, options);
    const frame = options.frames?.find(({ file }) => !helper.test(file));
    const at = frame && `${frame.file}:${frame.line}`;
    const expression = guarded(String(params.expression), params.isFunction === true);
    if (expression === undefined) throw new Error(unreadable(at));
    try {
      return await send.call(connection, object, method, { ...params, expression }, options);
    } catch (error) {
      if (error instanceof Error && error.message.includes(marker)) error.message = answered(at);
      throw error;
    }
  };
  Reflect.set(connection, "sendMessageToServer", guardedSend);
};

/** `waitForURL` runs a function in the test process, so its frames want a plain answer there. */
const guardAddresses = (page: Page) => {
  const frames = Object.getPrototypeOf(page.mainFrame()) as Frame;
  if (guardedFrames.has(frames)) return;
  guardedFrames.add(frames);
  const waitForURL = frames.waitForURL;
  frames.waitForURL = function (this: Frame, url, options) {
    if (typeof url !== "function") return waitForURL.call(this, url, options);
    // the first line of the stack that is the test's: a file that is neither a helper nor Playwright's
    const at = new Error().stack
      ?.split("\n")
      .map((line) => /(\/[^\s():]+):(\d+):\d+\)?$/.exec(line))
      .find((found) => found && !helper.test(found[1]!) && !found[1]!.includes("/node_modules/"));
    return waitForURL.call(
      this,
      (address) => {
        const matches: unknown = url(address);
        if (!unfit(matches)) return Boolean(matches);
        // a rejection of a refused promise must not end the test run
        void Promise.resolve(matches).catch(() => {});
        throw new Error(answered(at ? `${at[1]}:${at[2]}` : undefined));
      },
      options,
    );
  };
};

/** Makes the waits of `page`, and of every page that shares its connection, refuse an answer that is not plain. */
export const guardWaits = (page: Page) => {
  guardConditions(page);
  guardAddresses(page);
};
