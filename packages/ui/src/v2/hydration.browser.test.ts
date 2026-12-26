import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { shippedV2Sheet } from "../../scripts/v2-island-css";
import { launchBrowser, launchHookMs, pageErrors, settled, waitInPage } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-hydration.client";
import type {} from "../../test/v2-hydration-twice";
import { measureV2Layout } from "./testing";
import { heights, textEdge } from "./tokens";

// The primitives rendered on the server and hydrated in the browser, as a page with islands that hydrate would: the
// development build of Solid throws on a node the server did not send, so a mismatch fails here. The fixture
// (test/v2-hydration.fixture.tsx) holds the cases of the review of #4058.

const here = import.meta.dir;
const css = shippedV2Sheet(resolve(here, "../.."));
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; padding: 8px; } .ti { display: inline-block; width: 1em; height: 1em; }";
const bundle = bundleV2Entry;

type Server = { html: string; script: string; made: { cells: number; probe: number } };

const now = new Date("2026-12-31T23:30:00Z");

let browser: Browser;
let client: string;
let server: Server;
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-hydration-"));
beforeAll(async () => {
  const serverCode = await bundle("v2-hydration.server.tsx", "ssr");
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, serverCode);
  const { render }: { render: () => Server } = await import(serverFile);
  // one instant on both sides, the last half hour of 2026 in UTC and already 1 January 2027 in Berlin
  setSystemTime(now);
  server = render();
  setSystemTime();
  [client, browser] = await Promise.all([bundle("v2-hydration.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

/**
 * `fallback`: the browser sizes no text field to its words (`field-sizing` off, as in browsers without it), so the
 * page's own sizing runs. `beforeClient` reads the page as the server sent it, before the client starts.
 */
type PageOptions = { fallback?: boolean; beforeClient?: (page: Page) => Promise<void> };

const withPage = async (run: (page: Page) => Promise<void>, width = 1440, options: PageOptions = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, timezoneId: "Europe/Berlin" });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  const consoleErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${server.script}<style>${css}</style><style>${testCss}</style>${options.fallback ? "<style>.k2-ui textarea { field-sizing: fixed !important; }</style>" : ""}</head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await options.beforeClient?.(page);
    // without field-sizing, the page asks the browser and hears no (an init script does not reach a page set by
    // `setContent`, so the answer is set here, before the client starts)
    if (options.fallback)
      await page.evaluate(() => {
        const supports = CSS.supports.bind(CSS);
        CSS.supports = ((...query: [string, string?]) =>
          query[0] === "field-sizing"
            ? false
            : query.length === 2
              ? supports(query[0], query[1]!)
              : supports(query[0])) as typeof CSS.supports;
      });
    // what the server sent, kept to compare with the page once it is live
    await page.evaluate(() => {
      window.__k2Sent = document.getElementById("root")!.cloneNode(true);
    });
    // the browser stands on the same instant as the server (only `Date`; timers and frames stay real)
    await page.evaluate((at) => {
      const RealDate = Date;
      const offset = at - RealDate.now(); // real clock: the page's distance to the pinned instant
      class PinnedDate extends RealDate {
        constructor(...args: ConstructorParameters<DateConstructor> | []) {
          if (args.length === 0)
            super(RealDate.now() + offset); // real clock: flows from the pinned instant
          else super(...(args as ConstructorParameters<DateConstructor>));
        }
        static override now() {
          return RealDate.now() + offset; // real clock: flows from the pinned instant
        }
      }
      globalThis.Date = PinnedDate as DateConstructor;
    }, now.getTime());
    await page.addScriptTag({ content: client });
    await waitInPage(
      page,
      "the page did not hydrate",
      () => window.__k2Hydrated === true,
      () => [...errors, ...consoleErrors],
    );
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("hydration: the live page is what the server sent, in elements, texts and attributes", async () => {
  await withPage(async (page) => {
    expect(await page.evaluate(sentVsLive)).toEqual([]);
  });
});

test("hydration: nav hint ids, descriptions and geometry agree with the server", async () => {
  const read = (page: Page) =>
    page.locator(".k2-ni[data-hint]").evaluateAll((items) =>
      items.map((item) => {
        const id = item.getAttribute("aria-describedby");
        const hint = id && document.getElementById(id);
        const box = item.getBoundingClientRect();
        return { id, description: hint ? hint.textContent : null, height: box.height, top: box.top };
      }),
    );
  let sent: Awaited<ReturnType<typeof read>> = [];
  await withPage(
    async (page) => {
      const live = await read(page);
      expect(live).toHaveLength(2);
      expect(live.every((item) => item.id && item.description)).toBe(true);
      expect(live).toEqual(sent);
    },
    1440,
    {
      beforeClient: async (page) => {
        sent = await read(page);
      },
    },
  );
});

test("hydration: the short weekday is present before the browser mounts and stays the same", async () => {
  const due = (page: Page) => page.locator('[data-k2-part="DateInput"]:has(input[name="due"]) > span[id]').innerText();
  let sent = "";
  await withPage(
    async (page) => {
      expect(sent).toBe("Di.,");
      expect(await due(page)).toBe(sent);
      expect(await page.locator('input[name="due"]').inputValue()).toBe("2026-12-15");
    },
    390,
    {
      beforeClient: async (page) => {
        sent = await due(page);
      },
    },
  );
});

test("hydration: a DateInput reads “heute” in its own time zone on the server and in the browser alike", async () => {
  // a server in UTC would say 31 December, a browser in Berlin 1 January: `timeZone` gives both the same day
  expect(server.html).toContain('name="since" value="2027-01-01"');
  await withPage(async (page) => {
    expect(await page.locator('input[name="since"]').inputValue()).toBe("2027-01-01");
  });
});

test("red: a component that reads a prop holding JSX twice fails to hydrate, so the test above would see it", async () => {
  const serverFile = resolve(temp, "twice.js");
  await Bun.write(serverFile, await bundle("v2-hydration-twice.tsx", "ssr"));
  const { render }: { render: () => { html: string; script: string } } = await import(serverFile);
  const sent = render();
  const page = await browser.newPage();
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(`<!doctype html><html><head>${sent.script}</head><body><div id="twice">${sent.html}</div></body></html>`);
    await page.addScriptTag({ content: await bundle("v2-hydration-twice.tsx", "dom") }).catch(() => undefined);
    await page.waitForFunction(() => window.__k2TwiceDone === true);
    expect(errors.some((error) => error.includes("Hydration Mismatch"))).toBe(true);
    errors.length = 0;
  } finally {
    await page.close();
  }
});

test("the comparison of sent and live pages finds a changed attribute and a changed text", async () => {
  await withPage(async (page) => {
    await page.evaluate(() => {
      document.querySelector(".k2-field-label")!.setAttribute("data-probe", "changed");
      const title = document.querySelector(".k2-row-title")!.firstChild!;
      title.textContent = `${title.textContent} (neu)`;
    });
    const found = await page.evaluate(sentVsLive);
    expect(found.some((line) => line.includes("[data-probe]"))).toBe(true);
    expect(found.some((line) => line.includes("(neu)"))).toBe(true);
  });
});

test("a box set for some of a group is the browser's third state", async () => {
  await withPage(async (page) => {
    expect(
      await page
        .getByRole("checkbox", { name: "Einige Positionen" })
        .evaluate((input) => input instanceof HTMLInputElement && input.indeterminate),
    ).toBe(true);
    expect(await page.getByRole("checkbox", { name: "Einige Positionen" }).getAttribute("aria-checked")).toBeNull();
  });
});

test("hydration: the browser finds every node the server sent, and every name points at an element", async () => {
  await withPage(async (page) => {
    const names = await page.evaluate(() => {
      const missing: string[] = [];
      for (const label of document.querySelectorAll("label[for]")) {
        const target = document.getElementById(label.getAttribute("for") ?? "");
        if (!target || !["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) missing.push(`label for=${label.getAttribute("for")}`);
      }
      for (const attribute of ["aria-labelledby", "aria-describedby"])
        for (const element of document.querySelectorAll(`[${attribute}]`))
          for (const id of element.getAttribute(attribute)!.split(/\s+/))
            if (!document.getElementById(id)) missing.push(`${attribute}=${id}`);
      return missing;
    });
    expect(names).toEqual([]);
  });
});

test("every cell and every field is made once, on the server and in the browser; a group head stands in both places", async () => {
  // 2 rows × 3 columns
  expect(server.made).toEqual({ cells: 6, probe: 1 });
  await withPage(async (page) => {
    expect(await page.evaluate(() => globalThis.__k2Made)).toEqual({ cells: 6, probe: 1 });
    // the head of each group is in the table and in the phone list, each its own
    expect(await page.locator(".k2-table tr[data-group] .k2-chip").allTextContents()).toEqual(["Offen", "Erledigt"]);
    expect(await page.locator(".k2-table-phone .k2-bar .k2-chip").allTextContents()).toEqual(["Offen", "Erledigt"]);
  });
});

test("an entry that opens something holds no control inside a control, and each control keeps its target", async () => {
  await withPage(async (page) => {
    expect(await page.locator(":is(a, button) :is(a, button)").count()).toBe(0);
    expect(await page.locator('[role="listitem"]:not(div)').count()).toBe(0);
    const hash = () => page.evaluate(() => location.hash);
    const row = page.locator('.k2-row:has-text("Holzwerk Brandt")');
    // the empty middle of the row opens it
    const box = (await row.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2);
    expect(await hash()).toBe("#holzwerk");
    await row.getByRole("link", { name: "AN-4471" }).click();
    expect(await hash()).toBe("#angebot");
    await row.getByRole("button", { name: "Mehr zu Holzwerk" }).click();
    expect(await hash()).toBe("#angebot");
    await page.getByText("Geöffnet: mehr").waitFor();
    await page.getByRole("button", { name: "Jonas Hartwig", exact: true }).click();
    await page.getByText("Geöffnet: jonas").waitFor();
    // the row's deed is named by its words and then the row's title
    await page.getByRole("button", { name: "Annehmen Jonas Hartwig", exact: true }).click();
    await page.getByText("Geöffnet: annehmen").waitFor();
    // a digest entry and a table row open from anywhere on them, their own links stay theirs
    // a link in the title of a row stays its own; the row is opened by the element named by that title
    const entries = page.getByRole("list", { name: "Einträge" });
    await entries.getByRole("link", { name: "EL-2611", exact: true }).click();
    expect(await hash()).toBe("#einlieferung");
    expect(await entries.getByRole("link", { name: "Einlieferung EL-2611" }).getAttribute("href")).toBe("#zeile");
    await page.locator('[data-k2-part="Digest.Entry"]').getByRole("link", { name: "Q-21" }).click();
    expect(await hash()).toBe("#quittung");
    await page.locator(".k2-table td", { hasText: "617,00 €" }).click();
    expect(await hash()).toBe("#AU-2");
  });
});

test("a pane that comes and goes takes its seam with it", async () => {
  await withPage(async (page) => {
    // the seams between panes: the one after the last pane is hidden and has no grip
    const seams = () => page.locator(".k2-split > .k2-seam:visible").count();
    const grips = () => page.locator(".k2-split > .k2-seam > .k2-grip").count();
    expect([await seams(), await grips()]).toEqual([2, 2]);
    await page.getByRole("button", { name: "Info", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector('[aria-label="Info"].k2-pane'));
    expect([await seams(), await grips()]).toEqual([1, 1]);
    await page.getByRole("button", { name: "Info", exact: true }).click();
    await page.locator('.k2-pane[aria-label="Info"]').waitFor();
    expect([await seams(), await grips()]).toEqual([2, 2]);
  });
});

test("fields: one control is labelled, a field of choices is a named group, a message is read only when there is one", async () => {
  await withPage(async (page) => {
    expect(await page.getByRole("group", { name: "Übergabe" }).count()).toBe(1);
    expect(await page.getByRole("radiogroup", { name: "Übergabe" }).count()).toBe(1);
    expect(
      await page.getByRole("group", { name: "Benachrichtigung" }).getByRole("checkbox", { name: "Kunde benachrichtigen" }).count(),
    ).toBe(1);
    expect(await page.getByRole("textbox", { name: "Ansprechperson" }).getAttribute("aria-describedby")).toBeNull();
    expect(await page.getByRole("combobox", { name: "Art" }).getAttribute("aria-describedby")).not.toBeNull();
  });
});

test("a multi-line field shows its value in what the server sent, and keeps what is typed after hydration", async () => {
  await withPage(async (page) => {
    const note = page.getByRole("textbox", { name: "Notiz" });
    // the text the browser parsed from the server's markup, before the client ran (#4148)
    expect(
      await page.evaluate(() => (window.__k2Sent instanceof Element ? window.__k2Sent.querySelector("textarea")?.value : undefined)),
    ).toBe("\nZwei Zeilen\nzum Aufbau");
    expect(await note.inputValue()).toBe("\nZwei Zeilen\nzum Aufbau");
    await note.fill("Neu");
    expect(await note.inputValue()).toBe("Neu");
  });
});

// A browser without `field-sizing` shows a field of several lines as high as its lines from the server's page on, so
// it does not grow when the page comes alive (8 lines: 160 px of text, not 3 lines and then 8).
for (const fallback of [false, true])
  test(`a multi-line field with a long value has its height from the server's page on${fallback ? ", without field-sizing" : ""}`, async () => {
    const height = (page: Page) =>
      page.getByRole("textbox", { name: "Lange Antwort" }).evaluate((area) => Math.round(area.getBoundingClientRect().height));
    let sent = 0;
    await withPage(
      async (page) => {
        expect(await height(page)).toBe(sent);
        expect(sent).toBe(8 * 20);
        // emptied, it shrinks to its 3 rows, although its `value` stays the long one (nothing writes it back)
        await page.getByRole("textbox", { name: "Lange Antwort" }).fill("");
        await settled(page);
        expect(await height(page)).toBe(3 * 20);
        await page.getByRole("textbox", { name: "Lange Antwort" }).fill("Eins\nZwei\nDrei\nVier\nFünf");
        await settled(page);
        expect(await height(page)).toBe(5 * 20);
      },
      1440,
      {
        fallback,
        beforeClient: async (page) => {
          sent = await height(page);
        },
      },
    );
  });

test("controls without a handler keep their own state, and the shape shows it", async () => {
  await withPage(async (page) => {
    const select = page.locator('[data-k2-part="Select"]');
    await select.click();
    await page.locator('.k2-menu[data-listbox] .k2-mi:has-text("Montage")').click();
    await page.locator(".k2-menu[data-listbox]").waitFor({ state: "hidden" });
    expect(await select.locator(".k2-input-value").textContent()).toBe("Montage");
    const check = page.getByRole("checkbox", { name: "Kunde benachrichtigen" });
    await check.check();
    expect(await page.locator('[data-k2-part="Check"] .k2-check').first().getAttribute("data-checked")).toBe("");
    await page.getByText("Abholung").click();
    expect(await page.locator(".k2-radio[data-checked]").count()).toBe(1);
    expect(await page.getByRole("radio", { name: "Abholung" }).isChecked()).toBe(true);
  });
});

// Facts and cells whose values are on their way keep the shape of the loaded ones: labels and hints stay, each value
// is a bar of its line's height, and nothing moves when the values come (#4152).
for (const width of [1440, 390])
  test(`at ${width}: loading facts and cells stand in the shape of the loaded ones`, async () => {
    await withPage(async (page) => {
      const shape = () =>
        page.evaluate(() =>
          [...document.querySelectorAll(".k2-facts, .k2-fact-pair > *, .k2-cells, .k2-cell, .k2-cell > *")].map((element) => {
            const box = element.getBoundingClientRect();
            return [element.className || element.tagName, Math.round(box.top), Math.round(box.left), Math.round(box.height)].join(" ");
          }),
        );
      const loaded = await shape();
      await page.evaluate(() => globalThis.__k2FactsLoading?.(true));
      await settled(page);
      // places and heights, not widths: an inline value's bar is shorter than its words, the line keeps its height
      expect(await shape()).toEqual(loaded);
      const said = await page.evaluate(() => ({
        busy: [...document.querySelectorAll('[aria-busy="true"]')].map((element) => element.className),
        // per value: what assistive technology hears, and whether the value that is there is held unseen
        values: [...document.querySelectorAll(".k2-fact-value, .k2-cell-value")].map((value) => [
          value.querySelector(":scope > .k2-hidden-text")?.textContent,
          value.querySelector(":scope > .k2-held")?.getAttribute("aria-hidden") ?? "no value yet",
        ]),
        labels: [...document.querySelectorAll(".k2-fact-pair > dt, .k2-cell-label")].map((label) => label.textContent?.trim()),
      }));
      expect(said.busy).toEqual(["k2-facts", "k2-facts", "k2-facts", "k2-cell", "k2-cell"]);
      const held = ["Wird geladen...", "true"];
      // "Notiz" has no value yet: a bar of one line
      expect(said.values).toEqual([held, held, held, held, held, ["Wird geladen...", "no value yet"], held, held, held, held, held, held]);
      expect(said.labels).toEqual([
        "Kundennr.",
        "Ort",
        "Anschrift",
        "Schlüssel",
        "Status",
        "Notiz",
        "Stand",
        "Termin",
        "Betrag",
        "Ansprechperson",
        "Offen",
        "Erledigt",
      ]);
      // the value under the bar is not seen
      expect(
        await page.evaluate(() =>
          // a value that is there is held unseen; a value not there yet has nothing to hold
          [...document.querySelectorAll('.k2-held[aria-hidden="true"] *, .k2-held[aria-hidden="true"]')].every(
            (part) => getComputedStyle(part).visibility === "hidden",
          ),
        ),
      ).toBe(true);
      // the copy buttons keep their place, not yet usable
      const copy = page.locator(".k2-fact-pair > dd > .k2-fact-main > .k2-btn");
      expect(await copy.evaluateAll((buttons) => buttons.map((button) => button.matches(":disabled")))).toEqual([true, true]);
      await page.evaluate(() => globalThis.__k2FactsLoading?.(false));
      await settled(page);
      expect(await shape()).toEqual(loaded);
    }, width);
  });

test("facts are pairs of term and value, Markdown in prose runs nothing", async () => {
  await withPage(async (page) => {
    const facts = await page.evaluate(() => {
      const list = document.querySelector("dl.k2-facts")!;
      return [...list.children].map((pair) => `${pair.tagName}:${[...pair.children].map((child) => child.tagName).join(",")}`);
    });
    expect(facts).toEqual(["DIV:DT,DD", "DIV:DT,DD"]);
    // the first list: one value to copy
    expect(await page.locator("dl.k2-facts").first().locator("dd .k2-btn").count()).toBe(1);
    const prose = page.locator('[data-k2-part="Prose"]');
    expect(await prose.locator("script, img, [onerror]").count()).toBe(0);
    expect(await prose.locator('a[href^="javascript"]').count()).toBe(0);
    expect(await page.evaluate(() => "__k2Bad" in window)).toBe(false);
    // images load nothing (their words stay); links lead only to web pages and mail addresses
    expect(await prose.getByText("Pixel").count()).toBe(1);
    expect(await prose.locator("a").evaluateAll((links) => links.map((link) => link.getAttribute("href")))).toEqual([
      "https://example.com",
      "mailto:post@example.com",
    ]);
  });
});

for (const width of [1440, 390]) {
  test(`layout at ${width}: no layout rule broken; a row of two lines with marks stays two lines; a button keeps its width`, async () => {
    await withPage(async (page) => {
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
      const row = page.locator('.k2-row:has-text("Zwei Zeilen")');
      const rowBox = (await row.boundingBox())!;
      // 52, as the mockup draws a row of two lines: the marks open no third line. It is the last row of its list, and a
      // list ends without a line (look rule 4), at every width.
      const line = await row.evaluate((element) => Number.parseFloat(getComputedStyle(element).borderBottomWidth));
      expect(line).toBe(0);
      expect(rowBox.height).toBe(heights.row2 + line);
      // a row of three lines without marks: its third line runs to the end of the row and ends there in "…"
      const third = await page.locator('.k2-row:has-text("Spedition Falk")').evaluate((element) => {
        const l3 = element.querySelector<HTMLElement>(".k2-row-l3")!;
        const end = element.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(element).paddingRight);
        return { end: Math.round(end - l3.getBoundingClientRect().right), cut: getComputedStyle(l3).textOverflow };
      });
      expect(third).toEqual({ end: 0, cut: "ellipsis" });
      const button = (await page.getByRole("button", { name: "Für sich" }).boundingBox())!;
      const pane = (await page.locator('.k2-pane[aria-label="Mitte"]').boundingBox())!;
      expect(button.width).toBeLessThan(160);
      expect(button.x - pane.x).toBe(width < textEdge.phoneBelow ? textEdge.phone : textEdge.wide);
    }, width);
  });
}

test("dark: the three ways in give the same colours, a light island stays light, an accent mixes its ink and tint", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style><style>.probe { background: var(--k2-app-tint); color: var(--k2-app-text); border-color: var(--k2-surface); outline-color: var(--k2-warn-ink); }</style></head><body>
        <div class="dark"><div class="k2-ui" id="page"><i class="probe"></i></div></div>
        <div class="k2-ui dark" id="scope"><i class="probe"></i></div>
        <div class="k2-ui" data-theme="dark" id="attribute"><i class="probe"></i></div>
        <div class="dark"><div class="k2-ui" data-theme="light" id="island"><i class="probe"></i></div></div>
        <div class="dark"><div class="k2-ui" data-theme="light"><div class="k2-ui" id="nested"><i class="probe"></i></div></div></div>
        <div class="k2-ui" id="light"><i class="probe"></i></div>
        <div style="--k2-app: #0f766e"><div class="k2-ui" id="accent"><i class="probe"></i></div><div class="k2-ui dark" id="accent-dark"><i class="probe"></i></div></div>
        <div style="--k2-app: #ca8a04; --k2-app-ink: #713f12"><div class="k2-ui" id="readable"><i class="probe"></i></div></div>
      </body></html>`,
    );
    await settled(page);
    const colours = await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll(".probe")].map((probe) => {
          const style = getComputedStyle(probe);
          return [probe.parentElement!.id, [style.backgroundColor, style.color, style.borderTopColor, style.outlineColor].join(" | ")];
        }),
      ),
    );
    expect(colours.scope).toBe(colours.page);
    expect(colours.attribute).toBe(colours.page);
    expect(colours.island).toBe(colours.light);
    // a scope inside a light island stays light, though the page around it is dark
    expect(colours.nested).toBe(colours.light);
    // the platform's readable ink wins over the mix
    expect(colours.readable!.split(" | ")[1]).toBe("rgb(113, 63, 18)");
    expect(colours.page).not.toBe(colours.light);
    // without an app colour the blue of v2 stands; with one, ink and tint follow it in each theme
    expect(colours.light).toContain("rgb(239, 246, 255) | rgb(29, 78, 216)");
    expect(colours.accent).not.toBe(colours.light);
    expect(colours["accent-dark"]).not.toBe(colours.accent);
    expect(colours["accent-dark"]).not.toBe(colours.page);
  } finally {
    await page.close();
  }
});
