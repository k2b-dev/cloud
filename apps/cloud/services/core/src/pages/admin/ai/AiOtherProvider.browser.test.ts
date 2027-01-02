import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../packages/ui/test/browser";
import { inSight } from "../../../../../../../../packages/ui/test/dialog-places";
import { aiAreaBrowserFixture } from "./AiArea.browser-fixture";
import { aiFixtureCatalog } from "./AiArea.fixture-data";
import { aiAreaMessages } from "./messages";

// While a person changes or deletes a provider, a model or a variant, someone else puts another provider under the same ID.
// The refusal names the address that is stored now, what was chosen stays, and nothing is sent before the person presses
// again. A key and a header have their test in AiRefusals.
setDefaultTimeout(60_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof aiAreaBrowserFixture>>;
let page: Page;
let errors: string[];
let sent: { method: string; body: unknown }[];
const catalog = aiFixtureCatalog();
const entry = <T extends { id: string }>(list: T[], id: string): T => list.find((candidate) => candidate.id === id)!;
const address = "https://gateway.elsewhere.example.net/organisation-with-a-long-name/region-europe-west/openai-compatible/v1";
const again = { baseUrl: address, createdAt: "2026-10-28T09:00:00.000Z" };
const cortecs = { ...entry(catalog.providers, "cortecs"), models: [] };
const openai = { ...entry(catalog.providers, "openai"), models: [] };
const llama = { ...entry(catalog.models, "llama"), variants: [entry(catalog.variants, "llama")] };
const mistral = { ...entry(catalog.models, "mistral-small"), variants: [entry(catalog.variants, "mistral-small")] };
const variant = entry(catalog.variants, "gpt-oss-120b:schnell");

beforeAll(async () => {
  fixture = await aiAreaBrowserFixture();
  browser = await launchBrowser();
}, 120_000);
beforeEach(async () => {
  if (page) await page.close();
  fixture.reset();
  sent = [];
  page = await browser.newPage();
  page.setDefaultTimeout(8000);
  errors = pageErrors(page);
});
afterAll(async () => {
  await browser?.close();
  fixture?.close();
});

/** The first change is refused, because `current` is stored now and `provider` runs it; each further one is stored. */
const refuseOnce = (path: string, current: object, provider?: object) =>
  page.route(`**/api/admin/core/ai/${path}`, async (route) => {
    const method = route.request().method();
    if (method === "GET") return route.fallback();
    sent.push({ method, body: route.request().postDataJSON() });
    if (sent.length > 1) return route.fulfill({ json: current });
    await route.fulfill({
      status: 409,
      json: {
        code: "conflict",
        current,
        changedBy: { id: "22222222-2222-4222-8222-222222222222", name: "Mara Beispiel" },
        changedAt: "2026-10-28T09:00:00.000Z",
        ...(provider ? { provider } : {}),
      },
    });
  });
const button = (scope: Locator, name: string) => scope.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
/** Presses a button that sends one request at once. */
const pressAndSend = async (press: Locator) => {
  const before = sent.length;
  await Promise.all([page.waitForResponse((response) => response.request().method() !== "GET"), press.click()]);
  expect(sent).toHaveLength(before + 1);
};
const showsAddress = async () => {
  const words = page.getByRole("alert").or(page.locator(".k2-notice")).getByText(address).filter({ visible: true }).last();
  await words.waitFor();
  expect({ seen: await inSight(words), inside: await words.evaluate((element) => element.scrollWidth <= element.clientWidth) }).toEqual({
    seen: true,
    inside: true,
  });
};

for (const width of [1440, 390])
  for (const lang of ["en", "de"] as const) {
    const t = aiAreaMessages.resolve([lang]).t;
    const open = async (query: string) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${fixture.url}?locale=${lang}&sec=providers&${query}`);
      await page.locator('main.k2-ui[data-ready="true"]').waitFor();
    };
    const detail = () => page.locator(".k2-pane[data-detail]").last();
    const dialog = () => page.getByRole("dialog");
    const textbox = (scope: Locator, name: string) => scope.getByRole("textbox", { name }).first();
    const more = async (name: string) => {
      await button(detail(), t.moreActions).click();
      await page.getByRole("menuitem", { name, exact: true }).click();
    };
    const openVariant = () =>
      detail()
        .getByRole("button", { name: /^Schnell/ })
        .first()
        .click();

    /** What a person changes on a page or in a dialog that says a conflict with "Merge and save". */
    const changes = [
      {
        name: "the name of a provider",
        query: "p=cortecs&pane=conn",
        path: "providers/cortecs",
        stored: { ...cortecs, revision: 12 },
        other: { baseUrl: address },
        change: () => textbox(detail(), t.name).fill("My connection"),
        kept: async () => expect(await textbox(detail(), t.name).inputValue()).toBe("My connection"),
        sends: { label: "My connection" },
      },
      {
        name: "the data boundary of a provider",
        query: "p=cortecs&pane=conn",
        path: "providers/cortecs",
        stored: { ...cortecs, revision: 12 },
        other: again,
        change: () => detail().getByRole("radio", { name: t.private }).check(),
        kept: async () => expect(await detail().getByRole("radio", { name: t.private }).isChecked()).toBe(true),
        sends: { dataBoundary: "private" },
      },
      {
        name: "switching a provider off",
        query: "p=cortecs&pane=conn",
        path: "providers/cortecs",
        stored: { ...cortecs, revision: 12 },
        other: again,
        // the switch sends by itself
        change: () => more(t.disable),
        sentByChange: true,
        kept: async () => {},
        sends: { enabled: false },
      },
      {
        name: "a model",
        query: "p=cortecs&m=mistral-small",
        path: "models/mistral-small",
        stored: { ...mistral, revision: 12 },
        other: { baseUrl: address, type: "vllm" },
        change: () => textbox(detail(), t.displayName).fill("My model"),
        kept: async () => expect(await textbox(detail(), t.displayName).inputValue()).toBe("My model"),
        sends: { label: "My model" },
      },
      {
        name: "a variant",
        query: "p=cortecs&m=gpt-oss-120b",
        path: `variants/${variant.id}`,
        stored: { ...variant, revision: 12 },
        other: again,
        inDialog: true,
        change: async () => {
          await openVariant();
          await textbox(dialog(), t.variantName).fill("My variant");
        },
        kept: async () => expect(await textbox(dialog(), t.variantName).inputValue()).toBe("My variant"),
        sends: { label: "My variant" },
      },
    ];
    for (const { name, query, path, stored, other, change, kept, sends, ...how } of changes) {
      const scope = () => (how.inDialog ? dialog() : detail());
      const ofProvider = path.startsWith("providers");
      const begin = async (now: object) => {
        await refuseOnce(path, ofProvider ? { ...stored, ...now } : stored, ofProvider ? undefined : { ...cortecs, ...now });
        await open(query);
        await change();
        if (!how.sentByChange) await button(scope(), t.save).click();
        await button(scope(), t.conflictMerge).waitFor();
      };
      test(`at ${width} px, ${lang}: ${name} is sent only after the person has seen that another provider is stored now`, async () => {
        await begin(other);
        await showsAddress();
        // both ways out stand in the window as well
        for (const name of [t.conflictMerge, t.conflictDiscard])
          expect({ name, seen: await inSight(button(scope(), name)) }).toEqual({ name, seen: true });
        await button(scope(), t.conflictMerge).click();
        await button(scope(), t.conflictMerge).waitFor({ state: "detached" });
        // the page of a provider shows the address in its field, the others name it in their notice
        if (ofProvider) {
          expect(await textbox(detail(), t.baseUrl).inputValue()).toBe(address);
          expect(await inSight(page.getByRole("alert").getByText(t.checkProvider, { exact: true }))).toBe(true);
        } else await showsAddress();
        await kept();
        expect(sent).toHaveLength(1);
        await pressAndSend(button(scope(), t.save));
        expect(sent[1]!.body).toMatchObject({ revision: 12, ...sends });
        expect(errors).toEqual([]);
      });
      if (width === 1440)
        test(`at ${width} px, ${lang}: ${name} merges with one press when someone else changed the same provider`, async () => {
          await begin({});
          expect(await scope().getByText(cortecs.baseUrl!).count()).toBe(0);
          await pressAndSend(button(scope(), t.conflictMerge));
          expect(sent[1]!.body).toMatchObject({ revision: 12, ...sends });
          expect(errors).toEqual([]);
        });
    }

    for (const { name, query, path, stored, provider, start, press, replacements } of [
      {
        name: "a provider",
        query: "p=openai&pane=conn",
        path: "providers/openai",
        stored: { ...openai, ...again, revision: 12 },
        start: () => more(t.deleteProvider),
        press: t.delSimple,
        replacements: {},
      },
      {
        name: "a model",
        query: "p=cortecs&m=mistral-small",
        path: "models/mistral-small",
        stored: { ...mistral, revision: 12 },
        provider: { ...cortecs, ...again },
        start: async () => {
          await more(t.deleteModel);
          for (const at of [0, 1]) {
            await dialog().getByRole("combobox").nth(at).click();
            await page
              .getByRole("option", { name: new RegExp(`^${t.leaveEmpty}`) })
              .last()
              .click();
          }
        },
        press: t.delConfirm,
        replacements: { fast: null, vision: null },
      },
      {
        name: "a model of a provider of another type",
        query: "p=cortecs&m=llama",
        path: "models/llama",
        stored: { ...llama, revision: 12 },
        provider: { ...cortecs, type: "vllm", baseUrl: address },
        start: () => more(t.deleteModel),
        press: t.delSimple,
        replacements: {},
      },
      {
        name: "a variant",
        query: "p=cortecs&m=gpt-oss-120b",
        path: `variants/${variant.id}`,
        stored: { ...variant, revision: 12 },
        provider: { ...cortecs, ...again },
        start: async () => {
          await openVariant();
          await button(dialog(), t.deleteVariant).click();
        },
        press: t.delSimple,
        replacements: {},
      },
    ])
      test(`at ${width} px, ${lang}: ${name} is deleted only after the person has seen that another provider is stored now`, async () => {
        await refuseOnce(path, stored, provider);
        await open(query);
        await start();
        await button(dialog(), press).click();
        await showsAddress();
        expect(await dialog().getByText("conflict", { exact: true }).count()).toBe(0);
        // what the person chose stays, so the next press needs nothing else
        await button(dialog(), press).click({ trial: true });
        await showsAddress();
        expect(sent).toEqual([{ method: "DELETE", body: expect.objectContaining({ revision: 3, replacements }) }]);
        await pressAndSend(button(dialog(), press));
        expect(sent[1]).toEqual({ method: "DELETE", body: expect.objectContaining({ revision: 12, replacements }) });
        expect(errors).toEqual([]);
      });
  }
