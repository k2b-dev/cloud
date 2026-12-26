import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import { launchBrowser, pageErrors, settled } from "../../../../packages/ui/test/browser";
import { type Recording, recordings } from "../test-recordings";

// The v2 measurement on the real public page (production build and server). Only the measurement's network is a
// fixture inside the page: sessions, pings, a download stream and an upload, so a run is the same in every engine and
// takes no real seconds (the page clock runs it).
const root = resolve(import.meta.dir, "../../../..");
let outdir = "";
let origin = "";
let server: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined;
let browser: Awaited<ReturnType<typeof launchBrowser>>;

const removeBuild = async (directory: string): Promise<void> => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await removeBuild(path);
    else await unlink(path);
  }
  await rmdir(directory);
};

beforeAll(async () => {
  outdir = await mkdtemp(join(tmpdir(), "speedtest-pane-"));
  const build = Bun.spawn(["bun", "apps/speedtest/scripts/build.ts", "--outdir", outdir], {
    cwd: root,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([build.exited, new Response(build.stderr).text()]);
  if (code !== 0) throw new Error(`Production build failed: ${stderr}`);
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = reservation.port!;
  await reservation.stop(true);
  origin = `http://127.0.0.1:${port}`;
  server = Bun.spawn(["bun", join(outdir, "server.js")], {
    cwd: outdir,
    env: { ...Bun.env, SPEEDTEST_HOST: "127.0.0.1", SPEEDTEST_PORT: String(port), SPEEDTEST_PUBLIC_URL: origin, SPEEDTEST_UDP_PORT: "" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = server.stdout.getReader();
  const ready = await reader.read();
  reader.releaseLock();
  if (!new TextDecoder().decode(ready.value).includes("Speedtest HTTP listening")) throw new Error("Speedtest server did not start");
  browser = await launchBrowser();
}, 90_000);

afterAll(async () => {
  await browser?.close();
  server?.kill();
  await server?.exited;
  if (outdir) await removeBuild(outdir);
});

type Scenario = "run" | "error" | "budget";

/**
 * The measurement's endpoints inside the page; `error` lets the first ping fail as an unreachable server does, `budget`
 * lets the server report at the end that the test ran into its bandwidth limit.
 */
const network = (scenario: Scenario) => {
  const chunk = new Uint8Array(256 * 1024);
  const aborted = () => new DOMException("Aborted", "AbortError");
  const nativeFetch = globalThis.fetch;
  const fixtureFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin || url.pathname === "/" || url.pathname.startsWith("/_") || url.pathname.startsWith("/assets"))
      return nativeFetch(input, init);
    if (url.pathname === "/session" && init?.method === "POST")
      return Response.json({ token: "00000000-0000-4000-8000-000000000001" }, { status: 201 });
    if (url.pathname === "/session") return Response.json({ limited: scenario === "budget" });
    if (url.pathname === "/session/end") return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/ping")) {
      if (scenario === "error") throw new TypeError("Fixture offline server");
      await new Promise((resolve) => setTimeout(resolve, 12));
      return new Response(null, { status: 204 });
    }
    let sent = 0;
    return new Response(
      new ReadableStream({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 25));
          if (init?.signal?.aborted) return controller.error(aborted());
          if (sent >= 25 * 1024 * 1024) return controller.close();
          controller.enqueue(chunk);
          sent += chunk.byteLength;
        },
      }),
    );
  };
  Object.defineProperty(globalThis, "fetch", { value: fixtureFetch });
  class FixtureXhr {
    upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    withCredentials = false;
    status = 200;
    timer: ReturnType<typeof setInterval> | undefined;
    open() {}
    setRequestHeader() {}
    getResponseHeader() {
      return null;
    }
    send() {
      let loaded = 0;
      this.timer = setInterval(() => {
        loaded += 128 * 1024;
        this.upload.onprogress?.({ loaded });
        if (loaded >= 16 * 1024 * 1024) {
          clearInterval(this.timer);
          this.onload?.();
        }
      }, 25);
    }
    abort() {
      clearInterval(this.timer);
      this.onabort?.();
    }
  }
  Object.defineProperty(globalThis, "XMLHttpRequest", { value: FixtureXhr });
};

