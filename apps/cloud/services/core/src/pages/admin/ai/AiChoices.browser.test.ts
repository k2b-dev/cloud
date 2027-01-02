import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page, Route } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { dialogPlaces, inSight } from "../../../../../../../../packages/ui/test/dialog-places";
import { aiAreaBrowserFixture } from "./AiArea.browser-fixture";
import { AI_PROVIDER_TYPES } from "./presentation";

// The questions of the AI area that are answered with cards: where the requests of a provider go, and who may use a
// model. Each card sends what the choice always sent, nothing moves while a person chooses, types or gets an error,
// and an error keeps what was entered and stands at its field.
setDefaultTimeout(60_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof aiAreaBrowserFixture>>;
let page: Page;
let errors: string[];
const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, json: body });
const goto = async (query: string, size = { width: 1440, height: 900 }, locale = "en") => {
  await page.setViewportSize(size);
  await page.goto(`${fixture.url}?locale=${locale}&${query}`);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const newProvider = async () => {
  await page
    .locator("main")
    .getByRole("button", { name: /^(Add provider|Anbieter hinzufügen)$/ })
    .filter({ visible: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  return dialog;
};
const save = (dialog: Locator) => dialog.getByRole("button", { name: /^(Save and choose models|Speichern und Modelle wählen)$/ });
const boundary = (scope: Page | Locator, value: string) => scope.locator(`input[name="data-boundary"][value="${value}"]`);
const toTop = (dialog: Locator) => dialog.locator(".k2-dialog-body").evaluate((element) => element.scrollTo(0, 0));
const keepsLook = async () => expect((await measureV2Layout(page, { root: ".k2-dialog" })).problems).toEqual([]);
const focused = (field: Locator) => field.evaluate((element) => element === document.activeElement);

beforeAll(async () => {
  fixture = await aiAreaBrowserFixture();
  browser = await launchBrowser();
}, 120_000);
beforeEach(async () => {
  if (page) await page.close();
  fixture.reset();
  page = await browser.newPage();
  page.setDefaultTimeout(8000);
  errors = pageErrors(page);
});
afterAll(async () => {
  await browser?.close();
  fixture?.close();
});

test("each answer about the requests sends what it always sent, for a new provider and for a stored one", async () => {
  const sent: unknown[] = [];
  await page.route("**/api/admin/core/ai/providers", async (route) => {
    sent.push(route.request().postDataJSON());
    await json(route, { message: "Synthetic refusal" }, 500);
  });
  for (const value of ["private", "hosted", "restricted"]) {
    await goto("sec=providers");
    const dialog = await newProvider();
    await dialog.getByRole("radio").first().click();
    await dialog.getByRole("textbox").nth(0).fill("House server");
    await dialog.getByRole("textbox").nth(1).fill("https://ki.example.org/v1");
    await boundary(dialog, value).check();
    await save(dialog).click();
    await dialog.getByText("Could not save. Your changes are kept.").waitFor();
    expect(sent.pop()).toEqual({
      id: "house-server",
      type: "openai-compatible",
      label: "House server",
      baseUrl: "https://ki.example.org/v1",
      dataBoundary: value,
      enabled: true,
      logo: null,
    });
  }
  await page.route("**/api/admin/core/ai/providers/cortecs", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    sent.push(route.request().postDataJSON());
    await json(route, { message: "Synthetic refusal" }, 500);
  });
  await goto("sec=providers&p=cortecs&pane=conn");
  expect(await boundary(page, "hosted").isChecked()).toBe(true);
  await boundary(page, "private").check();
  await page.locator("main").getByRole("button", { name: "Save", exact: true }).filter({ visible: true }).first().click();
  await page.getByText("Could not save. Your changes are kept.").waitFor();
  expect(sent).toEqual([expect.objectContaining({ dataBoundary: "private" })]);
});

test("each kind of provider starts with the answer it always started with", async () => {
  const presets: Record<string, string> = {};
  await goto("sec=providers");
  const dialog = await newProvider();
  for (const [at, type] of AI_PROVIDER_TYPES.entries()) {
    await dialog.getByRole("radio").nth(at).click();
    presets[type.id] = await dialog.locator('input[name="data-boundary"]:checked').inputValue();
    await dialog.getByRole("button", { name: "Change" }).click();
  }
  expect(presets).toEqual({
    "openai-compatible": "private",
    openrouter: "hosted",
    openai: "hosted",
    anthropic: "hosted",
    mistral: "hosted",
    gemini: "hosted",
    ollama: "private",
    vllm: "private",
    "vllm-realtime": "private",
  });
});

test("who may use a model sends what it always sent", async () => {
  const sent: { access?: unknown }[] = [];
  await page.route("**/api/admin/core/ai/models/gpt-oss-120b", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    sent.push(route.request().postDataJSON());
    await json(route, { message: "Synthetic refusal" }, 500);
  });
  await goto("sec=providers&p=cortecs&m=gpt-oss-120b");
  const access = page.locator('input[name="model-access"]');
  const before = await access.evaluateAll((radios) => radios.findIndex((radio) => (radio as HTMLInputElement).checked));
  const saveModel = page.locator("main").getByRole("button", { name: "Save", exact: true }).filter({ visible: true }).first();
  await access.nth(1 - before).check();
  await saveModel.click();
  await page.getByText("Could not save. Your changes are kept.").waitFor();
  // unchanged again, the access is not sent
  await access.nth(before).check();
  await page.getByRole("textbox", { name: /^Display name/ }).fill("Another name");
  await saveModel.click();
  while (sent.length < 2) await page.waitForTimeout(20);
  expect({ before, sent: sent.map((body) => body.access) }).toEqual({ before: 0, sent: [{ expectedRevision: 1, entries: [] }, undefined] });
});

test("a new provider is reached and left with the keys and the pointer as always, also with something entered", async () => {
  const opened = async () => {
    await goto("sec=providers");
    const dialog = await newProvider();
    await settled(page);
    return dialog;
  };
  const filled = async () => {
    const dialog = await opened();
    await dialog.getByRole("radio").first().click();
    await dialog.getByRole("textbox").nth(0).fill("House server");
    return dialog;
  };
  let dialog = await opened();
  const first = await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type ?? document.activeElement?.tagName);
  expect(first).toBe("radio");
  // an arrow key chooses the next kind and leads to its name
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() => document.activeElement instanceof HTMLInputElement && document.activeElement.type === "text");
  expect(await focused(dialog.getByRole("textbox").nth(0))).toBe(true);
  // Enter in a field sends nothing
  await page.keyboard.type("House server");
  await page.keyboard.press("Enter");
  await settled(page);
  expect(await dialog.count()).toBe(1);
  expect(fixture.requests.filter((request) => request.method !== "GET")).toEqual([]);
  // the arrow keys move between the answers
  await boundary(dialog, "hosted").focus();
  await page.keyboard.press("ArrowDown");
  expect(await dialog.locator('input[name="data-boundary"]:checked').inputValue()).not.toBe("hosted");
  await page.keyboard.press("ArrowUp");
  expect(await dialog.locator('input[name="data-boundary"]:checked').inputValue()).toBe("hosted");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  dialog = await filled();
  await page.mouse.click(5, 5);
  await dialog.waitFor({ state: "detached" });
  dialog = await filled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
});

