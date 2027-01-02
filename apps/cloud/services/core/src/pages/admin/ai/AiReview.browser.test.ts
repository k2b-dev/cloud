import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page, Route } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { cutStatusWords, echoGroups, trailingLines } from "../head-rule.test-fixture";
import { aiAreaBrowserFixture } from "./AiArea.browser-fixture";
import { aiFixtureCatalog } from "./AiArea.fixture-data";

// Model classes, providers and budgets of the AI area on v2: each section keeps the layout rules at every width, the
// open entry lives in the address, every write keeps its revision and conflict handling, and dialogs stay open while
// their write runs.
setDefaultTimeout(30_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof aiAreaBrowserFixture>>;
let page: Page;
let errors: string[];
const catalog = aiFixtureCatalog();
/** `provider` runs the model that `current` is or belongs to. */
const conflict = (current: unknown, provider?: unknown) => ({
  code: "conflict",
  current,
  changedBy: { id: "22222222-2222-4222-8222-222222222222", name: "Mara Beispiel" },
  changedAt: "2026-10-27T17:42:00.000Z",
  provider,
});
const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const goto = async (query: string, width = 1440, locale = "en") => {
  await page.setViewportSize({ width, height: 1000 });
  await page.goto(`${fixture.url}?locale=${locale}&${query}`);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const main = () => page.locator("main");
/**
 * The read works again: from now on the server answers the page's address with `state=<failed>` as it answers it
 * without that state, so a retry that reads the page anew shows the recovered data while the address stays the same.
 */
const recovers = (failed: string) =>
  page.route(
    (url) => url.pathname === "/admin/ai" && url.searchParams.get("state") === failed,
    async (route) => {
      const healthy = new URL(route.request().url());
      healthy.searchParams.delete("state");
      await route.fulfill({ response: await route.fetch({ url: healthy.toString() }) });
    },
  );
/** Presses the retry button `name` and waits for the page it reads anew. */
const retry = async (name: RegExp) => {
  const reloaded = page.waitForEvent("load");
  await button(name).first().click();
  await reloaded;
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const button = (name: string | RegExp) =>
  main()
    .getByRole("button", { name, exact: typeof name === "string" })
    .filter({ visible: true });
const save = () => button("Save").first().click();
const moreActions = async (entry: string) => {
  await main().getByRole("button", { name: "More actions" }).filter({ visible: true }).last().click();
  await page.getByRole("menuitem", { name: entry }).click();
};
/** A v2 switch is pressed at its label, as a person does. */
const flip = (scope: Locator, name: string) =>
  scope
    .locator("label")
    .filter({ has: page.getByRole("switch", { name, exact: true }) })
    .click();
/** The model of a class is chosen where its value stands: the menu in the facts of the open slot. */
const chooser = () => main().locator('[data-k2-part="Facts"]').getByRole("button").first();
const openVariant = (name: string) =>
  main()
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .first()
    .click();

beforeAll(async () => {
  fixture = await aiAreaBrowserFixture();
  browser = await launchBrowser();
}, 120_000);
beforeEach(async () => {
  if (page) await page.close();
  fixture.reset();
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(8000);
  errors = pageErrors(page);
  await page.addInitScript((at) => {
    globalThis.Date = new Proxy(Date, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [at]),
      apply: (target) => new target(at).toString(),
      get: (target, key, receiver) => (key === "now" ? () => at : Reflect.get(target, key, receiver)),
    });
  }, Date.parse("2026-10-27T18:00:00.000Z"));
});
afterAll(async () => {
  await browser?.close();
  fixture?.close();
});

test("a refused model test preserves the draft and reports the failure in the detail", async () => {
  await page.route("**/api/admin/core/ai/providers/cortecs/test", (route) =>
    json(route, { message: "The provider test is unavailable." }, 503),
  );
  await goto("sec=providers&p=cortecs&m=gpt-oss-120b");
  const name = page.getByRole("textbox", { name: /^Display name/ });
  await name.fill("Keep my draft");
  await moreActions("Test");
  await main().locator('[data-k2-part="Notice"]').getByText("The connection test failed. Try again.", { exact: true }).waitFor();
  expect(await page.getByText("The provider test is unavailable.").count()).toBe(0);
  expect(await name.inputValue()).toBe("Keep my draft");
  expect(new URL(page.url()).searchParams.get("m")).toBe("gpt-oss-120b");
  expect(errors).toEqual([]);
});

test("classes, providers and budgets keep the v2 rules at every width, with no loader in the first picture", async () => {
  const paths = [
    "sec=classes",
    "sec=classes&slot=fast",
    "sec=classes&state=empty",
    "sec=classes&state=unassigned",
    "sec=providers",
    "sec=providers&p=cortecs",
    "sec=providers&p=cortecs&m=gpt-oss-120b",
    "sec=providers&p=cortecs&pane=conn&state=unreachable",
    "sec=providers&state=empty",
    "sec=providers&state=worst",
    "sec=budgets",
    "sec=budgets&rule=claude",
    "sec=budgets&rule=brake",
    "sec=budgets&state=worst",
    "state=noperm",
  ];
  for (const path of paths)
    for (const width of [1440, 1024, 390]) {
      await goto(path, width);
      // The v1 person picker, emoji picker and the people's model card stand in for missing v2 parts (k2b-ui gaps).
      const problems = (await measureV2Layout(page, { root: "main.k2-ui", skip: ".k2b-field, [data-ai-model-card]" })).problems;
      expect({ path, width, problems }).toEqual({ path, width, problems: [] });
      expect({ path, width, echoes: await echoGroups(page) }).toEqual({ path, width, echoes: [] });
      expect({ path, width, cut: await cutStatusWords(page) }).toEqual({ path, width, cut: [] });
      expect({ path, width, trailing: await trailingLines(page) }).toEqual({ path, width, trailing: [] });
      expect(await page.locator('main [data-k2-part="Loading"], main [aria-busy="true"]').count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  expect(errors).toEqual([]);
}, 300_000);

test("a class without a model says Missing at its row; no line above the list repeats what the rows show", async () => {
  await goto("sec=classes&state=unassigned");
  const table = await main().getByRole("table").first().innerText();
  // Maximum is empty and people get Thorough instead; a tool that is off stays a quiet "Off"
  expect(table).toContain("Missing · uses Thorough");
  expect(await main().innerText()).not.toMatch(/of 4 classes|Off:/);
  await goto("sec=providers");
  expect(await main().innerText()).not.toMatch(/providers connected/);
  expect(errors).toEqual([]);
});

/** A row of the classes table by its class or tool. */
const classRow = (name: string) => main().getByRole("table").first().locator("tbody tr", { hasText: name }).first();

test("a missing class offers Choose model at its row, which opens the class", async () => {
  await goto("sec=classes&state=unassigned");
  const maximum = classRow("Maximum");
  expect(await maximum.innerText()).toContain("Missing · uses Thorough");
  const choose = maximum.getByRole("link", { name: "Choose model" });
  expect(new URL((await choose.getAttribute("href")) ?? "", fixture.url).searchParams.get("slot")).toBe("maximum");
  await choose.click();
  await page.waitForURL((url) => url.searchParams.get("slot") === "maximum");
  // the open class offers its model choice where its value stands (the link carries no fixture locale, so no words)
  await chooser().waitFor();
  // a class with a model offers no such way: its model stands there
  expect(await classRow("Light").getByRole("link", { name: "Choose model" }).count()).toBe(0);
  expect(errors).toEqual([]);
});

test("every class shows its model with provider, effort, price and its calls and cost of 14 days", async () => {
  await goto("sec=classes");
  const heads = await main()
    .getByRole("table")
    .first()
    .locator("thead th")
    .evaluateAll((cells) => cells.map((cell) => cell.textContent?.trim() ?? ""));
  expect(heads).toEqual(["Class or tool", "Model", "Effort", "Price per 1M tokens", "Calls 14 days", "Cost 14 days"]);
  const figures = {
    Light: ["3,412", "€1.92"],
    Balanced: ["12,880", "€18.40"],
    Thorough: ["1,204", "€9.75"],
    Maximum: ["86", "€0.71"],
  };
  for (const [name, [calls, cost]] of Object.entries(figures)) {
    const cells = await classRow(name)
      .locator("td")
      .evaluateAll((list) => list.map((cell) => cell.textContent?.trim() ?? ""));
    expect({ name, calls: cells[4], cost: cells[5] }).toEqual({ name, calls, cost });
  }
  // the effort is a value inside the row, in lower case as the mockup writes it
  expect(await classRow("Balanced").locator("td").nth(2).innerText()).toBe("medium");
  // "Model · Provider" is one value with the provider quiet
  expect(await classRow("Light").locator("td").nth(1).innerText()).toMatch(/^Mistral Small( · \S+)? · Cortecs$/);
  // tools record no class: their figures stay empty, never a made-up zero
  const vision = await classRow("Image fallback")
    .locator("td")
    .evaluateAll((list) => list.map((cell) => cell.textContent?.trim() ?? ""));
  expect([vision[4], vision[5]]).toEqual(["–", "–"]);
  // figures line up: tabular digits in the number columns
  expect(
    await classRow("Light")
      .locator("td")
      .nth(5)
      .evaluate((cell) => getComputedStyle(cell).fontVariantNumeric),
  ).toContain("tabular-nums");
  expect(errors).toEqual([]);
});

test("an accounting unit that cannot be read shows no amounts, and Try again reads them once the unit is back", async () => {
  await goto("sec=classes&state=unitfail");
  await main().getByText("Calls and costs could not be read.").waitFor();
  const fastCells = () =>
    classRow("Light")
      .locator("td")
      .evaluateAll((list) => list.map((cell) => cell.textContent?.trim() ?? ""));
  const cells = await fastCells();
  // the calls stay, the price and the cost stay empty: no amount in a guessed currency
  expect({ price: cells[3], calls: cells[4], cost: cells[5] }).toEqual({ price: "–", calls: "3,412", cost: "–" });
  expect(await main().getByRole("table").first().innerText()).not.toMatch(/€|EUR/);

  // the unit can be read again: Try again reads the page anew, the failure leaves and the amounts come with their unit
  await recovers("unitfail");
  await retry(/^Try again$/);
  expect(await main().getByText("Calls and costs could not be read.").count()).toBe(0);
  expect(await button("Try again").count()).toBe(0);
  const healed = await fastCells();
  expect({ calls: healed[4], cost: healed[5] }).toEqual({ calls: "3,412", cost: "€1.92" });
  expect(healed[3]).toMatch(/€/);
  expect(new URL(page.url()).searchParams.get("state")).toBe("unitfail");
  expect(errors).toEqual([]);
});

test("a provider with 1,000 models is ready at once with its first 100, a search in the address, and every model reachable", async () => {
  // Count each visible model in either the table or the narrow pane’s phone list.
  const rows = () => main().locator('a.k2-row-open[href^="/admin/ai?sec=providers&p=cortecs&m="]').filter({ visible: true });
  const timed = async (query: string) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const started = performance.now();
    await page.goto(`${fixture.url}?locale=en&${query}`);
    await page.locator('main.k2-ui[data-ready="true"]').waitFor();
    const took = performance.now() - started;
    console.info(JSON.stringify({ ready: query, ms: Math.round(took) }));
    return took;
  };
  // Warm the unminified fixture bundle and inline CSS before comparing catalog sizes.
  await timed("sec=providers&p=cortecs");
  const checkWindow = async () => {
    const count = await rows().count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(100);
  };
  // Compare the same window of 100 loaded rows, with only the catalog size changing.
  // The ratio budget is ceil((2292 / 1442) * 1.1 * 10) / 10 = 1.8: the failing WebKit CI
  // sample (run 47563064150), with 10% reserve, rounded up to a tenth. Paired VM measurements
  // are recorded in the fix PR; the row and serialized-props guards still reject unbounded rendering.
  const readyRatioBudget = 1.8;
  const baseline = await timed("sec=providers&p=cortecs&state=hundred");
  await checkWindow();
  const large = await timed("sec=providers&p=cortecs&state=worst");
  console.info(
    JSON.stringify({ comparison: "list", baseline, large, ratio: large / baseline, elements: await main().locator("*").count() }),
  );
  expect(large / baseline).toBeLessThan(readyRatioBudget);
  await checkWindow();
  // the fixture's three Cortecs models and the 1,000 of the worst case, counted in the page's locale
  expect(await main().getByText("100 of 1,003 · Narrow the search").isVisible()).toBe(true);
  expect((await measureV2Layout(page, { root: "main.k2-ui" })).problems).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // The last loaded model is reachable by scrolling the pane without searching or changing the URL.
  await rows()
    .first()
    .evaluate((link) => {
      for (let node = link.parentElement; node; node = node.parentElement) {
        if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) {
          node.scrollTop = node.scrollHeight;
          return;
        }
      }
      throw new Error("Missing model scroll container");
    });
  await main().locator('a.k2-row-open[href$="m=bulk-96"]').filter({ visible: true }).first().waitFor({ timeout: 5000 });
  await checkWindow();
  // the search lives in the address: Enter sends `mq`, the model beyond the first hundred shows, and its link keeps it
  const search = main().getByRole("searchbox", { name: "Search this provider’s models" });
  await search.fill("Modell 999");
  await search.press("Enter");
  await page.waitForURL(/mq=Modell\+999/);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
  expect(await rows().count()).toBe(1);
  expect(
    await main()
      .getByRole("link", { name: /Modell 999/ })
      .first()
      .getAttribute("href"),
  ).toBe("/admin/ai?sec=providers&p=cortecs&m=bulk-999&mq=Modell+999");
  expect(
    await main()
      .getByText(/ of .* · Narrow the search/)
      .count(),
  ).toBe(0);

  // an open model beyond the first hundred is its own address: its detail opens without its row, and the list stays capped
  const detailBaseline = await timed("sec=providers&p=cortecs&m=bulk-98&state=hundred");
  const detailLarge = await timed("sec=providers&p=cortecs&m=bulk-998&state=worst");
  console.info(
    JSON.stringify({
      comparison: "detail",
      baseline: detailBaseline,
      large: detailLarge,
      ratio: detailLarge / detailBaseline,
      elements: await main().locator("*").count(),
    }),
  );
  expect(detailLarge / detailBaseline).toBeLessThan(readyRatioBudget);
  expect(await page.getByRole("textbox", { name: /^Display name/ }).inputValue()).toBe("Modell 998");
  await checkWindow();

  // the dialog that adds models shows the first 100 of what the provider offers, and its search reaches the rest
  await timed("sec=providers&p=cortecs&state=worst");
  await button("Add models").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("100 of 1,000 · Narrow the search").waitFor();
  expect(await dialog.getByRole("checkbox").count()).toBeLessThanOrEqual(100);
  await dialog.getByRole("searchbox").fill("Angebot 999");
  expect(await dialog.getByRole("checkbox", { name: /Angebot 999/ }).count()).toBe(1);

  await page.goto(`${fixture.url}?locale=de&sec=providers&p=cortecs&state=worst`);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
  expect(await main().getByText("100 von 1.003 · Suche eingrenzen").isVisible()).toBe(true);
  expect(errors).toEqual([]);
});

test("the AI sections stand under their entry in the admin bar, and an open provider and model live in the address", async () => {
  await goto("sec=providers");
  const nav = page.getByRole("navigation", { name: "Administration" });
  expect(await nav.locator('[aria-current="page"]').innerText()).toBe("Providers");
  await main()
    .getByRole("link", { name: /Cortecs/ })
    .first()
    .click();
  await page.waitForURL(/p=cortecs/);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
  expect(
    await main()
      .getByRole("link", { name: /GPT-OSS/ })
      .first()
      .isVisible(),
  ).toBe(true);
  const model = main()
    .getByRole("link", { name: /GPT-OSS/ })
    .first();
  expect(await model.getAttribute("href")).toBe("/admin/ai?sec=providers&p=cortecs&m=gpt-oss-120b");
  await goto("sec=providers&p=cortecs&m=gpt-oss-120b");
  expect(await page.getByRole("textbox", { name: /^Display name/ }).inputValue()).toBe("GPT-OSS");
  // on the phone the open model is the page, with the way back to its provider
  await goto("sec=providers&p=cortecs&m=gpt-oss-120b", 390);
  const back = main().getByRole("link", { name: "Cortecs" }).filter({ visible: true }).first();
  expect(await back.getAttribute("href")).toBe("/admin/ai?sec=providers&p=cortecs");
  expect(errors).toEqual([]);
});

test("a class takes its model from the chooser, saves with its revision and shows the new choice", async () => {
  await goto("sec=classes&slot=fast");
  await chooser().click();
  await page
    .getByRole("menuitemradio", { name: /Claude/ })
    .first()
    .click();
  await page.waitForURL(/slot=fast/);
  const put = fixture.requests.find((request) => request.method === "PUT" && request.path === "/api/admin/core/ai/assignments/fast");
  expect(put?.body).toEqual({ revision: 2, variantId: "claude" });
  expect(errors).toEqual([]);
});

test("provider conflicts render, merge and discard without reading a cleared accessor", async () => {
  const provider = {
    ...catalog.providers[0]!,
    revision: 4,
    models: catalog.models.filter((entry) => entry.providerId === "cortecs"),
    baseUrl: "https://new.example.org/v1",
  };
  const requests: unknown[] = [];
  await page.route("**/api/admin/core/ai/providers/cortecs", async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, conflict(provider), 409);
  });
  await goto("sec=providers&p=cortecs&pane=conn");
  await page.getByRole("textbox", { name: /^Name/ }).fill("My connection");
  await save();
  await button("Merge and save").click();
  // the address is another one, so the change waits for the next save
  await save();
  await button("Discard my changes").waitFor();
  await button("Discard my changes").click();
  expect(await page.getByRole("textbox", { name: /^Name/ }).inputValue()).toBe(provider.label);
  expect(await page.getByRole("textbox", { name: /^Address/ }).inputValue()).toBe(provider.baseUrl);
  expect(requests[1]).toEqual(expect.objectContaining({ revision: 4, label: "My connection", baseUrl: provider.baseUrl }));
});

