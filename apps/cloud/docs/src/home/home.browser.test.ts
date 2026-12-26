import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { launchBrowser, missedByFinger, offLook, pageErrors, settled } from "../../../../../packages/ui/test/browser";
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";

// The landing page from the real server: Fibel's header, search and footer around the ported mockup v7, every
// choice rendered by the server, every link to a real page, and switches that never move the page.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;

registerSsrTestPlugin(await import("../ssr"));
await (await import("../build-assets")).buildAssets();
const { default: app } = await import("../server");

let browser: Browser | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
let origin: string;
beforeAll(async () => {
  browser = await launchBrowser();
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => app.fetch(request) });
  origin = `http://127.0.0.1:${server.port}`;
}, 120_000);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    server?.stop(true);
  }
});

const open = async (path = "/en", options: { width?: number; theme?: "dark" | "light"; javaScript?: boolean; touch?: boolean } = {}) => {
  const context = await browser!.newContext({
    viewport: { width: options.width ?? 1440, height: 900 },
    reducedMotion: "reduce",
    hasTouch: options.touch,
    javaScriptEnabled: options.javaScript ?? true,
  });
  if (options.theme) await context.addCookies([{ name: "cloud_docs_theme", value: options.theme, url: origin }]);
  const page: Page = await context.newPage();
  const errors = pageErrors(page);
  await page.goto(`${origin}${path}`, { waitUntil: "networkidle" });
  if (options.javaScript !== false) await page.waitForSelector(".cloud-home[data-home='ready']");
  return { page, errors, close: () => context.close() };
};

/** Per switch group: which buttons are pressed, and which panel of each of its stacks is shown. */
const choices = (page: Page) =>
  page.evaluate(() => {
    const groups: Record<string, { pressed: number[]; shown: number[][] }> = {};
    const of = (name = "") => {
      groups[name] ??= { pressed: [], shown: [] };
      return groups[name];
    };
    for (const button of document.querySelectorAll<HTMLElement>("[data-home-switch]")) {
      const group = of(button.dataset.homeSwitch);
      if (button.getAttribute("aria-pressed") === "true") group.pressed.push(Number(button.dataset.index));
    }
    for (const stack of document.querySelectorAll<HTMLElement>("[data-home-panels]")) {
      const group = of(stack.dataset.homePanels);
      // a stack inside a hidden panel hides with it; its own choice still counts
      const inHiddenPanel = stack.parentElement?.closest("[aria-hidden='true']") !== null;
      const shown = [...stack.children].flatMap((panel, k) =>
        panel.getAttribute("aria-hidden") === "false" &&
        !(panel as HTMLElement).inert &&
        (inHiddenPanel || getComputedStyle(panel).visibility === "visible")
          ? [k]
          : [],
      );
      group.shown.push(shown);
    }
    return groups;
  });

/** The top of every section on the page and the page height: a switch must leave all of them in place. */
const layout = (page: Page) =>
  page.evaluate(() => ({
    height: document.documentElement.scrollHeight,
    sections: [...document.querySelectorAll(".cloud-home > section")].map((section) =>
      Math.round(section.getBoundingClientRect().top + window.scrollY),
    ),
  }));