const sizes = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];
/** What the connection test answers, and the words it gives the fields and the foot. */
const tested = [
  {
    answer: { status: "key_rejected", httpStatus: 401, message: "" },
    at: "key",
    en: "The provider rejects this key.",
    de: "Der Anbieter lehnt den Schlüssel ab.",
  },
  {
    answer: { status: "unreachable", message: "" },
    at: "address",
    en: "No answer received.",
    de: "Diese Adresse antwortet nicht.",
  },
  {
    answer: { status: "error", message: "baseUrl: Invalid URL" },
    at: "address",
    en: "Incomplete address.",
    de: "Die Adresse ist nicht vollständig.",
  },
  {
    answer: { status: "error", message: "The model list has an unknown shape." },
    en: "The provider request failed. Check the connection and try again.",
    de: "Die Anfrage beim Anbieter ist fehlgeschlagen. Prüfe die Verbindung und versuche es erneut.",
  },
  {
    answer: { status: "error", httpStatus: 429, message: `Too many requests ${"and more ".repeat(40)}` },
    en: "The provider is receiving too many requests. Try again later.",
    de: "Der Anbieter erhält zu viele Anfragen. Versuche es später erneut.",
  },
  { answer: { status: "ok", message: "", latencyMs: 84 }, en: "Connected · 84 ms", de: "Verbunden · 84 ms" },
] as const;
for (const size of sizes) {
  for (const lang of ["en", "de"] as const) {
    test(`at ${size.width} px, ${lang}: choosing a kind and an answer in "Add provider" moves nothing`, async () => {
      await goto("sec=providers", size, lang);
      const dialog = await newProvider();
      const frame = async () => {
        const { parts } = await dialogPlaces(dialog);
        // the dialog, its content and the buttons of its foot
        return [...parts.slice(0, 2), ...parts.slice(-2)];
      };
      const before = await frame();
      await keepsLook();
      for (const [at, type] of AI_PROVIDER_TYPES.entries()) {
        await dialog.getByRole("radio").nth(at).click();
        expect({ type: type.id, frame: await frame() }).toEqual({ type: type.id, frame: before });
        expect(await focused(dialog.getByRole("textbox").nth(0))).toBe(true);
        // a kind without a key has the longest other form
        if (type.key === "none") await keepsLook();
        await dialog.getByRole("button", { name: /^(Change|Ändern)$/ }).click();
      }
      await dialog.getByRole("radio").first().click();
      await toTop(dialog);
      const places = await dialogPlaces(dialog);
      for (const value of ["private", "hosted", "restricted"]) {
        await boundary(dialog, value).check();
        await toTop(dialog);
        expect({ value, ...(await dialogPlaces(dialog)) }).toEqual({ value, ...places });
        expect(await dialog.getByText(/Cannot be changed later\.|Später nicht änderbar\./).count()).toBe(value === "restricted" ? 1 : 0);
      }
      await keepsLook();
    });

    test(`at ${size.width} px, ${lang}: typing and every error in "Add provider" move nothing and keep the entries`, async () => {
      await goto("sec=providers", size, lang);
      const dialog = await newProvider();
      await dialog.getByRole("radio").first().click();
      const name = dialog.getByRole("textbox").nth(0);
      const address = dialog.getByRole("textbox").nth(1);
      const key = dialog.locator('input[type="password"]').first();
      const entries = async () => [await name.inputValue(), await address.inputValue(), await key.inputValue()];
      const filled = ["House server", "https://ki.example.org/v1", "fictional-key"];
      // WebKit scrolls a field that takes the focus further into view
      await toTop(dialog);
      const places = await dialogPlaces(dialog);
      for (const [at, field] of [name, address, key].entries()) {
        await field.fill(filled[at]!);
        await toTop(dialog);
        expect(await dialogPlaces(dialog)).toEqual(places);
      }
      const status = dialog.getByRole("status");
      const alert = (field: Locator) =>
        field.locator("xpath=ancestor::*[contains(concat(' ', @class, ' '), ' k2-field ')][1]").getByRole("alert");
      /** After an error every entry is still there, and nothing moved. */
      const kept = async (what: string, values = filled) => {
        // the dialog scrolls to the words a frame after they appear
        await settled(page);
        await toTop(dialog);
        expect({ what, entries: await entries(), ...(await dialogPlaces(dialog)) }).toEqual({ what, entries: values, ...places });
      };
      let answer: unknown;
      await page.route("**/api/admin/core/ai/providers/test", (route) => json(route, answer));
      for (const next of tested) {
        answer = next.answer;
        await dialog.getByRole("button", { name: /^(Test connection|Verbindung testen)$/ }).click();
        if ("at" in next)
          await alert(next.at === "key" ? key : address)
            .getByText(next[lang])
            .waitFor();
        else await status.getByText(next[lang]).waitFor();
        await kept(next.en);
        if ("at" in next && next.at === "key") await keepsLook();
      }
      // a name that is taken, an address the server refuses, and a failure of the server itself
      let refusal = { status: 400, message: "baseUrl: Invalid URL" };
      const posts: unknown[] = [];
      await page.route("**/api/admin/core/ai/providers", async (route) => {
        posts.push(route.request().postDataJSON());
        await json(route, { message: refusal.message }, refusal.status);
      });
      await name.fill("Cortecs");
      await save(dialog).click();
      await alert(name).waitFor();
      expect(posts).toEqual([]);
      await kept("taken", ["Cortecs", ...filled.slice(1)]);
      await name.fill(filled[0]!);
      expect(await alert(name).count()).toBe(0);
      await save(dialog).click();
      await alert(address).waitFor();
      await kept("address");
      refusal = { status: 500, message: "Internal server error" };
      await save(dialog).click();
      await status.getByText(/^(Could not save|Speichern fehlgeschlagen)/).waitFor();
      await kept("failed");
      // the provider is there, but its key was refused: the words fit the foot and the key stays
      await page.route("**/api/admin/core/ai/providers", (route) =>
        json(route, { id: "house-server", revision: 1, type: "openai-compatible", label: "House server" }),
      );
      await page.route("**/api/admin/core/ai/providers/house-server/credential", (route) =>
        json(route, { message: "Internal server error" }, 500),
      );
      await save(dialog).click();
      await status.getByText(/The provider was created|Angelegt, Zugangsdaten/).waitFor();
      await kept("key");
      await keepsLook();
    });
  }

  // which row says what is the same at every width and in every language, so each width takes one language
  for (const lang of [size.width === 1440 ? "en" : "de"] as const) {
    const says = {
      en: {
        name: "Not a valid header name.",
        reserved: "Name not allowed.",
        twice: "Name used twice.",
        value: "Not ASCII or too long.",
      },
      de: {
        name: "Kein gültiger Header-Name.",
        reserved: "Dieser Name ist nicht erlaubt.",
        twice: "Dieser Name kommt doppelt vor.",
        value: "Kein ASCII oder zu lang.",
      },
    }[lang];
    // one case for each sentence; request-headers.test.ts has every name and value the server refuses
    const refusals: { rows: [name: string, value: string][]; says: string }[] = [
      { rows: [["bad name", "demo"]], says: says.name },
      { rows: [["Host", "demo"]], says: says.reserved },
      { rows: [["X-Demo", "Grüße"]], says: says.value },
      {
        rows: [
          ["X-Demo", "one"],
          ["x-demo", "two"],
        ],
        says: says.twice,
      },
    ];
    /** Fills the rows of extra headers: typed key by key, as a person does. */
    const fillRows = async (scope: Page | Locator, rows: [name: string, value: string][]) => {
      const names = scope.locator('input[placeholder="Name"]:not(:disabled)');
      for (const [at, [name, value]] of rows.entries()) {
        const field = names.nth((await names.count()) - rows.length + at);
        await field.fill("");
        await field.pressSequentially(name);
        await field
          .locator("xpath=ancestor::*[contains(concat(' ', @class, ' '), ' k2-frow ')][1]")
          .locator('input[type="password"]')
          .fill(value);
      }
    };

    /** On the phone the row above the button leaves it no room, and it waits in the menu beside it. */
    const addRow = async (scope: Page | Locator) => {
      const name = /^(Add header|Header hinzufügen)$/;
      const add = scope.getByRole("button", { name });
      if (await add.count()) return add.click();
      await scope
        .locator(".k2-bar", { has: page.getByText(/^(Stored encrypted|Werden verschlüsselt)/) })
        .getByRole("button", { name: /^(More actions|Weitere Aktionen)$/ })
        .click();
      await page.getByRole("menuitem", { name }).click();
    };

    test(`at ${size.width} px, ${lang}: a header the server would refuse is marked at its row, for saving and for the test`, async () => {
      await goto("sec=providers", size, lang);
      const dialog = await newProvider();
      await dialog.getByRole("radio").first().click();
      await dialog.getByRole("textbox").nth(0).fill("House server");
      await dialog.getByRole("textbox").nth(1).fill("https://ki.example.org/v1");
      await dialog.getByRole("button", { name: /^(Advanced|Erweitert)$/ }).click();
      let rows = 0;
      for (const next of refusals) {
        for (; rows < next.rows.length; rows++) await addRow(dialog);
        await fillRows(dialog, next.rows);
        const frame = async () => {
          const { parts } = await dialogPlaces(dialog);
          // and the height of the rows, whose hints make room for the words
          await settled(page);
          const heights = await dialog
            .locator(".k2-frow", { has: page.locator('input[placeholder="Name"]') })
            .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));
          return [...parts.slice(0, 2), ...parts.slice(-2), ...heights];
        };
        const before = await frame();
        const error = dialog.getByRole("alert").getByText(next.says).first();
        const status = dialog.getByRole("status").getByText(/^(Check the extra headers|Prüfe die zusätzlichen Header)/);
        // both buttons ask the same question, so the second one is pressed for the first case
        const test = dialog.getByRole("button", { name: /^(Test connection|Verbindung testen)$/ });
        for (const press of next === refusals[0] ? [save(dialog), test] : [save(dialog)]) {
          await press.click();
          await error.waitFor();
          expect({ says: next.says, seen: [await inSight(error), await inSight(status)], frame: await frame() }).toEqual({
            says: next.says,
            seen: [true, true],
            frame: before,
          });
          // typing takes the words away and keeps the field
          const name = dialog.locator('input[placeholder="Name"]').last();
          await name.press("End");
          await name.pressSequentially("x");
          expect(await focused(name)).toBe(true);
          expect(await error.count()).toBe(0);
          await name.press("Backspace");
        }
        await save(dialog).click();
        await error.waitFor();
        // the row above "Add header" scrolls with the form: its line stops short with and without an error, and it can
        // come to stand just above the line of the foot
        const { problems } = await measureV2Layout(page, { root: ".k2-dialog" });
        expect(problems.filter((problem) => !/^(line|near lines:) div\.k2-bar /.test(problem))).toEqual([]);
      }
      expect(fixture.requests.filter((request) => request.method !== "GET")).toEqual([]);
      expect(errors).toEqual([]);
    });

    test(`at ${size.width} px, ${lang}: a stored provider marks a refused header and address and brings a failure into sight`, async () => {
      let refusal = { status: 500, message: `Internal server error ${"and more ".repeat(40)}` };
      await page.route("**/api/admin/core/ai/providers/cortecs", (route) =>
        route.request().method() === "GET" ? route.fallback() : json(route, { message: refusal.message }, refusal.status),
      );
      const saveStored = page
        .locator("main")
        .getByRole("button", { name: /^(Save|Speichern)$/ })
        .filter({ visible: true })
        .first();
      const end = () => page.locator("main .k2-sec").last().getByRole("textbox").last();
      // a test that fails says so, not that saving failed
      await page.route("**/api/admin/core/ai/providers/*/test", (route) => json(route, { message: refusal.message }, 500));
      for (const [query, item] of [
        ["sec=providers&p=cortecs&pane=conn", /^(Test connection|Verbindung testen)$/],
        ["sec=providers&p=cortecs&m=gpt-oss-120b", /^(Test|Testen)$/],
      ] as const) {
        await goto(query, size, lang);
        await page
          .locator(".k2-pane[data-detail]")
          .last()
          .getByRole("button", { name: /^(More actions|Weitere Aktionen)$/ })
          .first()
          .click();
        await page.getByRole("menuitem", { name: item }).click();
        const untested = page.getByRole("alert").getByText(/^(The connection test failed\.|Verbindungstest fehlgeschlagen\.)/);
        await untested.waitFor();
        expect(await inSight(untested)).toBe(true);
        expect(await page.getByText(/and more|^(Could not save|Speichern fehlgeschlagen)/).count()).toBe(0);
      }
      await goto("sec=providers&p=cortecs&pane=conn", size, lang);
      await addRow(page.locator("main .k2-sec").last());
      await fillRows(page.locator("main"), [["bad name", "demo"]]);
      await boundary(page, "private").scrollIntoViewIfNeeded();
      await boundary(page, "private").check();
      await saveStored.click();
      const error = page.getByRole("alert").getByText(says.name);
      await error.waitFor();
      expect(await inSight(error)).toBe(true);
      expect(fixture.requests.filter((request) => request.method !== "GET" && !request.path.endsWith("/test"))).toEqual([]);
      // a failure stands at the top of the page, the last step was made at its end
      await fillRows(page.locator("main"), [["X-Demo", "demo"]]);
      await end().scrollIntoViewIfNeeded();
      await saveStored.click();
      const failed = page.getByRole("alert").getByText(/^(Could not save\.|Speichern fehlgeschlagen\.)/);
      await failed.waitFor();
      expect(await inSight(failed)).toBe(true);
      refusal = { status: 400, message: "baseUrl: Invalid URL" };
      await end().scrollIntoViewIfNeeded();
      await saveStored.click();
      const address = page.getByRole("alert").getByText(/^(Enter the whole address|Gib die ganze Adresse ein)/);
      await address.waitFor();
      expect(await inSight(address)).toBe(true);
      expect(await page.getByText(/and more|baseUrl/).count()).toBe(0);
    });
  }

  test(`in a window ${size.width} px wide and 420 px high "Add provider" scrolls and its buttons stay in view`, async () => {
    await goto("sec=providers", { width: size.width, height: 420 });
    const dialog = await newProvider();
    await dialog.getByRole("radio").first().click();
    await boundary(dialog, "restricted").focus();
    await settled(page);
    expect((await dialogPlaces(dialog)).scrolled).toBeGreaterThan(0);
    const foot = (await save(dialog).boundingBox())!;
    for (const part of [save(dialog), dialog.getByRole("button", { name: "Cancel" })]) {
      const box = (await part.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(420);
    }
    const card = (await boundary(dialog, "restricted").boundingBox())!;
    expect(card.y + card.height).toBeLessThanOrEqual(foot.y);
  });

  test(`at ${size.width} px choosing who may use a model moves nothing above or below the question`, async () => {
    await goto("sec=providers&p=cortecs&m=gpt-oss-120b", size);
    const access = page.locator('input[name="model-access"]');
    const places = async () => {
      await settled(page);
      return page.locator("main .k2-sec, main .k2-tile-button").evaluateAll((parts) =>
        parts.map((part) => {
          const box = part.getBoundingClientRect();
          return [box.left, box.top, box.width, box.height].map(Math.round).join(" ");
        }),
      );
    };
    await access.first().scrollIntoViewIfNeeded();
    const before = await places();
    await access.nth(1).check();
    await page.getByRole("button", { name: /Add person or group/ }).waitFor();
    expect(await places()).toEqual(before);
    await access.nth(0).check();
    expect(await page.getByRole("button", { name: /Add person or group/ }).count()).toBe(0);
    expect(await places()).toEqual(before);
    expect(errors).toEqual([]);
  });
}