test.each([false, true])("model merges forward cache prices for server normalization (lower input=%s)", async (lowerInput) => {
  const model = catalog.models[0]!;
  const theirs = {
    ...model,
    revision: 4,
    enabled: false,
    pricing: { inputPerMillion: 0.15, outputPerMillion: 0.6, cacheReadPerMillion: 0.015 },
    icon: { kind: "emoji", emoji: "🌿" },
    variants: catalog.variants.filter((entry) => entry.modelId === model.id),
    access: { revision: 2, entries: [] },
  };
  const requests: unknown[] = [];
  await page.route(`**/api/admin/core/ai/models/${model.id}`, async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, conflict(theirs, catalog.providers[0]), 409);
  });
  await goto(`sec=providers&p=cortecs&m=${model.id}`);
  await page.getByRole("textbox", { name: /^Display name/ }).fill("My model");
  if (lowerInput) await page.getByRole("spinbutton", { name: "Input", exact: true }).fill("0.01");
  await save();
  await button("Merge and save").click();
  await button("Discard my changes").waitFor();
  expect(requests[1]).toEqual(expect.objectContaining({ label: "My model", enabled: false, icon: theirs.icon, revision: 4 }));
  expect(requests[1]).not.toHaveProperty("access");
  expect(requests[1]).toEqual(
    expect.objectContaining({ pricing: { ...theirs.pricing, inputPerMillion: lowerInput ? 0.01 : theirs.pricing.inputPerMillion } }),
  );
  await button("Discard my changes").click();
  expect(await page.getByRole("textbox", { name: /^Display name/ }).inputValue()).toBe(model.label);
});

