import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { demoBundle, serverMarkup } from "../../test/v2-behavior/harness";
import { keyboardPlatformScript } from "../intl/shortcut";
import { measureV2Layout } from "./testing";

// Shortcuts as keycaps (test/v2-kbd.demo.tsx) in a real engine with v2.css: one quiet chip per shortcut, the keys heard by
// name, a menu entry's `keys`, and the keyboard the page names. Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [bundle, markup, browser] = await Promise.all([demoBundle("../v2-kbd"), serverMarkup("../v2-kbd"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const pageHtml = (head = "") =>
  `<!doctype html><html lang="de"><head><meta charset="utf-8">${head}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${markup}</div></body></html>`;

const withPage = async (run: (page: Page) => Promise<void>, width = 1440) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(pageHtml());
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
/** The caps a person sees in a row: the keyboard that does not show is not rendered. */
const caps = (page: Page, title: string) => page.locator(".k2-row", { hasText: title }).locator(".k2-kbd-key:visible").allTextContents();

test("server markup: one keyboard where one is given or the caps do not differ, both where they do", () => {
  expect(markup).toContain("Befehlstaste K");
  expect(markup).toContain(">⌘<");
  expect(markup).toContain(">Strg<");
  // "Befehle" (mod+shift+p) holds both keyboards; "Suchen", "Senden" and "Abbrechen" (escape) hold one
  expect(markup.match(/data-k2-kbd-other/g)).toHaveLength(1);
  expect(markup.match(/data-k2-kbd-apple/g)).toHaveLength(1);
  expect(markup).toContain("Steuerung Umschalttaste P");
  expect(markup).toContain("Umschalttaste Befehlstaste P");
});

test("a shortcut is one quiet chip in the meta type; the keys are heard by name, the caps are not", async () => {
  await withPage(async (page) => {
    expect(await caps(page, "Suchen")).toEqual(["⌘", "K"]);
    expect(await caps(page, "Senden")).toEqual(["Strg", "↵"]);
    expect(await caps(page, "Abbrechen")).toEqual(["Esc"]);
    const shape = await page.locator(".k2-row", { hasText: "Suchen" }).evaluate((row) => {
      const kbd = row.querySelector(".k2-kbd");
      const caps = [...row.querySelectorAll<HTMLElement>(".k2-kbd-key")];
      const name = row.querySelector(".k2-kbd-name");
      if (!(kbd instanceof HTMLElement) || caps.length !== 2 || !(name instanceof HTMLElement)) throw new Error("Expected keycaps");
      const chip = getComputedStyle(kbd);
      const edges = (style: CSSStyleDeclaration) => [
        style.borderTopWidth,
        style.borderRightWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
      ];
      return {
        height: kbd.getBoundingClientRect().height,
        edges: edges(chip),
        ground: chip.backgroundColor,
        shadow: chip.boxShadow,
        radius: chip.borderTopLeftRadius,
        type: [chip.fontSize, chip.fontWeight],
        // the keys draw no box of their own: one edge around the whole shortcut, not one per key
        keys: caps.map((cap) => {
          const style = getComputedStyle(cap);
          return [...edges(style), style.backgroundColor, style.boxShadow, style.fontFamily === chip.fontFamily].join(" ");
        }),
        hidden: caps.map((cap) => cap.getAttribute("aria-hidden")),
        name: name.textContent,
        nameWidth: name.getBoundingClientRect().width,
        part: kbd.getAttribute("data-k2-part"),
      };
    });
    expect(shape.height).toBe(16);
    expect(shape.edges).toEqual(["0px", "0px", "0px", "0px"]);
    expect(shape.ground).toBe("rgba(0, 0, 0, 0)");
    // one thin edge drawn inside, so it takes no room: the chip is one meta line high
    expect(shape.shadow).toMatch(/ 0px 0px 0px 1px inset$/);
    expect(shape.radius).not.toBe("0px");
    expect(shape.type).toEqual(["12px", "400"]);
    expect(shape.keys).toEqual(Array(2).fill("0px 0px 0px 0px rgba(0, 0, 0, 0) none true"));
    expect(shape.hidden).toEqual(["true", "true"]);
    expect(shape.name).toBe("Befehlstaste K");
    expect(shape.nameWidth).toBeLessThanOrEqual(1);
    expect(shape.part).toBe("Kbd");
  });
});

