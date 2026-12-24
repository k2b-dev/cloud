import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { Page, Route } from "playwright";
import { browserName, launchHookMs, settled } from "../../../../../../../../packages/ui/test/browser";
import { TRANSFER_CHUNK_BYTES, type Transfer } from "../../../v2/transfer-contracts";
import { EMPTY_BASE, FIXTURE_NOW, WERKSTATT_BASE } from "../_fixtures/bases";
import {
  axeViolations,
  buildV2Browser,
  expectClean,
  openV2,
  origin,
  phone,
  shoot,
  startV2Browser,
  stopV2Browser,
  v2BuildMs,
  wide,
} from "../v2.browser-fixture";

// A new base from a file (mockup cloud-dev/grids-v2-templates-board v5, parts 1 and 2; the dialog of grids-v2-neu
// v20, part 7) in a real browser: the first start's card and the foot of "Neue Base" open the file picker, the file
// goes up in parts, the dialog follows the checks and opens the base under the name typed meanwhile. The test stands
// in for /api/grids/transfers and checks what the page sends.

beforeAll(buildV2Browser, v2BuildMs);
beforeAll(() => startV2Browser(process.env.GRIDS_V2_SHOTS), launchHookMs);
afterAll(stopV2Browser);

const HOME = `/app/grids/${WERKSTATT_BASE.id}`;
const ID = "5b7f3c1e-8d2a-4f6b-9c0d-1e2f3a4b5c6d";
const FILE = "werkstatt-2026-11-30.sqlite";
// two whole parts and a half one
const SIZE = 2 * TRANSFER_CHUNK_BYTES + TRANSFER_CHUNK_BYTES / 2;
const dialog = '[role="dialog"]';

const transferOf = (over: Partial<Transfer> = {}): Transfer => ({
  id: ID,
  kind: "import",
  status: "uploading",
  stage: "upload",
  attempt: 1,
  fileName: FILE,
  bytes: 0,
  maxBytes: 100 * TRANSFER_CHUNK_BYTES,
  expectedBytes: SIZE,
  nextPart: 0,
  checks: [],
  baseId: null,
  error: null,
  createdAt: FIXTURE_NOW,
  expiresAt: "2026-12-07T09:40:00.000Z",
  ...over,
});

type Call = { method: string; path: string; body?: unknown; bytes?: number };

/**
 * The transfers API as the test answers it: the upload grows part by part, finishing queues the checks, and each read
 * after that moves one step of `steps` on. `hook` answers a call itself first (a failure, a held request), or returns
 * the transfer as the call leaves it. `lose` makes the server do a call and then lose its answer.
 */