test.each(["model", "variant"] as const)("a price the server would refuse is marked at its field and not sent (%s)", async (kind) => {
  const requests: unknown[] = [];
  const model = catalog.models[0]!;
  const variant = catalog.variants[2]!;
  const path = kind === "model" ? `models/${model.id}` : `variants/${variant.id}`;
  await page.route(`**/api/admin/core/ai/${path}`, async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    requests.push(route.request().postDataJSON());
    await json(route, {}, 500);
  });
  await goto(`sec=providers&p=cortecs&m=${model.id}`);
  if (kind === "variant") {
    await openVariant("Schnell");
    const dialog = page.getByRole("dialog");
    await flip(dialog, "Own prices");
    await dialog.getByRole("spinbutton", { name: "Input", exact: true }).fill("1000001");
    await dialog.getByRole("spinbutton", { name: "Output", exact: true }).fill("3");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
  } else {
    await page.getByRole("spinbutton", { name: "Input", exact: true }).fill("1000001");
    await save();
  }
  const scope = kind === "variant" ? page.getByRole("dialog") : main();
  const field = scope.locator(".k2-field", { has: page.getByRole("spinbutton", { name: "Input", exact: true }) });
  await field.getByRole("alert").getByText("Enter 0 to 1,000,000 with at most 6 decimals.").waitFor();
  expect(requests).toEqual([]);
});