// Review 08.12.: the shortcut beside "Suche" looked heavy and sat off its label's baseline. A shortcut is a hint: its
// words share the baseline of the words around it, and it never makes their line taller.
// The key an error screen's invitation names ("Leertaste drücken, …") is the same quiet chip, in the row's font, on the
// words' baseline, and its line keeps its height: in the wide invitation (row type) and the compact one (meta type).
test("the error screen's invitation key is the shortcut's quiet chip on the words' baseline", async () => {
  await withPage(async (page) => {
    const found = await page.evaluate(() => {
      const chip = getComputedStyle(document.querySelector(".k2-row .k2-kbd")!);
      const invite = (compact: boolean, key: boolean) => {
        const host = document.createElement("div");
        if (compact) host.className = "k2-errorscreen";
        if (compact) host.dataset.compact = "";
        host.style.cssText = "position: fixed; top: 20px; left: 20px; min-height: 0; display: block";
        host.innerHTML = `<button type="button" class="k2-es-invite"><span class="k2-es-invite-keys">${key ? '<kbd class="k2-es-key">Leertaste</kbd>' : "Leertaste"} drücken, um dir die Zeit zu vertreiben</span></button>`;
        document.body.append(host);
        return host;
      };
      const baseline = (host: Element) => {
        const probe = document.createElement("span");
        probe.style.cssText = "display: inline-block; width: 0; height: 0";
        host.append(probe);
        const at = probe.getBoundingClientRect().bottom;
        probe.remove();
        return at;
      };
      return [false, true].map((compact) => {
        const plain = invite(compact, false);
        const keyed = invite(compact, true);
        const words = (host: Element) => host.querySelector(".k2-es-invite-keys")!;
        const key = keyed.querySelector<HTMLElement>(".k2-es-key")!;
        const style = getComputedStyle(key);
        const result = {
          compact,
          height: key.getBoundingClientRect().height,
          line: words(keyed).getBoundingClientRect().height - words(plain).getBoundingClientRect().height,
          drift: Math.abs(baseline(key) - keyed.getBoundingClientRect().top - (baseline(words(plain)) - plain.getBoundingClientRect().top)),
          look: [style.boxShadow, style.fontSize, style.fontWeight, style.fontFamily === chip.fontFamily, style.color === chip.color],
          edge: chip.boxShadow,
        };
        plain.remove();
        keyed.remove();
        return result;
      });
    });
    for (const one of found) {
      expect([one.compact, one.height]).toEqual([one.compact, 16]);
      expect([one.compact, one.line]).toEqual([one.compact, 0]);
      expect([one.compact, one.drift <= 1]).toEqual([one.compact, true]);
      expect([one.compact, one.look]).toEqual([one.compact, [one.edge, "12px", "400", true, true]]);
    }
  });
});

test("in a sentence the shortcut's words sit on the sentence's baseline and the line keeps its height", async () => {
  await withPage(async (page) => {
    const result = await page.evaluate(() => {
      const kbd = document.querySelector(".k2-row .k2-kbd");
      if (!kbd) throw new Error("Expected a shortcut");
      const plain = document.createElement("p");
      plain.style.cssText = "font: var(--k2-t-meta); margin: 0; position: fixed; top: 10px; left: 10px; width: 400px";
      plain.textContent = "Drücke zum Suchen";
      const sentence = plain.cloneNode(true) as HTMLElement;
      sentence.style.top = "40px";
      sentence.append(" ", kbd.cloneNode(true), " jederzeit");
      document.body.append(plain, sentence);
      // an empty inline-block's bottom edge is the baseline of the line it stands in
      const baseline = (host: Element) => {
        const probe = document.createElement("span");
        probe.style.cssText = "display: inline-block; width: 0; height: 0";
        host.append(probe);
        const at = probe.getBoundingClientRect().bottom;
        probe.remove();
        return at;
      };
      const chip = sentence.querySelector(".k2-kbd")!;
      const key = chip.querySelector(".k2-kbd-variant:not([data-k2-kbd-apple]) .k2-kbd-key, .k2-kbd-key")!;
      const result = {
        plain: plain.getBoundingClientRect().height,
        sentence: sentence.getBoundingClientRect().height,
        drift: Math.abs(baseline(key) - sentence.getBoundingClientRect().top - (baseline(plain) - plain.getBoundingClientRect().top)),
      };
      plain.remove();
      sentence.remove();
      return result;
    });
    expect(result.sentence).toBe(result.plain);
    expect(result.drift).toBeLessThanOrEqual(1);
  });
});