describe("landing page", () => {
  test("renders inside Fibel's header, search and footer, with one heading and no sidebar", async () => {
    const { page, errors, close } = await open();
    try {
      expect(await page.locator(".fibel-topbar").count()).toBe(1);
      await page.locator("[data-search-open]").first().waitFor({ state: "visible" });
      expect(await page.locator("[data-fibel-footer]").count()).toBe(1);
      expect(await page.locator("h1").allTextContents()).toEqual(["Build your appson your owninfrastructure."]);
      await page.locator("[data-sidebar]").waitFor({ state: "hidden" });
      expect(await page.title()).toBe("Open-source application platform - Cloud");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 30_000);

  test("the server renders one choice per group; the page reads the same without JavaScript", async () => {
    const { page, close } = await open("/en", { javaScript: false });
    try {
      // The server-rendered page has no script to deliver a ResizeObserver callback.
      await page.locator(".cloud-home").waitFor();
      const groups = await choices(page);
      expect(Object.keys(groups).sort()).toEqual([
        "access",
        "admin",
        "answer",
        "app",
        "example",
        "extra",
        "layer",
        "measure",
        "service",
        "step",
      ]);
      const first = { layer: 0, step: 0, access: 0, answer: 0, app: 0, extra: 0, example: 0, measure: 0, admin: 0, service: 2 };
      for (const [group, index] of Object.entries(first)) {
        const { pressed, shown } = groups[group]!;
        // the chat answer has no buttons: the laptop handover chooses it
        expect(pressed).toEqual(group === "answer" ? [] : [index]);
        for (const panels of shown) expect(panels).toEqual([index]);
      }
      expect(await page.locator("#finish").getAttribute("aria-pressed")).toBe("false");
    } finally {
      await close();
    }
  }, 30_000);

  test("?example=mail opens the Mail example on the server", async () => {
    const { page, close } = await open("/en?example=mail", { javaScript: false });
    try {
      await page.locator("#exampleText [aria-hidden='false'] h2").waitFor();
      expect((await choices(page)).example).toEqual({ pressed: [1], shown: [[1], [1]] });
      expect(await page.locator("#exampleText [aria-hidden='false'] h2").textContent()).toBe("Draft a support reply");
      expect(await page.locator("#snippet [aria-hidden='false'] pre").textContent()).toContain("core.ai.generate");
    } finally {
      await close();
    }
  }, 30_000);

  test("every link leads to a page that exists", async () => {
    const { page, close } = await open("/en", { javaScript: false });
    try {
      const hrefs = await page.evaluate(() => [
        ...new Set([...document.querySelectorAll<HTMLAnchorElement>(".cloud-home a")].map((a) => a.getAttribute("href") ?? "")),
      ]);
      expect(hrefs.length).toBeGreaterThan(40);
      const broken: string[] = [];
      for (const href of hrefs) {
        if (href.startsWith("#")) {
          if ((await page.locator(`.cloud-home ${href}`).count()) !== 1) broken.push(href);
          continue;
        }
        expect(href).toStartWith("/en/");
        const response = await app.fetch(new Request(`${origin}${href.split("#")[0]}`));
        if (response.status !== 200) broken.push(`${href} → ${response.status}`);
      }
      expect(broken).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test("every switch shows its panel, by mouse and by keyboard, and nothing moves", async () => {
    const { page, errors, close } = await open();
    try {
      await settled(page);
      const before = await layout(page);
      await page.getByRole("button", { name: "Identity" }).click();
      expect(await page.locator("#explain [aria-hidden='false'] h3").textContent()).toBe("Choose who can edit");
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      expect(await page.locator("#grant [aria-hidden='false']").textContent()).toContain("Read and upload");
      await page.getByRole("button", { name: "Platform" }).click();
      expect(await page.locator(".iso").getAttribute("data-n")).toBe("1");
      await page.getByRole("button", { name: /^Gustav/ }).click();
      await page.locator("#example-1").click();
      expect(await page.locator("#snippet [aria-hidden='false'] pre").textContent()).toContain("owner.draft.create");
      await page.getByRole("button", { name: "Queue" }).click();
      await page.getByRole("button", { name: "AI controls" }).click();
      await page.getByRole("button", { name: "Valkey" }).click();
      expect(await page.locator("#serviceInfo [aria-hidden='false'] h3").textContent()).toBe("Valkey");

      // keyboard: focus alone previews another app, Enter and Space choose
      await page.locator("#extra-3").focus();
      expect(await page.locator("#hint [aria-hidden='false']").textContent()).toContain("Tools");
      await page.locator("#step-0").focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      expect(await page.locator("#step-1").getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator("#explain [aria-hidden='false'] h3").textContent()).toBe("Register your routes");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Space");
      expect(await page.locator("#step-2").getAttribute("aria-pressed")).toBe("true");

      // Both stacks must show the keyboard choice. Pointer transitions elsewhere on the page can still start.
      for (const id of ["explain", "screen"]) {
        await page.locator(`#${id} > :nth-child(3)[aria-hidden="false"]:not([inert])`).waitFor({ state: "visible" });
      }
      for (const { shown } of Object.values(await choices(page))) for (const panels of shown) expect(panels).toHaveLength(1);
      expect(await layout(page)).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 30_000);

  test("handing over the laptop updates the ticket, the Spaces task and Gustav's answer, and back", async () => {
    const { page, close } = await open();
    try {
      await settled(page);
      const before = await layout(page);
      await page.getByRole("button", { name: "Cloud UI" }).click();
      await page.getByRole("button", { name: "Hand over the laptop" }).click();
      expect(await page.locator("#finish").getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator("#taskCount").textContent()).toBe("4 of 4 steps");
      expect(await page.locator(".product .status").textContent()).toBe("Completed");
      expect(await page.locator("#appPreview .task i").first().getAttribute("class")).toBe("ti ti-circle-check");
      expect(await page.locator("#chatAnswer [aria-hidden='false']").textContent()).toStartWith("Maya has laptop LT-247.");
      await page.getByRole("button", { name: "Hand over the laptop" }).click();
      expect(await page.locator("#taskCount").textContent()).toBe("3 of 4 steps");
      expect(await page.locator("#chatAnswer [aria-hidden='false']").textContent()).toStartWith("Hand over laptop LT-247");
      await settled(page);
      expect(await layout(page)).toEqual(before);
    } finally {
      await close();
    }
  }, 30_000);

  test("the mouse previews more apps on hover", async () => {
    const { page, close } = await open();
    try {
      await page.locator("#extra-5").hover();
      expect(await page.locator("#extra-5").getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator("#hint [aria-hidden='false']").textContent()).toContain("Dashboard");
    } finally {
      await close();
    }
  }, 30_000);

  for (const width of [320, 390, 768, 1024, 1440])
    test(`fits ${width} px without sideways scrolling`, async () => {
      const { page, close } = await open("/en", { width });
      try {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        expect(await page.locator('.fibel-topbar nav a[href="/en/api"]').count()).toBe(0);
        const fits = await page
          .locator(".fibel-topbar > div")
          .first()
          .evaluate((bar) => bar.scrollWidth <= bar.clientWidth);
        expect(fits).toBe(true);
      } finally {
        await close();
      }
    }, 30_000);

  for (const width of [390, 1440])
    test(`a finger gets 44 × 44 px on every value of a switch at ${width} px`, async () => {
      const { page, errors, close } = await open("/en", { width, touch: true });
      try {
        expect(await missedByFinger(page.locator(".cloud-home :is(.legend,.switch) button").filter({ visible: true }))).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 30_000);

  for (const width of [390, 1440])
    test(`every switch has the quiet look of a segmented control at ${width} px`, async () => {
      const { page, errors, close } = await open("/en", { width, touch: width === 390, theme: "light" });
      try {
        const switches = page.locator(".cloud-home :is(.legend,.switch)").filter({ visible: true });
        expect(await switches.count()).toBeGreaterThan(0);
        for (const one of await switches.all()) expect(await offLook(one.getByRole("button"))).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 30_000);

  test("dark follows the site theme; the switches keep their contrast", async () => {
    const light = await open("/en", { theme: "light" });
    const dark = await open("/en", { theme: "dark" });
    try {
      const paint = (page: Page) =>
        page.evaluate(() => {
          const home = document.querySelector(".cloud-home") as HTMLElement;
          return {
            dark: document.documentElement.classList.contains("dark"),
            background: getComputedStyle(home).backgroundColor,
            ink: getComputedStyle(home).color,
          };
        });
      await settled(light.page);
      await settled(dark.page);
      const [l, d] = [await paint(light.page), await paint(dark.page)];
      expect(l.dark).toBe(false);
      expect(d.dark).toBe(true);
      expect(d.background).not.toBe(l.background);
      expect(d.ink).not.toBe(l.ink);
    } finally {
      await light.close();
      await dark.close();
    }
  }, 30_000);

  test("reduced motion turns the drawing's transitions off", async () => {
    const { page, close } = await open();
    try {
      await settled(page);
      expect(
        await page
          .locator(".iso > div")
          .first()
          .evaluate((element) => getComputedStyle(element).transitionDuration),
      ).toBe("0s");
    } finally {
      await close();
    }
  }, 30_000);
});