test("budget conflicts merge independent fields and decide overlapping fields using the shown default", async () => {
  const theirs = {
    enabled: true,
    revision: 5,
    unit: "EUR",
    rules: [
      {
        scope: "*",
        hours: 24,
        anchor: "2026-10-26T00:00:00.000Z",
        grants: [{ principal: { type: "authenticated" }, limit: 20 }],
        peopleAtLimit: 2,
      },
      { scope: "remote", hours: 168, anchor: "2026-10-26T00:00:00.000Z", grants: [] },
    ],
  };
  const requests: unknown[] = [];
  await page.route("**/api/admin/core/ai-quotas", async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, conflict(theirs), 409);
  });
  await goto("sec=budgets&rule=*");
  await main().getByRole("spinbutton").first().fill("15");
  await save();
  await button("Merge and save").click();
  await button("Discard my changes").waitFor();
  expect(requests[1]).toEqual(
    expect.objectContaining({
      revision: 5,
      rules: [
        expect.objectContaining({ scope: "*", hours: 24, grants: [expect.objectContaining({ limit: 15 })] }),
        expect.objectContaining({ scope: "remote" }),
      ],
    }),
  );
});

test("concurrently created budget scope replaces once instead of duplicating", async () => {
  const theirs = {
    enabled: true,
    revision: 5,
    rules: [{ scope: "*", hours: 24, anchor: "2026-10-26T00:00:00.000Z", grants: [], peopleAtLimit: 0 }],
  };
  const requests: unknown[] = [];
  await page.route("**/api/admin/core/ai-quotas", async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, conflict(theirs), 409);
  });
  await goto("sec=budgets&rule=new");
  expect(await button("Save").first().isDisabled()).toBe(true);
  await goto("sec=budgets&rule=new&state=empty");
  await save();
  await button("Merge and save").click();
  await button("Discard my changes").waitFor();
  expect(requests[1]).toEqual(expect.objectContaining({ rules: [expect.objectContaining({ scope: "*", hours: 24 })] }));
});

test("partial provider creation retries only pending key and header writes", async () => {
  let posts = 0;
  let keys = 0;
  let headers = 0;
  const revisions: unknown[] = [];
  const provider = { ...catalog.providers[0]!, id: "demo", revision: 1 };
  await page.route("**/api/admin/core/ai/providers", async (route) => {
    posts++;
    await json(route, provider);
  });
  await page.route("**/api/admin/core/ai/providers/demo/credential", async (route) => {
    keys++;
    revisions.push(route.request().postDataJSON());
    await json(route, keys === 1 ? { message: "Synthetic key failure" } : { ...provider, revision: 2 }, keys === 1 ? 500 : 200);
  });
  await page.route("**/api/admin/core/ai/providers/demo/headers", async (route) => {
    headers++;
    revisions.push(route.request().postDataJSON());
    await json(route, { message: "Synthetic header failure" }, 500);
  });
  await goto("sec=providers");
  await button("Add provider").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio").first().check();
  await page.waitForFunction(() => document.activeElement?.tagName === "INPUT");
  await dialog.getByRole("textbox", { name: /^Name/ }).fill("Demo");
  await dialog.getByRole("textbox", { name: /^Address/ }).fill("https://demo.example.org/v1");
  await dialog.getByLabel(/^Key/).fill("fictional-key");
  await dialog.getByRole("button", { name: "Advanced" }).click();
  await dialog.getByRole("button", { name: "Add header" }).click();
  await dialog.getByPlaceholder("Name", { exact: true }).fill("x-demo");
  await dialog.getByPlaceholder("Value", { exact: true }).fill("fictional-value");
  for (let attempt = 1; attempt <= 3; attempt++) {
    await dialog.getByRole("button", { name: "Save and choose models" }).click();
    await page.waitForFunction((count) => document.querySelectorAll('[role="dialog"] [aria-busy="true"]').length === count, 0);
    await dialog
      .getByRole("status")
      .getByText(/^The provider was created/)
      .waitFor();
    expect({ attempt, keys, headers }).toEqual({ attempt, keys: Math.min(attempt, 2), headers: attempt - 1 });
  }
  expect(posts).toBe(1);
  expect(keys).toBe(2);
  expect(headers).toBe(2);
  expect(revisions[revisions.length - 1]).toEqual(expect.objectContaining({ revision: 2 }));
});

test("empty model listing accepts a manual id and exposes a globally unique editable id", async () => {
  const requests: unknown[] = [];
  await page.route("**/api/admin/core/ai/providers/cortecs/models", async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, { message: "Synthetic rejection" }, 400);
  });
  await goto("sec=providers&p=cortecs&state=listempty");
  await button("Add models").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Enter a model ID manually").fill("vendor/gpt-oss-120b");
  await dialog.getByRole("button", { name: "Advanced" }).click();
  const id = dialog.getByLabel("Model ID · vendor/gpt-oss-120b", { exact: true });
  expect(await id.inputValue()).toBe("cortecs-vendor-gpt-oss-120b");
  await id.fill("custom-model");
  await dialog.getByRole("button", { name: /Add 1/ }).click();
  await dialog.getByText("Could not save: Synthetic rejection", { exact: true }).waitFor();
  expect(requests).toEqual([[expect.objectContaining({ id: "custom-model", providerModel: "vendor/gpt-oss-120b" })]]);
});

test.each([false, true])("variant merge forwards price overrides for server normalization (lower input=%s)", async (lowerInput) => {
  const variant = catalog.variants[2]!;
  const requests: unknown[] = [];
  await page.route(`**/api/admin/core/ai/variants/${variant.id}`, async (route) => {
    requests.push(route.request().postDataJSON());
    await json(
      route,
      conflict(
        {
          ...variant,
          revision: 4,
          hint: "Remote hint",
          pricing: { inputPerMillion: 2, outputPerMillion: 3, cacheReadPerMillion: 0.2 },
        },
        catalog.providers[0],
      ),
      409,
    );
  });
  await goto("sec=providers&p=cortecs&m=gpt-oss-120b");
  await openVariant("Schnell");
  const dialog = page.getByRole("dialog");
  await flip(dialog, "Own prices");
  await dialog.getByRole("spinbutton", { name: "Input", exact: true }).fill(lowerInput ? "0.1" : "2");
  await dialog.getByRole("spinbutton", { name: "Output", exact: true }).fill("3");
  await flip(dialog, "Own output limit");
  await dialog.getByRole("spinbutton", { name: /^Max output/ }).fill("4000");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.getByRole("button", { name: "Merge and save" }).click();
  await dialog.getByRole("button", { name: "Discard my changes" }).waitFor();
  expect(requests[1]).toEqual(
    expect.objectContaining({
      revision: 4,
      pricing: { inputPerMillion: lowerInput ? 0.1 : 2, outputPerMillion: 3, cacheReadPerMillion: 0.2 },
      maxOutputTokens: 4000,
      hint: "Remote hint",
    }),
  );
  await dialog.getByRole("button", { name: "Discard my changes" }).click();
  expect(await dialog.getByRole("switch", { name: "Own prices", exact: true }).isChecked()).toBe(true);
});