const transfers = async (
  tab: Page,
  opts: {
    start?: Transfer;
    steps?: Partial<Transfer>[];
    hook?: (call: Call, route: Route) => Promise<boolean | Transfer> | boolean | Transfer;
    lose?: (call: Call) => Promise<boolean> | boolean;
  } = {},
) => {
  const calls: Call[] = [];
  let current = opts.start;
  const steps = [...(opts.steps ?? [])];
  await tab.route(`${origin}/api/grids/transfers**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice("/api/grids/transfers".length);
    const call: Call = { method: request.method(), path };
    // WebKit shows a route no Blob body: there the part counts as the size it has to have, and the sizes stay unseen
    if (request.method() === "PUT") call.bytes = request.postDataBuffer()?.byteLength || undefined;
    else if (request.method() === "POST" && path === "") call.body = request.postDataJSON() as unknown;
    calls.push(call);
    const hooked = opts.hook ? await opts.hook(call, route) : false;
    if (hooked === true) return;
    if (hooked) current = hooked;
    else if (call.method === "POST" && path === "") current = current ?? transferOf();
    else if (call.method === "PUT" && current) {
      const bytes = current.bytes + (call.bytes ?? Math.min(TRANSFER_CHUNK_BYTES, (current.expectedBytes ?? 0) - current.bytes));
      current = { ...current, bytes, nextPart: current.nextPart + 1 };
    } else if (path.endsWith("/finish") && current) current = { ...current, status: "queued", stage: "validate" };
    else if (path.endsWith("/cancel") && current) current = { ...current, status: "cancelled" };
    else if (path.endsWith("/retry") && current) current = { ...current, status: "queued", error: null, checks: [] };
    else if (call.method === "GET" && current && current.status !== "uploading") {
      const step = steps.shift();
      if (step) current = { ...current, ...step };
    }
    if (!current) return route.fulfill({ status: 404, json: { error: "Not found" } });
    if (opts.lose && (await opts.lose(call))) return route.abort("connectionreset");
    return route.fulfill({ status: 200, json: current });
  });
  return calls;
};

/** A promise the test lets go when it is ready. */
const gate = () => {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};

/**
 * Holds the hash of every file's fingerprint in the page until `release`: the page then reads a chosen file for as
 * long as the test wants. `digested` counts the hashes that finished.
 */
const holdFingerprint = async (tab: Page, here = true) => {
  const patch = () => {
    let release: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state = { release, digested: 0 };
    Object.assign(window, { __k2Fingerprint: state });
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    Object.defineProperty(crypto.subtle, "digest", {
      configurable: true,
      value: async (...args: Parameters<SubtleCrypto["digest"]>) => {
        await waiting;
        const hash = await digest(...args);
        state.digested += 1;
        return hash;
      },
    });
  };
  await tab.addInitScript(patch);
  if (here) await tab.evaluate(patch);
  type Held = { __k2Fingerprint: { release: () => void; digested: number } };
  return {
    release: () => tab.evaluate(() => (window as unknown as Held).__k2Fingerprint.release()),
    digested: () => tab.waitForFunction(() => (window as unknown as Held).__k2Fingerprint.digested > 0),
  };
};

/** The fingerprint the page takes of `bytes`: SHA-256 of its size and its first, middle and last 64 KiB. */
const printOf = (bytes: Buffer) => {
  const sample = 64 * 1024;
  const hash = createHash("sha256").update(String(bytes.length));
  for (const from of [0, Math.max(0, Math.floor(bytes.length / 2) - sample / 2), Math.max(0, bytes.length - sample)])
    hash.update(bytes.subarray(from, from + sample));
  return hash.digest("hex").slice(0, 32);
};

const RUNNING: Partial<Transfer> = { status: "running", checks: [{ code: "is-base", state: "running" }] };
// the checks with the counts the job reports, so the dialog measures its rows with the words it really shows
const CHECKED: Partial<Transfer> = {
  status: "running",
  checks: [
    { code: "is-base", state: "done" },
    { code: "readable", state: "done", tables: 12, records: 3400 },
    { code: "sums", state: "running" },
  ],
};
const SEARCHING: Partial<Transfer> = {
  status: "running",
  checks: [
    { code: "is-base", state: "done" },
    { code: "readable", state: "done", tables: 12, records: 3400 },
    { code: "sums", state: "done" },
    { code: "search", state: "running", done: 1700, total: 3400 },
  ],
};
const READY: Partial<Transfer> = {
  status: "ready",
  stage: "done",
  baseId: EMPTY_BASE.id,
  checks: [
    { code: "is-base", state: "done" },
    { code: "readable", state: "done", tables: 12, records: 3400 },
    { code: "sums", state: "done" },
    { code: "search", state: "done", done: 3400, total: 3400 },
  ],
};
/** What the checks of `CHECKED` and `READY` say: the counts the job reports. */
const READ = "3.400 Datensätze in 12 Tabellen sind lesbar.";

/** A file whose part k holds only the byte k + 1, so each part sent shows which part of the file it is. */
const fileBytes = (size: number) => {
  const bytes = Buffer.alloc(size);
  for (let part = 0; part * TRANSFER_CHUNK_BYTES < size; part++)
    bytes.fill(part + 1, part * TRANSFER_CHUNK_BYTES, Math.min(size, (part + 1) * TRANSFER_CHUNK_BYTES));
  return bytes;
};

/**
 * What the page hands `fetch` as each part's body, read in the page: its size and its first and last byte. WebKit
 * shows a route no Blob body, so the bytes are checked where the page sends them, in both engines alike.
 */
const recordParts = async (tab: Page) => {
  const patch = () => {
    const sent: { url: string; size: number; first: number; last: number }[] = [];
    Object.assign(window, { __k2Parts: sent });
    const send = window.fetch.bind(window);
    const recorded = (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = init?.body;
      if (init?.method === "PUT" && body instanceof Blob)
        void body.arrayBuffer().then((buffer) => {
          const view = new Uint8Array(buffer);
          sent.push({ url: new URL(url, location.href).pathname, size: view.length, first: view[0] ?? -1, last: view.at(-1) ?? -1 });
        });
      return send(input, init);
    };
    Object.defineProperty(window, "fetch", { value: recorded, configurable: true, writable: true });
  };
  // the page that stands and every page after it, such as after a reload
  await tab.addInitScript(patch);
  await tab.evaluate(patch);
};
const partsSent = (tab: Page) =>
  tab.evaluate(() => (window as unknown as { __k2Parts: { url: string; size: number; first: number; last: number }[] }).__k2Parts);

/** Picks a file in the file picker that `open` brings up: `FILE` with the bytes of `fileBytes` unless told else. */
const pick = async (tab: Page, open: () => Promise<void>, file: { name?: string; buffer?: Buffer } = {}) => {
  const chooser = tab.waitForEvent("filechooser");
  await open();
  await (await chooser).setFiles({
    name: file.name ?? FILE,
    mimeType: "application/vnd.sqlite3",
    buffer: file.buffer ?? fileBytes(SIZE),
  });
};

/** Where the name field stands on the screen. */
const fieldTop = async (box: ReturnType<Page["getByRole"]>) => (await box.getByRole("textbox", { name: "Name" }).boundingBox())?.y;

const fromCard = (tab: Page) => () => tab.getByRole("button", { name: "Aus einer Datei" }).click();

describe("Grids v2 › a new base from a file", () => {
  test("the first start's last card and the foot of “Neue Base” open the file picker; the phone keeps the card only", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      const cards = tab.getByRole("list", { name: "Wege zum Start" }).getByRole("listitem");
      expect(await cards.last().innerText()).toContain("Aus einer Datei");
      expect(await cards.last().innerText()).toContain("Eine exportierte Base (.sqlite)");
      const chooser = tab.waitForEvent("filechooser");
      await fromCard(tab)();
      expect((await chooser).isMultiple()).toBe(false);
      await tab.goto(`${origin}${HOME}?new=base`);
      const create = tab.getByRole("dialog", { name: "Neue Base" });
      await create.waitFor();
      const link = create.getByRole("button", { name: "Aus einer Datei" });
      // the link stands at the start of the foot, left of the buttons
      const [start, cancel] = await Promise.all([link.boundingBox(), create.getByRole("button", { name: "Abbrechen" }).boundingBox()]);
      expect(start && cancel && start.x < cancel.x && Math.abs(start.y + start.height / 2 - (cancel.y + cancel.height / 2)) < 1).toBe(true);
      const second = tab.waitForEvent("filechooser");
      await link.click();
      await second;
      // the dialog "Neue Base" makes way for the import and takes its address with it
      await create.waitFor({ state: "hidden" });
      expect(new URL(tab.url()).searchParams.get("new")).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    const small = await openV2(phone, `${HOME}?new=base`);
    try {
      await small.tab.getByRole("dialog", { name: "Neue Base" }).waitFor();
      await small.tab.getByRole("button", { name: "Aus einer Datei" }).waitFor({ state: "hidden" });
      await small.tab.goto(`${origin}/app/grids`);
      const cards = small.tab.getByRole("list", { name: "Wege zum Start" }).getByRole("listitem");
      expect(await cards.last().innerText()).toContain("Exportierte Base");
      expect(small.errors).toEqual([]);
    } finally {
      await small.context.close();
    }
  }, 60_000);

  test("sends the file in parts, follows the checks and opens the base under the name typed meanwhile", async () => {
    for (const view of [wide, phone]) {
      const { context, tab, errors } = await openV2(view, "/app/grids");
      try {
        // the last part waits until the test lets it go, so the dialog shows the upload under way
        let release: () => void = () => {};
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const calls = await transfers(tab, {
          steps: [RUNNING, CHECKED, SEARCHING, READY],
          hook: async (call) => {
            if (call.method === "PUT" && call.path.endsWith("/chunks/2")) await held;
            return false;
          },
        });
        await recordParts(tab);
        const patches: unknown[] = [];
        await tab.route(`${origin}/api/grids/bases/**`, (route) => {
          patches.push(route.request().postDataJSON());
          return route.fulfill({ status: 200, json: { ...EMPTY_BASE, name: "Werkstatt Süd" } });
        });
        await pick(tab, fromCard(tab));
        const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
        await box.waitFor();
        const steps = box.locator(".gt-checks li");
        await steps
          .first()
          .getByText(/Grids lädt die Datei hoch \(2,\d+ MB von 2,62 MB\)\./)
          .waitFor();
        await shoot(tab, `import-uploading-light-${view.name}`);
        expect(await box.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkstatt (Kopie)");
        expect(await box.getByRole("button", { name: "Base öffnen" }).isDisabled()).toBe(true);
        // the address names the import, so a reload finds it
        expect(new URL(tab.url()).searchParams.get("import")).toBe(ID);
        await box.getByRole("textbox", { name: "Name" }).fill("Werkstatt Süd");
        // the field the person types in stays where it is while the checks arrive (the phone's sheet grows up)
        await settled(tab);
        const typing = await fieldTop(box);
        // the name stands beside its field on a wide screen, as in mockup v19, and over it on the phone's sheet
        const [label, field] = await Promise.all([
          box.getByText("Name", { exact: true }).boundingBox(),
          box.getByRole("textbox", { name: "Name" }).boundingBox(),
        ]);
        if (!label || !field) throw new Error("the name field has no box");
        if (view.name === "390") expect(label.y + label.height).toBeLessThanOrEqual(field.y);
        else {
          expect(label.x + label.width).toBeLessThanOrEqual(field.x);
          expect(label.y).toBeLessThan(field.y + field.height);
        }
        release();
        await steps.first().getByText("Die Datei ist hochgeladen.").waitFor();
        // the checks say the counts the job reports, the search how far it is, then that it is built
        await box.getByText(READ).waitFor();
        await settled(tab);
        expect(await fieldTop(box)).toBe(typing);
        await box.getByText("Grids baut die Suche auf (1.700 von 3.400).").waitFor();
        await settled(tab);
        expect(await fieldTop(box)).toBe(typing);
        await shoot(tab, `import-checking-light-${view.name}`);
        await box.getByText("Die Suche ist aufgebaut.").waitFor();
        expect(await box.getByRole("button", { name: "Base öffnen" }).isDisabled()).toBe(false);
        expect(await box.getByRole("textbox", { name: "Name" }).evaluate((field) => field === document.activeElement)).toBe(true);
        await settled(tab);
        expect(await fieldTop(box)).toBe(typing);
        await shoot(tab, `import-ready-light-${view.name}`);
        await expectClean(tab);
        expect(await axeViolations(tab, dialog)).toEqual([]);
        expect(new URL(tab.url()).searchParams.get("name")).toBe("Werkstatt Süd");
        // read in this page, before the base's page replaces it
        const sent = await partsSent(tab);
        await box.getByRole("button", { name: "Base öffnen" }).click();
        await tab.waitForURL(`${origin}/app/grids/${EMPTY_BASE.id}`);
        const start = calls.find((call) => call.method === "POST" && call.path === "");
        expect(start?.body).toEqual({
          kind: "import",
          key: expect.stringMatching(/^[0-9a-f-]{36}$/),
          name: "Werkstatt (Kopie)",
          fileName: FILE,
          bytes: SIZE,
        });
        // each part carries its own bytes of the file, whole, in order
        const parts = [
          { url: `/api/grids/transfers/${ID}/chunks/0`, size: TRANSFER_CHUNK_BYTES, first: 1, last: 1 },
          { url: `/api/grids/transfers/${ID}/chunks/1`, size: TRANSFER_CHUNK_BYTES, first: 2, last: 2 },
          { url: `/api/grids/transfers/${ID}/chunks/2`, size: TRANSFER_CHUNK_BYTES / 2, first: 3, last: 3 },
        ];
        expect(sent.sort((a, b) => a.url.localeCompare(b.url))).toEqual(parts);
        expect(calls.filter((call) => call.method === "PUT").map((call) => call.path)).toEqual(
          parts.map((part) => part.url.slice("/api/grids/transfers".length)),
        );
        // where the engine shows the route its body, the server got those sizes too
        if (browserName === "chromium")
          expect(calls.filter((call) => call.method === "PUT").map((call) => call.bytes)).toEqual(parts.map((part) => part.size));
        expect(calls.filter((call) => call.path.endsWith("/finish")).length).toBe(1);
        expect(patches).toEqual([{ name: "Werkstatt Süd" }]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 90_000);

  test("an unchanged name opens the base without renaming it", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      await transfers(tab, { steps: [READY] });
      let patched = 0;
      await tab.route(`${origin}/api/grids/bases/**`, (route) => {
        patched += 1;
        return route.fulfill({ status: 200, json: EMPTY_BASE });
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await box.getByRole("button", { name: "Base öffnen" }).and(tab.locator(":enabled")).click();
      await tab.waitForURL(`${origin}/app/grids/${EMPTY_BASE.id}`);
      expect(patched).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("closing a finished import keeps the name the person gave it; a name Grids refuses is said and holds nobody", async () => {
    for (const refused of [false, true]) {
      const { context, tab, errors } = await openV2(wide, "/app/grids");
      try {
        await transfers(tab, { steps: [READY] });
        const names: unknown[] = [];
        await tab.route(`${origin}/api/grids/bases/**`, (route) => {
          names.push(route.request().postDataJSON());
          return refused ? route.fulfill({ status: 503, json: { message: "down" } }) : route.fulfill({ status: 200, json: EMPTY_BASE });
        });
        await pick(tab, fromCard(tab));
        const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
        await box.getByRole("button", { name: "Base öffnen" }).and(tab.locator(":enabled")).waitFor();
        await box.getByRole("textbox", { name: "Name" }).fill("Werkstatt Süd");
        const close = box.locator('[data-slot="foot"]').getByRole("button", { name: "Schließen" });
        await close.click();
        if (refused) {
          await box.getByText("Grids konnte den Namen nicht ändern. Versuche es noch einmal.").waitFor();
          // another name is another try, the refused one is not sent again
          await box.getByRole("textbox", { name: "Name" }).fill("Werkstatt Nord");
          await close.click();
          await box.getByText("Grids konnte den Namen nicht ändern. Versuche es noch einmal.").waitFor();
          await close.click();
        }
        await box.waitFor({ state: "hidden" });
        expect(names).toEqual(refused ? [{ name: "Werkstatt Süd" }, { name: "Werkstatt Nord" }] : [{ name: "Werkstatt Süd" }]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("closing while the file goes up stops the import and takes it out of the address", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      const calls = await transfers(tab, {
        hook: async (call) => call.method === "PUT" && call.path.endsWith("/chunks/1"),
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await box.getByText("Grids lädt die Datei hoch (1,05 MB von 2,62 MB).").waitFor();
      await box.getByRole("button", { name: "Abbrechen" }).click();
      await box.waitFor({ state: "hidden" });
      expect(calls.filter((call) => call.path.endsWith("/cancel")).length).toBe(1);
      expect(new URL(tab.url()).searchParams.get("import")).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a dropped connection pauses the upload; “Erneut versuchen” goes on from the part the server has", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      let dropped = false;
      const calls = await transfers(tab, {
        steps: [READY],
        hook: async (call, route) => {
          if (call.method !== "PUT" || !call.path.endsWith("/chunks/1") || dropped) return false;
          dropped = true;
          await route.abort("connectionreset");
          return true;
        },
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await box.getByRole("status").getByText("Die Verbindung brach ab. Grids lädt weiter, wo es stand.").waitFor();
      await shoot(tab, "import-connection-light-1440");
      await box.getByRole("button", { name: "Erneut versuchen" }).click();
      await box.getByRole("button", { name: "Base öffnen" }).and(tab.locator(":enabled")).waitFor();
      expect(calls.filter((call) => call.method === "PUT").map((call) => call.path)).toEqual([
        `/${ID}/chunks/0`,
        `/${ID}/chunks/1`,
        `/${ID}/chunks/1`,
        `/${ID}/chunks/2`,
      ]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a server that does not count the parts it got stops the upload instead of sending on and on", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      const calls = await transfers(tab, {
        hook: async (call, route) => {
          if (call.method !== "PUT") return false;
          // the server answers every part with the transfer as it was before it
          await route.fulfill({ status: 200, json: transferOf() });
          return true;
        },
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await box.getByRole("status").getByText("Die Verbindung brach ab.", { exact: false }).waitFor();
      // a run sends each part once: an answer that does not count the first part stops it there
      expect(calls.filter((call) => call.method === "PUT").map((call) => call.path)).toEqual([`/${ID}/chunks/0`]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a start the server refuses says why in Grids' own words; a full slot may try again with the same key", async () => {
    for (const [status, words, again] of [
      [413, "Die Datei ist größer, als eine Base sein darf.", false],
      [429, "Es laufen schon zwei deiner Übertragungen. Versuche es, wenn eine fertig ist.", true],
      [500, "Der Import ließ sich nicht abschließen.", true],
    ] as const) {
      const { context, tab, errors } = await openV2(wide, "/app/grids");
      try {
        let refused = false;
        const calls = await transfers(tab, {
          steps: [READY],
          hook: async (call, route) => {
            if (call.method !== "POST" || call.path !== "" || refused) return false;
            refused = true;
            await route.fulfill({ status, json: { error: "server words that never show" } });
            return true;
          },
        });
        await pick(tab, fromCard(tab));
        const box = tab.getByRole("dialog", { name: "Import abgebrochen" });
        await box.getByText(words).waitFor();
        expect(await box.getByText("Grids hat nichts angelegt.").count()).toBe(1);
        expect(await box.getByText("server words", { exact: false }).count()).toBe(0);
        await box.getByRole("button", { name: "Andere Datei" }).waitFor();
        if (!again) {
          expect(await box.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
          await box.locator('[data-slot="foot"]').getByRole("button", { name: "Schließen" }).click();
          await box.waitFor({ state: "hidden" });
        } else {
          await box.getByRole("button", { name: "Erneut versuchen" }).click();
          await tab
            .getByRole("dialog", { name: "Neue Base aus einer Datei" })
            .getByRole("button", { name: "Base öffnen" })
            .and(tab.locator(":enabled"))
            .waitFor();
          const starts = calls.filter((call) => call.method === "POST" && call.path === "");
          expect(starts.length).toBe(2);
          expect((starts[0]?.body as { key: string }).key).toBe((starts[1]?.body as { key: string }).key);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a failed import says why from its stable code, never the code; one Grids may finish when it runs again offers that", async () => {
    // one code of each reason: the file's own failures want another file, Grids' own may work again
    for (const [code, words, again] of [
      ["foreign_triggers", "Jemand hat die Datei außerhalb von Grids verändert.", false],
      ["import", "Grids kann die Datei nicht als Base lesen.", false],
      ["sum_mismatch", "Eine Summe in der Datei passt nicht zu ihrer Liste.", false],
      ["upload_incomplete", "Die hochgeladene Datei ist unvollständig. Wähle sie noch einmal.", false],
      ["import_too_large", "Die Datei ist größer, als eine Base sein darf.", false],
      ["access_revoked", "Du darfst diesen Import nicht ausführen.", false],
      ["artifact_expired", "Grids hat die hochgeladene Datei nicht mehr.", false],
      ["rsql_timeout", "Grids hat seinen Speicher nicht erreicht. Versuche es noch einmal.", true],
      ["worker_stopped", "Der Import wurde unterbrochen. Versuch es noch einmal.", true],
      ["rebuild_timeout", "Grids konnte die Base aus der Datei nicht fertig aufbauen.", true],
      ["transfer_failed", "Der Import ließ sich nicht abschließen.", true],
      // a code of a newer server, and a name every object inherits: the general words, and it may run again
      ["future_code", "Der Import ließ sich nicht abschließen.", true],
      ["constructor", "Der Import ließ sich nicht abschließen.", true],
    ] as const) {
      const { context, tab, errors } = await openV2(wide, "/app/grids");
      try {
        const failed: Partial<Transfer> = {
          status: "failed",
          // a newer server's code lies outside this page's type of codes
          error: code as Transfer["error"],
          checks:
            code === "transfer_failed"
              ? // the server's own combination: an internal failure while the job checked the file
                [{ code: "is-base", state: "failed" }]
              : code === "foreign_triggers"
                ? [{ code: "foreign-triggers", state: "failed" }]
                : code === "sum_mismatch"
                  ? [
                      { code: "is-base", state: "done" },
                      { code: "readable", state: "done", tables: 12, records: 3400 },
                      { code: "sum-mismatch", state: "failed", record: "rechnungen/r-103", field: "netto", list: "positionen" },
                    ]
                  : [
                      { code: "is-base", state: "done" },
                      { code: "readable", state: "failed" },
                    ],
        };
        const calls = await transfers(tab, { steps: [RUNNING, failed, READY] });
        await pick(tab, fromCard(tab));
        const box = tab.getByRole("dialog", { name: "Import abgebrochen" });
        await box.getByText(words).waitFor();
        if (code === "foreign_triggers") await shoot(tab, "import-failed-light-1440");
        // the failed sum names where it is; a check that failed says so, never that the file is readable
        if (code === "sum_mismatch") {
          await box.getByText("In rechnungen/r-103 passt „netto“ nicht zu „positionen“.").waitFor();
          await box.getByText(READ).waitFor();
        } else if (code === "transfer_failed") {
          // the job's own failure while it checked the file never says the file is no base
          await box.getByText("Grids konnte die Datei nicht prüfen.").waitFor();
          expect(await box.getByText(/keine Grids-Base/).count()).toBe(0);
        } else if (code !== "foreign_triggers") {
          await box.getByText("Grids konnte nicht alle Datensätze lesen.").waitFor();
          expect(await box.getByText(/lesbar/).count()).toBe(0);
        }
        expect(await box.getByText(code, { exact: true }).count()).toBe(0);
        if (!again) expect(await box.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
        else {
          await box.getByRole("button", { name: "Erneut versuchen" }).click();
          await tab
            .getByRole("dialog", { name: "Neue Base aus einer Datei" })
            .getByRole("button", { name: "Base öffnen" })
            .and(tab.locator(":enabled"))
            .waitFor();
          expect(calls.filter((call) => call.path.endsWith("/retry")).length).toBe(1);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 200_000);

  test("after a reload the upload waits for its file: another or a changed one is refused, the same one goes on where it stopped", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      // the second part never arrives: the reload stops the upload after the first
      let dropped = false;
      const calls = await transfers(tab, {
        steps: [READY],
        hook: async (call, route) => {
          if (call.method !== "PUT" || !call.path.endsWith("/chunks/1") || dropped) return false;
          dropped = true;
          await route.abort("connectionreset");
          return true;
        },
      });
      await recordParts(tab);
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await box.getByRole("status").getByText("Die Verbindung brach ab.", { exact: false }).waitFor();
      await box.getByRole("textbox", { name: "Name" }).fill("Werkstatt Süd");
      await tab.waitForURL((url) => url.searchParams.get("name") === "Werkstatt Süd");
      expect(new URL(tab.url()).searchParams.get("file")).toMatch(/^[0-9a-f]{32}$/);
      await tab.reload();
      await box.getByRole("status").getByText(`Wähle „${FILE}“ noch einmal, damit Grids weiter hochlädt.`).waitFor();
      await shoot(tab, "import-refile-light-1440");
      expect(await box.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkstatt Süd");
      await box.locator(".gt-checks li").first().getByText("Grids lädt die Datei hoch (1,05 MB von 2,62 MB).").waitFor();
      const refused = `Das ist nicht „${FILE}“. Wähle diese Datei.`;
      await pick(tab, () => box.getByRole("button", { name: "Datei wählen" }).click(), { name: "andere.sqlite" });
      await box.getByRole("status").getByText(refused).waitFor();
      // the same name and size with other bytes is another file: none of it goes up after the first part
      await pick(tab, () => box.getByRole("button", { name: "Datei wählen" }).click(), { buffer: Buffer.alloc(SIZE, 9) });
      await box.getByRole("status").getByText(refused).waitFor();
      await pick(tab, () => box.getByRole("button", { name: "Datei wählen" }).click());
      await box.getByRole("button", { name: "Base öffnen" }).and(tab.locator(":enabled")).waitFor();
      expect(calls.filter((call) => call.method === "PUT").map((call) => call.path)).toEqual([
        `/${ID}/chunks/0`,
        `/${ID}/chunks/1`,
        `/${ID}/chunks/1`,
        `/${ID}/chunks/2`,
      ]);
      // the same file goes on with its own second and third part, not the first again
      expect((await partsSent(tab)).map(({ size, first, last }) => [size, first, last])).toEqual([
        [TRANSFER_CHUNK_BYTES, 2, 2],
        [TRANSFER_CHUNK_BYTES / 2, 3, 3],
      ]);
      expect(calls.filter((call) => call.method === "POST" && call.path === "").length).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("after a reload during the checks the dialog follows them on, on the first start and on a base's home", async () => {
    for (const address of [`/app/grids?import=${ID}`, `${HOME}?import=${ID}`]) {
      const { context, tab, errors } = await openV2(wide, "/app/grids");
      try {
        await transfers(tab, { start: transferOf({ ...CHECKED, bytes: SIZE, nextPart: 3 }), steps: [CHECKED, READY] });
        await tab.goto(`${origin}${address}`);
        const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
        await box.locator(".gt-checks li").first().getByText("Die Datei ist hochgeladen.").waitFor();
        await box.getByRole("button", { name: "Base öffnen" }).and(tab.locator(":enabled")).waitFor();
        expect(await box.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Werkstatt (Kopie)");
        // closing a ready import closes only the dialog: the base stays
        await box.locator('[data-slot="foot"]').getByRole("button", { name: "Schließen" }).click();
        await box.waitFor({ state: "hidden" });
        expect(new URL(tab.url()).searchParams.get("import")).toBeNull();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 30_000);

  test("closing while the start waits for its answer stops the transfer the server accepted", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const calls = await transfers(tab, {
        hook: async (call) => {
          if (call.method === "POST" && call.path === "") await held;
          return false;
        },
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await box.waitFor();
      await box.getByRole("button", { name: "Abbrechen" }).click();
      // the dialog waits for the start's answer, then stops what it started
      await box.getByRole("button", { name: "Abbrechen" }).and(tab.locator(":disabled")).waitFor();
      release();
      await box.waitFor({ state: "hidden" });
      expect(calls.filter((call) => call.path === `/${ID}/cancel`).length).toBe(1);
      expect(calls.filter((call) => call.method === "PUT").length).toBe(0);
      expect(new URL(tab.url()).searchParams.get("import")).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a retry runs once at a time, and closing while it waits stops the job it started again", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const calls = await transfers(tab, {
        steps: [{ status: "failed", error: "transfer_failed", checks: [{ code: "is-base", state: "failed" }] }],
        hook: async (call) => {
          if (call.path.endsWith("/retry")) await held;
          return false;
        },
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Import abgebrochen" });
      const retry = box.getByRole("button", { name: "Erneut versuchen" });
      await retry.click();
      // while the retry waits, neither it nor another file can start a second one
      await box.getByRole("button", { name: "Andere Datei" }).and(tab.locator(":disabled")).waitFor();
      expect(await retry.getAttribute("aria-busy")).toBe("true");
      await retry.click({ force: true });
      await box.getByRole("button", { name: "Schließen" }).first().click();
      release();
      await box.waitFor({ state: "hidden" });
      expect(calls.filter((call) => call.path.endsWith("/retry")).length).toBe(1);
      expect(calls.filter((call) => call.path.endsWith("/cancel")).length).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a cancel the server refuses reads the import: one that ended closes, one that runs keeps the dialog and is followed", async () => {
    for (const ended of [true, false]) {
      const { context, tab, errors } = await openV2(wide, "/app/grids");
      try {
        let refused = false;
        const calls = await transfers(tab, {
          steps: [RUNNING, CHECKED, CHECKED, CHECKED, CHECKED, CHECKED, CHECKED, CHECKED],
          hook: async (call, route) => {
            if (call.path.endsWith("/cancel") && !refused) {
              refused = true;
              await route.fulfill({ status: 409, json: { error: "Conflict" } });
              return true;
            }
            // the job failed before the cancel came
            if (ended && refused && call.method === "GET") {
              await route.fulfill({
                status: 200,
                json: transferOf({ status: "failed", error: "transfer_failed", bytes: SIZE, nextPart: 3 }),
              });
              return true;
            }
            return false;
          },
        });
        await pick(tab, fromCard(tab));
        const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
        await box.getByText(READ).waitFor();
        await box.getByRole("button", { name: "Abbrechen" }).click();
        if (ended) await box.waitFor({ state: "hidden" });
        else {
          await box.getByRole("status").getByText("Grids konnte den Import nicht abbrechen. Versuche es noch einmal.").waitFor();
          // the dialog reads the job on, then a second Abbrechen stops it
          const reads = () => calls.filter((call) => call.method === "GET").length;
          const before = reads();
          for (let waited = 0; reads() <= before + 1 && waited < 5_000; waited += 100)
            await new Promise((resolve) => setTimeout(resolve, 100));
          expect(reads()).toBeGreaterThan(before + 1);
          await box.getByRole("button", { name: "Abbrechen" }).click();
          await box.waitFor({ state: "hidden" });
          expect(calls.filter((call) => call.path.endsWith("/cancel")).length).toBe(2);
        }
        expect(new URL(tab.url()).searchParams.get("import")).toBeNull();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a transfer that is gone or no longer the person's ends the import instead of a connection to try on", async () => {
    for (const [method, status, words] of [
      ["PUT", 404, "Grids hat die hochgeladene Datei nicht mehr."],
      ["PUT", 403, "Du darfst diesen Import nicht ausführen."],
      ["GET", 404, "Grids hat die hochgeladene Datei nicht mehr."],
    ] as const) {
      const { context, tab, errors } = await openV2(wide, "/app/grids");
      try {
        await transfers(tab, {
          steps: [RUNNING, CHECKED],
          hook: async (call, route) => {
            if (call.method !== method || (method === "PUT" && !call.path.endsWith("/chunks/1"))) return false;
            await route.fulfill({ status, json: { error: "server words that never show" } });
            return true;
          },
        });
        await pick(tab, fromCard(tab));
        const box = tab.getByRole("dialog", { name: "Import abgebrochen" });
        await box.getByText(words).waitFor();
        expect(await box.getByRole("button", { name: "Erneut versuchen" }).count()).toBe(0);
        expect(await box.getByText("Die Verbindung brach ab.", { exact: false }).count()).toBe(0);
        await box.getByRole("button", { name: "Andere Datei" }).waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test("a retry the server took without its answer arriving: closing reads the job and stops it", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      const answer = gate();
      const calls = await transfers(tab, {
        steps: [{ status: "failed", error: "transfer_failed", checks: [{ code: "is-base", state: "failed" }] }, RUNNING],
        // the server starts the job again, then its answer is lost
        lose: async (call) => {
          if (!call.path.endsWith("/retry")) return false;
          await answer.promise;
          return true;
        },
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Import abgebrochen" });
      await box.getByRole("button", { name: "Erneut versuchen" }).click();
      await box.getByRole("button", { name: "Schließen" }).first().click();
      answer.release();
      // the dialog shows the job it read under its running title until the cancel answers, then closes
      await tab.getByRole("dialog").waitFor({ state: "hidden" });
      expect(calls.filter((call) => call.path.endsWith("/retry")).length).toBe(1);
      // the job the retry started does not stay behind
      expect(calls.filter((call) => call.path.endsWith("/cancel")).length).toBe(1);
      expect(new URL(tab.url()).searchParams.get("import")).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a retry that answers with the upload again goes on with the file, or waits for it", async () => {
    const bytes = fileBytes(SIZE);
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      // a stopped upload, opened from its address: the server takes it up again where its parts end
      const stopped = transferOf({ status: "cancelled", bytes: TRANSFER_CHUNK_BYTES, nextPart: 1 });
      let retried = false;
      const calls = await transfers(tab, {
        start: stopped,
        steps: [READY],
        hook: (call) => {
          if (call.path.endsWith("/retry")) {
            retried = true;
            return transferOf({ bytes: TRANSFER_CHUNK_BYTES, nextPart: 1 });
          }
          // until the retry, a read finds it stopped
          return !retried && call.method === "GET" ? stopped : false;
        },
      });
      await tab.goto(`${origin}/app/grids?import=${ID}&file=${printOf(bytes)}`);
      const failed = tab.getByRole("dialog", { name: "Import abgebrochen" });
      await failed.getByRole("button", { name: "Erneut versuchen" }).click();
      const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await box.getByRole("status").getByText(`Wähle „${FILE}“ noch einmal, damit Grids weiter hochlädt.`).waitFor();
      await pick(tab, () => box.getByRole("button", { name: "Datei wählen" }).click());
      await box.getByRole("button", { name: "Base öffnen" }).and(tab.locator(":enabled")).waitFor();
      expect(calls.filter((call) => call.method === "PUT").map((call) => call.path)).toEqual([`/${ID}/chunks/1`, `/${ID}/chunks/2`]);
      expect(calls.filter((call) => call.path.endsWith("/finish")).length).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("closing while the chosen file is still read for the upload that waits drops the file", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      let dropped = false;
      const calls = await transfers(tab, {
        hook: async (call, route) => {
          if (call.method !== "PUT" || !call.path.endsWith("/chunks/1") || dropped) return false;
          dropped = true;
          await route.abort("connectionreset");
          return true;
        },
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await box.getByRole("status").getByText("Die Verbindung brach ab.", { exact: false }).waitFor();
      // from the reload on, reading a file waits until the test lets it go
      const reading = await holdFingerprint(tab, false);
      await tab.reload();
      await box.getByRole("status").getByText(`Wähle „${FILE}“ noch einmal`, { exact: false }).waitFor();
      await pick(tab, () => box.getByRole("button", { name: "Datei wählen" }).click());
      await box.getByRole("button", { name: "Abbrechen" }).click();
      await box.waitFor({ state: "hidden" });
      await reading.release();
      await reading.digested();
      await settled(tab);
      // the file read too late neither opens the dialog again nor starts another transfer
      expect(await box.count()).toBe(0);
      expect(calls.filter((call) => call.method === "POST" && call.path === "").length).toBe(1);
      expect(calls.filter((call) => call.method === "PUT").length).toBe(2);
      expect(new URL(tab.url()).searchParams.get("import")).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("leaving the page while a chosen file is still read starts nothing", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      const calls = await transfers(tab);
      const reading = await holdFingerprint(tab);
      await pick(tab, fromCard(tab));
      await tab.evaluate(() => (window as unknown as { __k2GridsDispose: () => void }).__k2GridsDispose());
      await reading.release();
      await reading.digested();
      await settled(tab);
      expect(calls.length).toBe(0);
      expect(await tab.getByRole("dialog").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("a retry in doubt holds back another file until a read settles it, and closing then stops the job it started", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      let retried = false;
      let readDropped = false;
      const calls = await transfers(tab, {
        steps: [{ status: "failed", error: "transfer_failed", checks: [{ code: "is-base", state: "failed" }] }, RUNNING],
        // the read after the lost retry fails too, so the retry stays in doubt
        hook: async (call, route) => {
          if (call.path.endsWith("/retry")) retried = true;
          if (!retried || readDropped || call.method !== "GET") return false;
          readDropped = true;
          await route.abort("connectionreset");
          return true;
        },
        lose: (call) => call.path.endsWith("/retry"),
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Import abgebrochen" });
      await box.getByRole("button", { name: "Erneut versuchen" }).click();
      await box.getByRole("status").getByText("Grids konnte den Import nicht neu starten. Versuche es noch einmal.").waitFor();
      // the server may run the job again: no other file starts beside it
      await box.getByRole("button", { name: "Andere Datei" }).and(tab.locator(":disabled")).waitFor();
      // "Erneut versuchen" reads the transfer in doubt instead of sending a second retry, and follows the job it finds
      await box.getByRole("button", { name: "Erneut versuchen" }).click();
      const running = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await running.getByRole("button", { name: "Abbrechen" }).click();
      await tab.getByRole("dialog").waitFor({ state: "hidden" });
      expect(calls.filter((call) => call.path.endsWith("/retry")).length).toBe(1);
      expect(calls.filter((call) => call.path.endsWith("/cancel")).length).toBe(1);
      expect(calls.filter((call) => call.method === "POST" && call.path === "").length).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);

  test("leaving the page while closing waits for the server writes nothing and reads no more", async () => {
    const { context, tab, errors } = await openV2(wide, "/app/grids");
    try {
      const reading = gate();
      let refused = false;
      let heldRead = false;
      const calls = await transfers(tab, {
        steps: [RUNNING, CHECKED, CHECKED, CHECKED, CHECKED, CHECKED, CHECKED, CHECKED],
        hook: async (call, route) => {
          // the cancel is refused, and the read that follows waits until the page is gone
          if (call.path.endsWith("/cancel")) {
            refused = true;
            await route.fulfill({ status: 409, json: { error: "Conflict" } });
            return true;
          }
          if (refused && !heldRead && call.method === "GET") {
            heldRead = true;
            await reading.promise;
          }
          return false;
        },
      });
      await pick(tab, fromCard(tab));
      const box = tab.getByRole("dialog", { name: "Neue Base aus einer Datei" });
      await box.getByText(READ).waitFor();
      await box.getByRole("button", { name: "Abbrechen" }).click();
      for (let waited = 0; !heldRead && waited < 5_000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50));
      expect(heldRead).toBe(true);
      await tab.evaluate(() => (window as unknown as { __k2GridsDispose: () => void }).__k2GridsDispose());
      const reads = calls.filter((call) => call.method === "GET").length;
      // the read answers that the job still runs: the page that is gone does not follow it
      reading.release();
      // fixed wait: proves an absence; more than two of the flow's 1 s poll intervals pass without a read
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      expect(calls.filter((call) => call.method === "GET").length).toBe(reads);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30_000);
});