const open = async (scenario: Scenario, width: number) => {
  const page = await browser.newPage({ viewport: { width, height: width < 600 ? 844 : 900 }, reducedMotion: "reduce" });
  await page.clock.install({ time: new Date("2026-11-27T12:00:00Z") });
  await page.addInitScript(network, scenario);
  await page.goto(`${origin}/de`);
  await page.locator('[data-k2-part="Workspace"]').waitFor();
  return page;
};

/** Where the parts of the measurement stand: none of them may move while a test runs or ends. */
const geometry = async (page: Awaited<ReturnType<typeof open>>) => {
  await settled(page);
  return page.evaluate(() =>
    [".spd-gauge", ".spd-figs", ".spd-course", ".k2-codeline[data-terminal]", ".spd-run"].map((selector) => {
      const rect = document.querySelector(selector)!.getBoundingClientRect();
      return { selector, x: rect.x + scrollX, y: rect.y + scrollY, width: rect.width, height: rect.height };
    }),
  );
};

for (const width of [1440, 390])
  test(`a run goes from start through the measurement to its result without moving a part at ${width}px`, async () => {
    const page = await open("run", width);
    try {
      const errors = pageErrors(page);
      const initial = await geometry(page);
      await page.getByRole("button", { name: "Test starten", exact: true }).click();
      await page.clock.runFor(1_000);
      await page.getByRole("button", { name: "Stoppen", exact: true }).waitFor();
      expect(await geometry(page)).toEqual(initial);
      await page.clock.runFor(15_000);
      await page.getByRole("button", { name: "Erneut testen", exact: true }).waitFor();
      expect(await geometry(page)).toEqual(initial);
      // the four results stand in the strip, each with its unit
      const values = await page.locator(".spd-figs > div").allTextContents();
      expect(values.join(" | ")).toMatch(/Download.*\d.*Mbit\/s.*Upload.*\d.*Mbit\/s.*Ping.*\d.*ms/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      // a command and the terminal break only between words: no path, address or flag is split over two lines
      const split = await page.evaluate(() => {
        const words = [...document.querySelectorAll<HTMLElement>(".k2-codeline .k2-codeline-word")];
        const loose = [...document.querySelectorAll<HTMLElement>(".k2-codeline .k2-codeline-line")].some((element) =>
          [...element.childNodes].some((node) => node instanceof Text && node.data.trim() !== ""),
        );
        const broken = words.filter(
          (word) => new Set([...word.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top))).size > 1,
        );
        return [...(words.length === 0 || loose ? ["words outside their spans"] : []), ...broken.map((word) => word.textContent)];
      });
      expect(split).toEqual([]);
      const layout = await measureV2Layout(page);
      const outline = await describeV2Page(page);
      expect({ errors, layout: layout.problems, problems: outline.includes("Problems") ? outline : null }).toEqual({
        errors: [],
        layout: [],
        problems: null,
      });
    } finally {
      await page.close();
    }
  }, 60_000);

for (const width of [1440, 390])
  test(`an unreachable server ends the run with its reason and the way to try again at ${width}px`, async () => {
    const page = await open("error", width);
    try {
      const initial = await geometry(page);
      await page.getByRole("button", { name: "Test starten", exact: true }).click();
      await page.clock.runFor(2_000);
      await page.getByRole("button", { name: "Erneut testen", exact: true }).waitFor();
      // the failure stands as a notice in the tone of wrong at the top; the parts below keep their place
      await page.locator('[data-k2-part="Notice"][role="alert"]').waitFor();
      const after = await geometry(page);
      const shift = after[0]!.y - initial[0]!.y;
      expect(after.map((part) => ({ ...part, y: part.y - shift }))).toEqual(initial);
      // what the notice pushes below the edge of the scroller is announced by the fade at its end, as in a v2 pane,
      // and the fade goes once the end is in view (engines without scroll timelines show none, as in a v2 pane)
      const scroller = width < 600 ? ".spd-in" : ".spd-main";
      // a window short enough that the column runs on below its edge
      await page.setViewportSize({ width, height: 560 });
      await settled(page);
      const fade = () =>
        page.locator(scroller).evaluate((element) => ({
          overflows: element.scrollHeight > element.clientHeight + 1,
          fade: getComputedStyle(element).getPropertyValue("--k2-fade").trim(),
        }));
      if (await page.evaluate(() => CSS.supports("animation-timeline: scroll()"))) {
        expect(await fade()).toEqual({ overflows: true, fade: "40px" });
        await page.locator(scroller).evaluate((element) => element.scrollTo(0, element.scrollHeight));
        await settled(page);
        expect(await fade()).toEqual({ overflows: true, fade: "0px" });
      }
    } finally {
      await page.close();
    }
  }, 60_000);