test("detail failures, missing models and no selection have distinct recovery states", async () => {
  await goto("sec=providers&p=cortecs&m=gpt-oss-120b&state=detailfail");
  // the pane's back name on the phone repeats the title hidden; the visible one is the failure itself
  await page.getByText("AI settings could not be loaded", { exact: false }).filter({ visible: true }).first().waitFor();
  // the detail can be read again: Retry reads the page anew, the failure leaves and the model's detail shows
  await recovers("detailfail");
  await retry(/^(Retry|Try again)$/);
  expect(await page.getByText("AI settings could not be loaded", { exact: false }).filter({ visible: true }).count()).toBe(0);
  expect(await page.getByRole("textbox", { name: /^Display name/ }).inputValue()).toBe("GPT-OSS");
  await goto("sec=providers&p=cortecs&m=missing&state=detailempty");
  const missing = main().getByText("This model no longer exists. Back to models", { exact: true });
  await missing.waitFor();
  expect(await missing.getByRole("link", { name: "Back to models" }).getAttribute("href")).toBe("/admin/ai?sec=providers&p=cortecs");
  await goto("sec=providers&p=cortecs");
  expect(await main().getByText("This model no longer exists.", { exact: false }).count()).toBe(0);
});

for (const kind of ["provider", "models", "variant", "delete"] as const) {
  test(`${kind} dialog guards Escape, backdrop and close while its write is pending`, async () => {
    let release: (() => void) | undefined;
    let started: (() => void) | undefined;
    const didStart = new Promise<void>((resolve) => {
      started = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const path =
      kind === "provider"
        ? "**/api/admin/core/ai/providers"
        : kind === "models"
          ? "**/api/admin/core/ai/providers/cortecs/models"
          : kind === "variant"
            ? "**/api/admin/core/ai/models/gpt-oss-120b/variants"
            : "**/api/admin/core/ai/models/mistral-small";
    await page.route(path, async (route) => {
      if (route.request().method() === "GET") return route.fallback();
      started?.();
      await pending;
      await json(route, { message: "Synthetic rejected write" }, 500);
    });
    try {
      if (kind === "provider") {
        await goto("sec=providers");
        await button("Add provider").first().click();
        await page.getByRole("dialog").getByRole("radio").first().check();
        await page.getByRole("dialog").getByRole("textbox", { name: /^Name/ }).fill("Demo");
        await page
          .getByRole("dialog")
          .getByRole("textbox", { name: /^Address/ })
          .fill("https://demo.example.org/v1");
        await page.getByRole("dialog").getByRole("button", { name: "Save and choose models" }).click();
      } else if (kind === "models") {
        await goto("sec=providers&p=cortecs&state=listempty");
        await button("Add models").first().click();
        await page.getByRole("dialog").getByLabel("Enter a model ID manually").fill("demo");
        await page.getByRole("dialog").getByRole("button", { name: "Add 1 model", exact: true }).click();
      } else if (kind === "variant") {
        await goto("sec=providers&p=cortecs&m=gpt-oss-120b");
        await button("Add variant").click();
        await page.getByRole("dialog").getByRole("textbox", { name: /^Name/ }).fill("Demo");
        await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
      } else {
        await goto("sec=providers&p=cortecs&m=mistral-small");
        await moreActions("Delete model");
        const selects = page.getByRole("dialog").getByRole("combobox");
        await selects.first().waitFor();
        for (const select of await selects.all()) {
          await select.click();
          await page
            .getByRole("option", { name: /Leave empty/ })
            .first()
            .click();
        }
        await page
          .getByRole("dialog")
          .getByRole("button", { name: /delete/i })
          .filter({ visible: true })
          .last()
          .click();
      }
      await didStart;
      const dialog = page.getByRole("dialog");
      await page.keyboard.press("Escape");
      expect(await dialog.isVisible()).toBe(true);
      await page.mouse.click(2, 2);
      expect(await dialog.isVisible()).toBe(true);
      expect(await dialog.getByRole("button", { name: "Cancel", exact: true }).isDisabled()).toBe(true);
      release?.();
      const said = kind === "delete" ? "Synthetic rejected write" : "Could not save. Your changes are kept.";
      await dialog.getByText(said, { exact: true }).first().waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    } finally {
      release?.();
    }
  });
}

test("model conflict retry keeps edited icon and principal grants", async () => {
  const model = catalog.models[0]!;
  const theirs = {
    ...model,
    label: "Remote name",
    revision: 4,
    icon: { kind: "emoji", emoji: "🌿" },
    variants: catalog.variants.filter((entry) => entry.modelId === model.id),
    access: {
      revision: 1,
      entries: [
        {
          id: "44444444-4444-4444-8444-444444444444",
          principal: { type: "user", userId: "33333333-3333-4333-8333-333333333333" },
          displayName: "Jona Beispiel",
          permission: "read",
          createdAt: "2026-10-02T09:00:00.000Z",
        },
      ],
    },
  };
  const requests: unknown[] = [];
  await page.route(`**/api/admin/core/ai/models/${model.id}`, async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, conflict(theirs, catalog.providers[0]), 409);
  });
  await goto(`sec=providers&p=cortecs&m=${model.id}&state=modeldraft`);
  await page.getByRole("radio", { name: "Provider mark", exact: true }).check();
  await button("Delete").first().click();
  await save();
  await button("Merge and save").click();
  await button("Discard my changes").waitFor();
  expect(requests[1]).toEqual(
    expect.objectContaining({ icon: { kind: "provider" }, label: "Remote name", access: { expectedRevision: 1, entries: [] } }),
  );
});

for (const area of ["provider", "budget"] as const) {
  test(`malformed ${area} conflict leaves a recoverable form instead of a stuck busy state`, async () => {
    await page.route(area === "provider" ? "**/api/admin/core/ai/providers/cortecs" : "**/api/admin/core/ai-quotas", (route) =>
      json(route, conflict({ invalid: true }), 409),
    );
    await goto(area === "provider" ? "sec=providers&p=cortecs&pane=conn" : "sec=budgets&rule=*");
    if (area === "provider") await page.getByRole("textbox", { name: /^Name/ }).fill("My connection");
    else await main().getByRole("spinbutton").first().fill("15");
    await save();
    await page.getByRole("alert").filter({ hasText: "Could not save" }).waitFor();
    expect(await button("Save").first().isDisabled()).toBe(false);
  });
}

test("delete offers only replacements that preserve every capability of the assigned source model", async () => {
  await goto("sec=providers&p=cortecs&m=mistral-small");
  await moreActions("Delete model");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox").first().click();
  await page.getByRole("option", { name: /Gemini Flash/ }).waitFor();
  expect(await page.getByRole("option", { name: /GPT-OSS/ }).count()).toBe(0);
  expect(await page.getByRole("option", { name: /Claude/ }).count()).toBe(0);
});

