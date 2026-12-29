import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Locator, Page, Route } from "playwright";
import { appHostCss } from "../../../../../../../packages/ui/test/app-host-fixture";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../../packages/ui/test/dialog-small-window";
import type { MailDraft } from "../../contracts";

// The dialog that invites to an event: what it sends for each choice, that a new event is made once whatever fails
// after it, that a failure keeps everything entered, and that nothing moves on the way. The test answers the APIs with
// invented data. With CLOUD_MAIL_SHOTS set to a folder, it also leaves its pictures there.
const shots = process.env.CLOUD_MAIL_SHOTS;
const ui = resolve(import.meta.dir, "../../../../../../../packages/ui");
const origin = "https://cloud.example.test";
const api = "/api/mail/mailboxes/Box001";
const views = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

const buildHarness = async (file: string): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, file)],
    target: "browser",
    format: "iife",
    conditions: ["browser"],
    plugins: [
      {
        name: "solid-calendar-invitation-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Calendar invitation harness build failed");
  return build.outputs[0]!.text();
};

const event = (id: string, spaceId: string, title: string, startsAt: string, location: string | null = null) => ({
  kind: "event",
  id,
  spaceId,
  columnId: "Colu01",
  title,
  location,
  startsAt,
  endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString(),
  allDay: false,
});
const destinations = {
  selectedSpaceId: "Space1",
  items: [
    { id: "Space1", name: "Werkstatt", color: "#2f9980" },
    { id: "Space2", name: "Messe Leipzig", color: "#c2410c" },
  ],
};
const events: Record<string, ReturnType<typeof event>[]> = {
  Space1: [
    event("Item01", "Space1", "Abstimmung Messestand", "2026-12-03T09:00:00.000Z", "Besprechungsraum 2"),
    event("Item02", "Space1", "Abnahme Ladenbau", "2026-12-04T13:00:00.000Z"),
  ],
  Space2: [],
};

let browser: Browser;
let harness: string;
let composer: string;
let css: string;
beforeAll(async () => {
  [browser, harness, composer, css] = await Promise.all([
    launchBrowser(),
    buildHarness("MailComposerCalendarDialog.browser-harness.tsx"),
    buildHarness("MailComposerEditor.browser-harness.tsx"),
    appHostCss(resolve(import.meta.dir, "../../styles/app.css")),
  ]);
  if (shots) mkdirSync(shots, { recursive: true });
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

/** Starts the page's wall clock at `at`; only `Date` changes, so timers and frames keep running. */
const pinPageClock = (at: number) => {
  const RealDate = Date;
  const offset = at - RealDate.now();
  class PinnedDate extends RealDate {
    constructor(...args: ConstructorParameters<DateConstructor> | []) {
      if (args.length === 0) super(RealDate.now() + offset);
      else super(...(args as ConstructorParameters<DateConstructor>));
    }
    static override now() {
      return RealDate.now() + offset;
    }
  }
  window.Date = PinnedDate as DateConstructor;
};

type Call = { path: string; body: unknown; request: string | undefined };
/** What the test answers a request with instead of the usual answer; `true` when it did. */
type Answer = (route: Route, path: string) => Promise<boolean>;

const openPage = async (view: { width: number; height: number }, answer: Answer | undefined, script: "harness" | "composer") => {
  const context = await browser.newContext({
    viewport: view,
    isMobile: view.width < 600,
    hasTouch: view.width < 600,
    reducedMotion: "reduce",
    colorScheme: "light",
    timezoneId: "Europe/Berlin",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  await context.addInitScript(pinPageClock, Date.parse("2026-11-30T08:20:00.000Z"));
  const errors = pageErrors(page);
  const calls: Call[] = [];
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/harness.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: harness });
    if (url.pathname === "/styles.css") return route.fulfill({ contentType: "text/css; charset=utf-8", body: css });
    if (url.pathname === "/composer.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: composer });
    if (/^\/(fonts\/)?[\w.-]+\.(woff2|css)$/.test(url.pathname)) return route.fulfill({ path: join(ui, "dist", url.pathname) });
    if (request.method() !== "GET")
      calls.push({ path: url.pathname.replace(api, ""), body: request.postDataJSON(), request: request.headers()["x-request-id"] });
    if (await answer?.(route, url.pathname.replace(api, ""))) return;
    if (url.pathname === `${api}/calendar-destinations`) return route.fulfill({ json: destinations });
    if (url.pathname === `${api}/calendar-events`) {
      if (request.method() === "GET") return route.fulfill({ json: events[url.searchParams.get("spaceId")!] });
      const input = request.postDataJSON();
      return route.fulfill({ json: { ...event("Item09", input.spaceId, input.title, input.startsAt), endsAt: input.endsAt } });
    }
    if (url.pathname === `${api}/drafts/Draft1/calendar-invitation`) return route.fulfill({ json: { id: "Draft1" } });
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body:
        '<!doctype html><html lang="de" class="light" style="--app-accent:#0f766e"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><link rel="stylesheet" href="/styles.css"></head>' +
        `<body class="k2b-ui k2-ui" style="margin:0"><div id="root"${script === "composer" ? ' style="position:fixed;inset:0;display:flex"' : ""}></div><script src="/${script}.js"></script></body></html>`,
    });
  });
  await page.goto(`${origin}/app/mail`);
  return { page, calls, errors, close: () => context.close() };
};
const open = async (
  view: { width: number; height: number },
  options: { recipientCount?: number; locale?: "en" | "de"; answer?: Answer } = {},
) => {
  const { page, calls, errors, close } = await openPage(view, options.answer, "harness");
  await page.evaluate((value) => window.openCalendarInvitation(value), {
    locale: options.locale ?? ("de" as const),
    recipientCount: options.recipientCount ?? 2,
  });
  const dialog = page.getByRole("dialog").first();
  await dialog.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  return { page, dialog, calls, errors, close };
};
/** Holds the time limits of the reads after a lost answer; calling what it returns lets the open ones run out. */
const holdReadLimits = (page: Page) =>
  page.evaluateHandle(() => {
    const open: AbortController[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => {
      if (ms !== 30_000) return real(ms);
      const controller = new AbortController();
      open.push(controller);
      return controller.signal;
    };
    return () => {
      for (const controller of open.splice(0)) controller.abort(new DOMException("The time ran out", "TimeoutError"));
    };
  });
/**
 * From now on, a read under `path` that can be ended gets no answer and no failure, however it is ended: WebKit leaves
 * an aborted `fetch` like that now and then. Calling what it returns waits for the next such read: only then does its
 * time limit exist, so only then can the limit run out.
 */
const neverSettles = (page: Page, path: string) =>
  page.evaluateHandle((path) => {
    const real = window.fetch.bind(window);
    let held = 0;
    let waiting: (() => void) | undefined;
    window.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        if (!init?.signal || (init.method ?? "GET") !== "GET" || !String(input).includes(path)) return real(input, init);
        held += 1;
        waiting?.();
        return new Promise<Response>(() => {});
      },
      { preconnect: window.fetch.preconnect },
    );
    return () =>
      new Promise<void>((resolve) => {
        waiting = () => {
          if (held === 0) return;
          held -= 1;
          waiting = undefined;
          resolve();
        };
        waiting();
      });
  }, path);