test("a measurement that failed keeps its reason, also after the server's wait is over", async () => {
  const page = await open("budget", 1440);
  try {
    await page.getByRole("button", { name: "Test starten", exact: true }).click();
    await page.clock.runFor(15_000);
    const reason = page.locator('[data-k2-part="Notice"]').filter({ hasText: "Bandbreitengrenze" });
    await reason.waitFor();
    // the server asks for one second; that ends the wait, not the failure
    await page.clock.runFor(10_000);
    expect(await reason.count()).toBe(1);
    expect(await page.getByRole("button", { name: "Erneut testen", exact: true }).isEnabled()).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

/**
 * The widths of the pane: from the narrow phone to the wide window, with the two sides of each limit, and the panes of
 * the hosts (the tools website and Tools in Cloud have a side bar: 773 px at 1024 px, 1189 px at 1440 px).
 */
const paneWidths = [
  ...Array.from({ length: 29 }, (_, step) => 320 + step * 40),
  ...[390, 600, 601, 620, 621, 768, 773, 1022, 1024, 1040, 1041, 1189, 1438],
].sort((a, b) => a - b);

/**
 * What the four figures can read: three significant digits, up to four before the point. The last is "1000", one
 * more than "999", which nothing may move for.
 */
const readings = (locale: string) => [
  "—",
  "7",
  "42",
  ...[9.99, 99.9].map((value) => new Intl.NumberFormat(locale).format(value)),
  "3900",
  "8888",
  "999",
  "1000",
];

/** Puts the reading into all four figures and says what does not fit, and where the parts below stand. */
const fit = (value: string) => {
  const problems: string[] = [];
  const box = (element: Element) => element.getBoundingClientRect();
  const content = (element: Element) => {
    const style = getComputedStyle(element);
    const rect = box(element);
    return {
      left: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
      right: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
    };
  };
  for (const [index, figure] of [...document.querySelectorAll(".spd-figs > div")].entries()) {
    const dd = figure.querySelector("dd")!;
    (dd.firstChild as Text).data = value;
    const line = document.createRange();
    line.selectNodeContents(dd);
    const over = line.getBoundingClientRect().right - content(figure).right;
    if (over > 0.5) problems.push(`figure ${index + 1} is ${Math.ceil(over)} px wider than its column`);
    if (box(dd).height > 30) problems.push(`figure ${index + 1} breaks its line`);
  }
  const heading = document.querySelector(".spd-block h3:has(.spd-end)")!;
  const hint = heading.querySelector("em")!;
  const room = content(heading);
  for (const part of heading.children)
    if (box(part).left < room.left - 0.5 || box(part).right > room.right + 0.5)
      problems.push(`${part.tagName} leaves the terminal's heading`);
  const lines = Math.round(box(hint).height / parseFloat(getComputedStyle(hint).lineHeight));
  if (document.querySelector(".spd")!.clientWidth <= 1040) {
    const missing = room.right - room.left - box(hint).width;
    if (missing > 0.5) problems.push(`the hint is ${Math.ceil(missing)} px narrower than its column`);
  } else if (lines > 2) problems.push(`the hint beside the title takes ${lines} lines`);
  return {
    problems,
    places: [".spd-figs", ".spd-course", ".k2-codeline[data-terminal]"].map((selector) => {
      const rect = box(document.querySelector(selector)!);
      return [rect.x, rect.y, rect.width, rect.height];
    }),
  };
};

// Once with the window as wide as the pane, as on the public page, and once with the pane beside something in a wide
// window, as with a host's side bar, where the page keeps its wider edges.
for (const host of ["window", "side bar"] as const)
  for (const lang of ["de", "en"])
    test(`figures and the terminal's hint fit their columns at every width of the pane (${host}, ${lang})`, async () => {
      const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, reducedMotion: "reduce" });
      try {
        await page.goto(`${origin}/${lang}`);
        await page.locator('[data-k2-part="Workspace"]').waitFor();
        const found: string[] = [];
        for (const width of paneWidths) {
          if (host === "window") await page.setViewportSize({ width, height: 900 });
          else await page.locator(".spd").evaluate((element, width) => (element.style.width = `${width}px`), width);
          await settled(page);
          let places: number[][] | undefined;
          for (const value of readings(lang)) {
            const seen = await page.evaluate(fit, value);
            found.push(...seen.problems.map((problem) => `${width} px, ${value}: ${problem}`));
            places ??= seen.places;
            if (JSON.stringify(places) !== JSON.stringify(seen.places)) found.push(`${width} px, ${value}: the parts below moved`);
          }
        }
        expect(found).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);

/**
 * The measurement's endpoints inside the page, reporting the bytes of a recorded run window by window, as a browser
 * reports them: an upload over a mobile network in a block every one and a half seconds.
 */
const recorded = ({ recording, line }: { recording: Recording; line?: Line }) => {
  const token = "00000000-0000-4000-8000-000000000001";
  // a mobile network: the ping jumps, also across the step from two digits to three
  const pings = [68, 9, 8, 140, 190, 9, 210, 72, 8, 66, 180, 9, 75, 70, 69, 71, 73];
  let asked = 0;
  const buffer = new Uint8Array(32 * 1024 * 1024);
  /** One clock per phase: each window of the recording hands its bytes to whichever request is open. */
  const feeder = (rows: Recording["download"], deliver: (bytes: number) => void, first = 230) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let index = 0;
    const next = () => {
      // past its end the last six windows repeat, until the engine ends the phase
      const [, mbps] = rows[index < rows.length ? index : rows.length - 6 + ((index - rows.length) % 6)]!;
      timer = setTimeout(
        () => {
          deliver(Math.round(mbps * 1_000 * 31.25));
          index++;
          next();
        },
        index === 0 ? first : 250,
      );
    };
    return {
      start: () => {
        if (timer === undefined) next();
      },
      stop: () => {
        clearTimeout(timer);
        timer = undefined;
        index = 0;
      },
    };
  };

  const streams: { controller: ReadableStreamDefaultController<Uint8Array>; sent: number }[] = [];
  const deliver = (bytes: number) => {
    while (bytes > 0 && streams.length) {
      const stream = streams[0]!;
      const size = Math.min(bytes, 25 * 1024 * 1024 - stream.sent);
      stream.controller.enqueue(buffer.subarray(0, size));
      stream.sent += size;
      bytes -= size;
      if (stream.sent < 25 * 1024 * 1024) continue;
      stream.controller.close();
      streams.shift();
    }
  };
  // a very slow line: the first byte of the download takes two seconds
  const download = feeder(recording.download, deliver, line === "late" ? 2_000 : undefined);
  const uploads: FixtureXhr[] = [];
  const upload = feeder(recording.upload, (bytes) => {
    while (bytes > 0 && uploads.length) {
      const xhr = uploads[0]!;
      const size = Math.min(bytes, 16 * 1024 * 1024 - xhr.loaded);
      xhr.loaded += size;
      bytes -= size;
      if (size) xhr.upload.onprogress?.({ loaded: xhr.loaded });
      if (xhr.loaded < 16 * 1024 * 1024) continue;
      uploads.shift();
      xhr.onload?.();
    }
  });
  class FixtureXhr {
    upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    withCredentials = false;
    status = 200;
    loaded = 0;
    open() {}
    setRequestHeader() {}
    getResponseHeader() {
      return null;
    }
    send() {
      uploads.push(this);
      upload.start();
    }
    abort() {
      const index = uploads.indexOf(this);
      if (index >= 0) uploads.splice(index, 1);
      if (!uploads.length) upload.stop();
      this.onabort?.();
    }
  }
  Object.defineProperty(globalThis, "XMLHttpRequest", { value: FixtureXhr });

  const nativeFetch = globalThis.fetch;
  const fixtureFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin || url.pathname === "/" || url.pathname.startsWith("/_") || url.pathname.startsWith("/assets"))
      return nativeFetch(input, init);
    if (url.pathname === "/session" && init?.method === "POST") return Response.json({ token }, { status: 201 });
    if (url.pathname === "/session") return Response.json({ limited: false });
    if (url.pathname === "/session/end") return new Response(null, { status: 204 });
    if (url.pathname.endsWith("/ping")) {
      if (line === "mute") await new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
      await new Promise((resolve) => setTimeout(resolve, pings[asked++ % pings.length]));
      return new Response(null, { status: 204 });
    }
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          const stream = { controller, sent: 0 };
          streams.push(stream);
          download.start();
          init?.signal?.addEventListener("abort", () => {
            const index = streams.indexOf(stream);
            if (index >= 0) streams.splice(index, 1);
            if (!streams.length) download.stop();
          });
        },
      }),
    );
  };
  Object.defineProperty(globalThis, "fetch", { value: fixtureFetch });
};