test("provider selection works with arrow keys and focuses the form on a phone without overflowing", async () => {
  await goto("sec=providers", 390);
  await button("Add provider").first().click();
  const dialog = page.getByRole("dialog");
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole("radio").first().focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForFunction(() => document.activeElement?.tagName === "INPUT" && document.activeElement.getAttribute("type") !== "radio");
  expect(await dialog.getByRole("textbox", { name: /^Name/ }).getAttribute("placeholder")).toBe("OpenRouter");
});

test("provider technical messages stay separate from localized recovery copy", async () => {
  await goto("sec=providers&p=cortecs&pane=conn&state=unreachable");
  expect(await page.getByText("Keine Antwort nach 10 s.", { exact: false }).count()).toBe(0);
  await button("Technical details").click();
  expect(await page.getByText("Keine Antwort nach 10 s.", { exact: false }).last().isVisible()).toBe(true);
});

for (const [width, locale, sentence] of [
  [1440, "en", "Paused: this entry gives no access now."],
  [390, "de", "Ruht: Dieser Eintrag gibt gerade keinen Zugriff."],
] as const)
  test(`${width}px ${locale}: a paused entry of a model says so, and a refused share says why`, async () => {
    const reason = "An app only signs in with this account, so nothing can be shared with it.";
    const model = catalog.models[0]!;
    await page.route(`**/api/admin/core/ai/models/${model.id}`, (route) =>
      json(route, { code: "ACCOUNT_ONLY_SIGNS_APP_IN", message: reason }, 403),
    );
    await goto(`sec=providers&p=cortecs&m=${model.id}&state=modelpaused`, width, locale);
    const text = main().locator('[data-k2-part="Row"]').filter({ hasText: "Nachtlauf" }).getByText(sentence, { exact: false });
    await text.waitFor();
    expect(await text.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    expect(await main().getByText(sentence, { exact: false }).count()).toBe(1);
    await page.getByRole("textbox", { name: locale === "de" ? /^Anzeigename/ : /^Display name/ }).fill("Changed");
    // Save stays in the head, so a person who has scrolled to the access sees the reason too.
    await text.scrollIntoViewIfNeeded();
    await button(locale === "de" ? "Speichern" : "Save")
      .first()
      .click();
    const shown = page.getByText(reason, { exact: false }).first();
    await shown.waitFor();
    await settled(page);
    const box = await shown.boundingBox();
    expect(box && box.y >= 0 && box.y + box.height <= 1000).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

test("model conflict retry retains a locally changed access mode", async () => {
  const model = catalog.models[0]!;
  const theirs = {
    ...model,
    label: "Remote name",
    revision: 4,
    variants: catalog.variants.filter((entry) => entry.modelId === model.id),
    access: {
      revision: 1,
      entries: [
        {
          id: "44444444-4444-4444-8444-444444444444",
          principal: { type: "authenticated" },
          permission: "read",
          createdAt: "2026-10-02T09:00:00.000Z",
        },
      ],
    },
  };
  const requests: unknown[] = [];
  await page.route(`**/api/admin/core/ai/models/${model.id}`, async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, conflict(theirs, catalog.providers[0]), 409);
  });
  await goto(`sec=providers&p=cortecs&m=${model.id}`);
  await page.getByRole("radio", { name: "Only selected people and groups", exact: true }).check();
  await save();
  await button("Merge and save").click();
  await button("Discard my changes").waitFor();
  expect(requests[1]).toEqual(expect.objectContaining({ label: "Remote name", access: { expectedRevision: 1, entries: [] } }));
});

test("the boundary choice offers a provider without a promise without moving the test; that boundary stays fixed and apps-only", async () => {
  await page.route("**/api/admin/core/ai/providers", async (route) => {
    await json(route, { ...catalog.providers.find((entry) => entry.id === "gemini-api")!, id: "demo", revision: 1 });
  });
  await goto("sec=providers");
  await button("Add provider").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio").first().check();
  await dialog.getByRole("textbox", { name: /^Name/ }).fill("Gemini");
  await dialog.getByRole("textbox", { name: /^Address/ }).fill("https://generativelanguage.example.org/v1beta/openai/");
  const testButton = dialog.getByRole("button", { name: "Test connection" });
  await settled(page);
  const before = await testButton.boundingBox();
  await dialog.getByRole("radio", { name: "No promise" }).check();
  await dialog.getByText("Cannot be changed later.").waitFor({ state: "visible" });
  expect(await testButton.boundingBox()).toEqual(before);
  await dialog.getByRole("radio", { name: "Hosted" }).check();
  await settled(page);
  expect(await testButton.boundingBox()).toEqual(before);
  await dialog.getByRole("radio", { name: "No promise" }).check();
  const created = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/admin/core/ai/providers"));
  await dialog.getByRole("button", { name: "Save and choose models" }).click();
  expect((await created).postDataJSON()).toEqual(expect.objectContaining({ dataBoundary: "restricted" }));
  // Saving reloads the area on the new provider; the next visit waits for that reload, or it aborts it.
  await page.waitForURL(/[?&]p=demo(&|$)/);
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();

  await goto("sec=providers&p=gemini-api&pane=conn");
  await page.getByText("This boundary cannot change after creation", { exact: false }).waitFor();
  expect(await page.getByRole("radio", { name: "Hosted" }).count()).toBe(0);
  await goto("sec=providers&p=gemini-api&m=gemini-artikel");
  await page.getByText("Apps only.", { exact: false }).first().waitFor();
  expect(await page.getByRole("radio", { name: "All signed-in people" }).count()).toBe(0);
  await goto("sec=classes&slot=fast");
  await chooser().click();
  await page
    .getByRole("menuitemradio", { name: /GPT-OSS/ })
    .first()
    .waitFor();
  expect(await page.getByRole("menuitemradio", { name: /Gemini Artikeltexte/ }).count()).toBe(0);
});

test("manual decision models require context and retain the draft after a rejected save", async () => {
  const requests: unknown[] = [];
  await page.route("**/api/admin/core/ai/providers/cortecs/models", async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, { message: "Synthetic decision rejection" }, 400);
  });
  await goto("sec=providers&p=cortecs&state=listempty");
  await button("Add models").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Enter a model ID manually").fill("cloudflare/clef");
  await dialog.getByRole("radio", { name: "Decision", exact: true }).check();
  await dialog.getByRole("button", { name: /Add 1/ }).click();
  expect(requests).toHaveLength(0);
  await dialog.getByLabel(/^Context window/).fill("32768");
  await dialog.getByRole("button", { name: /Add 1/ }).click();
  await dialog.getByText("Could not save: Synthetic decision rejection", { exact: true }).waitFor();
  expect(requests).toEqual([
    [expect.objectContaining({ kind: "decision", providerModel: "cloudflare/clef", contextWindow: 32768, capabilities: [] })],
  ]);
  expect(await dialog.getByLabel("Enter a model ID manually").inputValue()).toBe("cloudflare/clef");
});