test("a menu entry with keys shows its shortcut as keycaps after its words", async () => {
  await withPage(async (page) => {
    await page.getByRole("button", { name: "Aktionen" }).click();
    const entry = page.getByRole("menuitem", { name: /Duplizieren/ });
    await entry.waitFor({ state: "visible" });
    // the page names no keyboard: the other keyboards' caps, whatever the browser runs on
    expect(await entry.locator(".k2-kbd-key:visible").allTextContents()).toEqual(["Strg", "D"]);
    const order = await entry.evaluate((item) => {
      const label = item.querySelector(".k2-mi-label")?.getBoundingClientRect();
      const kbd = item.querySelector(".k2-kbd")?.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      if (!label || !kbd) throw new Error("Expected the entry's words and keycaps");
      // an empty inline-block's bottom edge is the baseline of the line it stands in
      const baseline = (host: Element) => {
        const probe = document.createElement("span");
        probe.style.cssText = "display: inline-block; width: 0; height: 0";
        host.append(probe);
        const at = probe.getBoundingClientRect().bottom;
        probe.remove();
        return at;
      };
      const words = item.querySelector(".k2-mi-label")!;
      const key = item.querySelector(".k2-kbd-key:not(:is([data-k2-kbd-apple] *))")!;
      return {
        after: kbd.left - label.right,
        inside: kbd.right <= box.right + 0.5,
        centre: Math.abs(kbd.top + kbd.height / 2 - (box.top + box.height / 2)),
        drift: Math.abs(baseline(key) - baseline(words)),
        taller: kbd.height - Number.parseFloat(getComputedStyle(words).lineHeight),
      };
    });
    expect(order.after).toBeGreaterThan(0);
    expect(order.inside).toBe(true);
    expect(order.centre).toBeLessThanOrEqual(1);
    expect(order.drift).toBeLessThanOrEqual(1);
    expect(order.taller).toBeLessThanOrEqual(0);
  });
});

for (const width of [1440, 390])
  test(`layout at ${width} px: edges, lines, type roles and grips hold with keycaps`, async () => {
    await withPage(async (page) => {
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    }, width);
  });

// The markup is the same on every device; `keyboardPlatformScript` in the head names an Apple device on <html> before the
// first paint, and CSS shows that keyboard's caps. An island renders again over the server's markup (it does not
// hydrate): its first render shows what the server sent, in a Mac browser too, and the keys are heard once.
const everyCap = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll(".k2-row")].map((row) => ({
      row: row.querySelector(".k2-row-title")?.textContent,
      caps: [...row.querySelectorAll(".k2-kbd-key")]
        .filter((cap) => cap.getClientRects().length > 0)
        .map((cap) => {
          const box = cap.getBoundingClientRect();
          return { text: cap.textContent, left: box.left, top: box.top, width: box.width, height: box.height };
        }),
      // what assistive technology hears: only names that are rendered
      heard: [...row.querySelectorAll(".k2-kbd-name")].filter((name) => name.getClientRects().length > 0).map((name) => name.textContent),
    })),
  );
for (const scene of [
  {
    name: "a Mac with the keyboard script",
    head: `<script>${keyboardPlatformScript}</script>`,
    caps: ["⇧", "⌘", "P"],
    heard: "Umschalttaste Befehlstaste P",
  },
  { name: "a Mac on a page without the script", head: "", caps: ["Strg", "Umschalt", "P"], heard: "Steuerung Umschalttaste P" },
])
  test(`${scene.name}: the island's first render shows the server's caps, heard once`, async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    });
    page.setDefaultTimeout(2000);
    const errors = pageErrors(page);
    try {
      // a Mac before any script of the page runs: what the keyboard script, and any detection in the browser, reads
      await page.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel", configurable: true });
        if ("userAgentData" in Navigator.prototype)
          Object.defineProperty(Navigator.prototype, "userAgentData", { get: () => ({ platform: "macOS" }), configurable: true });
      });
      await page.route("https://kbd.test/", (route) => route.fulfill({ contentType: "text/html", body: pageHtml(scene.head) }));
      await page.goto("https://kbd.test/");
      expect(await page.evaluate(() => navigator.platform)).toBe("MacIntel");
      await settled(page);
      const server = await everyCap(page);
      await page.addScriptTag({ content: bundle });
      await page.waitForFunction(() => window.__mounted === true);
      await settled(page);
      const island = await everyCap(page);
      const commands = server.find((row) => row.row === "Befehle");
      expect(commands?.caps.map((cap) => cap.text)).toEqual(scene.caps);
      expect(commands?.heard).toEqual([scene.heard]);
      expect(island).toEqual(server);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
