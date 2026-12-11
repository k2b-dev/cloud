import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { Browser, Page, Route } from "playwright";
import { transform } from "../../../ssr/src/transform";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-button-reason.client";

// A disabled button with its reason keeps the focus (`aria-disabled`), so it is no submit button: a submit button with
// its reason sends no form, by a press or by Enter in a field, before and after the page wakes. A press while its tip is
// on its way opens the tip when it comes, and the tip on its way never shows the fallback of a Suspense around the button
// (test/v2-button-reason.fixture.tsx).
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const directory = mkdtempSync(join(tmpdir(), "k2-v2-button-reason-"));
process.once("exit", () => rmSync(directory, { recursive: true, force: true }));

// counts and stops every form sent, and notes the fallback of a Suspense once it is put in the page
const watch = `<script>window.__k2Submits=0;window.__k2Fallback=false;document.addEventListener("submit",(event)=>{window.__k2Submits+=1;event.preventDefault()},true);new MutationObserver((records)=>{for(const record of records)for(const node of record.addedNodes)if(node.nodeType===1&&(node.matches('[data-probe="fallback"]')||node.querySelector('[data-probe="fallback"]')))window.__k2Fallback=true}).observe(document,{childList:true,subtree:true})</script>`;
const head = `<meta charset="utf-8">${watch}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}.ti{display:inline-block;width:1em;height:1em}</style>`;