test.each([390, 1440])("audio prices use seconds and leave the token fields out at %s", async (width) => {
  const requests: unknown[] = [];
  await page.route("**/api/admin/core/ai/models/whisper", async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, { message: "Fixture refused audio price" }, 400);
  });
  await goto("sec=providers&p=rechenzentrum&m=whisper", width);
  await flip(main(), "Off");
  const input = main().getByRole("spinbutton", { name: "Audio second", exact: true });
  expect(await button("Save").first().isDisabled()).toBeTrue();
  expect(await main().getByRole("spinbutton", { name: "Input", exact: true }).count()).toBe(0);
  await input.fill("0.000018");
  await save();
  await page.getByText("Fixture refused audio price", { exact: true }).waitFor();
  expect(requests).toEqual([expect.objectContaining({ pricing: { audioPerSecond: 0.000018 } })]);
  expect(await input.inputValue()).toBe("0.000018");
  expect(errors).toEqual([]);
});

test("model pricing distinguishes explicit free reads and separately priced cache writes", async () => {
  const model = catalog.models[0]!;
  const requests: unknown[] = [];
  await page.route(`**/api/admin/core/ai/models/${model.id}`, async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, { message: "Fixture refused cache prices" }, 400);
  });
  await goto(`sec=providers&p=cortecs&m=${model.id}`, 390);
  await main()
    .getByRole("spinbutton", { name: /^Cache reads/ })
    .fill("0");
  await main()
    .getByRole("spinbutton", { name: /^Cache writes/ })
    .fill("0.125");
  await save();
  await page.getByText("Fixture refused cache prices", { exact: true }).waitFor();
  expect(requests).toEqual([
    expect.objectContaining({ pricing: { ...model.pricing, cacheReadPerMillion: 0, cacheWritePerMillion: 0.125 } }),
  ]);
  expect(errors).toEqual([]);
});

test("editing a decision model preserves vision and token prices while clearing chat parameters", async () => {
  // a model that is set nowhere and has no further variant, as the server asks for
  const model = catalog.models.find((entry) => entry.id === "llama")!;
  const requests: unknown[] = [];
  await page.route(`**/api/admin/core/ai/models/${model.id}`, async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, { message: "Synthetic decision rejection" }, 400);
  });
  await goto(`sec=providers&p=${model.providerId}&m=${model.id}`);
  await main()
    .locator(".k2-field", { hasText: "Set reference prices" })
    .locator("label", { has: page.getByRole("switch") })
    .click();
  await main().getByRole("spinbutton", { name: "Input", exact: true }).fill("0.15");
  await main().getByRole("spinbutton", { name: "Output", exact: true }).fill("0.6");
  await page.getByRole("radio", { name: "Decision", exact: true }).check();
  const vision = page.getByLabel("Reads images directly", { exact: true });
  if (!(await vision.isChecked())) await vision.check();
  await page.getByLabel(/^Context window/).fill("8000");
  expect(await page.getByLabel("Tools", { exact: true }).count()).toBe(0);
  await save();
  await page.getByText("Synthetic decision rejection", { exact: true }).waitFor();
  expect(requests).toEqual([
    expect.objectContaining({
      kind: "decision",
      capabilities: ["vision"],
      pricing: { inputPerMillion: 0.15, outputPerMillion: 0.6 },
      maxOutputTokens: null,
      extraBody: null,
      temperature: null,
    }),
  ]);
});

test("the decision class offers only decision models and preserves its address and choice after a failure", async () => {
  const requests: unknown[] = [];
  await page.route("**/api/admin/core/ai/assignments/decision", async (route) => {
    requests.push(route.request().postDataJSON());
    await json(route, { message: "Synthetic decision assignment rejection" }, 400);
  });
  await goto("sec=classes&slot=decision&state=decision");
  expect(new URL(page.url()).searchParams.get("slot")).toBe("decision");
  await chooser().click();
  expect(await page.getByRole("menuitemradio", { name: /gpt|mistral|whisper/i }).count()).toBe(0);
  await page.getByRole("menuitemradio", { name: /^Clef decision/ }).click();
  await page.getByText("Synthetic decision assignment rejection", { exact: true }).waitFor();
  expect(requests).toEqual([expect.objectContaining({ variantId: "clef" })]);
  expect(await main().locator('[data-k2-part="Facts"]').first().innerText()).toContain("Clef decision");
});

test("budgets lead with the cost of 30 days, and the switch in the head turns every rule off", async () => {
  await goto("sec=budgets");
  expect(await main().locator('[data-k2-part="Cells"]').first().innerText()).toContain("Cost, 30 days");
  const write = page.waitForRequest((request) => request.method() === "PUT" && request.url().endsWith("/api/admin/core/ai-quotas"));
  await flip(main(), "On");
  expect((await write).postDataJSON()).toEqual(expect.objectContaining({ enabled: false, revision: 4 }));
});

