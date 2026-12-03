import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../test/browser";

// A dialog whose content is there only after it opened (a list or a form behind a request) hands the focus to its
// first field with `focusReady` once that content is there, once per call, and never takes it from the person: not
// after they pressed a key or the pointer in it, not from a dialog stacked on top. `prompts.dialog` passes
// `initialFocus` through. The content loads when the test says so (`window.load()`), never after a time.
const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
const entry = resolve(import.meta.dir, "dialog-focus-ready.fixture.ts");
const fixture = `
import { prompts } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};

let release;
const loaded = new Promise((done) => (release = done));
/** Lets the content load: the test's observable signal, in place of a delay. */
window.load = () => release();

/** A second dialog on top of the first, from the same core. */
window.openOnTop = () => void prompts.alert("Gespeichert", { title: "Oben" });

/** A dialog with a button at once and two fields once its content loaded; \`second\` makes the second its first focus. */
window.openDialog = (options = {}) =>
  void prompts.dialog(
    (close, context) => {
      const body = document.createElement("div");
      const early = document.createElement("button");
      early.type = "button";
      early.textContent = "Früh";
      body.append(early);
      loaded.then(() => {
        for (const name of ["Name", "Ort"]) {
          const input = document.createElement("input");
          input.setAttribute("aria-label", name);
          if (name === "Ort") input.dataset.second = "";
          body.append(input);
        }
        context.focusReady(options.target ? body.querySelector(options.target) : undefined);
        document.body.dataset.ready = "";
      });
      return body;
    },
    {
      title: "Bearbeiten",
      ...(options.second ? { initialFocus: (dialog) => dialog.querySelector("[data-second]") } : {}),
    },
  );
`;
const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
if (!build.success) throw new AggregateError(build.logs, "Could not bundle the dialog focus fixture for the browser.");
const script = await build.outputs[0]!.text();

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

type Options = { second?: boolean; target?: string };
const withDialog = async (options: Options, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.setContent(`<!doctype html><html lang="de"><head><style>${css}</style></head><body class="k2b-ui"></body></html>`);
    await page.addScriptTag({ content: script });
    await page.evaluate((value) => (window as unknown as { openDialog: (options: Options) => void }).openDialog(value), options);
    await page.getByRole("dialog", { name: "Bearbeiten" }).waitFor();
    await page.getByRole("button", { name: "Früh" }).waitFor();
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Lets the content load and waits until it is there and has called `focusReady`. */
const load = async (page: Page) => {
  await page.evaluate(() => (window as unknown as { load: () => void }).load());
  await page.waitForFunction(() => document.body.dataset.ready === "");
};
const focused = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? null);

test("the first field takes the focus once the content that loads after opening is there", async () => {
  await withDialog({}, async (page) => {
    // at opening only the early button and the header's close button are there
    expect(await focused(page)).not.toBe("Name");
    await load(page);
    expect(await focused(page)).toBe("Name");
  });
});

test("a target given to focusReady takes the focus", async () => {
  await withDialog({ target: "[data-second]" }, async (page) => {
    await load(page);
    expect(await focused(page)).toBe("Ort");
  });
});

test("prompts.dialog passes initialFocus through: it names the focus that focusReady takes without a target", async () => {
  await withDialog({ second: true }, async (page) => {
    await load(page);
    expect(await focused(page)).toBe("Ort");
  });
});

test("a key the person pressed in the dialog while it loaded keeps the focus where they put it", async () => {
  await withDialog({}, async (page) => {
    await page.getByRole("button", { name: "Früh" }).focus();
    await page.keyboard.press("Shift");
    await load(page);
    expect(await focused(page)).toBe("Früh");
  });
});

test("a press of the pointer in the dialog while it loaded keeps the focus where it put it", async () => {
  await withDialog({}, async (page) => {
    await page.getByRole("button", { name: "Früh" }).click();
    await load(page);
    expect(await focused(page)).toBe("Früh");
  });
});

test("a focus that rests on nothing moves, also after the person acted", async () => {
  await withDialog({}, async (page) => {
    await page.keyboard.press("Shift");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await load(page);
    expect(await focused(page)).toBe("Name");
  });
});

test("a dialog stacked on top keeps its focus when the one below has loaded", async () => {
  await withDialog({}, async (page) => {
    await page.evaluate(() => (window as unknown as { openOnTop: () => void }).openOnTop());
    await page.getByRole("dialog", { name: "Oben" }).waitFor();
    const before = await focused(page);
    await load(page);
    expect(await focused(page)).toBe(before);
    expect(before).not.toBe("Name");
  });
});
