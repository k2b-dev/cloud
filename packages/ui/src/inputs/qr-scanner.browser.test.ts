import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { qr } from "@k2b/stdlib/qr";
import { type Browser, type BrowserContextOptions, devices, type Page } from "playwright";
import { browserName, launchBrowser } from "../../test/browser";

// Which engine qr-scanner picks, how it reports frames, and what getUserMedia answers only show in a real browser,
// so the shipped browser build scans here with the real qr-scanner.
const ui = resolve(import.meta.dir, "../..");
// Lives only in memory; its path makes bare imports resolve from this package.
const entry = resolve(import.meta.dir, "qr-scanner.fixture.ts");
async function bundle(path: string) {
  const fixture = `
import { createComponent, render } from "solid-js/web";
import { QrScanner } from ${JSON.stringify(resolve(ui, path))};

const calls = (globalThis.scanner = { results: [], errors: [], stops: 0 });
const dispose=render(
  () =>
    createComponent(QrScanner, {
      onResult: (text) => {
        calls.results.push(text);
        return true;
      },
      onStop: () => calls.stops++,
      onError: (reason) => calls.errors.push(reason),
    }),
  document.getElementById("app"),
);
window.addEventListener("close-scanner",dispose,{once:true});
`;
  const build = await Bun.build({ entrypoints: [entry], files: { [entry]: fixture }, target: "browser", format: "iife" });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the QR scanner fixture for the browser.");
  return build.outputs[0]!.text();
}
const script = await bundle("dist/browser/index.js");
const v2Script = await bundle("dist/browser/v2/index.js");
const css = readFileSync(resolve(ui, "dist/styles.css"), "utf8");

const CODE = "https://cloud.example/pair#code";
// The QR modules as one SVG path, with the module count of its view box, for a camera that films the code.
const svg = qr.toSvg(CODE);
const code = { text: CODE, path: /<path d="([^"]+)"/.exec(svg)![1]!, size: Number(/viewBox="-4 -4 (\d+)/.exec(svg)![1]) - 8 };

type Detector = "none" | "empty" | "reject" | "transient" | "broken";
type Camera = "pending" | "fake" | "code" | "turning" | "rear-overconstrained" | "NotReadableError" | "NotAllowedError" | "NotFoundError";
/**
 * How play() ends: as usual, refused once, as WebKit may refuse it without a gesture, or twice never, as a player that
 * stalls on the stream and once more after "Try again". Or it resolves, and the player stops at its first picture until
 * the stream is attached again, as Playwright's WebKit did with 8 of 400 canvas streams (#3421).
 */
type Play = "normal" | "refuse" | "hang" | "freeze";
type Calls = { results: string[]; errors: string[]; stops: number };
type Probe = {
  scanner: Calls;
  track?: MediaStreamTrack;
  detects: number;
  requests: MediaTrackConstraints[];
  codeVisible: boolean;
  turned: boolean;
  /** Media events of the preview and play() calls, for the report of a scan that never ends (#2187). */
  media: string[];
  /** Where "Try again" sat each time it appeared, read as it was inserted. */
  retryPlaces: { x: number; y: number }[];
  /** How often a stream was attached to the preview. */
  attaches: number;
  /** The preview's transform each time the camera picture played; an accepted code switches the camera off again. */
  playedAs: string[];
};

/**
 * Stands in for the parts a phone decides: the native BarcodeDetector of Chrome for Android, which answers an empty
 * frame with no barcodes, a camera that films the code, turns with the device, or refuses with the error a browser
 * gives, a player that refuses or never starts the picture, and a browser that cannot start the decoder worker.
 */
