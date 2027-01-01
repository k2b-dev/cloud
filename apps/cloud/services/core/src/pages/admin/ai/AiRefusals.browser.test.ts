import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Locator, Page, Route } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { dialogPlaces, inSight } from "../../../../../../../../packages/ui/test/dialog-places";
import { aiAreaBrowserFixture } from "./AiArea.browser-fixture";
import { aiFixtureCatalog } from "./AiArea.fixture-data";
import { aiAreaMessages } from "./messages";

// Every form of a provider and a model, and each kind of answer it can get: a value the server would refuse, a refusal
// that names a field, one without words here, someone else's change, a failure of the server and a lost connection. The
// person always sees why, in the page's language, and can go on.
setDefaultTimeout(60_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof aiAreaBrowserFixture>>;
let page: Page;
let errors: string[];
const catalog = aiFixtureCatalog();

type Answer = { status: number; json: unknown } | "lost";
let answer: Answer;
let sent: unknown[];
const respond = async (route: Route) => {
  if (route.request().method() === "GET") return route.fallback();
  sent.push(route.request().postDataJSON());
  if (answer === "lost") return route.abort();
  await route.fulfill(answer);
};
/** `provider` runs the model that `current` is or belongs to. */
const conflict = (current: unknown, provider?: unknown): Answer => ({
  status: 409,
  json: {
    code: "conflict",
    current,
    changedBy: { id: "22222222-2222-4222-8222-222222222222", name: "Mara Beispiel" },
    changedAt: "2026-10-27T17:42:00.000Z",
    provider,
  },
});
const refusal = (message: string, status = 400, code = "invalid_configuration"): Answer => ({ status, json: { code, message } });
const internal = refusal(`Internal server error ${"and more ".repeat(40)}`, 500);
const newRule = refusal("A new rule of the server.");

beforeAll(async () => {
  fixture = await aiAreaBrowserFixture();
  browser = await launchBrowser();
}, 120_000);
beforeEach(async () => {
  if (page) await page.close();
  fixture.reset();
  answer = internal;
  sent = [];
  page = await browser.newPage();
  page.setDefaultTimeout(8000);
  errors = pageErrors(page);
});
afterAll(async () => {
  await browser?.close();
  fixture?.close();
});

const lostWords = {
  en: "No connection to the server. Check your connection and try again.",
  de: "Keine Verbindung zum Server. Prüfe deine Verbindung und versuche es erneut.",
};
for (const [size, lang] of [
  [{ width: 1440, height: 900 }, "de"],
  [{ width: 390, height: 844 }, "en"],
] as const) {
  const t = aiAreaMessages.resolve([lang]).t;
  const lost = lostWords[lang];
  const goto = async (query: string) => {
    await page.setViewportSize(size);
    await page.goto(`${fixture.url}?locale=${lang}&${query}`);
    await page.locator('main.k2-ui[data-ready="true"]').waitFor();
  };
  const main = () => page.locator("main");
  const detail = () => page.locator(".k2-pane[data-detail]").last();
  const button = (scope: Locator, name: string) => scope.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
  const save = () => button(main(), t.save);
  const field = (scope: Locator, name: string) =>
    scope
      .locator(".k2-field")
      .filter({ has: page.getByText(name, { exact: true }) })
      .last();
  const toEnd = () => detail().locator(".k2-sec, .k2-disc").last().scrollIntoViewIfNeeded();
  /** The words stand in the window, and the button can be pressed again. */
  const seen = async (words: Locator, press: Locator) => {
    await words.waitFor();
    expect({ words: await words.innerText(), seen: await inSight(words), again: await press.isEnabled() }).toMatchObject({
      seen: true,
      again: true,
    });
  };
  /** How high the field around a control is: an error that needs more room than the hint moves everything below it. */
  const height = async (control: Locator) => {
    await settled(page);
    return control.first().evaluate((element) => element.closest(".k2-field")!.getBoundingClientRect().height);
  };
  /** What no field can say, in the notice of a page: the general sentence, and the reason under it. */
  const general = [
    { answer: internal, reason: undefined },
    { answer: newRule, reason: "A new rule of the server." },
    { answer: refusal("Model or provider no longer exists.", 404, "model_not_found"), reason: t.entryGone },
    { answer: { status: 409, json: { code: "conflict", current: { invalid: true } } }, reason: t.changedReload },
    { answer: "lost" as const, reason: lost },
  ];
  const eachGeneral = async (press: () => Promise<void>, again: Locator, answers = general) => {
    for (const next of answers) {
      answer = next.answer;
      await toEnd();
      await press();
      const notice = page.getByRole("alert").filter({ hasText: t.saveFailed });
      if (next.reason) await notice.getByText(next.reason).waitFor();
      else await page.waitForFunction((count) => count === 0, await page.getByText("and more").count());
      await seen(notice, again);
      expect(await page.getByText("and more").count()).toBe(0);
    }
  };

  test(`at ${size.width} px, ${lang}: the page of a model says every refusal in sight`, async () => {
    await page.route("**/api/admin/core/ai/models/gpt-oss-120b", respond);
    await goto("sec=providers&p=cortecs&m=gpt-oss-120b");
    const name = detail().getByRole("textbox", { name: t.displayName });
    await name.fill("My model");
    // what the server would refuse stands at its field, and nothing is sent
    const advanced = button(detail(), t.advanced);
    const context = detail().getByRole("spinbutton", { name: t.ctx });
    const temperature = detail().getByRole("spinbutton", { name: t.temperature });
    const parameters = detail().getByRole("textbox", { name: t.extraParams });
    const input = detail().getByRole("spinbutton", { name: t.inPrice, exact: true });
    const kept = async (control: Locator) => {
      const value = await control.inputValue();
      return async (wrong: string, words: string) => {
        await control.fill(wrong);
        const before = await height(control);
        if (await advanced.getAttribute("aria-expanded").then((open) => open === "true")) await advanced.click();
        await name.scrollIntoViewIfNeeded();
        await save().click();
        await seen(page.getByRole("alert").getByText(words, { exact: true }), save());
        expect({ words, height: await height(control) }).toEqual({ words, height: before });
        expect(await control.inputValue()).toBe(wrong);
        await control.fill(value);
        expect(await page.getByRole("alert").getByText(words, { exact: true }).count()).toBe(0);
      };
    };
    await (await kept(name))("", t.nameMissing);
    await (await kept(detail().getByRole("textbox", { name: t.providerModelId })))("", t.providerModelMissing);
    await (await kept(input))("1000001", t.priceInvalid);
    const limit = await kept(context);
    await limit("-1", t.countInvalid);
    await limit("", t.limitMissing);
    await advanced.click();
    await (await kept(temperature))("3", t.temperatureInvalid);
    await (await kept(detail().getByRole("spinbutton", { name: t.toolRounds })))("1.5", t.wholeNumberInvalid);
    const extra = await kept(parameters);
    await extra("[1]", t.extraParamsInvalid);
    await extra('{ "model": "x" }', t.extraParamsReserved({ p: "model" }));
    await extra('{ "options": { "temperature": 1 } }', t.extraParamsReserved({ p: "options.temperature" }));
    // the model is set for two classes and has further variants
    const decision = detail().getByRole("radio", { name: t.kindDecision });
    const before = await height(decision);
    await decision.check();
    await save().click();
    await seen(page.getByRole("alert").getByText(t.kindHasVariants), save());
    expect(await height(decision)).toBe(before);
    await detail().getByRole("radio", { name: t.kindChat }).check();
    expect(sent).toEqual([]);

    // only the server knows these rules: a parameter stands at its field, and any other field is named in the notice,
    // whether the form shows it or not
    answer = refusal("extraBody.foo: Refused by a newer server.");
    await name.scrollIntoViewIfNeeded();
    await save().click();
    await seen(page.getByRole("alert").getByText(t.extraParamsRefused({ p: "foo" }), { exact: true }), save());
    await eachGeneral(() => save().click(), save(), [
      { answer: refusal("pricing: Invalid input"), reason: `${t.prices}: Invalid input` },
      { answer: refusal("somethingNew: Invalid input"), reason: "somethingNew: Invalid input" },
      ...general,
    ]);

    // someone else saved first: the choice comes into sight, and going on keeps what was typed
    const model = catalog.models[0]!;
    answer = conflict(
      {
        ...model,
        revision: 4,
        description: "Von Mara",
        variants: catalog.variants.filter((entry) => entry.modelId === model.id),
        access: { revision: 1, entries: [] },
      },
      catalog.providers[0],
    );
    for (const _ of ["first", "again"]) {
      if (await save().isEnabled()) {
        await toEnd();
        await save().click();
      }
      const merge = page.getByRole("button", { name: t.conflictMerge, exact: true });
      await merge.waitFor();
      expect([await inSight(merge), await inSight(page.getByText(/Mara Beispiel/).first())]).toEqual([true, true]);
      await toEnd();
      await merge.click();
      while (await save().isDisabled()) {
        await settled(page);
        if (await merge.count()) break;
      }
    }
    expect(sent.at(-1)).toMatchObject({ label: "My model", description: "Von Mara", revision: 4 });
    expect(await name.inputValue()).toBe("My model");
    expect(errors).toEqual([]);
  });

  test(`at ${size.width} px, ${lang}: the page of a stored provider says every refusal in sight`, async () => {
    await page.route("**/api/admin/core/ai/providers/cortecs", respond);
    await goto("sec=providers&p=cortecs&pane=conn");
    const name = detail().getByRole("textbox", { name: t.name }).first();
    const address = detail().getByRole("textbox", { name: t.baseUrl });
    for (const [control, wrong, right, words] of [
      [name, "", "My connection", t.nameMissing],
      [address, "", "https://ki.example.org/v1", t.addressInvalidHelp],
      [address, "ki.example.org", "https://ki.example.org/v1", t.addressInvalidHelp],
    ] as const) {
      await control.fill(wrong);
      const before = await height(control);
      await toEnd();
      await save().click();
      await seen(field(detail(), control === name ? t.name : t.baseUrl).getByText(words), save());
      expect({ words, height: await height(control) }).toEqual({ words, height: before });
      await control.fill(right);
      expect(await page.getByRole("alert").getByText(words).count()).toBe(0);
    }
    expect(sent).toEqual([]);
    await eachGeneral(() => save().click(), save());
    const turnOff = async () => {
      await button(detail(), t.moreActions).click();
      await page.getByRole("menuitem", { name: t.disable }).click();
    };
    // the switch says its refusals through the same notice: one answer with a reason and the lost connection
    await eachGeneral(turnOff, save(), [general[1]!, general.at(-1)!]);

    // switching off meets someone else's change: going on saves both changes and what was typed
    const provider = { ...catalog.providers[0]!, models: [] };
    answer = conflict({ ...provider, revision: 4, dataBoundary: "private" });
    await toEnd();
    await turnOff();
    const merge = page.getByRole("button", { name: t.conflictMerge, exact: true });
    await merge.waitFor();
    expect(await inSight(merge)).toBe(true);
    answer = internal;
    await merge.click();
    await page.getByRole("alert").filter({ hasText: t.saveFailed }).waitFor();
    expect(sent.at(-1)).toEqual({
      revision: 4,
      label: "My connection",
      baseUrl: "https://ki.example.org/v1",
      dataBoundary: "private",
      enabled: false,
    });
    // and so does saving
    answer = conflict({ ...provider, revision: 5 });
    await toEnd();
    await save().click();
    await merge.waitFor();
    expect(await inSight(merge)).toBe(true);
    expect(errors).toEqual([]);
  });

  // what is sent and which row is one too many is the same at every width
  if (size.width === 1440)
    test(`at ${size.width} px, ${lang}: a stored provider takes a header again under its name and in another spelling, and at most 32`, async () => {
      await page.route("**/api/admin/core/ai/providers/cortecs/headers", respond);
      await goto("sec=providers&p=cortecs&pane=conn&state=headers");
      const headers = detail().locator(".k2-sec").last();
      const addRow = async () => {
        const add = headers.getByRole("button", { name: t.addHeader });
        if (await add.count()) return add.click();
        await headers
          .getByRole("button", { name: /^(More actions|Weitere Aktionen)$/ })
          .last()
          .click();
        await page.getByRole("menuitem", { name: t.addHeader }).click();
      };
      const names = headers.locator('input[placeholder="Name"]');
      const values = headers.locator('input[type="password"]');
      const remove = () => headers.getByRole("button", { name: t.delete, exact: true });
      const saved = async () => {
        sent = [];
        await toEnd();
        await save().click();
        await page.getByRole("alert").filter({ hasText: t.saveFailed }).waitFor();
        return sent.map((body) => (body as { headers: object }).headers);
      };
      // a new value for the stored header in a row of its own, as before
      await addRow();
      await names.nth(1).fill("X-Demo");
      await values.nth(1).fill("new");
      expect(await saved()).toEqual([{ "X-Demo": "new" }]);
      // the stored one removed and added in another spelling
      await remove().first().click();
      await names.first().fill("x-demo");
      expect(await saved()).toEqual([{ "x-demo": "new" }]);
      sent = [];
      for (let row = 1; row < 33; row++) {
        await addRow();
        await names.nth(row).fill(`X-N${row}`);
        await values.nth(row).fill("demo");
      }
      await toEnd();
      await save().click();
      const tooMany = page.getByRole("alert").getByText(t.headersTooMany);
      await seen(tooMany, save());
      expect({ marked: await tooMany.count(), sent }).toEqual({ marked: 1, sent: [] });
      await remove().last().click();
      expect(await tooMany.count()).toBe(0);
      expect(Object.keys((await saved())[0]!)).toHaveLength(32);
    });

  test(`at ${size.width} px, ${lang}: a new provider says its refusals before it is created and keeps its place`, async () => {
    await page.route("**/api/admin/core/ai/providers", respond);
    await goto("sec=providers");
    await button(main(), t.addProvider).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio").first().click();
    await dialog.getByRole("textbox").nth(0).fill("House server");
    await dialog.getByRole("textbox").nth(1).fill("https://ki.example.org/v1");
    const press = button(dialog, t.saveAndPick);
    const toTop = () => dialog.locator(".k2-dialog-body").evaluate((element) => element.scrollTo(0, 0));
    await toTop();
    const places = await dialogPlaces(dialog);
    for (const [next, words] of [
      [internal, t.saveFailed],
      [newRule, `${t.saveFailedShort}: A new rule of the server.`],
      ["lost", lost],
    ] as const) {
      answer = next;
      await press.click();
      await seen(dialog.getByRole("status").getByText(words, { exact: true }), press);
      await toTop();
      expect({ words, ...(await dialogPlaces(dialog)) }).toEqual({ words, ...places });
    }
    expect(errors).toEqual([]);
    // more headers than a provider may have: said at the first one too many, and no provider is created. The number is
    // the same at every width, and 33 rows on the phone take 40 seconds.
    if (size.width !== 1440) return;
    sent = [];
    await button(dialog, t.advanced).click();
    const names = dialog.locator('input[placeholder="Name"]');
    for (let row = 0; row < 33; row++) {
      const add = dialog.getByRole("button", { name: t.addHeader });
      if (await add.count()) await add.click();
      else {
        await dialog.getByRole("button", { name: /^(More actions|Weitere Aktionen)$/ }).click();
        await page.getByRole("menuitem", { name: t.addHeader }).click();
      }
      await names.nth(row).fill(`X-N${row}`);
    }
    await press.click();
    const tooMany = dialog.getByRole("alert").getByText(t.headersTooMany);
    await seen(tooMany, press);
    await seen(dialog.getByRole("status").getByText(t.headersRefusedHelp), press);
    expect({ marked: await tooMany.count(), sent }).toEqual({ marked: 1, sent: [] });
    expect(errors).toEqual([]);
  });

  test(`at ${size.width} px, ${lang}: no typed key or header follows once the server says that someone else changed the provider`, async () => {
    const [mine, theirs, third] = ["https://ki.example.org/v1", "https://elsewhere.example.net/v1", "https://third.example.com/v1"];
    const stored = { ...catalog.providers[0]!, id: "house-server", label: "House server", models: [], revision: 1, baseUrl: mine };
    await page.route("**/api/admin/core/ai/providers", (route) => route.fulfill({ json: stored }));
    await page.route("**/api/admin/core/ai/providers/house-server/**", respond);
    const dialog = page.getByRole("dialog");
    const press = button(dialog, t.saveAndPick);
    const open = async () => {
      await goto("sec=providers");
      await button(main(), t.addProvider).click();
      await dialog.getByRole("radio").first().click();
      await dialog.getByRole("textbox").nth(0).fill("House server");
      await dialog.getByRole("textbox").nth(1).fill(mine);
      await dialog.locator('input[type="password"]').first().fill("demo-key");
      sent = [];
    };
    /** The form shows the provider that is stored now, what was typed stays, and nothing else was sent. */
    const showsStored = async (change: { baseUrl?: string; type?: string }) => {
      await seen(dialog.getByRole("status").getByText(t.providerMoved, { exact: true }), press);
      const address = dialog.getByRole("alert").getByText(t.addressCheck({ url: change.baseUrl ?? mine }), { exact: true });
      await seen(address, press);
      expect(await address.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await dialog.getByRole("textbox").nth(1).inputValue()).toBe(change.baseUrl ?? mine);
      expect(await dialog.getByText("vLLM", { exact: true }).count()).toBe(change.type === "vllm" ? 1 : 0);
    };
    // the address, the type, or another provider with the same ID and another revision
    for (const change of [{ baseUrl: theirs }, { type: "vllm" }, { createdAt: "2026-10-28T09:00:00.000Z" }]) {
      await open();
      const places = await dialogPlaces(dialog);
      answer = conflict({ ...stored, revision: 2, ...change });
      await press.click();
      await showsStored(change);
      expect({ change, sent }).toEqual({ change, sent: [{ revision: 1, apiKey: "demo-key" }] });
      // the whole address may take more lines on a phone, and another type has a description and hints of its own
      if (size.width === 1440 && !change.type) expect({ change, ...(await dialogPlaces(dialog)) }).toEqual({ change, ...places });
      expect(await dialog.locator('input[type="password"]').first().inputValue()).toBe("demo-key");
      // the person has read it, so the next press goes on with the provider that is stored now
      answer = internal;
      await press.click();
      await seen(dialog.getByRole("status").getByText(t.providerCreatedRetry, { exact: true }), press);
      expect(sent.slice(1)).toEqual([{ revision: 2, apiKey: "demo-key" }]);
    }
    // a provider that takes no key gets none
    await open();
    answer = conflict({ ...stored, revision: 2, type: "ollama" });
    await press.click();
    await seen(dialog.getByRole("status").getByText(t.providerMoved, { exact: true }), press);
    await press.click();
    await page.waitForURL((url) => url.searchParams.get("p") === "house-server");
    await dialog.waitFor({ state: "hidden" });
    expect(sent).toHaveLength(1);
    // a change of anything else goes on; the headers wait as well once the address is another one
    await open();
    await button(dialog, t.advanced).click();
    const add = dialog.getByRole("button", { name: t.addHeader });
    if (await add.count()) await add.click();
    else {
      await dialog.getByRole("button", { name: /^(More actions|Weitere Aktionen)$/ }).click();
      await page.getByRole("menuitem", { name: t.addHeader }).click();
    }
    await dialog.locator('input[placeholder="Name"]').fill("X-Demo");
    await dialog.locator('input[type="password"]').nth(1).fill("demo");
    answer = conflict({ ...stored, revision: 2, label: "Renamed" });
    await press.click();
    await seen(dialog.getByRole("status").getByText(t.providerCreatedRetry, { exact: true }), press);
    await page.route("**/api/admin/core/ai/providers/house-server/credential", (route) => {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ json: { ...stored, revision: 3, credentialSet: true } });
    });
    answer = conflict({ ...stored, revision: 4, baseUrl: theirs });
    await press.click();
    await showsStored({ baseUrl: theirs });
    expect(await dialog.locator('input[type="password"]').nth(1).inputValue()).toBe("demo");
    expect(sent).toEqual([
      { revision: 1, apiKey: "demo-key" },
      { revision: 2, apiKey: "demo-key" },
      { revision: 3, headers: { "X-Demo": "demo" } },
    ]);

    // the page of a stored provider: merging takes the new address over and waits as well
    await page.route("**/api/admin/core/ai/providers/cortecs/credential", respond);
    await goto("sec=providers&p=cortecs&pane=conn");
    const provider = { ...catalog.providers[0]!, models: [] };
    sent = [];
    answer = conflict({ ...provider, revision: 4, baseUrl: theirs });
    await detail().locator('input[type="password"]').first().fill("demo-key");
    await save().click();
    await page.getByRole("button", { name: t.conflictMerge, exact: true }).click();
    await seen(page.getByRole("alert").getByText(t.checkProvider, { exact: true }), save());
    expect(await detail().getByRole("textbox", { name: t.baseUrl }).inputValue()).toBe(theirs);
    expect(sent).toHaveLength(1);
    answer = internal;
    await save().click();
    await page.getByRole("alert").filter({ hasText: t.saveFailed }).waitFor();
    expect(sent.at(-1)).toEqual({ revision: 4, apiKey: "demo-key" });
    // an address both changed waits as well, with the one the person typed in its field
    const own = detail().getByRole("textbox", { name: t.baseUrl });
    await page.route("**/api/admin/core/ai/providers/cortecs", respond);
    await own.fill(mine);
    answer = conflict({ ...provider, revision: 5, baseUrl: third });
    await save().click();
    const merge = page.getByRole("button", { name: t.conflictMerge, exact: true });
    await merge.click();
    await seen(page.getByRole("alert").getByText(t.checkProvider, { exact: true }), save());
    expect(await own.inputValue()).toBe(mine);
    expect(sent).toHaveLength(3);
    answer = internal;
    await save().click();
    await page.getByRole("alert").filter({ hasText: t.saveFailed }).waitFor();
    expect(sent.at(-1)).toMatchObject({ revision: 5, baseUrl: mine });

    // another type, or another provider with this ID, waits as well: with the same address, and when both changed the
    // address, because that choice does not say that it is another provider
    await page.route("**/api/admin/core/ai/providers/cortecs/headers", respond);
    const createdAt = "2026-10-28T09:00:00.000Z";
    for (const step of [
      { secret: "key", address: null, change: { createdAt, dataBoundary: "restricted" } },
      { secret: "header", address: null, change: { createdAt } },
      { secret: "key", address: mine, change: { createdAt, baseUrl: third } },
      { secret: "key", address: null, change: { type: "vllm" } },
    ]) {
      await goto("sec=providers&p=cortecs&pane=conn&state=headers");
      const secrets = detail().locator('input[type="password"]');
      await (step.secret === "key" ? secrets.first() : secrets.last()).fill("demo-secret");
      if (step.address) await own.fill(step.address);
      sent = [];
      answer = conflict({ ...provider, requestHeaderNames: ["X-Demo"], revision: 4, ...step.change });
      await save().click();
      await merge.click();
      await seen(page.getByRole("alert").getByText(t.checkProvider, { exact: true }), save());
      expect({ step, requests: sent.length }).toEqual({ step, requests: 1 });
      expect(await detail().getByText(t.boundaryRestricted, { exact: true }).count()).toBe(step.change.dataBoundary ? 1 : 0);
      // the person has read it, so the next "Save" goes on with the other provider
      answer = internal;
      await save().click();
      await page.getByRole("alert").filter({ hasText: t.saveFailed }).waitFor();
      expect(sent).toHaveLength(2);
      expect(sent.at(-1)).toMatchObject({ revision: 4 });
    }
    expect(errors).toEqual([]);
  });

  test(`at ${size.width} px, ${lang}: adding models says every refusal in sight and the dialog keeps its place`, async () => {
    await page.route("**/api/admin/core/ai/providers/cortecs/models", respond);
    await goto("sec=providers&p=cortecs&state=listempty");
    await button(main(), t.addModels).click();
    const dialog = page.getByRole("dialog");
    const id = dialog.getByLabel(t.amManual);
    await id.fill("vendor/demo");
    await dialog.getByRole("radio", { name: t.kindDecision }).check();
    const press = dialog.getByRole("button", { name: t.amAddN({ p: 1 }) });
    const words = (text: string) => dialog.locator(".k2-fswap [role=none]:not(:disabled)").getByText(text, { exact: true });
    const places = await dialogPlaces(dialog);
    const context = dialog.getByRole("spinbutton");
    for (const [value, said] of [
      ["", t.contextMissing],
      ["-1", t.countInvalid],
    ] as const) {
      await context.fill(value);
      await press.click();
      await seen(dialog.getByRole("alert").getByText(said), press);
      await words(t.checkMarked).waitFor();
      expect({ value, ...(await dialogPlaces(dialog)) }).toEqual({ value, ...places });
    }
    expect(sent).toEqual([]);
    await context.fill("8000");
    for (const [next, said] of [
      [internal, t.saveFailed],
      [newRule, `${t.saveFailedShort}: A new rule of the server.`],
      [refusal(`A long reason ${"and more ".repeat(40)}`), undefined],
      [refusal("Model or provider no longer exists.", 404, "model_not_found"), `${t.saveFailedShort}: ${t.entryGone}`],
      [refusal("This ID is already in use.", 400, "id_taken"), t.modelIdUnique],
      ["lost", lost],
    ] as const) {
      answer = next;
      await press.click();
      const line = said ? words(said) : dialog.locator(".k2-fswap [role=none]:not(:disabled)").getByText(/A long reason .*…$/);
      await seen(line, press);
      expect({ said, ...(await dialogPlaces(dialog)) }).toEqual({ said, ...places });
    }
    // an ID that belongs to a class opens the part it stands in
    sent = [];
    await button(dialog, t.advanced).click();
    const own = dialog.getByLabel(`${t.modelId} · vendor/demo`);
    await own.fill("fast");
    const before = await height(own);
    await button(dialog, t.advanced).click();
    await press.click();
    await seen(dialog.getByRole("alert").getByText(t.modelIdClass), press);
    expect(await height(own)).toBe(before);
    expect(sent).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`at ${size.width} px, ${lang}: what stands on another page or in a hidden field is said too, and nothing is sent`, async () => {
    await page.route("**/api/admin/core/ai/models/llama**", respond);
    await goto("sec=providers&p=cortecs&m=llama");
    // a price of its own asks for the context window, which only the page of the model has
    await button(detail(), t.addVariant).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").first().fill("Kurz");
    await dialog.getByText(t.ownPrices, { exact: true }).click();
    await dialog.getByRole("spinbutton", { name: t.inPrice, exact: true }).fill("1");
    await dialog.getByRole("spinbutton", { name: t.outPrice, exact: true }).fill("2");
    const places = await dialogPlaces(dialog);
    const press = button(dialog, t.save);
    await press.click();
    await seen(dialog.locator(".k2-fswap [role=none]:not(:disabled)").getByText(t.variantNeedsContext, { exact: true }), press);
    await dialog.locator(".k2-dialog-body").evaluate((element, top) => element.scrollTo(0, top), places.scrolled);
    expect(await dialogPlaces(dialog)).toEqual(places);
    await button(dialog, t.cancel).click();
    await dialog.waitFor({ state: "detached" });
    // an audio model hides the context window it still sends
    await detail().getByRole("spinbutton", { name: t.ctx }).fill("-1");
    await detail().getByRole("radio", { name: t.kindAudio }).check();
    await toEnd();
    await save().click();
    await seen(page.getByRole("alert").filter({ hasText: `${t.ctx}: ${t.countInvalid}` }), save());
    expect(sent).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`at ${size.width} px, ${lang}: a variant says every refusal in sight and the dialog keeps its place`, async () => {
    await page.route("**/api/admin/core/ai/models/gpt-oss-120b/variants", respond);
    await goto("sec=providers&p=cortecs&m=gpt-oss-120b");
    await button(detail(), t.addVariant).click();
    const dialog = page.getByRole("dialog");
    const name = dialog.getByRole("textbox").first();
    const press = button(dialog, t.save);
    await name.fill("Schnell");
    const places = await dialogPlaces(dialog);
    await press.click();
    // the ID made from this name is there already
    await seen(dialog.getByRole("alert").getByText(t.variantNameInvalid), press);
    await dialog.locator(".k2-dialog-body").evaluate((element) => element.scrollTo(0, 0));
    expect(await dialogPlaces(dialog)).toEqual(places);
    expect(sent).toEqual([]);
    await name.fill("Kurz");
    for (const [next, said] of [
      [internal, t.saveFailed],
      [newRule, `${t.saveFailedShort}: A new rule of the server.`],
      // the switches for an own price and an own limit are off, and a thinking level from the list has no room for words
      [refusal("pricing: Invalid input"), `${t.saveFailedShort}: ${t.prices}: Invalid input`],
      [refusal("maxOutputTokens: Invalid input"), `${t.saveFailedShort}: ${t.maxOut}: Invalid input`],
      [refusal("reasoningEffort: Invalid input"), `${t.saveFailedShort}: ${t.thinkingLevel}: Invalid input`],
      ["lost", lost],
    ] as const) {
      answer = next;
      await press.click();
      await seen(dialog.locator(".k2-fswap [role=none]:not(:disabled)").getByText(said, { exact: true }), press);
      await dialog.locator(".k2-dialog-body").evaluate((element) => element.scrollTo(0, 0));
      expect({ said, ...(await dialogPlaces(dialog)) }).toEqual({ said, ...places });
    }
    sent = [];
    await button(dialog, t.advanced).click();
    await dialog.getByRole("textbox", { name: t.extraParams }).fill('{ "reasoning": {} }');
    await button(dialog, t.advanced).click();
    await press.click();
    await seen(dialog.getByRole("alert").getByText(t.extraParamsThinking({ p: "reasoning" })), press);
    expect(sent).toEqual([]);
    expect(errors).toEqual([]);
  });
}

for (const width of [1440, 390])
  for (const lang of ["en", "de"] as const)
    test(`at ${width} px, ${lang}: a picture for an icon that is refused has one message, and nothing moves`, async () => {
      const t = aiAreaMessages.resolve([lang]).t;
      await page.route("**/api/admin/core/ai/models/gpt-oss-120b", respond);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${fixture.url}?locale=${lang}&sec=providers&p=cortecs&m=gpt-oss-120b`);
      await page.locator('main.k2-ui[data-ready="true"]').waitFor();
      const detail = page.locator(".k2-pane[data-detail]").last();
      await detail.getByRole("radio", { name: t.iconUpload }).check();
      const picture = detail.locator(".k2-field", { has: page.locator('input[type="file"]') });
      const alerts = picture.getByRole("alert");
      const pick = (name: string, mimeType: string, buffer: Buffer) =>
        picture.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer });
      /** The field of the picture and the field under it. */
      const places = async () => {
        await settled(page);
        return picture.evaluate((element) =>
          [element, element.nextElementSibling!].map((part) => {
            const box = part.getBoundingClientRect();
            return [box.top, box.height].map(Math.round).join(" ");
          }),
        );
      };
      await picture.evaluate((element) => element.scrollIntoView({ block: "center" }));
      const before = await places();
      const said = async () => ({ alerts: await alerts.count(), places: await places() });

      // a file without a picture, and a file of another type
      await pick("a.png", "image/png", Buffer.from("no picture"));
      await alerts.first().waitFor();
      expect(await said()).toEqual({ alerts: 1, places: before });
      const drawn = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>');
      await pick("a.svg", "image/svg+xml", drawn);
      await picture.locator("img").waitFor();
      expect(await said()).toEqual({ alerts: 0, places: before });
      await pick("a.txt", "text/plain", Buffer.from("no picture"));
      await alerts.first().waitFor();
      expect(await said()).toEqual({ alerts: 1, places: before });

      // the button stands at the lower edge, so the line under it is out of sight until the page scrolls
      for (const [name, type] of [
        ["a.png", "image/png"],
        ["a.txt", "text/plain"],
      ] as const) {
        await pick("a.svg", "image/svg+xml", drawn);
        await alerts.first().waitFor({ state: "detached" });
        await picture
          .getByRole("button")
          .first()
          .evaluate((element) => element.scrollIntoView({ block: "end" }));
        await pick(name, type, Buffer.from("no picture"));
        await alerts.first().waitFor();
        expect({ name, seen: await inSight(alerts.first()) }).toEqual({ name, seen: true });
      }

      // the server refuses the picture, and the next one takes its message away
      await pick("a.svg", "image/svg+xml", drawn);
      await alerts.first().waitFor({ state: "detached" });
      answer = refusal("Malformed image.", 422, "MALFORMED_IMAGE");
      await detail.getByRole("button", { name: t.save, exact: true }).filter({ visible: true }).first().click();
      await alerts.getByText(t.iconUploadFailed).waitFor();
      await picture.scrollIntoViewIfNeeded();
      expect((await said()).alerts).toBe(1);
      expect((await places()).map((place) => place.split(" ")[1])).toEqual(before.map((place) => place.split(" ")[1]));
      await pick("a.png", "image/png", Buffer.from("no picture"));
      await alerts.getByText(t.iconUploadFailed).waitFor({ state: "detached" });
      await alerts.first().waitFor();
      expect((await said()).alerts).toBe(1);
      expect(errors).toEqual([]);
    });