for (const state of ["normal", "brake-unavailable"]) {
  test(`the brake retries a failed read without losing ${state === "normal" ? "its retained facts and strip" : "its loading facts shape"}`, async () => {
    let reads = 0;
    let release = async () => {};
    let started = () => {};
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    await page.route("**/api/admin/core/ai-quotas/background", (route) => {
      reads += 1;
      if (reads === 1) return json(route, { message: "unavailable" }, 503);
      release = () => json(route, { used: 12.4, unknown: 0, stoppedAt: null });
      started();
    });
    try {
      await goto(`sec=budgets&rule=brake&state=${state}`);
      const section = main()
        .locator('[data-k2-part="Section"]')
        .filter({ has: page.getByText("Last 24 hours", { exact: true }) });
      const facts = section.locator('[data-k2-part="Facts"]');
      const text = state === "normal" ? await facts.innerText() : "";
      if (state === "normal") await section.getByRole("button", { name: "Refresh", exact: true }).click();
      else await section.locator('[data-k2-part="Failed"]').getByRole("button").click();
      const error = section.locator(state === "normal" ? '[data-k2-part="Notice"]' : '[data-k2-part="Failed"]');
      await error.waitFor();
      const retained = await error.elementHandle();
      await settled(page);
      const height = (await error.boundingBox())!.height;
      const retry = error.getByRole("button");
      await retry.focus();
      await retry.press("Enter");
      await requested;
      if (state === "normal") {
        await retry.press("Enter");
        await settled(page);
        expect(await retry.isEnabled()).toBe(true);
        expect(await retry.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(reads).toBe(2);
        expect((await error.boundingBox())!.height).toBe(height);
        expect(await retained!.evaluate((element) => element.isConnected)).toBe(true);
        expect(await facts.innerText()).toBe(text);
      } else {
        await section.locator('[data-k2-part="Facts"][aria-busy="true"]').waitFor();
        expect(await facts.locator("dt").count()).toBe(2);
      }
      await release();
      release = async () => {};
      await section.locator('[data-k2-part="Facts"]:not([aria-busy])').waitFor();
      expect(reads).toBe(2);
    } finally {
      await release();
      await page.unroute("**/api/admin/core/ai-quotas/background");
    }
  });
}

test("the brake keeps SSR success and failure until requested, then loads in its two Facts rows", async () => {
  for (const width of [1440, 390])
    for (const state of ["normal", "brake-unavailable"]) {
      let reads = 0;
      let release = async () => {};
      await page.route("**/api/admin/core/ai-quotas/background", (route) => {
        reads += 1;
        release = () => json(route, { used: 12.4, unknown: 0, stoppedAt: null });
      });
      try {
        await goto(`sec=budgets&rule=brake&state=${state}`, width);
        await settled(page);
        expect(reads).toBe(0);
        const section = main()
          .locator('[data-k2-part="Section"]')
          .filter({ has: page.getByText("Last 24 hours", { exact: true }) });
        const facts = section.locator('[data-k2-part="Facts"]');
        const before = state === "normal" ? (await facts.boundingBox())!.height : undefined;
        if (state === "normal") await section.getByRole("button", { name: "Refresh", exact: true }).click();
        else await section.locator('[data-k2-part="Failed"]').getByRole("button").click();
        await section.locator('[data-k2-part="Facts"][aria-busy="true"]').waitFor();
        expect(reads).toBe(1);
        expect(await facts.locator("dt").count()).toBe(2);
        if (before !== undefined) expect(Math.abs((await facts.boundingBox())!.height - before)).toBeLessThanOrEqual(1);
        await release();
        await section.locator('[data-k2-part="Facts"]:not([aria-busy])').waitFor();
      } finally {
        await page.unroute("**/api/admin/core/ai-quotas/background");
      }
    }
  expect(errors).toEqual([]);
});

for (const status of [403, 409, 500])
  test(`releasing the background brake names why HTTP ${status} refused it`, async () => {
    await page.route("**/api/admin/core/ai-quotas/background/release", (route) => json(route, { message: "test" }, status));
    await goto("sec=budgets&rule=brake&state=worst");
    await button("Release brake").click();
    await main()
      .getByText(status === 403 ? /do not have permission/ : status === 409 ? /usage is still above/ : /Please try again/)
      .first()
      .waitFor();
    expect(errors).toEqual([]);
  });

test("a new rule offers only priced active chat models, and a rule whose model left keeps its scope", async () => {
  await goto("sec=budgets&rule=new&state=empty");
  await main().getByRole("combobox").first().click();
  await page.getByRole("option", { name: "All models" }).waitFor();
  // Llama is disabled and unpriced, Whisper is audio: neither can carry a budget
  expect(await page.getByRole("option", { name: /Llama|Whisper/ }).count()).toBe(0);
  await page.keyboard.press("Escape");
  await goto("sec=budgets&rule=removed-model&state=orphan");
  expect(await main().getByRole("combobox").first().innerText()).toContain("removed-model");
  await main().getByRole("spinbutton").first().fill("12");
  expect(await button("Save").first().isDisabled()).toBe(false);
  expect(errors).toEqual([]);
});

for (const area of ["budget", "model"] as const)
  test(`the person picker of a ${area} adds what was picked, and a name nobody has never offers everyone instead`, async () => {
    const ada = "77777777-7777-4777-8777-777777777772";
    await page.route("**/api/accounts/entities?**", (route) =>
      json(route, {
        items:
          new URL(route.request().url()).searchParams.get("search") === "Ada"
            ? [{ kind: "user", user: { id: ada, uid: "ada", displayName: "Ada Renz", mail: "ada.renz@example.org", avatarHash: null } }]
            : [],
      }),
    );
    const model = catalog.models.find((entry) => entry.id === "mistral-small")!;
    await goto(area === "budget" ? "sec=budgets&rule=claude" : `sec=providers&p=cortecs&m=${model.id}&state=modeldraft`);
    await button("Add person or group").last().click();
    const search = page.getByRole("searchbox", { name: "Search Add person or group", exact: true });
    // "Everyone signed in" is on offer while nothing is typed, so the empty result below is the search's answer.
    await page.getByRole("option").first().waitFor();
    await search.fill("zzz");
    await page.getByRole("option").first().waitFor({ state: "hidden" });
    await search.fill("Ada");
    await page.getByRole("option", { name: /Ada Renz/ }).waitFor();
    expect(await visibleCount(page.getByRole("option"))).toBe(1);
    await page.getByRole("option", { name: /Ada Renz/ }).click();
    await search.waitFor({ state: "hidden" });
    await main().getByText("Ada Renz", { exact: true }).first().waitFor();
    const write = page.waitForRequest(
      (request) =>
        request.method() !== "GET" &&
        request.url().includes(area === "budget" ? "/api/admin/core/ai-quotas" : `/api/admin/core/ai/models/${model.id}`),
    );
    await save();
    const body = JSON.stringify((await write).postDataJSON());
    expect(body).toContain(ada);
    if (area === "budget") expect(body).toContain('"limit":10');
    expect(errors).toEqual([]);
  });

test("the person picker is a single choice: moving or extending the highlight adds nobody, Enter adds the highlighted one", async () => {
  const person = (id: string, uid: string, displayName: string) => ({
    kind: "user",
    user: { id, uid, displayName, mail: `${uid}@example.org`, avatarHash: null },
  });
  await page.route("**/api/accounts/entities?**", (route) =>
    json(route, {
      items: [
        person("77777777-7777-4777-8777-777777777772", "ada", "Ada Renz"),
        person("77777777-7777-4777-8777-777777777773", "adam", "Adam Berg"),
      ],
    }),
  );
  await goto("sec=budgets&rule=claude");
  await button("Add person or group").last().click();
  const search = page.getByRole("searchbox", { name: "Search Add person or group", exact: true });
  await search.fill("Ad");
  await page.getByRole("option", { name: /Adam Berg/ }).waitFor();
  const list = page.getByRole("listbox", { name: "Add person or group" });
  expect(await list.getAttribute("aria-multiselectable")).not.toBe("true");
  // no box to tick before a value: one value is chosen, not several
  expect(await list.locator(".k2-check").count()).toBe(0);
  await search.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowUp");
  // the search stays open and the rule holds only its group: nothing was added by moving
  await search.waitFor({ state: "visible" });
  expect(await main().getByText("Ada Renz", { exact: true }).count()).toBe(0);
  expect(await main().getByText("Adam Berg", { exact: true }).count()).toBe(0);
  const highlighted = await page.evaluate(() => document.activeElement?.textContent ?? "");
  await page.keyboard.press("Enter");
  await search.waitFor({ state: "hidden" });
  const added = highlighted.includes("Adam Berg") ? "Adam Berg" : "Ada Renz";
  await main().getByText(added, { exact: true }).first().waitFor();
  expect(
    await main()
      .getByText(added === "Ada Renz" ? "Adam Berg" : "Ada Renz", { exact: true })
      .count(),
  ).toBe(0);
  expect(errors).toEqual([]);
});