function stubDevice({
  detector,
  camera,
  play,
  blockWorker,
  code,
}: {
  detector: Detector;
  camera: Camera;
  play: Play;
  blockWorker: boolean;
  code: { text: string; path: string; size: number };
}) {
  const probe = globalThis as unknown as Probe;
  probe.media = [];
  const note = (entry: string) => {
    if (probe.media.length < 60) probe.media.push(`${Math.round(performance.now())} ${entry}`);
  };
  for (const type of ["loadstart", "loadedmetadata", "play", "playing", "pause", "waiting", "stalled", "resize", "emptied", "error"])
    document.addEventListener(
      type,
      ({ target }) => {
        if (target instanceof HTMLVideoElement)
          note(`${type} ${target.videoWidth}x${target.videoHeight} paused=${target.paused} ready=${target.readyState}`);
      },
      true,
    );
  probe.playedAs = [];
  document.addEventListener(
    "playing",
    ({ target }) => {
      if (target instanceof HTMLVideoElement && target.srcObject) probe.playedAs.push(target.style.transform);
    },
    true,
  );
  probe.retryPlaces = [];
  new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof HTMLElement && node.matches(".k2b-qr-scanner__retry")) {
          const { x, y } = node.getBoundingClientRect();
          probe.retryPlaces.push({ x, y });
        }
  }).observe(document, { childList: true, subtree: true });
  const ownPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    note("play()");
    return ownPlay.call(this).then(
      () => note("play() resolved"),
      (error: unknown) => {
        note(`play() refused: ${error instanceof Error ? error.name : String(error)}`);
        throw error;
      },
    );
  };
  probe.attaches = 0;
  const srcObject = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "srcObject")!;
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
    configurable: true,
    get(this: HTMLMediaElement) {
      return srcObject.get!.call(this);
    },
    set(this: HTMLMediaElement, value: MediaProvider | null) {
      if (value) probe.attaches++;
      srcObject.set!.call(this, value);
    },
  });
  if (play === "freeze") {
    // The first stream shows its first picture and no other: frame callbacks wait until the stream is attached again.
    const request = HTMLVideoElement.prototype.requestVideoFrameCallback;
    HTMLVideoElement.prototype.requestVideoFrameCallback = function (this: HTMLVideoElement, callback: VideoFrameRequestCallback) {
      const held: VideoFrameRequestCallback = (now, metadata) => {
        if (probe.attaches < 2) request.call(this, held);
        else callback(now, metadata);
      };
      return request.call(this, held);
    };
  }
  probe.detects = 0;
  probe.requests = [];
  probe.codeVisible = false;
  probe.turned = false;
  if (play === "refuse" || play === "hang") {
    const original = HTMLMediaElement.prototype.play;
    let failures = play === "refuse" ? 1 : 2;
    // Such a player does not start the picture by itself either, which WebKit does for autoplay.
    let stalling = true;
    document.addEventListener(
      "play",
      ({ target }) => {
        if (stalling && target instanceof HTMLMediaElement) target.pause();
      },
      true,
    );
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      if (failures-- <= 0) {
        stalling = false;
        return original.call(this);
      }
      return play === "refuse" ? Promise.reject(new DOMException("Playback needs a gesture.", "NotAllowedError")) : new Promise(() => {});
    };
  }
  if (detector !== "none") {
    Object.defineProperty(globalThis, "BarcodeDetector", {
      configurable: true,
      value: class {
        static async getSupportedFormats() {
          if (detector === "broken") throw new DOMException("Barcode detection is unavailable.", "NotSupportedError");
          return ["qr_code"];
        }
        async detect() {
          const count = ++probe.detects;
          if (detector === "reject") throw new DOMException("Unsupported source.", "NotSupportedError");
          if (detector === "transient" && count === 1) throw new DOMException("The image could not be read.", "InvalidStateError");
          if (!probe.codeVisible) return [];
          const corners = [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 1, y: 1 },
            { x: 0, y: 1 },
          ];
          return [
            {
              rawValue: code.text,
              format: "qr_code",
              cornerPoints: corners,
              boundingBox: new DOMRectReadOnly(0, 0, 1, 1),
            },
          ];
        }
      },
    });
  }
  if (blockWorker) {
    Object.defineProperty(globalThis, "Worker", {
      configurable: true,
      value: class {
        constructor() {
          throw new DOMException("The worker could not start.", "SecurityError");
        }
      },
    });
  }
  if (camera === "fake") return;
  const film = async () => {
    const canvas = document.createElement("canvas");
    // A turning camera films landscape until the device turns, then portrait.
    canvas.width = 640;
    canvas.height = camera === "turning" ? 360 : 640;
    const context = canvas.getContext("2d")!;
    const modules = new Path2D(code.path);
    const draw = () => {
      if (camera === "turning" && probe.turned && canvas.width !== 360) [canvas.width, canvas.height] = [360, 640];
      const { width, height } = canvas;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = "#fff";
      context.fillRect(0, 0, width, height);
      // The turning camera films the code only once the test shows it.
      if (camera === "turning" && !probe.codeVisible) return;
      // A code in the middle with a white quiet zone, as a phone held over a screen sees it.
      const side = Math.min(width, height) / 2;
      const scale = side / code.size;
      context.setTransform(scale, 0, 0, scale, (width - side) / 2, (height - side) / 2);
      context.fillStyle = "#000";
      context.fill(modules);
    };
    const stream = canvas.captureStream(20);
    // A canvas track names neither its facing nor itself: its label is random text, which the scanner would read as a
    // front camera whenever it contains "user" or "face" (#3051). An empty label keeps the facing unknown every run.
    Object.defineProperty(stream.getVideoTracks()[0]!, "label", { value: "" });
    // A canvas stream sends a frame after each paint.
    draw();
    setInterval(draw, 50);
    // A real camera resolves getUserMedia once it delivers frames. WebKit's player can stall on a stream that has
    // none yet, so hand it over after the rendering update that captures the first paint.
    await new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted)));
    return stream;
  };
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async ({ video }: MediaStreamConstraints) => {
        const request = typeof video === "object" ? video : {};
        probe.requests.push(request);
        if (camera === "pending") {
          await new Promise<void>((allow) => window.addEventListener("grant-camera", () => allow(), { once: true }));
        }
        if (camera === "code" || camera === "turning" || camera === "pending") {
          const stream = await film();
          probe.track = stream.getVideoTracks()[0];
          return stream;
        }
        if (camera === "rear-overconstrained") {
          if (request.facingMode) throw new DOMException("No rear camera.", "OverconstrainedError");
          return film();
        }
        throw new DOMException("The camera refused.", camera);
      },
    },
  });
}