const shoot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) });
};
const closedWith = (page: Page) => page.evaluate(() => window.calendarInvitations.map((draft) => draft?.id ?? null));

for (const view of views) {
  test(`at ${view.width} px an event from the calendar is attached and no event is made`, async () => {
    const { page, dialog, calls, errors, close } = await open(view);
    try {
      const existing = dialog.getByRole("radio", { name: "Aus dem Kalender" });
      expect(await existing.isChecked()).toBe(true);
      expect(await existing.evaluate((input) => input === document.activeElement)).toBe(true);
      const picked = dialog.getByRole("combobox", { name: "Termin" });
      await dialog.getByText("Abstimmung Messestand").first().waitFor();
      const before = await dialogPlaces(dialog);
      await shoot(page, `event-existing-${view.width}`);
      await picked.click();
      await page.getByRole("option", { name: /^Abnahme Ladenbau/ }).click();
      expect(await dialogPlaces(dialog)).toEqual(before);
      // only its buttons close it, as before
      await page.keyboard.press("Escape");
      await page.mouse.click(4, 4);
      await settled(page);
      expect(await dialogPlaces(dialog)).toEqual(before);
      await dialog.getByRole("button", { name: "An die Mail hängen" }).click();
      await dialog.waitFor({ state: "detached" });
      expect(calls).toEqual([
        {
          path: "/drafts/Draft1/calendar-invitation",
          body: { itemId: "Item02", idempotencyKey: expect.any(String) },
          request: undefined,
        },
      ]);
      expect(await closedWith(page)).toEqual(["Draft1"]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`at ${view.width} px a new event is made once, whatever fails, and nothing moves or gets lost`, async () => {
    // the first event request gets no answer, then the invitation is refused, then it goes through
    const refuse: Array<"lost" | "invitation"> = ["lost", "invitation"];
    const { page, dialog, calls, errors, close } = await open(view, {
      answer: async (route, path) => {
        if (route.request().method() === "GET") return false;
        if (path === "/calendar-events" && refuse[0] === "lost") {
          refuse.shift();
          await route.abort();
          return true;
        }
        if (path.endsWith("/calendar-invitation") && refuse[0] === "invitation") {
          refuse.shift();
          await route.fulfill({ status: 500, json: { message: "Die Einladung wurde nicht angehängt." } });
          return true;
        }
        return false;
      },
    });
    try {
      await dialog.getByText("Abstimmung Messestand").first().waitFor();
      const before = await dialogPlaces(dialog);
      await dialog.getByRole("radio", { name: "Aus dem Kalender" }).focus();
      await page.keyboard.press("ArrowRight");
      const attach = dialog.getByRole("button", { name: "An die Mail hängen" });
      expect(await dialog.getByRole("radio", { name: "Neuer Termin" }).isChecked()).toBe(true);
      expect(await attach.isDisabled()).toBe(true);
      const buttons = async () => (await dialogPlaces(dialog)).parts.slice(0, 5);
      expect(await buttons()).toEqual(before.parts.slice(0, 5));
      const places = await dialogPlaces(dialog);
      const title = dialog.getByRole("textbox", { name: "Titel" });
      const location = dialog.getByRole("textbox", { name: "Ort" });
      const ends = dialog.getByRole("group", { name: "Endet" }).getByRole("textbox", { name: "Uhrzeit" });
      await title.fill("Aufbau");
      await location.fill("Halle 3");
      expect(await ends.inputValue()).toBe("11:00");
      await ends.fill("09:30");
      expect(await dialogPlaces(dialog)).toEqual(places);
      await shoot(page, `event-new-${view.width}`);
      await attach.click();
      await dialog.getByRole("alert").getByText("Das Ende muss nach dem Beginn liegen.").waitFor();
      expect(calls).toEqual([]);
      expect(await dialogPlaces(dialog)).toEqual(places);
      await shoot(page, `event-error-${view.width}`);
      await ends.fill("12:30");
      // the answer to the event gets lost: everything stays, and the next try is the same request
      await attach.click();
      await dialog.getByRole("status").getByText(/\S/).first().waitFor();
      expect(await dialogPlaces(dialog)).toEqual(places);
      expect([await title.inputValue(), await location.inputValue()]).toEqual(["Aufbau", "Halle 3"]);
      await attach.click();
      await dialog.getByText("Die Einladung wurde nicht angehängt.").waitFor();
      await dialog.getByText("Der Termin steht schon im Space.").waitFor();
      expect((await dialogPlaces(dialog)).parts[0]).toEqual(places.parts[0]!);
      await shoot(page, `event-made-${view.width}`);
      await attach.click();
      await dialog.waitFor({ state: "detached" });
      const made = {
        path: "/calendar-events",
        body: {
          spaceId: "Space1",
          title: "Aufbau",
          location: "Halle 3",
          startsAt: "2026-11-30T09:00:00.000Z",
          endsAt: "2026-11-30T11:30:00.000Z",
        },
      };
      const invited = { path: "/drafts/Draft1/calendar-invitation", body: { itemId: "Item09", idempotencyKey: expect.any(String) } };
      expect(calls.map(({ path, body }) => ({ path, body }))).toEqual([made, made, invited, invited]);
      expect(calls[0]!.request).toBeString();
      expect(calls[1]!.request).toBe(calls[0]!.request);
      expect(calls[3]!.body).toEqual(calls[2]!.body);
      expect(await closedWith(page)).toEqual(["Draft1"]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);
}

// The dialog says the server's reason for each step, whatever it is, and keeps what was typed.
test("every refusal of an event and of its invitation says the server's reason", async () => {
  let refusal: { path: string; status: number; message?: string; code?: string } | undefined;
  const { dialog, errors, close } = await open(views[0]!, {
    answer: async (route, path) => {
      if (route.request().method() === "GET" || !refusal || !path.endsWith(refusal.path)) return false;
      const { path: _, ...json } = refusal;
      if (refusal.status === 0) await route.abort();
      else await route.fulfill({ status: refusal.status, json });
      return true;
    },
  });
  try {
    await dialog.getByText("Abstimmung Messestand").first().waitFor();
    await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
    await dialog.getByRole("textbox", { name: "Titel" }).fill("Aufbau");
    const attach = dialog.getByRole("button", { name: "An die Mail hängen" });
    // the event first; once it is made, the invitation
    for (const path of ["/calendar-events", "/calendar-invitation"]) {
      const [unclear, failed] =
        path === "/calendar-events"
          ? ["Es ist nicht sicher, ob der Termin angelegt wurde.", "Der Termin konnte nicht erstellt werden"]
          : ["Es ist nicht sicher, ob die Einladung angehängt wurde.", "Die Einladung konnte nicht angehängt werden"];
      // without an answer of Mail nobody knows whether it happened, unless the gateway never asked
      for (const [status, code, says] of [
        [504, "upstream_timeout", unclear],
        [503, "maintenance", failed],
        [503, "upstream_connection_closed", unclear],
        [503, "gateway_resource_exhausted", failed],
        [503, "app_unavailable", unclear],
      ] as const) {
        refusal = { path, status, code };
        await attach.click();
        await dialog.getByRole("status").getByText(says).waitFor();
      }
      for (const status of [400, 403, 404, 409, 500]) {
        const message = `Grund ${status} für ${path.slice(1)}`;
        refusal = { path, status, message };
        await attach.click();
        await dialog.getByRole("status").getByText(message).waitFor();
        expect(await dialog.getByText("Der Termin steht schon im Space.").filter({ visible: true }).count()).toBe(
          path === "/calendar-invitation" ? 1 : 0,
        );
      }
      refusal = { path, status: 0 };
      await attach.click();
      await dialog.getByRole("status").getByText(unclear).waitFor();
    }
    refusal = undefined;
    await attach.click();
    await dialog.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

/** The server's side of an event request and of an invitation request: what one ID or key does, whatever comes with it. */
const refusals = {
  timeout: { status: 504, json: { code: "upstream_timeout" } },
  draftChanged: { status: 409, json: { code: "CONFLICT", message: "Der aktuelle Stand hat sich geändert." } },
  otherInput: { status: 409, json: { code: "IDEMPOTENCY_CONFLICT", message: "Idempotency-Key" } },
  running: { status: 409, json: { code: "IDEMPOTENCY_IN_PROGRESS", message: "Idempotency-Key" } },
  open: { status: 409, json: { code: "IDEMPOTENCY_UNCERTAIN", message: "Idempotency-Key" } },
  failed: { status: 500, json: { code: "INTERNAL", message: "Spaces konnte es nicht vermerken" } },
} as const;
const attachAgain = "Versuche es noch einmal, sie entsteht nur einmal.";

for (const source of ["existing", "create"] as const)
  test(`an invitation keeps its key until it is certain, and nothing else can be chosen until then (${source})`, async () => {
    const answers: (keyof typeof refusals)[] = ["timeout", "draftChanged", "running", "failed"];
    const { dialog, calls, errors, close } = await open(views[0]!, {
      answer: async (route, path) => {
        const refusal = path.endsWith("/calendar-invitation") ? answers.shift() : undefined;
        if (refusal) await route.fulfill(refusals[refusal]);
        return refusal !== undefined;
      },
    });
    try {
      await dialog.getByText("Abstimmung Messestand").first().waitFor();
      if (source === "create") {
        await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
        await dialog.getByRole("textbox", { name: "Titel" }).fill("Aufbau");
      }
      const places = await dialogPlaces(dialog);
      const attach = dialog.getByRole("button", { name: "An die Mail hängen" });
      for (const says of [
        "Es ist nicht sicher, ob die Einladung angehängt wurde.",
        "Der aktuelle Stand hat sich geändert.",
        "Es ist nicht sicher, ob die Einladung angehängt wurde.",
        "Spaces konnte es nicht vermerken.",
      ]) {
        await attach.click();
        await dialog.getByRole("status").getByText(`${says} ${attachAgain}`, { exact: true }).waitFor();
        expect((await dialogPlaces(dialog)).parts[0]).toEqual(places.parts[0]!);
        for (const control of [
          dialog.getByRole("radio", { name: "Neuer Termin" }),
          dialog.getByRole("combobox", { name: "Space" }),
          ...(source === "existing" ? [dialog.getByRole("combobox", { name: "Termin" })] : []),
        ])
          expect(await control.isDisabled()).toBe(true);
      }
      await attach.click();
      await dialog.waitFor({ state: "detached" });
      const tries = calls.filter((call) => call.path.endsWith("/calendar-invitation"));
      expect(tries).toHaveLength(5);
      expect(new Set(tries.map((call) => JSON.stringify(call.body))).size).toBe(1);
      expect(calls.filter((call) => call.path === "/calendar-events")).toHaveLength(source === "create" ? 1 : 0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("a draft that changed on the first try leaves the choice open and the key as it is", async () => {
  const answers: (keyof typeof refusals)[] = ["draftChanged"];
  const { page, dialog, calls, errors, close } = await open(views[0]!, {
    answer: async (route, path) => {
      const refusal = path.endsWith("/calendar-invitation") ? answers.shift() : undefined;
      if (refusal) await route.fulfill(refusals[refusal]);
      return refusal !== undefined;
    },
  });
  try {
    await dialog.getByText("Abstimmung Messestand").first().waitFor();
    const attach = dialog.getByRole("button", { name: "An die Mail hängen" });
    await attach.click();
    await dialog.getByRole("status").getByText("Der aktuelle Stand hat sich geändert.", { exact: true }).waitFor();
    // nothing is attached, so another event is a choice, and it has a key of its own
    await dialog.getByRole("combobox", { name: "Termin" }).click();
    await page.getByRole("option", { name: /^Abnahme Ladenbau/ }).click();
    await attach.click();
    await dialog.waitFor({ state: "detached" });
    const [first, second] = calls.map((call) => call.body as { itemId: string; idempotencyKey: string });
    expect([first!.itemId, second!.itemId]).toEqual(["Item01", "Item02"]);
    expect(second!.idempotencyKey).not.toBe(first!.idempotencyKey);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a key the server takes no more is replaced at once, but not silently where an invitation may be attached", async () => {
  for (const [answers, sends] of [
    // the recipients changed after a try that attached nothing
    [
      ["draftChanged", "otherInput"],
      [0, 0, 1],
    ],
    // Spaces gave no answer to the first try, so nothing was attached under its key
    [
      ["failed", "open"],
      [0, 0, 1],
    ],
    // the first try may have attached one for other recipients: the person hears of it before a second one goes out
    [
      ["timeout", "otherInput", "stop"],
      [0, 0, 1],
    ],
  ] as const) {
    const left: string[] = [...answers];
    const { dialog, calls, errors, close } = await open(views[0]!, {
      answer: async (route, path) => {
        const refusal = path.endsWith("/calendar-invitation") ? left[0] : undefined;
        if (!refusal || refusal === "stop") return false;
        left.shift();
        await route.fulfill(refusals[refusal as keyof typeof refusals]);
        return true;
      },
    });
    try {
      await dialog.getByText("Abstimmung Messestand").first().waitFor();
      const attach = dialog.getByRole("button", { name: "An die Mail hängen" });
      await attach.click();
      await dialog.getByRole("status").getByText(/\S/).first().waitFor();
      await attach.click();
      if ((answers as readonly string[]).includes("stop")) {
        await dialog.getByRole("status").getByText("Termin, Empfänger oder Absender der Mail haben sich geändert.").waitFor();
        expect(await dialog.getByText(attachAgain).count()).toBe(0);
        expect(calls).toHaveLength(2);
        await attach.click();
      }
      await dialog.waitFor({ state: "detached" });
      const keys = calls.map((call) => (call.body as { idempotencyKey: string }).idempotencyKey);
      const order = [...new Set(keys)];
      expect(keys.map((key) => order.indexOf(key))).toEqual([...sends]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }
}, 60_000);

// One dialog makes one event, also when the person corrects it after an answer that got lost. This stands in for Mail and
// Spaces: one ID makes one event, repeats its answer for the same words, and refuses other words.
type Sent = { spaceId: string; title: string; location?: string; startsAt: string; endsAt: string };
const calendar = (first: { arrives: boolean; frozen?: boolean; running?: number }) => {
  const made: (Sent & { id: string })[] = [];
  const under = new Map<string, { sent: string; answer?: ReturnType<typeof event> }>();
  let requests = 0;
  let running = first.running ?? 0;
  const answer: Answer = async (route, path) => {
    if (path !== "/calendar-events") return false;
    const request = route.request();
    const item = (entry: Sent & { id: string }) => ({
      ...event(entry.id, entry.spaceId, entry.title, entry.startsAt, entry.location ?? null),
      endsAt: entry.endsAt,
    });
    if (request.method() === "GET") {
      const spaceId = new URL(request.url()).searchParams.get("spaceId")!;
      await route.fulfill({ json: [...made.filter((entry) => entry.spaceId === spaceId).map(item), ...events[spaceId]!] });
      return true;
    }
    requests += 1;
    const id = request.headers()["x-request-id"]!;
    const input: Sent = request.postDataJSON();
    const sent = JSON.stringify(input);
    const known = under.get(id);
    const lost = requests === 1;
    if (known && known.sent !== sent) {
      await route.fulfill(refusals.otherInput);
      return true;
    }
    // the ID of a request that nobody knows the end of is of no use any more
    if (known && !known.answer) {
      await route.fulfill(refusals.open);
      return true;
    }
    if (known && running > 0) {
      running -= 1;
      await route.fulfill(refusals.running);
      return true;
    }
    if (!known && (!lost || first.arrives)) {
      const entry = { ...input, id: `New0${made.length + 1}` };
      made.push(entry);
      under.set(id, { sent, answer: lost && first.frozen ? undefined : item(entry) });
    }
    if (lost && first.frozen && !under.has(id)) under.set(id, { sent });
    if (lost) await route.fulfill(refusals.timeout);
    else await route.fulfill({ json: under.get(id)!.answer });
    return true;
  };
  return { made, answer };
};
const corrections: Record<string, (page: Page, dialog: Locator) => Promise<void>> = {
  "nothing changed": async () => {},
  "another title": (_, dialog) => dialog.getByRole("textbox", { name: "Titel" }).fill("Aufbau Messe"),
  "another place": (_, dialog) => dialog.getByRole("textbox", { name: "Ort" }).fill("Halle 4"),
  "another end": (_, dialog) => dialog.getByRole("group", { name: "Endet" }).getByRole("textbox", { name: "Uhrzeit" }).fill("12:30"),
  "another Space": async (page, dialog) => {
    await dialog.getByRole("combobox", { name: "Space" }).click();
    await page.getByRole("option", { name: "Messe Leipzig" }).click();
  },
};
for (const [name, correct, view] of Object.entries(corrections).flatMap(([name, correct]) =>
  views.map((view) => [name, correct, view] as const),
))
  for (const first of [
    { arrives: true },
    { arrives: false },
    // the first request is still being worked on when the next one comes
    { arrives: true, running: 1 },
    // the server never learned how the first one ended and takes its ID no more
    { arrives: true, frozen: true },
    { arrives: false, frozen: true },
  ])
    test(`at ${view.width} px one event after an answer that got lost, ${name}: ${JSON.stringify(first)}`, async () => {
      const { made, answer } = calendar(first);
      const { page, dialog, calls, errors, close } = await open(view, { answer });
      try {
        await dialog.getByText("Abstimmung Messestand").first().waitFor();
        const places = await dialogPlaces(dialog);
        await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
        await dialog.getByRole("textbox", { name: "Titel" }).fill("Aufbau");
        await dialog.getByRole("textbox", { name: "Ort" }).fill("Halle 3");
        const attach = dialog.getByRole("button", { name: "An die Mail hängen" });
        const status = dialog.getByRole("status");
        const unclear = status.getByText(
          "Es ist nicht sicher, ob der Termin angelegt wurde. Versuche es noch einmal, er entsteht nur einmal.",
        );
        await attach.click();
        await unclear.waitFor();
        await correct(page, dialog);
        await attach.click();
        if (first.running) {
          await unclear.waitFor();
          await dialog.locator('[data-slot="foot"] [aria-busy="true"]').waitFor({ state: "detached" });
          await attach.click();
        }
        const corrected = name !== "nothing changed";
        if (first.arrives && corrected) {
          // the event is there with its first words: the person sees them before its invitation goes out
          await status.getByText("Der Termin steht so im Space, wie du ihn zuerst abgeschickt hast.").waitFor();
          for (const words of ["Aufbau", "Halle 3"])
            await dialog.getByText(words, { exact: true }).filter({ visible: true }).first().waitFor();
          expect(await dialog.getByRole("combobox", { name: "Space" }).innerText()).toContain("Werkstatt");
          expect(calls.some((call) => call.path.endsWith("/calendar-invitation"))).toBe(false);
          expect((await dialogPlaces(dialog)).parts[0]).toEqual(places.parts[0]!);
          await shoot(page, `event-first-words-${name.replaceAll(" ", "-")}-${view.width}`);
          await attach.click();
        }
        await dialog.waitFor({ state: "detached" });
        expect(made).toHaveLength(1);
        const invitations = calls.filter((call) => call.path.endsWith("/calendar-invitation"));
        expect(invitations.map((call) => call.body)).toEqual([{ itemId: made[0]!.id, idempotencyKey: expect.any(String) }]);
        // without an event from the first try the corrected words count
        const words = { "another title": made[0]!.title === "Aufbau Messe", "another place": made[0]!.location === "Halle 4" };
        if (name in words) expect(words[name as keyof typeof words]).toBe(!first.arrives);
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

test("the way back keeps a new event's words, a Space without events says so, and a small window keeps the buttons", async () => {
  const { page, dialog, calls, errors, close } = await open(views[1]!);
  try {
    await dialog.getByText("Abstimmung Messestand").first().waitFor();
    const places = await dialogPlaces(dialog);
    const create = dialog.getByRole("radio", { name: "Neuer Termin" });
    const existing = dialog.getByRole("radio", { name: "Aus dem Kalender" });
    await create.check();
    await dialog.getByRole("textbox", { name: "Titel" }).fill("Aufbau");
    await existing.check();
    await dialog.getByRole("combobox", { name: "Space" }).click();
    await page.getByRole("option", { name: "Messe Leipzig" }).click();
    await dialog.getByText("Dieser Space hat noch keine Termine: Wähle „Neuer Termin“.").waitFor();
    expect(await dialog.getByRole("button", { name: "An die Mail hängen" }).isDisabled()).toBe(true);
    expect(await dialogPlaces(dialog)).toEqual(places);
    await create.check();
    expect(await dialog.getByRole("textbox", { name: "Titel" }).inputValue()).toBe("Aufbau");
    expect(await inSmallWindow(dialog)).toEqual({ buttons: true, end: true });
    await dialog.getByRole("button", { name: "Abbrechen" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(calls).toEqual([]);
    expect(await closedWith(page)).toEqual([null]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("what the server cannot answer says so at its field with a way to try again; without a recipient nothing is sent", async () => {
  let failing = true;
  const { dialog, calls, errors, close } = await open(views[0]!, {
    locale: "en",
    recipientCount: 0,
    answer: async (route, path) => {
      if (!failing || path !== "/calendar-destinations") return false;
      await route.fulfill({ status: 503, json: { message: "Unavailable" } });
      return true;
    },
  });
  try {
    await dialog.getByRole("alert").getByText("Spaces could not be loaded.").waitFor();
    const places = await dialogPlaces(dialog);
    failing = false;
    await dialog.getByRole("button", { name: "Retry" }).click();
    await dialog.getByText("Abstimmung Messestand").first().waitFor();
    expect((await dialogPlaces(dialog)).parts[0]).toEqual(places.parts[0]!);
    await dialog.getByRole("button", { name: "Attach to the mail" }).click();
    await dialog.getByRole("status").getByText("Add at least one To or Cc recipient first.").waitFor();
    expect(calls).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

// The composer keeps what a dialog left open as long as the draft is open. This stands in for Mail and Spaces: one key
// attaches one invitation for the same recipients, whatever became of its answers.
const storedDraft: MailDraft = {
  id: "Draft1",
  mailboxId: "Box001",
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  quoteSource: null,
  senderIdentityId: "Send01",
  signatureTemplateId: null,
  to: [{ name: null, address: "messe@example.test" }],
  cc: [],
  bcc: [],
  subject: "Messestand",
  body: "Hallo",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
  attachments: [],
  suggestion: false,
  suggestedBy: null,
  createdBy: { kind: "user", userId: "Usr001" },
  lastEditedBy: { kind: "user", userId: "Usr001" },
  lastEditedByDisplayName: "Ada",
  recoveryCopyCount: 0,
  revision: 1,
  state: "draft",
  deliveryClass: "normal",
  createdAt: "2026-11-30T08:00:00.000Z",
  updatedAt: "2026-11-30T08:00:00.000Z",
};
/** What happens to the answers of an invitation, one after the other: made without an answer, not made, or answered. */
type Fate = "answer lost" | "never arrives" | "answered";
const composerServer = (fates: Fate[], other: Answer = async () => false) => {
  let draft = storedDraft;
  let unread = 0;
  const keys = new Map<string, string>();
  const answer: Answer = async (route, path) => {
    const method = route.request().method();
    if (await other(route, path)) return true;
    if (path.endsWith("/calendar-invitation")) {
      const { itemId, idempotencyKey }: { itemId: string; idempotencyKey: string } = route.request().postDataJSON();
      const fate = fates.shift() ?? "answered";
      const sent = JSON.stringify([itemId, draft.to]);
      if (keys.has(idempotencyKey) && keys.get(idempotencyKey) !== sent) {
        await route.fulfill(refusals.otherInput);
        return true;
      }
      if (fate !== "never arrives" && !keys.has(idempotencyKey)) {
        keys.set(idempotencyKey, sent);
        const attachment = {
          id: `Attac${draft.attachments.length + 1}`,
          filename: "invitation.ics",
          contentType: "text/calendar; method=REQUEST; charset=utf-8",
          byteLength: 900,
          contentHash: String(draft.attachments.length).repeat(64),
          position: draft.attachments.length,
          createdAt: storedDraft.createdAt,
        };
        draft = { ...draft, attachments: [...draft.attachments, attachment], revision: draft.revision + 1 };
      }
      await route.fulfill(fate === "answered" ? { json: draft } : refusals.timeout);
      return true;
    }
    if (path === "/drafts/Draft1" && method === "GET") {
      if (unread > 0) {
        unread -= 1;
        await route.fulfill({ status: 503, json: { code: "app_unavailable" } });
      } else await route.fulfill({ json: draft });
      return true;
    }
    if (path === "/drafts/Draft1" && method === "PUT") {
      const saved: { expectedRevision: number; draft: Partial<MailDraft> } = route.request().postDataJSON();
      if (saved.expectedRevision !== draft.revision) await route.fulfill(refusals.draftChanged);
      else {
        draft = { ...draft, ...saved.draft, revision: draft.revision + 1 };
        await route.fulfill({ json: draft });
      }
      return true;
    }
    if (path === "/drafts/Draft1/lease") {
      const holder = { kind: "user", id: "Usr001", displayName: "Ada", avatarHash: null };
      const expiresAt = "2026-11-30T20:00:00.000Z";
      await route.fulfill({ json: { token: crypto.randomUUID(), holder, own: true, acquiredAt: storedDraft.createdAt, expiresAt } });
      return true;
    }
    if (path.endsWith("/compose-preview")) {
      await route.fulfill({ json: { html: "<p>Hallo</p>", text: "Hallo", formattingWarnings: [] } });
      return true;
    }
    return false;
  };
  return {
    answer,
    draft: () => draft,
    loseReads: (count: number) => {
      unread = count;
    },
  };
};
const openComposer = async (view: { width: number; height: number }, answer: Answer) => {
  const opened = await openPage(view, answer, "composer");
  const { page } = opened;
  await page.evaluate(
    (serverDraft) =>
      window.mountComposer({
        locale: "de",
        intent: "new",
        signatureTemplateId: null,
        serverTransport: true,
        serverDraft,
        calendar: true,
      }),
    storedDraft,
  );
  // the subject takes input while the draft still opens; an invitation needs the opened draft, as every action does
  await page.getByRole("button", { name: "Dateien anhängen", disabled: false }).first().waitFor();
  const dialog = page.getByRole("dialog", { name: "Termin einladen" });
  const invite = async () => {
    await page.evaluate(() => window.inviteFromComposer());
    await dialog.getByRole("combobox", { name: "Termin", disabled: false }).waitFor();
  };
  const files = page.getByText("invitation.ics", { exact: true });
  const attach = dialog.getByRole("button", { name: "An die Mail hängen" });
  const cancel = async () => {
    await dialog.getByRole("button", { name: "Abbrechen" }).click();
    await dialog.waitFor({ state: "detached" });
  };
  return { ...opened, dialog, invite, files, attach, cancel };
};
const uncertain = "Es ist nicht sicher, ob die Einladung angehängt wurde.";

for (const view of views) {
  test(`at ${view.width} px the composer shows an invitation whose answer got lost, and the next dialog attaches no second one`, async () => {
    const server = composerServer(["answer lost"]);
    const { page, dialog, invite, files, attach, cancel, errors, close } = await openComposer(view, server.answer);
    try {
      await invite();
      await attach.click();
      await dialog.getByRole("status").getByText(uncertain).waitFor();
      expect(await files.count()).toBe(0);
      await cancel();
      await files.waitFor();
      // in the toast on screen: the page says the sentence a second time for a screen reader
      await page.locator(".k2b-toast__description").getByText("Die Einladung wurde an diesen Entwurf angehängt.").waitFor();
      await shoot(page, `composer-after-cancel-${view.width}`);
      await invite();
      await attach.click();
      await dialog.waitFor({ state: "detached" });
      await settled(page);
      expect(server.draft().attachments).toHaveLength(1);
      expect(await files.count()).toBe(1);
      // the composer goes on from the draft it read, so the next save is taken
      await page.locator('input[aria-label="Betreff"]').fill("Messestand Halle 3");
      await page.waitForResponse((response) => response.request().method() === "PUT" && response.ok());
      expect(server.draft()).toMatchObject({ subject: "Messestand Halle 3", attachments: [{ filename: "invitation.ics" }] });
      // attached for certain, the same event chosen again is a new wish
      await invite();
      await attach.click();
      await dialog.waitFor({ state: "detached" });
      expect(server.draft().attachments).toHaveLength(2);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  for (const arrives of [true, false])
    for (const words of ["as they are", "typed again"])
      test(`at ${view.width} px a new event whose answer got lost is made once over two dialogs, arrived=${arrives}, words ${words}`, async () => {
        const spaces = calendar({ arrives });
        const server = composerServer([], spaces.answer);
        const { page, dialog, invite, attach, cancel, errors, close } = await openComposer(view, server.answer);
        try {
          const title = dialog.getByRole("textbox", { name: "Titel" });
          await invite();
          await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
          await title.fill("Aufbau");
          await attach.click();
          await dialog.getByRole("status").getByText("Es ist nicht sicher, ob der Termin angelegt wurde.").waitFor();
          await cancel();
          await invite();
          await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
          expect(await title.inputValue()).toBe("Aufbau");
          if (words === "typed again") {
            await title.fill("");
            await title.fill("Aufbau");
          }
          await attach.click();
          await dialog.waitFor({ state: "detached" });
          expect(spaces.made.map((event) => event.title)).toEqual(["Aufbau"]);
          expect(server.draft().attachments).toHaveLength(1);
          // this one is there for certain, so the next one with the same words is another event
          await invite();
          await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
          expect(await title.inputValue()).toBe("");
          await title.fill("Aufbau");
          await attach.click();
          await dialog.waitFor({ state: "detached" });
          await settled(page);
          expect(spaces.made).toHaveLength(2);
          expect(errors).toEqual([]);
        } finally {
          await close();
        }
      }, 60_000);
}

test("a new event that is there while its invitation got no answer is made once, and so is its invitation", async () => {
  const spaces = calendar({ arrives: true });
  const server = composerServer(["answer lost"], spaces.answer);
  const { page, dialog, invite, files, attach, cancel, errors, close } = await openComposer(views[0]!, server.answer);
  try {
    const space = dialog.getByRole("combobox", { name: "Space" });
    for (const says of ["Es ist nicht sicher, ob der Termin angelegt wurde.", uncertain, undefined]) {
      await invite();
      await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
      if (spaces.made.length === 0) {
        await space.click();
        await page.getByRole("option", { name: "Messe Leipzig" }).click();
      }
      expect(await space.innerText()).toContain("Messe Leipzig");
      await dialog.getByRole("textbox", { name: "Titel" }).fill("Aufbau");
      await attach.click();
      if (!says) break;
      await dialog.getByRole("status").getByText(says).waitFor();
      await cancel();
    }
    await dialog.waitFor({ state: "detached" });
    expect(spaces.made).toHaveLength(1);
    expect(server.draft().attachments).toHaveLength(1);
    expect(await files.count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("another event chosen on purpose after an answer that got lost gets an invitation of its own", async () => {
  const spaces = calendar({ arrives: true });
  const server = composerServer(["never arrives"], spaces.answer);
  const { page, dialog, invite, files, attach, cancel, errors, close } = await openComposer(views[0]!, server.answer);
  try {
    await invite();
    await attach.click();
    await dialog.getByRole("status").getByText(uncertain).waitFor();
    await cancel();
    await settled(page);
    expect(await files.count()).toBe(0);
    await invite();
    const picked = dialog.getByRole("combobox", { name: "Termin" });
    expect(await picked.isDisabled()).toBe(false);
    await picked.click();
    await page.getByRole("option", { name: /^Abnahme Ladenbau/ }).click();
    await attach.click();
    await dialog.waitFor({ state: "detached" });
    await files.waitFor();
    expect(server.draft().attachments).toHaveLength(1);
    // a new event with an unknown end that the person then picks from the calendar is known, too
    await invite();
    await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
    await dialog.getByRole("textbox", { name: "Titel" }).fill("Aufbau");
    await attach.click();
    await dialog.getByRole("status").getByText("Es ist nicht sicher, ob der Termin angelegt wurde.").waitFor();
    await cancel();
    await invite();
    await picked.click();
    await page.getByRole("option", { name: /^Aufbau/ }).click();
    await attach.click();
    await dialog.waitFor({ state: "detached" });
    await invite();
    await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
    await dialog.getByRole("textbox", { name: "Titel" }).fill("Abbau");
    await attach.click();
    await dialog.waitFor({ state: "detached" });
    expect(spaces.made.map((event) => event.title)).toEqual(["Aufbau", "Abbau"]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("other recipients after an answer that got lost: the person hears of the earlier invitation before a second one goes out", async () => {
  const server = composerServer(["answer lost"]);
  const { page, dialog, invite, files, attach, cancel, errors, close } = await openComposer(views[0]!, server.answer);
  try {
    await invite();
    await attach.click();
    await dialog.getByRole("status").getByText(uncertain).waitFor();
    await cancel();
    await files.waitFor();
    const to = page.locator('input[role="combobox"]').first();
    await to.fill("ladenbau@example.test");
    await to.press("Enter");
    await invite();
    await attach.click();
    await dialog.getByRole("status").getByText("Termin, Empfänger oder Absender der Mail haben sich geändert.").waitFor();
    expect(server.draft().attachments).toHaveLength(1);
    await attach.click();
    await dialog.waitFor({ state: "detached" });
    expect(server.draft().attachments).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

for (const view of views)
  test(`at ${view.width} px the composer says that it reads the draft again, and is free again after that`, async () => {
    const held: Route[] = [];
    let holding = false;
    const server = composerServer(["answer lost"], async (route, path) => {
      if (!holding || path !== "/drafts/Draft1" || route.request().method() !== "GET") return false;
      held.push(route);
      return true;
    });
    const { page, dialog, invite, files, attach, cancel, errors, close } = await openComposer(view, server.answer);
    const subject = page.locator('input[aria-label="Betreff"]');
    const reading = page.getByRole("status").getByText("Liest den Entwurf neu …");
    const busy = page.locator('[aria-busy="true"]').filter({ has: subject });
    const unread = page.getByText("der Entwurf konnte nicht neu gelesen werden.");
    try {
      await invite();
      await attach.click();
      await dialog.getByRole("status").getByText(uncertain).waitFor();
      holding = true;
      await cancel();
      // after "Cancel", and once more when the dialog is asked for: the first answer is a failure, the second one the draft
      for (const answered of [false, true]) {
        await reading.waitFor();
        await busy.waitFor();
        // words a person can read, not only the copy of one pixel for a screen reader
        const seen = await reading.boundingBox();
        expect(seen!.width).toBeGreaterThan(100);
        expect(seen!.x + seen!.width).toBeLessThanOrEqual(view.width);
        // a live region inside a busy part would stay silent
        expect(await reading.evaluate((element) => element.closest('[aria-busy="true"]') === null)).toBe(true);
        expect(await subject.isEditable()).toBe(false);
        await shoot(page, `composer-reads-again-${view.width}`);
        const route = held.shift();
        if (!route) throw new Error("The draft was not read");
        if (answered) await route.fulfill({ json: server.draft() });
        else {
          await route.fulfill({ status: 503, json: { code: "app_unavailable" } });
          await unread.waitFor();
          await page.getByRole("button", { name: "Schließen" }).last().click();
        }
        await reading.waitFor({ state: "detached" });
        await busy.waitFor({ state: "detached" });
        if (answered) break;
        await page.locator('input[aria-label="Betreff"]:not([readonly])').waitFor();
        await page.evaluate(() => window.inviteFromComposer());
      }
      await dialog.getByRole("combobox", { name: "Termin", disabled: false }).waitFor();
      await cancel();
      await files.waitFor();
      await subject.fill("Messestand Halle 3");
      expect(await subject.inputValue()).toBe("Messestand Halle 3");
      expect(held).toEqual([]);
      expect(server.draft().attachments).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("a draft that cannot be read again says so, and nothing more is attached before it was read", async () => {
  const server = composerServer(["answer lost"]);
  const { page, dialog, invite, files, attach, cancel, errors, close } = await openComposer(views[0]!, server.answer);
  try {
    await invite();
    await attach.click();
    await dialog.getByRole("status").getByText(uncertain).waitFor();
    server.loseReads(2);
    await cancel();
    const unread = page.getByText("der Entwurf konnte nicht neu gelesen werden.");
    for (const again of [true, false]) {
      await unread.waitFor();
      expect(await dialog.count()).toBe(0);
      await page.getByRole("button", { name: "Schließen" }).last().click();
      await unread.waitFor({ state: "detached" });
      if (again) await page.evaluate(() => window.inviteFromComposer());
    }
    await invite();
    await files.waitFor();
    await cancel();
    expect(server.draft().attachments).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a read of the draft that never gets an answer ends, and the composer is free again", async () => {
  const server = composerServer(["answer lost"]);
  const { page, dialog, invite, attach, cancel, errors, close } = await openComposer(views[0]!, server.answer);
  const reading = page.getByRole("status").getByText("Liest den Entwurf neu …");
  const unread = page.getByText("der Entwurf konnte nicht neu gelesen werden.");
  try {
    const runOut = await holdReadLimits(page);
    await invite();
    await attach.click();
    await dialog.getByRole("status").getByText(uncertain).waitFor();
    const asked = await neverSettles(page, "/drafts/Draft1");
    await cancel();
    // after "Cancel", and once more when the dialog is asked for
    for (const read of [1, 2]) {
      await asked.evaluate((next) => next());
      await reading.waitFor();
      await runOut.evaluate((run) => run());
      await unread.waitFor();
      await page.getByRole("button", { name: "Schließen" }).last().click();
      await unread.waitFor({ state: "detached" });
      await reading.waitFor({ state: "detached" });
      await page.locator('input[aria-label="Betreff"]:not([readonly])').waitFor();
      if (read === 1) await page.evaluate(() => window.inviteFromComposer());
    }
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a look into the Space that never gets an answer ends, and the dialog can be closed", async () => {
  const space = calendar({ arrives: true, frozen: true });
  const { page, dialog, errors, close } = await open(views[0]!, { answer: space.answer });
  try {
    await dialog.getByText("Abstimmung Messestand").first().waitFor();
    const runOut = await holdReadLimits(page);
    await dialog.getByRole("radio", { name: "Neuer Termin" }).check();
    await dialog.getByRole("textbox", { name: "Titel" }).fill("Aufbau");
    const attach = dialog.getByRole("button", { name: "An die Mail hängen" });
    const unclear = dialog.getByRole("status").getByText("Es ist nicht sicher, ob der Termin angelegt wurde.");
    await attach.click();
    await unclear.waitFor();
    const asked = await neverSettles(page, "/calendar-events");
    await attach.click();
    // the event is sent again first; the look into the Space begins with its answer
    await asked.evaluate((next) => next());
    await runOut.evaluate((run) => run());
    await unclear.waitFor();
    await dialog.getByRole("button", { name: "Abbrechen" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(space.made).toHaveLength(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);
