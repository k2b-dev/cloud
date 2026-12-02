import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-button-mutation.client";
import { visibleCount } from "./testing";

let browser: Browser;
let client: string;
let css: string;
let fonts: string;
beforeAll(async () => {
  [browser, client, css, fonts] = await Promise.all([
    launchBrowser(),
    bundleV2Entry("v2-button-mutation.client.tsx", "dom"),
    readFile(resolve(import.meta.dir, "v2.css"), "utf8"),
    (async () => {
      const [icons, regular, medium] = await Promise.all([
        readFile(resolve(import.meta.dir, "../../node_modules/@tabler/icons-webfont/dist/fonts/tabler-icons.woff2")),
        readFile(resolve(import.meta.dir, "../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2")),
        readFile(resolve(import.meta.dir, "../../node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-500-normal.woff2")),
      ]);
      return `@font-face { font-family: tabler-icons; src: url(data:font/woff2;base64,${icons.toString("base64")}) format("woff2"); }
        @font-face { font-family: "IBM Plex Sans"; font-weight: 400; src: url(data:font/woff2;base64,${regular.toString("base64")}) format("woff2"); }
        @font-face { font-family: "IBM Plex Sans"; font-weight: 500; src: url(data:font/woff2;base64,${medium.toString("base64")}) format("woff2"); }
        .ti { font-family: tabler-icons; font-style: normal; }
        .ti-loader-2::before { content: "\\f226"; } .ti-alert-triangle::before { content: "\\ea06"; }`;
    })(),
  ]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (mode = "workspace") => {
  const page = await browser.newPage({ viewport: { width: 900, height: 600 }, reducedMotion: "reduce", colorScheme: "light" });
  page.setDefaultTimeout(2000);
  await page.setContent(
    `<!doctype html><html lang="${mode === "standalone" || mode === "english" ? "en" : "de"}"><head><meta charset="utf-8"><style>${css}</style><style>
    ${fonts}
    html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }
    .ti { display: inline-block; width: 1em; height: 1em; }
    </style></head><body class="k2-ui"><div id="root"></div></body></html>`,
  );
  await page.evaluate((mode) => {
    window.location.hash = mode;
  }, mode);
  await page.addScriptTag({ content: client });
  await page.getByRole("button", { name: "Speichern" }).waitFor();
  await settled(page);
  return page;
};

const status = (page: Page, expected: string) =>
  page.waitForFunction((expected) => window.__buttonMutation.state().status === expected, expected);
const startWork = async (page: Page) => {
  await page.evaluate(() => window.__buttonMutation.before());
  await status(page, "loading");
};
const finish = async (page: Page, outcome: "success" | "error") => {
  await page.evaluate((outcome) => window.__buttonMutation.finish(outcome), outcome);
  await status(page, outcome);
};
const shot = async (page: Page, name: string) => {
  const directory = process.env.BUTTON_MUTATION_SCREENSHOTS;
  if (!directory || browserName !== "chromium") return;
  await mkdir(directory, { recursive: true });
  await settled(page);
  await page.screenshot({ path: resolve(directory, `${name}-light-900.png`) });
};

test("pending and loading keep the button busy, its width and focus, and refuse a second press", async () => {
  const page = await open();
  const errors = pageErrors(page);
  try {
    const button = page.getByRole("button", { name: "Speichern" });
    const width = (await button.boundingBox())?.width;
    await button.focus();
    await button.click();
    await status(page, "pending");
    expect(await button.getAttribute("aria-busy")).toBe("true");
    expect(await button.getAttribute("aria-disabled")).toBe("true");
    // A real browser refuses an aria-disabled Playwright click; dispatch the second click to test the guard itself.
    await button.dispatchEvent("click");
    expect(await page.evaluate(() => window.__buttonMutation.state())).toEqual({
      status: "pending",
      actions: 1,
      clicks: 1,
      submissions: 0,
      runs: 0,
    });
    await startWork(page);
    await button.dispatchEvent("click");
    await settled(page);
    expect(await button.getAttribute("aria-busy")).toBe("true");
    expect((await button.boundingBox())?.width).toBe(width);
    expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);
    expect(await page.evaluate(() => window.__buttonMutation.state().actions)).toBe(1);
    await shot(page, "button-busy");
    await finish(page, "success");
    await settled(page);
    expect(await button.getAttribute("aria-busy")).toBeNull();
    expect(await visibleCount(page.locator(".k2-toast"))).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const mode of ["workspace", "standalone", "custom", "english"])
  test(`one failed settle reports once and retry repeats the call, then succeeds (${mode})`, async () => {
    const page = await open(mode);
    const errors = pageErrors(page);
    try {
      await page.getByRole("button", { name: "Speichern" }).click();
      await startWork(page);
      await finish(page, "error");
      const toast = page.locator(".k2-toast");
      await toast.waitFor();
      await settled(page);
      expect(await visibleCount(toast)).toBe(1);
      expect(await toast.locator(".k2-toast-text").innerText()).toBe(
        mode === "custom" ? "Nicht gespeichert" : mode === "english" ? "That did not work." : "Das hat nicht geklappt.",
      );
      expect(await toast.getAttribute("data-type")).toBe("error");
      if (mode === "workspace") {
        expect(await visibleCount(page.locator("[data-k2-toaster] .k2-toast"))).toBe(1);
        await shot(page, "button-failure-retry");
      }
      // Changing the app's copy is not a new settle and must never report the old failure twice.
      await page.evaluate(() => window.__buttonMutation.copy("Weiterhin nicht gespeichert"));
      await settled(page);
      expect(await visibleCount(toast)).toBe(1);
      await toast.getByRole("button", { name: mode === "english" ? "Try again" : "Erneut versuchen" }).click();
      await status(page, "loading");
      expect(await page.evaluate(() => window.__buttonMutation.state().actions)).toBe(1);
      await finish(page, "success");
      await toast.waitFor({ state: "detached" });
      expect(await visibleCount(toast)).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("failed=false leaves the failure at its place, and abort reports nothing", async () => {
  const page = await open("silent");
  try {
    await page.getByRole("button", { name: "Speichern" }).click();
    await startWork(page);
    await finish(page, "error");
    await settled(page);
    expect(await visibleCount(page.locator(".k2-toast"))).toBe(0);
    await page.evaluate(() => window.__buttonMutation.copy("Nicht gespeichert"));
    await page.getByRole("button", { name: "Speichern" }).click();
    await startWork(page);
    await page.evaluate(() => window.__buttonMutation.abort());
    await status(page, "aborted");
    await settled(page);
    expect(await visibleCount(page.locator(".k2-toast"))).toBe(0);
  } finally {
    await page.close();
  }
});

test("Enter submits the form once, reflects its mutation, reports failure and retries without an action prop", async () => {
  const page = await open("form");
  try {
    const field = page.getByRole("textbox", { name: "Name" });
    const button = page.getByRole("button", { name: "Speichern" });
    await field.fill("Bericht");
    await field.press("Enter");
    await status(page, "pending");
    expect(await button.getAttribute("aria-busy")).toBe("true");
    await field.press("Enter");
    expect(await page.evaluate(() => window.__buttonMutation.state().submissions)).toBe(1);
    await startWork(page);
    await finish(page, "error");
    const toast = page.locator(".k2-toast");
    await toast.waitFor();
    expect(await visibleCount(toast)).toBe(1);
    await toast.getByRole("button", { name: "Erneut versuchen" }).click();
    // The retry reuses onBefore's context, so it goes straight to loading.
    await status(page, "loading");
    expect(await button.getAttribute("aria-busy")).toBe("true");
    expect(await page.evaluate(() => window.__buttonMutation.state())).toEqual({
      status: "loading",
      actions: 0,
      clicks: 1,
      submissions: 1,
      runs: 2,
    });
    await finish(page, "success");
    await toast.waitFor({ state: "detached" });
  } finally {
    await page.close();
  }
});

for (const mode of ["workspace", "standalone"])
  test(`outside triggers report each failed settle once, a dropped run reports nothing (${mode})`, async () => {
    const page = await open(mode);
    try {
      for (let run = 1; run <= 2; run++) {
        await page.evaluate(() => {
          void window.__buttonMutation.trigger();
        });
        expect(await page.evaluate(() => window.__buttonMutation.trigger())).toBe("dropped");
        await startWork(page);
        await finish(page, "error");
        await page.waitForFunction((count) => document.querySelectorAll(".k2-toast").length === count, run);
        expect(await visibleCount(page.locator(".k2-toast"))).toBe(run);
        expect(await visibleCount(page.locator(".k2-toasts"))).toBe(1);
      }
    } finally {
      await page.close();
    }
  });

test("a settled mutation reports nothing at mount and a detached region leaves with its button", async () => {
  const old = await open("settled");
  try {
    expect(await visibleCount(old.locator(".k2-toast"))).toBe(0);
  } finally {
    await old.close();
  }
  const page = await open("standalone");
  try {
    await page.getByRole("button", { name: "Speichern" }).click();
    await startWork(page);
    await finish(page, "error");
    await page.locator(".k2-toast").waitFor();
    await page.evaluate(() => window.__buttonMutation.unmount());
    await page.locator(".k2-toasts").waitFor({ state: "detached" });
    expect(await visibleCount(page.locator(".k2-toasts"))).toBe(0);
  } finally {
    await page.close();
  }
});

test("a call no button pressed (a hotkey, a floating copy) is retried as it was called", async () => {
  const page = await open();
  const errors = pageErrors(page);
  try {
    // the action itself, as the floating button of a phone or a hotkey runs it: no press on the bound button
    await page.evaluate(() => {
      void window.__buttonMutation.trigger();
    });
    await status(page, "pending");
    await startWork(page);
    await finish(page, "error");
    const toast = page.locator(".k2-toast");
    await toast.waitFor();
    await toast.getByRole("button", { name: "Erneut versuchen" }).click();
    await status(page, "loading");
    expect(await page.evaluate(() => window.__buttonMutation.state().actions)).toBe(1);
    expect(await page.evaluate(() => window.__buttonMutation.names())).toEqual(["Bericht", "Bericht"]);
    await finish(page, "success");
    await toast.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

for (const now of [
  "enabled",
  "folded",
  "floating",
  "disabled",
  "busy",
  "hidden",
  "invisible",
  "inert",
  "aria-hidden",
  "modal",
  "folded inert",
  "gone",
] as const)
  test(`Retry repeats the failed call and not what is selected now; a button that is ${now} then`, async () => {
    const page = await open("selection");
    const errors = pageErrors(page);
    try {
      const save = page.getByRole("button", { name: "Speichern" });
      await save.click();
      await startWork(page);
      await finish(page, "error");
      const toast = page.locator(".k2-toast");
      await toast.waitFor();
      await page.evaluate(() => window.__buttonMutation.select("B"));
      if (now === "disabled") await page.evaluate(() => window.__buttonMutation.disable(true));
      if (now === "busy") await page.evaluate(() => window.__buttonMutation.occupy(true));
      // "folded" and "floating" hide the button where its "…" or the floating button stands for it: those count
      if (!["enabled", "disabled", "busy", "gone"].includes(now))
        await save.evaluate((button, now) => {
          if (now === "hidden") button.parentElement!.style.display = "none";
          if (now === "invisible") button.parentElement!.style.visibility = "hidden";
          if (now === "aria-hidden") button.parentElement!.setAttribute("aria-hidden", "true");
          if (now.includes("inert")) button.parentElement!.inert = true;
          if (now === "modal") document.body.appendChild(document.createElement("dialog")).showModal();
          if (now.startsWith("folded")) button.setAttribute("data-k2-folded", "");
          if (now.startsWith("folded")) button.style.display = "none";
          if (now !== "floating") return;
          button.setAttribute("data-floats", "");
          button.style.display = "none";
          const floating = document.createElement("button");
          floating.className = "k2-btn k2-fab";
          floating.style.display = "block";
          floating.textContent = "Neu";
          button.closest("[data-k2-workspace]")!.append(floating);
        }, now);
      if (now === "gone") await page.evaluate(() => window.__buttonMutation.unmount());
      await settled(page);
      const retry = toast.locator("button", { hasText: "Erneut versuchen" });
      // the modal dialog takes the toast from the pointer too: the press comes from code
      if (now === "modal") await retry.evaluate((button) => (button as HTMLElement).click());
      else await retry.click();
      if (now === "enabled" || now === "folded" || now === "floating") {
        await status(page, "loading");
        expect(await page.evaluate(() => window.__buttonMutation.names())).toEqual(["A", "A"]);
        expect(await page.evaluate(() => window.__buttonMutation.state().actions)).toBe(1);
        await finish(page, "success");
        await toast.waitFor({ state: "detached" });
        if (now !== "enabled") return;
        // a later press is about what is selected then
        await save.click();
        await startWork(page);
        expect(await page.evaluate(() => window.__buttonMutation.names())).toEqual(["A", "A", "B"]);
      } else {
        await page.getByText("Das lässt sich hier jetzt nicht wiederholen.").waitFor();
        expect(await page.evaluate(() => window.__buttonMutation.names())).toEqual(["A"]);
        expect(await page.evaluate(() => window.__buttonMutation.state().status)).toBe("error");
        expect(await visibleCount(toast.getByRole("button", { name: "Erneut versuchen" }))).toBe(0);
      }
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("a press before the failure watcher loaded still owns its failure: retry repeats that row", async () => {
  const page = await open("early");
  const errors = pageErrors(page);
  try {
    const a = page.getByRole("button", { name: "Entfernen A" });
    const b = page.getByRole("button", { name: "Entfernen B" });
    await status(page, "pending");
    await startWork(page);
    expect(await b.getAttribute("aria-busy")).toBe("true");
    expect(await a.getAttribute("aria-busy")).toBeNull();
    await finish(page, "error");
    const toast = page.locator(".k2-toast");
    await toast.waitFor();
    await settled(page);
    expect(await visibleCount(toast)).toBe(1);
    await toast.getByRole("button", { name: "Erneut versuchen" }).click();
    await status(page, "loading");
    expect(await page.evaluate(() => window.__buttonMutation.names())).toEqual(["B", "B"]);
    await finish(page, "success");
    await toast.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("buttons sharing a mutation: only the pressed one is busy, its failure reports once and retries that row", async () => {
  const page = await open("rows");
  const errors = pageErrors(page);
  try {
    const save = page.getByRole("button", { name: "Speichern" });
    const a = page.getByRole("button", { name: "Entfernen A" });
    const b = page.getByRole("button", { name: "Entfernen B" });
    await a.click();
    await startWork(page);
    expect(await a.getAttribute("aria-busy")).toBe("true");
    expect(await b.getAttribute("aria-busy")).toBeNull();
    expect(await save.getAttribute("aria-busy")).toBeNull();
    // the other rows show that they take no press while A runs (the mutation would drop it)
    expect(await b.getAttribute("aria-disabled")).toBe("true");
    expect(await save.getAttribute("aria-disabled")).toBe("true");
    // A real browser refuses an aria-disabled Playwright click; dispatch it to test the guard itself.
    await b.dispatchEvent("click");
    await settled(page);
    expect(await a.getAttribute("aria-busy")).toBe("true");
    expect(await b.getAttribute("aria-busy")).toBeNull();
    expect(await page.evaluate(() => window.__buttonMutation.names())).toEqual(["A"]);
    await finish(page, "error");
    const toast = page.locator(".k2-toast");
    await toast.waitFor();
    await settled(page);
    expect(await visibleCount(toast)).toBe(1);
    expect(await toast.locator(".k2-toast-text").innerText()).toBe("save failed");
    await toast.getByRole("button", { name: "Erneut versuchen" }).click();
    await status(page, "loading");
    expect(await a.getAttribute("aria-busy")).toBe("true");
    expect(await b.getAttribute("aria-busy")).toBeNull();
    expect(await page.evaluate(() => window.__buttonMutation.names())).toEqual(["A", "A"]);
    await finish(page, "success");
    await toast.waitFor({ state: "detached" });
    expect(await b.getAttribute("aria-disabled")).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