const phone: BrowserContextOptions = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

let browser: Browser;
beforeAll(async () => {
  // Chromium films a generated picture as the camera and grants access without a prompt.
  browser = await launchBrowser(
    browserName === "chromium" ? { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } : {},
  );
}, 30_000);
afterAll(async () => {
  await browser?.close();
});

async function open(options: {
  detector: Detector;
  camera: Camera;
  context?: BrowserContextOptions;
  play?: Play;
  blockWorker?: boolean;
  /** Lays the scanner out with the shipped stylesheet, as in Cloud, instead of the bare elements. */
  styled?: boolean;
  v2?: boolean;
}): Promise<Page> {
  const context = await browser.newContext(options.context ?? phone);
  await context.addInitScript(stubDevice, {
    detector: options.detector,
    camera: options.camera,
    play: options.play ?? "normal",
    blockWorker: options.blockWorker ?? false,
    code,
  });
  // getUserMedia needs a secure context, so the page has an https address.
  await context.route("https://scanner.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><meta charset="utf-8"></head><body class="${options.v2 ? "k2-ui" : "k2b-ui"}"><main id="app"></main></body></html>`,
    }),
  );
  const page = await context.newPage();
  await page.goto("https://scanner.test/");
  if (options.v2) await page.addStyleTag({ path: resolve(ui, "dist/v2.css") });
  else if (options.styled) await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: options.v2 ? v2Script : script });
  return page;
}

const probe = (page: Page) =>
  page.evaluate(() => {
    const { detects, requests } = globalThis as unknown as Probe;
    return { detects, requests };
  });
const calls = (page: Page) => page.evaluate(() => (globalThis as unknown as Probe).scanner);
/** Waits until the scanner reports a code or an error; without one, the error says what the preview and scanner did. */
const settled = async (page: Page) => {
  try {
    await page.waitForFunction(
      () => {
        const { results, errors } = (globalThis as unknown as Probe).scanner;
        return results.length + errors.length > 0;
      },
      undefined,
      { timeout: 15_000 },
    );
  } catch (error) {
    const state = await Promise.race([
      page.evaluate(() => {
        const probe = globalThis as unknown as Probe;
        const video = document.querySelector("video");
        return {
          status: document.querySelector('[role="status"]')?.textContent,
          retryShown: document.querySelector(".k2b-qr-scanner__retry") !== null,
          video: video && {
            paused: video.paused,
            readyState: video.readyState,
            size: `${video.videoWidth}x${video.videoHeight}`,
            stream: video.srcObject instanceof MediaStream ? video.srcObject.active : null,
          },
          detects: probe.detects,
          media: probe.media,
        };
      }),
      Bun.sleep(1_000).then(() => "no answer within 1 s"),
    ]).catch((reason: unknown) => `unreadable: ${String(reason)}`);
    if (error instanceof Error) error.message += `\n\nScanner state: ${JSON.stringify(state, null, 1)}`;
    throw error;
  }
};
const status = (page: Page) => page.locator('[role="status"]').textContent();

