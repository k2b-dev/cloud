import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Browser, Page, Route } from "playwright";
import { transform } from "../../../ssr/src/transform";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { resolveSolidDev } from "../../test/solid-test-plugin";
import type {} from "../../test/v2-select-lazy.client";

// A Select draws its trigger at once and loads the list's behaviour apart from the page (#4783: the list cost the
// Assistant 40 KB in its first bundle). The page is built with its chunks as in production, so a test can hold the
// behaviour's chunk back or let it fail. Before it is there one opening waits for it; nothing else is kept or replayed.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; } .ti { display: inline-block; width: 1em; height: 1em; }";
const directory = mkdtempSync(join(tmpdir(), "k2-v2-select-lazy-"));
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
/** The file name of the chunk that holds select-live.tsx. */
let liveChunk = "";
beforeAll(async () => {
  const entry = resolve(import.meta.dir, "../../test/v2-select-lazy.client.tsx");
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: join(directory, "out"),
    target: "browser",
    format: "esm",
    splitting: true,
    metafile: true,
    naming: { entry: "[name].js", chunk: "[name]-[hash].js" },
    plugins: [
      {
        name: "select-lazy-solid",
        setup(builder) {
          resolveSolidDev(builder);
          builder.onLoad({ filter: /\.(tsx|jsx)$/ }, async ({ path }) => ({
            contents: await transform(await Bun.file(path).text(), path, "dom"),
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!result.success || !result.metafile) throw new AggregateError(result.logs, "select lazy build failed");
  const chunk = Object.entries(result.metafile.outputs).find(([, output]) =>
    Object.keys(output.inputs).some((input) => input.endsWith("select-live.tsx")),
  );
  if (!chunk) throw new Error("select-live.tsx has no chunk of its own");
  liveChunk = basename(chunk[0]);
  const out = join(directory, "out");
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/")
        return new Response(
          `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div><script type="module" src="/v2-select-lazy.client.js"></script></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      return new Response(Bun.file(join(out, path.slice(1))), { headers: { "Content-Type": "text/javascript" } });
    },
  });
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

/** Opens the page; `chunk` decides what happens to the request for the behaviour's chunk. */
const withPage = async (run: (page: Page) => Promise<void>, chunk?: (route: Route) => Promise<void> | void) => {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    if (chunk) await page.route(`**/${liveChunk}`, chunk);
    await page.goto(`http://localhost:${server.port}/`);
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
/** Holds the behaviour's chunk back until `release` is called. */
const held = () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release: () => release(), route: async (route: Route) => waiting.then(() => route.continue()) };
};

const trigger = (page: Page, name: string) => page.getByRole("combobox", { name });
const listbox = '[data-slot="select-content"]';
/** Whether the behaviour took the trigger's place: core gives its trigger an id, the page's trigger has none. */
const live = (page: Page, name: string) => trigger(page, name).evaluate((element) => element.id !== "");
const focusedOn = (page: Page, name: string) => trigger(page, name).evaluate((element) => element === document.activeElement);
/** The option the open list highlights, without its check. */
const highlighted = (page: Page) =>
  page.evaluate(
    (selector) => document.querySelector(`${selector} [data-highlighted]`)?.textContent?.replace("✓", "").trim() ?? null,
    listbox,
  );
/** A mouse press that, as in WebKit, leaves the focus where it was (Chromium focuses a pressed button otherwise). */
const pressWithoutFocus = (page: Page) =>
  page.evaluate(() => document.addEventListener("mousedown", (event) => event.preventDefault(), true));
const sent = (page: Page, name: string) =>
  page.locator("#form").evaluate((form: HTMLFormElement, field) => new FormData(form).get(field), name);

test("before anyone opens it, the trigger is named, shows its value or placeholder and carries no list", async () => {
  await withPage(async (page) => {
    expect(await live(page, "Kunde")).toBe(false);
    expect(await trigger(page, "Kunde").getAttribute("aria-expanded")).toBe("false");
    expect(await trigger(page, "Kunde").innerText()).toBe("Kunde wählen");
    expect(await trigger(page, "Farbe").innerText()).toBe("Rot");
    expect(await page.locator(listbox).count()).toBe(0);
    expect(await sent(page, "farbe")).toBe("rot");
    expect(await page.locator("#form").evaluate((form: HTMLFormElement) => form.checkValidity())).toBe(false);
  }, held().route);
});

test("with the behaviour loaded: Tab focuses, ArrowDown opens, Enter chooses and the focus stays; the box keeps its place", async () => {
  await withPage(async (page) => {
    const before = await trigger(page, "Kunde").boundingBox();
    await page.keyboard.press("Tab");
    expect(await focusedOn(page, "Kunde")).toBe(true);
    await page.keyboard.press("ArrowDown");
    await page.locator(listbox).waitFor();
    expect(await trigger(page, "Kunde").boundingBox()).toEqual(before);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.locator(listbox).waitFor({ state: "hidden" });
    expect(await focusedOn(page, "Kunde")).toBe(true);
    expect(await sent(page, "kunde")).toBe(await trigger(page, "Kunde").innerText());
  });
});

test("a click opens the list, and a choice reaches the caller", async () => {
  await withPage(async (page) => {
    await trigger(page, "Status").click();
    await page.locator(listbox).waitFor();
    await page.locator(`${listbox} [role="option"]`, { hasText: "In Arbeit" }).click();
    await page.locator(listbox).waitFor({ state: "hidden" });
    expect(await page.evaluate(() => window.__k2Chosen)).toEqual(["arbeit"]);
    expect(await trigger(page, "Status").innerText()).toBe("In Arbeit");
  });
});

test("with multiple, the field is one line of the chosen words in the options' order, and the list stays open to pick several", async () => {
  await withPage(async (page) => {
    const sentAll = () => page.locator("#form").evaluate((form: HTMLFormElement) => new FormData(form).getAll("pflicht"));
    expect(await trigger(page, "Pflicht").innerText()).toBe("USt, PDF");
    expect(await sentAll()).toEqual(["pdf", "ust"]);
    const before = await trigger(page, "Pflicht").boundingBox();
    await trigger(page, "Pflicht").click();
    await page.locator(listbox).waitFor();
    expect(await page.locator(listbox).getAttribute("aria-multiselectable")).toBe("true");
    await page.locator(`${listbox} [role="option"]`, { hasText: "Brutto" }).click();
    await page.locator(`${listbox} [role="option"]`, { hasText: "PDF" }).click();
    // the list stays open while a person picks; Escape closes it and the focus is back on the field
    await page.locator(listbox).waitFor({ state: "visible" });
    expect(await page.evaluate(() => window.__k2Several)).toEqual([
      ["pdf", "ust", "brutto"],
      ["ust", "brutto"],
    ]);
    await page.keyboard.press("Escape");
    await page.locator(listbox).waitFor({ state: "hidden" });
    expect(await focusedOn(page, "Pflicht")).toBe(true);
    expect(await trigger(page, "Pflicht").innerText()).toBe("USt, Brutto");
    expect(await sentAll()).toEqual(["ust", "brutto"]);
    // several words stay one line: the field keeps its height
    expect((await trigger(page, "Pflicht").boundingBox())?.height).toBe(before?.height);
  });
});

// (1) A late load takes no focus back from where the person went, and Escape lets the opening go.
test("an opening that waits is let go by Tab and by Escape: the late behaviour takes neither the focus nor opens", async () => {
  const chunk = held();
  await withPage(async (page) => {
    await trigger(page, "Kunde").focus();
    await page.keyboard.press("ArrowDown");
    expect(await trigger(page, "Kunde").getAttribute("aria-busy")).toBe("true");
    await page.keyboard.press("Tab");
    expect(await focusedOn(page, "Farbe")).toBe(true);
    expect(await trigger(page, "Kunde").getAttribute("aria-busy")).toBeNull();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    expect(await trigger(page, "Farbe").getAttribute("aria-busy")).toBeNull();
    chunk.release();
    await page.waitForResponse((response) => response.url().endsWith(liveChunk));
    await settled(page);
    expect(await focusedOn(page, "Farbe")).toBe(true);
    expect(await live(page, "Kunde")).toBe(false);
    expect(await live(page, "Farbe")).toBe(false);
    expect(await page.locator(listbox).count()).toBe(0);
  }, chunk.route);
});

test("locking and unlocking a Field cancels its pending Select opening before the module resolves", async () => {
  const chunk = held();
  await withPage(async (page) => {
    await trigger(page, "Kunde").click();
    expect(await trigger(page, "Kunde").getAttribute("aria-busy")).toBe("true");
    await page.evaluate(() => window.__k2SetSelectDisabled?.(true));
    expect(await trigger(page, "Kunde").isDisabled()).toBe(true);
    expect(await trigger(page, "Kunde").getAttribute("aria-busy")).toBeNull();
    await page.evaluate(() => window.__k2SetSelectDisabled?.(false));
    expect(await trigger(page, "Kunde").isEnabled()).toBe(true);
    const response = page.waitForResponse((response) => response.url().endsWith(liveChunk));
    chunk.release();
    await response;
    await settled(page);
    expect(await live(page, "Kunde")).toBe(false);
    expect(await page.locator(listbox).count()).toBe(0);
    // A different Select proves that the shared module resolved; the cancelled trigger stays untouched.
    await trigger(page, "Farbe").click();
    await page.locator(listbox).waitFor();
    expect(await live(page, "Kunde")).toBe(false);
    await page.keyboard.press("Escape");
    await trigger(page, "Kunde").click();
    await page.getByRole("listbox").waitFor();
    expect(await live(page, "Kunde")).toBe(true);
  }, chunk.route);
});

// (2) Keys while the opening waits are not queued: the list opens once, and nothing is chosen behind the person's back.
test("keys pressed while the behaviour loads do nothing; the waiting opening opens the list without a choice", async () => {
  const chunk = held();
  await withPage(async (page) => {
    await trigger(page, "Kunde").focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    chunk.release();
    await page.locator(listbox).waitFor();
    expect(await live(page, "Kunde")).toBe(true);
    // the arrows pressed while it loaded moved nothing: the list opens as a press opens it, on no later option
    expect([null, "Anna Berg"]).toContain(await highlighted(page));
    expect(await sent(page, "kunde")).toBe("");
    await page.keyboard.press("Escape");
    await page.locator(listbox).waitFor({ state: "hidden" });
    expect(await focusedOn(page, "Kunde")).toBe(true);
    expect(await trigger(page, "Kunde").innerText()).toBe("Kunde wählen");
  }, chunk.route);
});

// (3) An input method's composition is no key of the list.
test("a key of a composition neither opens nor waits", async () => {
  const chunk = held();
  await withPage(async (page) => {
    await trigger(page, "Kunde").focus();
    await trigger(page, "Kunde").evaluate((element) =>
      element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", isComposing: true, bubbles: true, cancelable: true })),
    );
    expect(await trigger(page, "Kunde").getAttribute("aria-busy")).toBeNull();
    chunk.release();
    await page.waitForResponse((response) => response.url().endsWith(liveChunk));
    await settled(page);
    // the behaviour arrived and took nothing over
    expect(await live(page, "Kunde")).toBe(false);
    expect(await page.locator(listbox).count()).toBe(0);
  }, chunk.route);
});

// (1b) A press that left the focus elsewhere waits too, and Escape or the focus moving on lets it go.
for (const [how, letGo] of [
  ["Escape", (page: Page) => page.keyboard.press("Escape")],
  ["the focus moving to another field", (page: Page) => trigger(page, "Farbe").focus()],
] as const)
  test(`a press without the focus waits, and ${how} lets it go: the late behaviour neither opens nor takes the focus`, async () => {
    const chunk = held();
    await withPage(async (page) => {
      await pressWithoutFocus(page);
      await trigger(page, "Kunde").click();
      expect(await focusedOn(page, "Kunde")).toBe(false);
      expect(await trigger(page, "Kunde").getAttribute("aria-busy")).toBe("true");
      await letGo(page);
      expect(await trigger(page, "Kunde").getAttribute("aria-busy")).toBeNull();
      const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-labelledby") ?? document.activeElement?.tagName);
      chunk.release();
      await page.waitForResponse((response) => response.url().endsWith(liveChunk));
      await settled(page);
      expect(await live(page, "Kunde")).toBe(false);
      expect(await page.locator(listbox).count()).toBe(0);
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-labelledby") ?? document.activeElement?.tagName)).toBe(
        focused,
      );
    }, chunk.route);
  });

// (4) A form that finds the required select empty focuses its trigger, and typing writes into nothing hidden.
test("an invalid form focuses the visible trigger, and typed letters reach no hidden input", async () => {
  await withPage(async (page) => {
    expect(await page.locator("#form").evaluate((form: HTMLFormElement) => form.reportValidity())).toBe(false);
    expect(await focusedOn(page, "Kunde")).toBe(true);
    await page.keyboard.type("x");
    expect(await sent(page, "kunde")).toBe("");
    expect(await trigger(page, "Kunde").innerText()).toBe("Kunde wählen");
  });
});

// (5) A form's reset puts back what the select began with, before and after its behaviour took over.
test("the form's reset puts back the value the select began with, shown and sent", async () => {
  await withPage(async (page) => {
    await page.locator("#form").evaluate((form: HTMLFormElement) => form.reset());
    expect(await sent(page, "farbe")).toBe("rot");
    expect(await trigger(page, "Farbe").innerText()).toBe("Rot");
    await trigger(page, "Farbe").click();
    await page.locator(listbox).waitFor();
    await page.locator(`${listbox} [role="option"]`, { hasText: "Blau" }).click();
    await page.locator(listbox).waitFor({ state: "hidden" });
    expect(await sent(page, "farbe")).toBe("blau");
    await page.locator("#form").evaluate((form: HTMLFormElement) => form.reset());
    await settled(page);
    expect(await sent(page, "farbe")).toBe("rot");
    expect(await trigger(page, "Farbe").innerText()).toBe("Rot");
  });
});

test("a required select with several values stays valid through the form's reset before anyone opens it", async () => {
  await withPage(async (page) => {
    // the single selects carry their name on this input; the one with several values sends its entries instead
    const holds = page.locator('#form input[data-slot="select-form-input"]:not([name])');
    const sentAll = () => page.locator("#form").evaluate((form: HTMLFormElement) => new FormData(form).getAll("pflicht"));
    expect(await live(page, "Pflicht")).toBe(false);
    expect(await holds.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
    await page.locator("#form").evaluate((form: HTMLFormElement) => form.reset());
    expect(await holds.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(true);
    expect(await trigger(page, "Pflicht").innerText()).toBe("USt, PDF");
    expect(await sentAll()).toEqual(["pdf", "ust"]);
  }, held().route);
});

// (6) A behaviour that cannot load leaves a visible state and no unhandled error; the next press asks again.
// A Field without a label gives a Select its error alone: the Select keeps its own name, also once its behaviour took
// the trigger's place (the live trigger lost it, so a chosen select in a rule editor had no name any more).
test("a select named by itself in a field without a label keeps its name and its error when the behaviour takes over", async () => {
  await withPage(async (page) => {
    const stufe = trigger(page, "Stufe");
    const said = () =>
      stufe.evaluate((element) => ({
        invalid: element.getAttribute("aria-invalid"),
        described: (element.getAttribute("aria-describedby") ?? "")
          .split(" ")
          .map((id) => document.getElementById(id)?.textContent?.trim())
          .join(" "),
      }));
    const error = { invalid: "true", described: "Wähle eine andere Stufe." };
    expect(await said()).toEqual(error);
    await stufe.click();
    await page.locator(listbox).waitFor();
    await page.locator(`${listbox} [role="option"]`, { hasText: "Zwei" }).click();
    await page.locator(listbox).waitFor({ state: "hidden" });
    expect(await live(page, "Stufe")).toBe(true);
    expect(await stufe.innerText()).toBe("Zwei");
    expect(await said()).toEqual(error);
  });
});

test("a behaviour that cannot load says so on the field, and the next press asks for it again", async () => {
  let requests = 0;
  await withPage(
    async (page) => {
      await trigger(page, "Status").click();
      await page.locator('[data-k2-part="Select"][data-failed]').waitFor();
      expect(await trigger(page, "Status").getAttribute("aria-describedby")).toBeTruthy();
      expect(await trigger(page, "Status").getAttribute("aria-busy")).toBeNull();
      const asked = requests;
      await trigger(page, "Status").click();
      await page.waitForFunction(() => document.querySelector('[data-k2-part="Select"][aria-busy]') === null);
      expect(requests).toBeGreaterThan(asked);
    },
    (route) => {
      requests += 1;
      return route.abort();
    },
  );
});
