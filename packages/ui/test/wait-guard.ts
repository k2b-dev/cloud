import type { Frame, Page } from "playwright";

// `waitForFunction` calls its condition once per try and takes a promise for a yes: the wait ends when that one answer
// arrives, also with `false`. `waitForURL` does the same with a function, and takes it as matching before it has
// answered. Instead of guessing from the source which conditions do that, both refuse a promise when they get one (#6799).

/** What the page throws; the test process turns it into the message, with the line of the test. */
const marker = "k2-wait-answered-with-a-promise";

const thenable = (value: unknown): value is PromiseLike<unknown> =>
  (typeof value === "object" || typeof value === "function") && value !== null && typeof Reflect.get(value, "then") === "function";

/** Runs in the page: the answer of a condition, unless it is a promise, whose rejection must not reach the page's errors. */
const answer = `(value) => {
  if (!value || typeof value.then !== "function") return value;
  value.then(() => {}, () => {});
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
 * The text of a condition, with `answer` around what it returns. A function stays a function, written the way Playwright
 * completes a method's shorthand; a text stays a text that Playwright evaluates on every try.
 */
const guarded = (source: string, isFunction: boolean): string => {
  const text = source.trim();
  if (isFunction) {
    const method = text.startsWith("async ") ? `async function ${text.slice("async ".length)}` : `function ${text}`;
    const condition = [text, method].find((candidate) => parses(`(${candidate}\n)`));
    // Not serializable, such as a native function: Playwright's own error says so.
    if (!condition) return source;
    return `(() => { const k2Condition = (${condition}\n), k2Answer = ${answer}; return (...k2Args) => k2Answer(k2Condition(...k2Args)); })()`;
  }
  // A text that is an async function is never called: the function itself is the yes.
  const answerText = `((value) => {
  if (typeof value === "function" && value.constructor.name === "AsyncFunction") throw new Error("${marker}");
  return (${answer})(value);
})`;
  const expression = text.replace(/;+$/, "");
  // As an expression the text needs no second `eval`, which a page's Content Security Policy can refuse on a later try.
  // A text of statements, or an object literal, is evaluated as before.
  return !expression.startsWith("{") && parses(`return ((${expression}\n));`)
    ? `${answerText}((${expression}\n))`
    : `${answerText}((0, globalThis.eval)(${JSON.stringify(source)}))`;
};

const refusal = (at: string | undefined) =>
  `The condition of this wait answered with a promise${at ? `, at ${at}` : ""}. Playwright takes a promise for a yes ` +
  "and does not ask again. Use waitInPageAsync from packages/ui/test/browser.ts.";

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
    const expression = guarded(String(params.expression), params.isFunction === true);
    try {
      return await send.call(connection, object, method, { ...params, expression }, options);
    } catch (error) {
      if (error instanceof Error && error.message.includes(marker)) {
        const frame = options.frames?.find(({ file }) => !helper.test(file));
        error.message = refusal(frame && `${frame.file}:${frame.line}`);
      }
      throw error;
    }
  };
  Reflect.set(connection, "sendMessageToServer", guardedSend);
};

/** `waitForURL` runs a function in the test process, so its frames refuse a promise there. */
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
        if (!thenable(matches)) return Boolean(matches);
        void Promise.resolve(matches).catch(() => {});
        throw new Error(refusal(at ? `${at[1]}:${at[2]}` : undefined));
      },
      options,
    );
  };
};

/** Makes the waits of `page`, and of every page that shares its connection, refuse a condition that answers with a promise. */
export const guardWaits = (page: Page) => {
  guardConditions(page);
  guardAddresses(page);
};
