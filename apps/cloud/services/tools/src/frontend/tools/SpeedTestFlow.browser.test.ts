import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { appHostCss } from "../../../../../../../packages/ui/test/app-host-fixture";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { buildHarness } from "./image-intake/browser-harness";

// The speed test of Tools on v2 (the shared `@k2b/speedtest/pane`, drawn as its approved mockup, in the Tools frame),
// driven by the real engine against deterministic network fixtures and a test clock.
type Browser = Awaited<ReturnType<typeof launchBrowser>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;

beforeAll(async () => {
  const harness = await buildHarness(new URL("./SpeedTestFlow.browser-harness.tsx", import.meta.url));
  const styles = await appHostCss(resolve(import.meta.dir, "../../styles/app.css"));
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/styles.css") return new Response(styles, { headers: { "Content-Type": "text/css" } });
      if (url.pathname === "/entry.js")
        return new Response(harness, { headers: { "Content-Type": "application/javascript; charset=utf-8" } });
      return new Response(
        `<!doctype html><html lang="de" class="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/styles.css"></head><body class="k2b-ui" style="margin:0;height:100vh"><div id="app" class="k2-ui" data-k2-host-navigation style="display:flex;height:100%"></div><script src="/entry.js"></script></body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser();
}, 90_000);

afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
});

const open = async (scenario: string, width = 390, lang = "de") => {
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  await page.clock.install({ time: new Date("2026-11-07T12:00:00Z") });
  // The test's clock moves only with `runFor`. Left running, a slow machine finishes a measurement before the test looks.
  await page.clock.pauseAt(new Date("2026-11-07T12:00:01Z"));
  await page.goto(`${server.url.href}?scenario=${scenario}&lang=${lang}`);
  await page.locator('[data-k2-part="Pane"]').first().waitFor();
  return page;
};

const lead = (page: Page) => page.locator(".spd-lead").textContent();
/** The reason of a failure, a limit or a switch, above the measurement. */
const notice = (page: Page) => page.locator('[data-k2-part="Notice"]');
const course = (page: Page) => page.locator(".spd-course");
const terminal = (page: Page) => page.getByRole("group", { name: "Messfortschritt", exact: true });
const start = (page: Page) => page.getByRole("button", { name: /^(Test starten|Erneut testen|Stoppen)$/ });
const figureValues = (page: Page) => page.locator(".spd-figs dd").allTextContents();

/** Every region keeps its place and size while the measurement runs, stops or ends. */
const geometry = async (page: Page) => {
  await settled(page);
  return page.evaluate(() =>
    [".spd-line", ".spd-gauge", ".spd-figs", ".spd-course", ".k2-codeline[data-terminal]"].flatMap((selector) =>
      [...document.querySelectorAll(selector)].map((node) => {
        const rect = node.getBoundingClientRect();
        return { selector, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      }),
    ),
  );
};

/** Four figures, each with one value and its unit, none cut. */
const expectResultHierarchy = async (page: Page) => {
  const view = await page.evaluate(() => ({
    labels: [...document.querySelectorAll(".spd-figs dt")].map((node) => node.textContent?.trim()),
    values: [...document.querySelectorAll<HTMLElement>(".spd-figs dd")].map((node) => ({
      text: node.textContent?.trim(),
      clipped: node.scrollWidth > node.clientWidth + 1,
    })),
  }));
  expect(view.labels).toEqual(["Download", "Upload", "Ping", "Latenz unter Last"]);
  for (const value of view.values) {
    expect(value.clipped).toBe(false);
    expect(value.text).toMatch(/\d (Mbit\/s|ms)$/);
  }
};

/** Measured windows end where they were measured: lines that go forward, no zero, the ramp-up before them and thinner. */
const expectCleanHistory = async (page: Page) => {
  const result = await course(page).evaluate((chart) => {
    // the points a curve runs through: where it starts, and where each of its parts ends
    const points = (selector: string) =>
      [...chart.querySelectorAll<SVGPathElement>(selector)].flatMap((line) =>
        (line.getAttribute("d") ?? "")
          .split(/(?=C)/)
          .map((part) => part.slice(1).trim().split(" ").slice(-2).map(Number) as [number, number]),
      );
    const stroke = (selector: string) => parseFloat(getComputedStyle(chart.querySelector(selector)!).strokeWidth);
    return {
      download: points(".spd-down"),
      upload: points(".spd-up"),
      ramp: points(".spd-ramp"),
      measured: stroke(".spd-down"),
      rampStroke: stroke(".spd-ramp"),
    };
  });
  for (const series of [result.download, result.upload]) {
    expect(series.length).toBeGreaterThan(2);
    // the bottom line of the plot is y 150: a value of 0 would lie on it
    expect(series.every(([, y]) => y < 150)).toBe(true);
    for (let index = 1; index < series.length; index++) expect(series[index]![0]).toBeGreaterThan(series[index - 1]![0]);
  }
  expect(result.ramp.length).toBeGreaterThan(0);
  expect(Math.min(...result.download.map(([x]) => x))).toBeGreaterThan(Math.min(...result.ramp.map(([x]) => x)));
  // the ramp-up joins the measured part without a gap: the measured line starts where the ramp-up ends
  expect(result.ramp).toContainEqual(result.download[0]!);
  // the ramp-up is no part of the result: strictly thinner than the measured lines
  expect(result.rampStroke).toBeLessThan(result.measured);
};

/** The end of the time axis in seconds, as its label says. */
const axisEnd = (page: Page) =>
  course(page)
    .locator(".spd-axis span")
    .last()
    .evaluate((label) => Number((label.textContent ?? "").replace(" s", "").replace(",", ".")));

test("the durations read in full in German and English, on a phone and a wide page", async () => {
  for (const [lang, width] of [
    ["de", 390],
    ["en", 390],
    ["de", 1440],
    ["en", 1440],
  ] as const) {
    const page = await open("idle", width, lang);
    try {
      const options = await page.locator(".spd-meas .k2-seg-item").evaluateAll((nodes) =>
        nodes.map((node) => ({
          text: node.textContent?.trim(),
          clipped: [node, ...node.querySelectorAll(".k2-seg-label")].some((part) => part.scrollWidth > part.clientWidth + 1),
        })),
      );
      expect(options).toEqual(
        (lang === "de" ? ["Schnell · 14 s", "Genau · 29 s"] : ["Quick · 14 s", "Accurate · 29 s"]).map((text) => ({
          text,
          clipped: false,
        })),
      );
      // the two durations stand on one line, as one quiet control
      const row = await page.locator('.spd-meas [data-k2-part="SegmentedControl"]').evaluate((node) => ({
        lines: new Set([...node.querySelectorAll(".k2-seg-item")].map((item) => Math.round(item.getBoundingClientRect().top))).size,
        height: node.getBoundingClientRect().height,
      }));
      expect(row.lines).toBe(1);
      expect(row.height).toBeLessThan(48);
    } finally {
      await page.close();
    }
  }
}, 45_000);

test("a run keeps every region in place, counts down, copies JSON and stops cleanly", async () => {
  for (const width of [1440, 390]) {
    const page = await open("idle", width);
    const errors = pageErrors(page);
    try {
      const initial = await geometry(page);
      expect(await lead(page)).toBe("Bereit zur Messung");
      await page.getByRole("button", { name: "Test starten", exact: true }).click();
      // The download starts after nine pings of 12 ms. Its curve has a first line when it has two values, 1 s into the
      // download, and its ramp-up lasts 1.5 s. 1.375 s after the start is between the two.
      await page.clock.runFor(1_375);
      await settled(page);
      expect(await lead(page)).toMatch(/noch <\d+ s/);
      expect(await terminal(page).textContent()).toMatch(/noch <\d+ s/);
      expect(await geometry(page)).toEqual(initial);
      // the ramp-up is excluded from the result and stays neutral: a grey of the page, never a series colour
      const colours = await course(page).evaluate((chart) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--k2-n400)";
        chart.append(probe);
        const neutral = getComputedStyle(probe).color;
        probe.remove();
        const stroke = (selector: string) => {
          const line = chart.querySelector(selector);
          return line ? getComputedStyle(line).stroke : null;
        };
        return { neutral, ramp: stroke(".spd-ramp"), download: stroke(".spd-down") };
      });
      expect(colours.ramp).toBe(colours.neutral);
      expect(colours.download).not.toBe(colours.neutral);
      // the arc takes the app's colour from its token, as the shell sets it
      const arc = await page.evaluate(() => {
        document.getElementById("app")!.style.setProperty("--k2-app", "#c2410c");
        return getComputedStyle(document.querySelector(".spd-gauge .spd-arc")!).stroke;
      });
      expect(arc).toBe("rgb(194, 65, 12)");
      await page.clock.runFor(14_000);
      await settled(page);
      expect(await lead(page)).toMatch(/^Fertig nach/);
      expect(await geometry(page)).toEqual(initial);
      await expectResultHierarchy(page);
      await expectCleanHistory(page);
      // no result stays in the gauge: it is back at zero and says that the test is done
      expect(await page.locator(".spd-gauge .spd-arc").count()).toBe(0);
      expect(await page.locator(".spd-gauge text").allTextContents()).toEqual(["0", "Fertig"]);
      // the download line takes the app's colour too, the upload stays dashed
      const appColours = await page.evaluate(() => {
        const stroke = (selector: string) => getComputedStyle(document.querySelector(selector)!);
        return { download: stroke(".spd-down").stroke, upload: stroke(".spd-up").strokeDasharray };
      });
      expect({ download: appColours.download, dashed: appColours.upload !== "none" }).toEqual({
        download: "rgb(194, 65, 12)",
        dashed: true,
      });
      // the reading is the page's figure: large in the gauge, its label readable
      const gaugeFonts = await page.locator(".spd-gauge").evaluate((element) =>
        [...element.querySelectorAll<SVGTextElement>("text")].map((text) => ({
          value: text.classList.contains("spd-value"),
          pixels: parseFloat(getComputedStyle(text).fontSize) * (text.getScreenCTM()?.a ?? 0),
        })),
      );
      expect(gaugeFonts.every((font) => font.pixels >= (font.value ? 40 : 12))).toBe(true);
      await page.getByRole("button", { name: "--json", exact: true }).click();
      expect(await terminal(page).textContent()).toContain('"loaded_latency_ms"');
      expect(await page.getByRole("button", { name: "Ergebnis kopieren", exact: true }).isEnabled()).toBe(true);
      await page.getByRole("button", { name: "Fortschritt", exact: true }).click();
      await page.getByRole("button", { name: "Erneut testen", exact: true }).click();
      await page.clock.runFor(250);
      await page.getByRole("button", { name: "Stoppen", exact: true }).click();
      await page.clock.runFor(250);
      await settled(page);
      // a stop the person chose moves nothing: the statement says it, the terminal says how to go on
      expect(await lead(page)).toBe("Abgebrochen");
      expect(await notice(page).count()).toBe(0);
      expect(await terminal(page).textContent()).toContain("Messung gestoppt. Du kannst sie erneut starten.");
      expect(await geometry(page)).toEqual(initial);
      expect((await figureValues(page))[0]).toBe("— Mbit/s");
      // the gauge forgets the stopped run: no arc, no figure of it
      expect(await page.locator(".spd-gauge .spd-arc").count()).toBe(0);
      expect(await page.locator(".spd-gauge .spd-value").textContent()).toBe("—");
      expect(await terminal(page).textContent()).toContain("Download: — Mbit/s");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }
}, 60_000);

test("on a phone the time left and the stop stand whole beside the longest phase, in German and English", async () => {
  for (const [lang, phase, stop] of [
    ["de", "Upload wird gemessen", "Stoppen"],
    ["en", "Measuring upload", "Stop"],
  ] as const) {
    const page = await open("idle", 390, lang);
    try {
      await page.getByRole("button", { name: lang === "de" ? "Test starten" : "Start test", exact: true }).click();
      for (let step = 0; step < 40 && !((await lead(page)) ?? "").includes(phase); step++) await page.clock.runFor(250);
      await settled(page);
      const line = await page.evaluate((name) => {
        const inside = (element: Element | null) => {
          if (!element) return false;
          const rect = element.getBoundingClientRect();
          const box = document.querySelector(".spd-line")!.getBoundingClientRect();
          return rect.width > 0 && rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5 && rect.right <= innerWidth + 0.5;
        };
        const left = document.querySelector<HTMLElement>(".spd-left");
        const button = [...document.querySelectorAll("button")].find((each) => each.textContent?.trim() === name) ?? null;
        return {
          left: left?.textContent?.replace(/^\s*·\s*/, ""),
          leftWhole: inside(left) && (left?.scrollWidth ?? 1) <= (left?.clientWidth ?? 0) + 1,
          buttonWhole: inside(button),
        };
      }, stop);
      expect({ lang, ...line, left: /<\d+ ?s\b/.test(line.left ?? "") }).toEqual({ lang, left: true, leftWhole: true, buttonWhole: true });
      // the gauge stays at zero and names the phase until its first value
      const gauge = await page.locator(".spd-gauge").evaluate((element) => ({
        value: element.querySelector(".spd-value")?.textContent,
        label: element.querySelector(".spd-unit")?.textContent,
      }));
      expect({
        lang,
        label: gauge.label === phase || gauge.label === "Upload · Mbit/s",
        value: /\d/.test(gauge.value ?? ""),
      }).toEqual({
        lang,
        label: true,
        value: true,
      });
      // after the run the statement stands whole too: the server is what gives way
      await page.clock.runFor(14_000);
      await settled(page);
      const done = await page.locator(".spd-phase").evaluate((node) => ({
        text: node.textContent,
        whole: node.scrollWidth <= node.clientWidth + 1,
      }));
      expect({ lang, whole: done.whole, done: /\d s$/.test(done.text ?? "") }).toEqual({ lang, whole: true, done: true });
    } finally {
      await page.close();
    }
  }
}, 45_000);

test("offline, disabled, network failure, retry and the test limit say why and the start recovers", async () => {
  for (const scenario of ["offline", "disabled", "error", "retry", "429"]) {
    const page = await open(scenario);
    try {
      await page.clock.runFor(1_000);
      await settled(page);
      // the reason stands in a notice above the measurement; only a failed measurement is wrong, the test limit is a wait
      const text = (await notice(page).textContent())!;
      expect(text.length).toBeGreaterThan(15);
      if (scenario === "offline") expect(text).toContain("Du bist offline. Verbinde dich und versuche es erneut.");
      if (scenario === "disabled") expect(text).toContain("Der Betreiber hat Speedtests für diese Cloud-Installation deaktiviert.");
      expect({ scenario, wrong: await page.locator('[data-k2-part="Notice"][data-tone="bad"]').count() }).toEqual({
        scenario,
        wrong: scenario === "error" || scenario === "retry" ? 1 : 0,
      });
      const button = start(page);
      if (["offline", "disabled", "429"].includes(scenario)) expect(await button.isDisabled()).toBe(true);
      else expect(await button.isEnabled()).toBe(true);
      if (scenario === "429") {
        expect(text).toContain("Testlimit erreicht");
        expect(await course(page).locator(".spd-empty").count()).toBe(1);
        expect((await figureValues(page))[0]).toBe("— Mbit/s");
        await page.clock.runFor(3_000);
        expect(await button.isEnabled()).toBe(true);
      }
      if (scenario === "disabled" || scenario === "offline") expect(await terminal(page).textContent()).not.toContain("Bereit zur Messung");
      if (scenario === "retry") {
        await button.click();
        await page.clock.runFor(1_000);
        expect(await lead(page)).toContain("Download wird gemessen");
      }
    } finally {
      await page.close();
    }
  }
}, 45_000);

test("a finished test fits its actual time span and leaves the whole result in the terminal", async () => {
  for (const width of [1440, 390]) {
    const page = await open("idle", width);
    try {
      const initial = await geometry(page);
      await page.getByRole("button", { name: "Test starten", exact: true }).click();
      await page.clock.runFor(2_000);
      await settled(page);
      expect(await axisEnd(page)).toBe(14);
      await page.clock.runFor(13_000);
      await settled(page);
      expect(await lead(page)).toMatch(/^Fertig nach/);
      expect(await geometry(page)).toEqual(initial);
      const end = await axisEnd(page);
      expect(end).toBeLessThan(14);
      // the axis names where it starts and where it ends, both whole inside the course
      const labels = await course(page)
        .locator(".spd-axis span")
        .evaluateAll((spans) => {
          const box = spans[0]!.closest(".spd-course")!.getBoundingClientRect();
          return spans.map((span, index) => {
            const rect = span.getBoundingClientRect();
            return {
              inside: rect.left >= box.left && rect.right <= box.right,
              separate: index === 0 || rect.left >= spans[index - 1]!.getBoundingClientRect().right,
            };
          });
        });
      expect(labels.length).toBe(2);
      expect(labels.every((label) => label.inside && label.separate)).toBe(true);
      const output = await terminal(page).evaluate((node) => ({
        horizontalOverflow: node.scrollWidth > node.clientWidth,
        text: node.textContent,
      }));
      expect(output.horizontalOverflow).toBe(false);
      expect(output.text).toContain("Fertig nach");
      await page.getByRole("button", { name: "--json", exact: true }).click();
      const duration = await terminal(page).evaluate((node) => {
        const text = node.textContent!;
        return JSON.parse(text.slice(text.indexOf("{\n"))).duration_ms / 1_000;
      });
      expect(Math.abs(end - duration)).toBeLessThanOrEqual(0.05);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await page.close();
    }
  }
}, 45_000);

test("delayed browser callbacks end in a named failure without a page error", async () => {
  const page = await open("delayed");
  const errors = pageErrors(page);
  try {
    await page.clock.runFor(15_000);
    expect(await notice(page).textContent()).toContain("Der Server antwortet zu langsam. Versuche es erneut.");
    expect(await notice(page).count()).toBe(1);
    expect(await page.getByRole("button", { name: "Ergebnis kopieren", exact: true }).isDisabled()).toBe(true);
    expect(errors).toEqual([]);
    expect(await course(page).locator("svg").count()).toBe(1);
  } finally {
    await page.close();
  }
}, 30_000);

test("the check of the result keeps the countdown and the regions; the terminal starts with the Cloud CLI", async () => {
  const page = await open("verify");
  try {
    const initial = await geometry(page);
    expect(await terminal(page).textContent()).toContain("cld tools speedtest --server 'https://speedtest.k2b.dev' --mode quick");
    await page.clock.runFor(7_750);
    await settled(page);
    expect(await lead(page)).toContain("Ergebnis wird geprüft");
    expect(await lead(page)).toMatch(/noch <[1-9]\d* s/);
    expect(await geometry(page)).toEqual(initial);
    await page.evaluate(() => (Reflect.get(globalThis, "answerCheck") as () => void)());
    await page.clock.runFor(2_000);
    await settled(page);
    expect(await lead(page)).toMatch(/^Fertig nach/);
    expect(await page.getByRole("button", { name: "Ergebnis kopieren", exact: true }).isEnabled()).toBe(true);
  } finally {
    await page.close();
  }
}, 30_000);

/** The page's clipboard: one that takes the text, or one that refuses it. */
const clipboard = (page: Page, works: boolean) =>
  page.evaluate((works) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          if (!works) throw new Error("denied");
        },
      },
    });
  }, works);

test("a copy of the command answers in the notice as a copy of the result does: its help when it fails, gone when it works", async () => {
  const page = await open("idle", 1440);
  const errors = pageErrors(page);
  try {
    const help = () => notice(page).filter({ hasText: "markiere den Text im Terminal" }).count();
    const command = page.getByRole("button", { name: "Kopieren: Befehl", exact: true });
    // a failed copy of the command shows the help to select the text by hand
    await clipboard(page, false);
    await command.click();
    await notice(page).filter({ hasText: "markiere den Text im Terminal" }).waitFor();
    expect(await help()).toBe(1);
    // a copy of the command that works takes it away
    await clipboard(page, true);
    // the button shows what came of the copy for two seconds (the page's clock is the test's)
    await page.clock.runFor(2_100);
    await page.getByRole("button", { name: "Kopieren: Befehl", exact: true }).click();
    await notice(page).filter({ hasText: "markiere den Text im Terminal" }).waitFor({ state: "detached" });
    expect(await help()).toBe(0);
    // after a finished run: a failed copy of the result, then a copy of the command that works
    await page.getByRole("button", { name: "Test starten", exact: true }).click();
    await page.clock.runFor(15_000);
    await settled(page);
    await clipboard(page, false);
    await page.getByRole("button", { name: "Ergebnis kopieren", exact: true }).click();
    await notice(page).filter({ hasText: "markiere den Text im Terminal" }).waitFor();
    await clipboard(page, true);
    await page.getByRole("button", { name: "Kopieren: Befehl", exact: true }).click();
    await notice(page).filter({ hasText: "markiere den Text im Terminal" }).waitFor({ state: "detached" });
    expect(await help()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 45_000);
