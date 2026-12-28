import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Browser, Locator, Page, Route } from "playwright";
import { appHostCss } from "../../../../../../../packages/ui/test/app-host-fixture";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../../packages/ui/test/dialog-small-window";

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

const buildHarness = async (): Promise<string> => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "MailComposerCalendarDialog.browser-harness.tsx")],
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
let css: string;
beforeAll(async () => {
  [browser, harness, css] = await Promise.all([
    launchBrowser(),
    buildHarness(),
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

const open = async (
  view: { width: number; height: number },
  options: { recipientCount?: number; locale?: "en" | "de"; answer?: Answer } = {},
) => {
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
    if (/^\/(fonts\/)?[\w.-]+\.(woff2|css)$/.test(url.pathname)) return route.fulfill({ path: join(ui, "dist", url.pathname) });
    if (request.method() !== "GET")
      calls.push({ path: url.pathname.replace(api, ""), body: request.postDataJSON(), request: request.headers()["x-request-id"] });
    if (await options.answer?.(route, url.pathname.replace(api, ""))) return;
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
        '<body class="k2b-ui k2-ui" style="margin:0"><script src="/harness.js"></script></body></html>',
    });
  });
  await page.goto(`${origin}/app/mail`);
  await page.evaluate((value) => window.openCalendarInvitation(value), {
    locale: options.locale ?? ("de" as const),
    recipientCount: options.recipientCount ?? 2,
  });
  const dialog = page.getByRole("dialog").first();
  await dialog.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  return { page, dialog, calls, errors, close: () => context.close() };
};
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
        await dialog.getByRole("status").getByText("Empfänger oder Absender der Mail haben sich geändert.").waitFor();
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