let browser: Browser;
let server: { html: string; script: string };
let client: string;
let chunks: ReturnType<typeof Bun.serve>;
let chunkName = "";
beforeAll(async () => {
  const file = join(directory, "server.js");
  await Bun.write(file, await bundleV2Entry("v2-button-reason.server.tsx", "ssr"));
  // the same buttons built with their chunks as in production, so a test can hold back the tip's chunk
  const out = join(directory, "out");
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../test/v2-button-reason.entry.tsx")],
    outdir: out,
    target: "browser",
    format: "esm",
    splitting: true,
    metafile: true,
    naming: { entry: "[name].js", chunk: "[name]-[hash].js" },
    plugins: [
      {
        name: "button-reason-solid",
        setup(builder) {
          builder.onResolve({ filter: /^solid-js(?:\/(?:web|store))?$/ }, (args) => {
            const module = args.path === "solid-js" ? "solid" : args.path.slice("solid-js/".length);
            return { path: Bun.resolveSync(`${args.path}/dist/${module}.js`, import.meta.dir) };
          });
          builder.onLoad({ filter: /\.(tsx|jsx)$/ }, async ({ path }) => ({
            contents: await transform(await Bun.file(path).text(), path, "dom"),
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!result.success || !result.metafile) throw new AggregateError(result.logs, "button reason build failed");
  const chunk = Object.entries(result.metafile.outputs).find(([, output]) =>
    Object.keys(output.inputs).some((input) => input.endsWith("mark-reason.tsx")),
  );
  if (!chunk) throw new Error("mark-reason.tsx has no chunk of its own");
  chunkName = basename(chunk[0]);
  chunks = Bun.serve({
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      // the page starts after its load event, which WebKit holds back for a pending chunk
      if (path === "/")
        return new Response(
          `<!doctype html><html lang="de"><head>${head}</head><body class="k2-ui"><div id="root"></div><script>addEventListener("load",()=>import("/v2-button-reason.entry.js"))</script></body></html>`,
          { headers: { "Content-Type": "text/html" } },
        );
      return new Response(Bun.file(join(out, path.slice(1))), { headers: { "Content-Type": "text/javascript" } });
    },
  });
  const [{ render }, bundled, launched] = await Promise.all([
    import(file) as Promise<{ render: () => { html: string; script: string } }>,
    bundleV2Entry("v2-button-reason.client.tsx", "dom"),
    launchBrowser(),
  ]);
  server = render();
  [client, browser] = [bundled, launched];
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  chunks?.stop(true);
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
// a press on each submit button with its reason, and Enter in each field: nothing is sent
const tryToSend = async (page: Page) => {
  await button(page, "Buchen").click({ force: true });
  await button(page, "Buchen und schließen").click({ force: true });
  for (const field of ["Betrag allein", "Betrag mit Entwurf"]) {
    await page.getByRole("textbox", { name: field, exact: true }).focus();
    await page.keyboard.press("Enter");
  }
  await settled(page);
  expect(await page.evaluate(() => window.__k2Submits)).toBe(0);
};

test("a submit button with its reason sends no form by a press or by Enter, before and after the page wakes", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head>${server.script}${head}</head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await settled(page);
    // as the server sent them: each is a plain button that keeps the focus, after an unseen disabled submit button
    for (const form of ["alone", "first"]) {
      const shape = await page
        .locator(`form[data-probe="${form}"]`)
        .evaluate((element) =>
          [...element.querySelectorAll("button")].map(
            (each) => `${each.type}${each.disabled ? " disabled" : ""}${each.hidden ? " hidden" : ""}`,
          ),
        );
      expect(shape).toEqual(form === "alone" ? ["submit disabled hidden", "button"] : ["submit disabled hidden", "button", "submit"]);
    }
    await tryToSend(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    expect(errors).toEqual([]);
    await tryToSend(page);
    // a press reaches its tip, and the tip on its way never showed the Suspense's fallback
    await button(page, "Freigeben").click({ force: true });
    await page.locator(".k2-tip:visible").getByText("Noch nicht freigegeben", { exact: true }).waitFor();
    expect(await page.evaluate(() => window.__k2Fallback)).toBe(false);
    // the count works: the enabled submit button after it sends its form
    await button(page, "Entwurf").click();
    await page.waitForFunction(() => window.__k2Submits === 1);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

const held = () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release: () => release(), route: async (route: Route) => waiting.then(() => route.continue()) };
};

test("while the tip is on its way, a press gets its answer when it comes, and a Suspense around the button keeps its content", async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 800 }, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  const chunk = held();
  try {
    await page.route(`**/${chunkName}`, chunk.route);
    const requested = page.waitForRequest(`**/${chunkName}`);
    await page.goto(`http://localhost:${chunks.port}/`);
    await page.waitForFunction(() => window.__k2Rendered === true);
    // the tip is on its way (held back), and the button stands in the page, not the Suspense's fallback
    await requested;
    await settled(page);
    await tryToSend(page);
    await button(page, "Freigeben").tap({ force: true });
    await settled(page);
    expect(await page.locator(".k2-tip:visible").count()).toBe(0);
    chunk.release();
    await page.locator(".k2-tip:visible").getByText("Noch nicht freigegeben", { exact: true }).waitFor();
    expect(await page.evaluate(() => window.__k2Fallback)).toBe(false);
    expect(await page.locator('[data-probe="fallback"]').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});

// the buttons from their chunks, with the tip's chunk answered by `chunk`
const inChunks = async (chunk: (route: Route) => Promise<void> | void, run: (page: Page, errors: string[]) => Promise<void>) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 800 }, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = pageErrors(page);
  try {
    await page.route(`**/${chunkName}`, chunk);
    await page.goto(`http://localhost:${chunks.port}/`);
    await page.waitForFunction(() => window.__k2Rendered === true);
    await settled(page);
    await run(page, errors);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const tipOf = (page: Page, reason: string) => page.locator(".k2-tip:visible").getByText(reason, { exact: true });

test("a button with its reason tears down without page errors with its tip open or closed, including after remount", async () => {
  await inChunks(
    (route) => route.continue(),
    async (page, errors) => {
      const save = button(page, "Save record");
      const toggle = button(page, "Toggle record");
      for (const open of [false, true]) {
        for (let mount = 0; mount < 2; mount += 1) {
          await toggle.click();
          await save.waitFor();
          // MarkReason removes the native hint after mounting its layer and cleanup handlers.
          await page.waitForFunction(() => {
            const button = document.querySelector('[data-probe="record"] .k2-btn');
            return button !== null && !button.hasAttribute("title");
          });
          expect(await save.getAttribute("aria-disabled")).toBe("true");
          if (open) {
            await save.tap({ force: true });
            await tipOf(page, "Review the record first").waitFor();
          }
          expect(await tipOf(page, "Review the record first").count()).toBe(open ? 1 : 0);
          // Switch the record without a preceding blur or outside press closing the open tip first.
          await toggle.dispatchEvent("click");
          await settled(page);
          expect(errors).toEqual([]);
          expect(await page.locator('[data-probe="record"]').count()).toBe(0);
          expect(await tipOf(page, "Review the record first").count()).toBe(0);
        }
      }
    },
  );
});

for (const open of [false, true])
  test(`a checkbox enables a button with its reason while the tip is ${open ? "open" : "closed"}`, async () => {
    await inChunks(
      (route) => route.continue(),
      async (page) => {
        const apply = button(page, "Apply selection");
        // Wait until MarkReason has mounted, including its PageLayer and cleanup handlers.
        await page.waitForFunction(() => !document.querySelector('.k2-btn[title="Choose an item first"]'));
        if (open) {
          await apply.tap({ force: true });
          await tipOf(page, "Choose an item first").waitFor();
        }
        const selection = page.getByRole("checkbox", { name: "Choose item", exact: true });
        await selection.check();
        await settled(page);
        expect(await selection.isChecked()).toBe(true);
        expect(await apply.isEnabled()).toBe(true);
        await apply.click();
        expect(await page.locator('[data-probe="applied"]').textContent()).toBe("1");
        // The same button can acquire another reason and become available again.
        await selection.uncheck();
        await settled(page);
        expect(await apply.getAttribute("aria-disabled")).toBe("true");
        await selection.check();
        await apply.click();
        expect(await page.locator('[data-probe="applied"]').textContent()).toBe("2");
      },
    );
  });

for (const way of ["a press", "the keyboard"] as const)
  test(`a tip that could not load keeps the browser's hint, and ${way} on a button with its reason loads it again`, async () => {
    let requests = 0;
    let failed = () => {};
    const failure = new Promise<void>((resolve) => {
      failed = resolve;
    });
    await inChunks(
      async (route) => {
        requests += 1;
        // the first request (made while the buttons mount) fails, as on a lost connection
        if (requests > 1) return route.continue();
        await route.abort();
        failed();
      },
      async (page) => {
        await failure;
        await settled(page);
        expect(requests).toBe(1);
        expect(await button(page, "Freigeben").getAttribute("title")).toBe("Noch nicht freigegeben");
        if (way === "a press") await button(page, "Freigeben").tap({ force: true });
        else
          for (let step = 0; step < 40; step++) {
            if (await button(page, "Freigeben").evaluate((element) => element === document.activeElement)) break;
            await page.keyboard.press("Tab");
          }
        await tipOf(page, "Noch nicht freigegeben").waitFor();
        expect(requests).toBe(2);
      },
    );
  });

for (const change of ["a new reason", "enabled and disabled again"] as const)
  test(`a press while the tip is on its way is for the reason it saw: after ${change}, the tip opens only when asked again`, async () => {
    const chunk = held();
    await inChunks(chunk.route, async (page) => {
      await button(page, "Prüfen").tap({ force: true });
      if (change === "a new reason") await page.evaluate(() => window.__k2SetReason!("Erst zahlen"));
      else {
        await page.evaluate(() => window.__k2SetReason!(undefined));
        await settled(page);
        await page.evaluate(() => window.__k2SetReason!("Erst prüfen"));
      }
      await settled(page);
      chunk.release();
      // the tip is there once it took the browser's hint off a button
      await page.waitForFunction(() => !document.querySelector('.k2-btn[title="Noch nicht freigegeben"]'));
      await settled(page);
      expect(await page.locator(".k2-tip:visible").count()).toBe(0);
      // a new press asks for the reason it sees now
      await button(page, "Prüfen").tap({ force: true });
      await tipOf(page, change === "a new reason" ? "Erst zahlen" : "Erst prüfen").waitFor();
    });
  });