/** How the line behaves beside its recording: no ping is ever answered, or the download begins late. */
type Line = "mute" | "late";

type Frame = { x: number; y: number; value: string; label: string };

/** Opens the page with a recording and notes what the gauge shows in every frame from now on. */
const play = async (recording: Recording, reducedMotion: "reduce" | "no-preference", line?: Line) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion });
  await page.clock.install({ time: new Date("2026-11-27T12:00:00Z") });
  await page.addInitScript(recorded, { recording, line });
  await page.goto(`${origin}/de`);
  await page.locator('[data-k2-part="Workspace"]').waitFor();
  await page.evaluate(() => {
    const frames: Frame[] = [];
    Reflect.set(globalThis, "frames_", frames);
    const note = () => {
      // without an arc its end is where it starts, at the left of the track
      const d = document.querySelector(".spd-arc")?.getAttribute("d");
      const [x = 30, y = 130] = d ? d.split(" ").slice(-2).map(Number) : [];
      const text = (selector: string) => document.querySelector(selector)!.textContent!.trim();
      frames.push({ x, y, value: text(".spd-value"), label: text(".spd-unit") });
      requestAnimationFrame(note);
    };
    note();
  });
  return page;
};
const frames = (page: Awaited<ReturnType<typeof play>>) => page.evaluate(() => Reflect.get(globalThis, "frames_") as Frame[]);
const furthest = (seen: readonly Frame[]) =>
  Math.max(...seen.slice(1).map((frame, index) => Math.hypot(frame.x - seen[index]!.x, frame.y - seen[index]!.y)));