describe("@k2b/ui QrScanner in a browser", () => {
  // Chromium alone films a fake camera; WebKit has no BarcodeDetector either, so Safari never takes this path.
  test.skipIf(browserName === "webkit")(
    "keeps scanning through the empty frames of Chrome for Android's BarcodeDetector, then reads the code",
    async () => {
      const page = await open({ detector: "empty", camera: "fake", context: { ...devices["Pixel 7"], permissions: ["camera"] } });
      try {
        await page.waitForFunction(() => (globalThis as unknown as Probe).detects >= 30, undefined, { timeout: 15_000 });
        expect(await calls(page)).toEqual({ results: [], errors: [], stops: 0 });
        expect(await status(page)).toBe("Point the camera at a QR code.");
        expect(await page.locator("video").evaluate((video: HTMLVideoElement) => !video.paused && video.srcObject !== null)).toBe(true);
        await page.evaluate(() => {
          (globalThis as unknown as Probe).codeVisible = true;
        });
        await settled(page);
        expect(await calls(page)).toEqual({ results: [CODE], errors: [], stops: 0 });
        // An accepted code stops the camera.
        expect(await page.locator("video").evaluate((video: HTMLVideoElement) => video.srcObject === null)).toBe(true);
      } finally {
        await page.context().close();
      }
    },
    30_000,
  );

  test("falls back to the worker when the BarcodeDetector cannot read at all", async () => {
    const page = await open({ detector: "reject", camera: "code" });
    try {
      await settled(page);
      expect(await calls(page)).toEqual({ results: [CODE], errors: [], stops: 0 });
      // The native detector was tried, and the code was read by the worker, since the detector never returns one.
      expect((await probe(page)).detects).toBeGreaterThan(0);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("a detector error on one frame neither stops nor fails the camera; the worker reads on for the page", async () => {
    // Begin with the blank camera; WebKit can stop presenting an unchanged canvas after its first picture.
    const page = await open({ detector: "transient", camera: "turning" });
    try {
      await page.waitForFunction(() => (globalThis as unknown as Probe).detects === 1, undefined, { timeout: 15_000 });
      expect(await calls(page)).toEqual({ results: [], errors: [], stops: 0 });
      // Deliver a changed picture after the detector error, so the worker gets its own frame to read.
      await page.evaluate(() => {
        (globalThis as unknown as Probe).codeVisible = true;
      });
      await settled(page);
      expect(await calls(page)).toEqual({ results: [CODE], errors: [], stops: 0 });
      // The stub detector never returns the code: the worker read it, and the detector was not asked again.
      expect((await probe(page)).detects).toBe(1);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("reads a code with the worker where no BarcodeDetector exists, as on iPhone", async () => {
    const page = await open({ detector: "none", camera: "code" });
    try {
      await settled(page);
      expect(await calls(page)).toEqual({ results: [CODE], errors: [], stops: 0 });
      expect((await probe(page)).requests).toEqual([{ width: { min: 1024 }, facingMode: { exact: "environment" } }]);
      expect(await page.locator("video").evaluate((video: HTMLVideoElement) => video.style.transform)).not.toBe("scaleX(-1)");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("takes any camera when no rear camera fits, and mirrors it", async () => {
    const page = await open({ detector: "none", camera: "rear-overconstrained" });
    try {
      await settled(page);
      expect(await calls(page)).toEqual({ results: [CODE], errors: [], stops: 0 });
      // The preview was mirrored every time it played: once, or twice when the scanner restarted a frozen picture.
      expect(new Set(await page.evaluate(() => (globalThis as unknown as Probe).playedAs))).toEqual(new Set(["scaleX(-1)"]));
      expect((await probe(page)).requests).toEqual([
        { width: { min: 1024 }, facingMode: { exact: "environment" } },
        { width: { min: 768 }, facingMode: { exact: "environment" } },
        { facingMode: { exact: "environment" } },
        { width: { min: 1024 } },
      ]);
    } finally {
      await page.context().close();
    }
  }, 30_000);

  // The engine scans from its play event and places its frame from the picture's size, so a player that never plays
  // leaves a black preview with a stray frame (#1994). The scanner offers to start the picture again instead.
  for (const [play, story] of [
    ["refuse", "the browser refuses to play it"],
    ["hang", "the player never starts it"],
  ] as const) {
    test(`offers to start the camera picture again when ${story}, then reads the code`, async () => {
      const page = await open({ detector: "none", camera: "code", play, styled: true });
      try {
        const retry = page.getByRole("button", { name: "Try again" });
        await retry.waitFor({ timeout: 10_000 });
        // A refused play() offers "Try again" before the picture has a size. The square preview keeps the button in
        // place when the picture arrives. Bare, the video grew from 300 × 150 to the picture's 640 × 640 and moved the
        // button from under a press in progress, so the press reached the video and nothing restarted (#2187).
        await page.waitForFunction(() => document.querySelector("video")!.videoWidth > 0);
        const places = await page.evaluate(() => {
          const { x, y } = document.querySelector(".k2b-qr-scanner__retry")!.getBoundingClientRect();
          return { appeared: (globalThis as unknown as Probe).retryPlaces[0], now: { x, y } };
        });
        expect(places.appeared).toEqual(places.now);
        expect(await status(page)).toBe("The camera is on, but its picture did not start.");
        expect(await calls(page)).toEqual({ results: [], errors: [], stops: 0 });
        await retry.click();
        if (play === "hang") {
          // A picture that stalls again after "Try again" offers it again. The button is gone for only as long as the
          // scanner waits for the picture, so this counts its appearances instead of watching for it to hide.
          await page.waitForFunction(() => (globalThis as unknown as Probe).retryPlaces.length === 2, undefined, { timeout: 10_000 });
          expect(await calls(page)).toEqual({ results: [], errors: [], stops: 0 });
          await retry.click();
        }
        await settled(page);
        expect(await calls(page)).toEqual({ results: [CODE], errors: [], stops: 0 });
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }

  test("starts a camera picture again by itself when the player freezes on its first picture, then reads the code", async () => {
    const page = await open({ detector: "none", camera: "code", play: "freeze", styled: true });
    try {
      await settled(page);
      expect(await calls(page)).toEqual({ results: [CODE], errors: [], stops: 0 });
      // The scanner attached the stream once more without asking; "Try again" never appeared.
      const restart = await page.evaluate(() => {
        const { attaches, retryPlaces } = globalThis as unknown as Probe;
        return { attaches, retryPlaces };
      });
      expect(restart).toEqual({ attaches: 2, retryPlaces: [] });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("keeps the scan frame centred on the picture when the camera turns with the device, then reads the code", async () => {
    const page = await open({ detector: "none", camera: "turning" });
    /**
     * How far the scan frame sits from the centre of the preview, as a share of its size, and its smaller side. The test
     * page has no stylesheet, so the video stretches the picture over its box rather than covering a square.
     */
    const frame = () =>
      page.evaluate(() => {
        const video = document.querySelector("video")!.getBoundingClientRect();
        const overlay = document.querySelector<HTMLElement>(".scan-region-highlight")!.getBoundingClientRect();
        return {
          x: (overlay.left + overlay.width / 2 - video.left) / video.width - 0.5,
          y: (overlay.top + overlay.height / 2 - video.top) / video.height - 0.5,
          side: Math.min(overlay.width / video.width, overlay.height / video.height),
        };
      });
    const offCentre = ({ x, y, side }: Awaited<ReturnType<typeof frame>>) => Math.abs(x) > 0.005 || Math.abs(y) > 0.005 || side < 1 / 3;
    /**
     * The video box takes the new picture's shape a layout after the picture turns; until then the old frame still looks
     * centred on the old box. Once the box has its shape, qr-scanner places the frame in an animation frame after the
     * event, so the frame gets a second to settle.
     */
    const expectCentred = async (pictureWidth: number) => {
      await page.waitForFunction((width) => {
        const video = document.querySelector("video")!;
        const box = video.getBoundingClientRect();
        return video.videoWidth === width && Math.abs(box.width / box.height - video.videoWidth / video.videoHeight) < 0.01;
      }, pictureWidth);
      let placed = await frame();
      for (let tries = 0; tries < 20 && offCentre(placed); tries++) {
        await page.waitForTimeout(50);
        placed = await frame();
      }
      const { x, y, side } = placed;
      expect(x).toBeCloseTo(0, 2);
      expect(y).toBeCloseTo(0, 2);
      // qr-scanner scans the middle two thirds of the picture's smaller side; a frame of no size was placed too early.
      expect(side).toBeGreaterThan(1 / 3);
    };
    try {
      await page.getByText("Point the camera at a QR code.").waitFor({ timeout: 15_000 });
      await expectCentred(640);
      // The device turns: the window turns to landscape and the camera films portrait.
      await page.evaluate(() => {
        (globalThis as unknown as Probe).turned = true;
      });
      await page.setViewportSize({ width: 844, height: 390 });
      await expectCentred(360);
      await page.evaluate(() => {
        (globalThis as unknown as Probe).codeVisible = true;
      });
      await settled(page);
      expect(await calls(page)).toEqual({ results: [CODE], errors: [], stops: 0 });
    } finally {
      await page.context().close();
    }
  }, 30_000);

  for (const [camera, reason, requests] of [
    ["NotAllowedError", "denied", 1],
    ["NotReadableError", "in-use", 6],
    ["NotFoundError", "no-camera", 6],
  ] as const) {
    test(`reports ${camera} from the camera as "${reason}"`, async () => {
      const page = await open({ detector: "none", camera });
      try {
        await settled(page);
        expect(await calls(page)).toEqual({ results: [], errors: [reason], stops: 0 });
        // Only a refusal ends the search, since asking again could show the permission prompt again.
        expect((await probe(page)).requests.length).toBe(requests);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }

  for (const [story, detector, blockWorker] of [
    ["the browser's detector cannot start", "broken", false],
    ["the detector fails, then the worker cannot start", "reject", true],
  ] as const) {
    test(`stops the camera and reports "unavailable" when no scanning engine loads: ${story}`, async () => {
      const page = await open({ detector, camera: "code", blockWorker });
      try {
        await settled(page);
        expect(await calls(page)).toEqual({ results: [], errors: ["unavailable"], stops: 0 });
        expect(await page.locator("video").evaluate((video: HTMLVideoElement) => video.srcObject === null)).toBe(true);
      } finally {
        await page.context().close();
      }
    }, 30_000);
  }
});

describe("@k2b/ui/v2 QrScanner lifecycle", () => {
  test("the published v2 scanner decodes a synthetic picture and turns the camera off on acceptance", async () => {
    const page = await open({ v2: true, camera: "code", detector: "none" });
    try {
      await settled(page);
      expect(await calls(page)).toEqual({ results: [CODE], errors: [], stops: 0 });
      expect(await page.evaluate(() => (globalThis as unknown as Probe).track?.readyState)).toBe("ended");
    } finally {
      await page.context().close();
    }
  }, 30000);

  for (const event of ["pagehide", "visibilitychange", "close-scanner"]) {
    test("a mounted camera stops promptly on " + event, async () => {
      const page = await open({ v2: true, camera: "turning", detector: "none" });
      try {
        await page.getByText("Point the camera at a QR code.").waitFor({ timeout: 15000 });
        await page.evaluate((cause) => {
          if (cause === "visibilitychange") {
            Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
            document.dispatchEvent(new Event(cause));
          } else window.dispatchEvent(new Event(cause));
        }, event);
        expect(await page.evaluate(() => (globalThis as unknown as Probe).track?.readyState)).toBe("ended");
        expect(await calls(page)).toEqual({ results: [], errors: [], stops: event === "close-scanner" ? 0 : 1 });
      } finally {
        await page.context().close();
      }
    }, 30000);
  }
  test("a camera grant arriving after unmount never starts a preview and releases its track", async () => {
    const page = await open({ v2: true, camera: "pending", detector: "none" });
    try {
      await page.waitForFunction(() => (globalThis as unknown as Probe).requests.length === 1);
      await page.evaluate(() => {
        window.dispatchEvent(new Event("close-scanner"));
        window.dispatchEvent(new Event("grant-camera"));
      });
      await page.waitForFunction(() => (globalThis as unknown as Probe).track?.readyState === "ended");
      expect(await calls(page)).toEqual({ results: [], errors: [], stops: 0 });
      expect(await page.evaluate(() => (globalThis as unknown as Probe).attaches)).toBe(0);
    } finally {
      await page.context().close();
    }
  }, 30000);
});
