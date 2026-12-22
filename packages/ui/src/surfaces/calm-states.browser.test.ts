import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, settled } from "../../test/browser";

const ui = resolve(import.meta.dir, "../..");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");
const entry = resolve(import.meta.dir, "calm-states.fixture.ts");
const fixture = `
import { createComponent, render } from "solid-js/web";
import { createSignal } from "solid-js";
import { AppOverview, Illustration, Placeholder, Skeleton } from ${JSON.stringify(resolve(ui, "dist/browser/index.js"))};
render(() => createComponent(AppOverview.EmptyState, {title: 'Nothing here yet'}), document.getElementById('overview'));
render(() => createComponent(Placeholder, {surface: 'paper', title: 'No matches', state: 'no-results'}), document.getElementById('workspace'));
const skeletonHost = document.createElement('div');
skeletonHost.id = 'skeleton'; document.body.append(skeletonHost);
render(() => createComponent(Skeleton, {class:'h-10 w-full'}), skeletonHost);
const artHost = document.createElement('section');
artHost.id = 'art'; document.body.append(artHost);
const [busy, setBusy] = createSignal(false);
render(() => createComponent(Placeholder, {
  state: 'error',
  get illustration() { return createComponent(Illustration, { name: 'error' }); },
  title: 'Folder unavailable', description: 'You can {action} here.',
  get inlineAction() { return { label: 'try again', busy: busy(), onClick: () => { artHost.dataset.clicked = String(+(artHost.dataset.clicked || 0) + 1); setBusy(true); } }; }
}), artHost);
window.retries = 0;
render(() => createComponent(Placeholder, {state: 'error', title: 'Could not load', onRetry: () => { window.retries++; document.body.dataset.retries = String(window.retries); }}), document.getElementById('error'));
`;
const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
if (!build.success) throw new AggregateError(build.logs, "Could not bundle calm states fixture");
const script = await build.outputs[0]!.text();
let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

for (const theme of ["light", "dark"])
  test(`calm states have no nested frame and offer recovery in ${theme}`, async () => {
    const page = await (await browser.newContext()).newPage();
    try {
      await page.setContent(
        `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="k2b-ui" data-theme="${theme}"><div id="overview"></div><main class="k2b-app-workspace__main"><div id="workspace"></div></main><div id="error"></div></body></html>`,
      );
      await page.addScriptTag({ content: script });
      await settled(page);
      for (const selector of ["#overview .k2b-placeholder", "#workspace .k2b-placeholder"]) {
        const style = await page.locator(selector).evaluate((element) => {
          const s = getComputedStyle(element);
          return {
            background: s.backgroundColor,
            // A border counts when it has width and a visible colour; a paper placeholder in Main keeps a transparent one.
            borders: [
              [s.borderTopWidth, s.borderTopColor],
              [s.borderRightWidth, s.borderRightColor],
              [s.borderBottomWidth, s.borderBottomColor],
              [s.borderLeftWidth, s.borderLeftColor],
            ].map(([width, color]) =>
              width === "0px" || color === "rgba(0, 0, 0, 0)" || color === "transparent" ? "none" : `${width} ${color}`,
            ),
            shadow: s.boxShadow,
          };
        });
        expect(["rgba(0, 0, 0, 0)", "transparent"]).toContain(style.background);
        expect(style.borders).toEqual(["none", "none", "none", "none"]);
        expect(style.shadow).toBe("none");
      }
      const art = page.locator("#art");
      const picture = art.locator("svg");
      const measure = async (width: number) => {
        await art.evaluate((root, w) => (root.style.width = w + "px"), width);
        return picture.evaluate((svg) => {
          const box = svg.getBoundingClientRect();
          const parent = svg.parentElement!.getBoundingClientRect();
          return { width: box.width, height: box.height, centred: Math.abs(box.left + box.right - parent.left - parent.right) < 1 };
        });
      };
      expect(await measure(420)).toEqual({ width: 160, height: 120, centred: true });
      expect(await measure(144)).toEqual({ width: 112, height: 84, centred: true });
      expect(
        await picture
          .locator(".k2-ill-edge")
          .first()
          .evaluate((el) => getComputedStyle(el).stroke),
      ).not.toBe("none");
      const inline = art.getByRole("button", { name: "try again", exact: true });
      expect(await inline.evaluate((el) => getComputedStyle(el).textDecorationLine)).toBe("underline");
      await inline.focus();
      await page.keyboard.press("Enter");
      expect(await inline.getAttribute("aria-busy")).toBe("true");
      expect(await inline.evaluate((el) => document.activeElement === el)).toBe(true);
      await page.keyboard.press("Enter");
      expect(await art.getAttribute("data-clicked")).toBe("1");
      const retry = page.getByRole("button", { name: "Try again", exact: true });
      expect(await retry.isVisible()).toBe(true);
      await retry.click();
      expect(await page.locator("body").getAttribute("data-retries")).toBe("1");
    } finally {
      await page.context().close();
    }
  });

test("decorative Skeleton keeps geometry with reduced motion and both themes", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style></head><body class="k2b-ui"><div id="overview"></div><div id="workspace"></div><div id="error"></div></body></html>`,
    );
    await page.addScriptTag({ content: script });
    await settled(page);
    const skeleton = page.locator(".k2b-skeleton");
    const before = await skeleton.boundingBox();
    for (const theme of ["light", "dark"]) {
      await page.locator("body").evaluate((body, theme) => (body.dataset.theme = theme), theme);
      await settled(page);
      const normal = await skeleton.evaluate((e) => ({
        image: getComputedStyle(e).backgroundImage,
        duration: getComputedStyle(e).animationDuration,
        radius: getComputedStyle(e).borderRadius,
      }));
      expect(normal.image).toContain("linear-gradient");
      expect(normal.duration).toBe("1.6s");
      expect(normal.radius).toBe("8px");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await settled(page);
      expect(await skeleton.evaluate((e) => getComputedStyle(e).animationName)).toBe("none");
      expect(await skeleton.boundingBox()).toEqual(before);
      expect(await skeleton.getAttribute("aria-hidden")).toBe("true");
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
  } finally {
    await page.close();
  }
});