/** The labels in the order they appear. */
const steps = (seen: readonly Frame[]) => seen.map((frame) => frame.label).filter((label, index, all) => label !== all[index - 1]);
const SPEED = /Mbit\/s$/;

for (const [name, recording] of Object.entries(recordings))
  test(`over a whole run on the ${name} line each phase starts at zero and the gauge ends at "Done"`, async () => {
    const page = await play(recording, "no-preference");
    try {
      const errors = pageErrors(page);
      await page.getByRole("button", { name: "Test starten", exact: true }).click();
      await page.clock.runFor(16_000);
      await page.getByRole("button", { name: "Erneut testen", exact: true }).waitFor();
      await page.clock.runFor(1_000);
      const all = await frames(page);
      expect(all.length).toBeGreaterThan(500);
      expect(furthest(all)).toBeLessThanOrEqual(12);
      const seen = all.slice(all.findIndex((frame) => frame.label === "Ping wird gemessen"));
      expect(steps(seen).filter((label) => label !== "Ergebnis wird geprüft")).toEqual([
        "Ping wird gemessen",
        "Ping",
        "Download · Mbit/s",
        "Upload wird gemessen",
        "Upload · Mbit/s",
        "Fertig",
      ]);
      // the ping stands with an empty arc: a figure, or a dash before the first one, and never a zero
      const ping = seen.filter((frame) => frame.label.startsWith("Ping"));
      expect(ping.filter((frame) => frame.x !== 30 || !/^(—|[1-9]\d{0,3}(,\d{1,2})?)$/.test(frame.value))).toEqual([]);
      // the finished ping stays for at least one second, at 16 ms a frame, as the figure of the row above the curve
      const finished = seen.filter((frame) => frame.label === "Ping");
      expect(finished.length).toBeGreaterThanOrEqual(62);
      expect([...new Set(finished.map((frame) => `${frame.value} ms`))]).toEqual([
        (await page.locator(".spd-figs dd").nth(2).textContent())!.trim(),
      ]);
      // zero or a speed with at most one decimal in every other frame: no dash, and no tiny number on the way to zero
      expect(seen.filter((frame) => !frame.label.startsWith("Ping") && !/^(0|\d{1,4}(,\d)?)$/.test(frame.value))).toEqual([]);
      // and zero never stands under the name of a speed, not even while a phase's first speed appears
      expect(seen.filter((frame) => SPEED.test(frame.label) && frame.value === "0")).toEqual([]);
      for (const phase of ["Upload wird gemessen", "Fertig"]) {
        const from = seen.findIndex((frame) => frame.label === phase || (phase === "Fertig" && frame.label === "Ergebnis wird geprüft"));
        const back = seen.findIndex((frame, index) => index >= from && frame.y === 130 && frame.x === 30);
        // the way back to zero takes about half a second, at 16 ms a frame
        expect({ phase, frames: back - from >= 22 && back - from <= 42 }).toEqual({ phase, frames: true });
        expect(seen[back]!.value).toBe("0");
        // and it only goes down on the way
        for (let index = from + 1; index <= back; index++) expect(seen[index]!.x).toBeLessThanOrEqual(seen[index - 1]!.x);
      }
      expect(seen.at(-1)).toEqual({ x: 30, y: 130, value: "0", label: "Fertig" });
      // the results stand in the tiles
      const tiles = await page.locator(".spd-figs dd").allTextContents();
      expect(tiles.slice(0, 2).join(" | ")).toMatch(/^[\d,.]+ Mbit\/s \| [\d,.]+ Mbit\/s$/);
      // and nothing moves any more: the loop has stopped, so the recorder is the one that still asks for frames
      await page.evaluate(() => {
        const request = window.requestAnimationFrame.bind(window);
        Reflect.set(globalThis, "asked_", 0);
        window.requestAnimationFrame = (callback) => {
          Reflect.set(globalThis, "asked_", Number(Reflect.get(globalThis, "asked_")) + 1);
          return request(callback);
        };
      });
      const noted = (await frames(page)).length;
      await page.clock.runFor(1_000);
      const asked = await page.evaluate(() => Number(Reflect.get(globalThis, "asked_")));
      expect(asked).toBeLessThanOrEqual((await frames(page)).length - noted + 1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

/**
 * Notes, in every frame while the ping runs, the place, size and opacity of every element of the page, and says which
 * of them differ from the frame before.
 */
const watch = () => {
  const changes: string[] = [];
  const shown: { at: number; text: string }[] = [];
  Reflect.set(globalThis, "changes_", changes);
  Reflect.set(globalThis, "shown_", shown);
  let before: Map<Element, string> | undefined;
  let since: number | undefined;
  const look = () => {
    if (document.querySelector(".spd-unit")?.textContent?.trim() === "Ping wird gemessen") {
      const at = performance.now();
      since ??= at;
      const text = document.querySelector(".spd-figs > div:nth-child(3) dd")!.textContent!.trim();
      shown.push({ at, text });
      // the gauge reads the same as the row above the curve
      const gauge = `${document.querySelector(".spd-gauge .spd-value")?.textContent?.trim()} ${document.querySelector(".spd-ms")?.textContent}`;
      if (gauge !== text) changes.push(`gauge "${gauge}" beside "${text}"`);
      const now = new Map<Element, string>();
      for (const element of document.querySelectorAll("body *")) {
        // the terminal writes its lines anew, which is its content; the box that holds them is measured
        if (element.closest(".k2-codeline-line")) continue;
        const box = element.getBoundingClientRect();
        now.set(element, [box.x, box.y, box.width, box.height].map(Math.round).join(" ") + " " + getComputedStyle(element).opacity);
      }
      const name = (element: Element) => `${element.tagName}.${element.getAttribute("class")} ${element.textContent?.slice(0, 30)}`;
      if (before) {
        for (const [element, state] of now)
          if (before.get(element) !== state) changes.push(`${name(element)}: ${before.get(element) ?? "new"} → ${state}`);
        for (const element of before.keys()) if (!now.has(element)) changes.push(`${name(element)}: gone`);
      }
      // what the press itself changes (the button that now stops the test) settles first
      if (at - since >= 300) before = now;
    }
    requestAnimationFrame(look);
  };
  look();
};

for (const width of [1440, 390])
  test(`while the ping runs nothing changes its place, size or opacity, and the figure changes calmly at ${width}px`, async () => {
    const page = await play(recordings.mobile, "no-preference");
    try {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
      await page.getByText("Genau · 29 s", { exact: true }).click();
      await settled(page);
      // watched from before the press: the test clock also runs with the real one, so a later start can miss the ping
      await page.evaluate(watch);
      await page.getByRole("button", { name: "Test starten", exact: true }).click();
      await page.clock.runFor(4_000);
      expect(await page.evaluate(() => Reflect.get(globalThis, "changes_"))).toEqual([]);
      const shown = await page.evaluate(() => Reflect.get(globalThis, "shown_") as { at: number; text: string }[]);
      const changed = shown.filter((frame, index) => index && frame.text !== shown[index - 1]!.text);
      // the median so far, which changes at most twice a second (a frame may see a change 16 ms late)
      expect(changed.length).toBeGreaterThan(0);
      for (let index = 1; index < changed.length; index++) expect(changed[index]!.at - changed[index - 1]!.at).toBeGreaterThanOrEqual(450);
    } finally {
      await page.close();
    }
  }, 60_000);

test("with reduced motion the values stand at once, also when the setting changes while the page is open", async () => {
  const page = await play(recordings.fibre, "no-preference");
  try {
    await page.getByRole("button", { name: "Test starten", exact: true }).click();
    await page.clock.runFor(3_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    // the engine tells the page a few frames later
    await page.clock.runFor(250);
    const before = (await frames(page)).length;
    await page.clock.runFor(2_000);
    const seen = (await frames(page)).slice(before);
    // without gliding the arc stands still between two readings and moves at most once per window of 250 ms
    const moves = seen.slice(1).filter((frame, index) => frame.x !== seen[index]!.x).length;
    expect(moves).toBeGreaterThan(0);
    expect(moves).toBeLessThanOrEqual(9);
  } finally {
    await page.close();
  }
}, 60_000);

test("a stop and a new start show what they showed before, and nothing of the old run glides into the new one", async () => {
  const page = await play(recordings.mobile, "no-preference");
  try {
    await page.getByRole("button", { name: "Test starten", exact: true }).click();
    await page.clock.runFor(8_000);
    await page.getByRole("button", { name: "Stoppen", exact: true }).click();
    await page.getByRole("button", { name: "Test starten", exact: true }).click();
    const before = (await frames(page)).length;
    await page.clock.runFor(200);
    const seen = (await frames(page)).slice(before);
    expect(seen.filter((frame) => frame.x !== 30 || frame.label.endsWith("Mbit/s"))).toEqual([]);
    expect(seen.at(-1)).toMatchObject({ value: "—", label: "Ping wird gemessen" });
  } finally {
    await page.close();
  }
}, 60_000);

test("a stop while the finished ping stands clears the gauge, and the next run starts with its own ping", async () => {
  const page = await play(recordings.mobile, "no-preference", "late");
  try {
    await page.getByRole("button", { name: "Test starten", exact: true }).click();
    // the download has no byte yet after one second and a half of it, so the ping still stands
    await page.clock.runFor(3_000);
    expect((await frames(page)).at(-1)).toMatchObject({ label: "Ping", x: 30 });
    await page.getByRole("button", { name: "Stoppen", exact: true }).click();
    await page.clock.runFor(100);
    expect((await frames(page)).at(-1)).toMatchObject({ value: "—", label: "Noch keine Messung" });
    const before = (await frames(page)).length;
    await page.getByRole("button", { name: "Test starten", exact: true }).click();
    await page.clock.runFor(8_000);
    const seen = (await frames(page)).slice(before);
    // from the press to the first speed of the download no zero stands in the gauge
    const speed = seen.findIndex((frame) => frame.label === "Download · Mbit/s");
    expect(speed).toBeGreaterThan(0);
    expect(seen.slice(0, speed + 1).filter((frame) => frame.value === "0")).toEqual([]);
    // the ping stands until the late download has a speed, longer than its one second
    expect(seen.filter((frame) => frame.label === "Ping").length).toBeGreaterThan(125);
    expect(steps(seen.slice(0, speed + 1)).filter((label) => label !== "Noch keine Messung")).toEqual([
      "Ping wird gemessen",
      "Ping",
      "Download · Mbit/s",
    ]);
  } finally {
    await page.close();
  }
}, 60_000);

test("a ping without an answer shows no figure, and the test ends with its reason", async () => {
  const page = await play(recordings.mobile, "no-preference", "mute");
  try {
    await page.getByRole("button", { name: "Test starten", exact: true }).click();
    await page.clock.runFor(4_000);
    await page.getByRole("button", { name: "Erneut testen", exact: true }).waitFor();
    const seen = await frames(page);
    expect([...new Set(seen.map((frame) => frame.value))]).toEqual(["—"]);
    expect(seen.at(-1)).toMatchObject({ x: 30, label: "Noch keine Messung" });
  } finally {
    await page.close();
  }
}, 60_000);

test("the copied command is one line, and a shell runs it for Node and for Bun", async () => {
  // a small server in place of the measurement service: its script says what it was started with
  const small = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("console.log(process.argv.slice(2).join(' '))"),
  });
  const directory = await mkdtemp(join(tmpdir(), "speedtest-command-"));
  const page = await open("run", 1440);
  try {
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, "writeText", {
        configurable: true,
        value: async (text: string) => Reflect.set(globalThis, "copied_", text),
      });
    });
    for (const runtime of ["Node", "Bun"]) {
      await page.getByRole("button", { name: /^Ausführen mit/ }).click();
      await page.getByRole("menuitemradio", { name: runtime, exact: true }).click();
      await page.evaluate(() => Reflect.set(globalThis, "copied_", undefined));
      await page.getByRole("button", { name: /Befehl/ }).click();
      await page.waitForFunction(() => Reflect.get(globalThis, "copied_") !== undefined);
      const copied = await page.evaluate(() => String(Reflect.get(globalThis, "copied_")));
      expect(copied).not.toContain("\n");
      expect(copied).toContain(`&& ${runtime.toLowerCase()} speedtest.mjs`);
      const command = copied.replaceAll(origin, `http://127.0.0.1:${small.port}`);
      const shell = Bun.spawn(["sh", "-c", command], { cwd: directory, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [code, stdout, stderr] = await Promise.all([
        shell.exited,
        new Response(shell.stdout).text(),
        new Response(shell.stderr).text(),
      ]);
      expect({ code, stdout, stderr }).toEqual({
        code: 0,
        stdout: `--server http://127.0.0.1:${small.port} --mode quick\n`,
        stderr: "",
      });
    }
  } finally {
    await page.close();
    await small.stop(true);
    await removeBuild(directory);
  }
}, 60_000);
