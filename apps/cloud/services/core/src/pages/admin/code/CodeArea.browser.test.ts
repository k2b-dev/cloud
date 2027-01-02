import { afterAll, afterEach, beforeAll, beforeEach, test as bunTest, expect, setDefaultTimeout } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, missedByFinger, offLook, pageErrors, settled } from "../../../../../../../../packages/ui/test/browser";
import { paneStartsAtTop } from "../head-rule.test-fixture";
import { codeAreaBrowserFixture } from "./CodeArea.browser-fixture";
import { FIXTURE_NOW, FIXTURE_VERSIONS, fixtureApprovalDetail, fixtureHistory } from "./CodeArea.fixture-data";

// Administration › Code on v2: every section keeps the layout rules at every width with the worst case included, the
// sections stand nested in the admin bar, a review is decided with its dialogs and recoveries, comments are written at
// their lines, the policy saves with what it pauses, and an automation pauses and its unused database is deleted.
setDefaultTimeout(30_000);
let browser: Browser;
let fixture: Awaited<ReturnType<typeof codeAreaBrowserFixture>>;
let page: Page;
let errors: string[] = [];
let endedTests = 0;
/** The test a call belongs to, as the number of tests that had ended when it began. It stays with the test's own chain. */
const running = new AsyncLocalStorage<number>();
const test = (name: string, body: () => Promise<void>, limit?: number) => bunTest(name, () => running.run(endedTests, body), limit);
const goto = async (query: string, viewport = { width: 1440, height: 900 }, locale = "de", hasTouch = false) => {
  const own = running.getStore();
  // A test that ran into its limit goes on running: it must not close, replace, or navigate the page of a later test.
  const refuseEndedTest = () => {
    if (own !== endedTests) throw new Error(`goto("${query}"): its test has ended`);
  };
  refuseEndedTest();
  if (page && !page.isClosed()) {
    expect(errors).toEqual([]);
    await page.close();
  }
  const opened = await browser.newPage({ viewport, hasTouch });
  // Its limit can also end while the page opens.
  if (own !== endedTests) await opened.close();
  refuseEndedTest();
  page = opened;
  opened.setDefaultTimeout(8000);
  await opened.addInitScript((at) => {
    globalThis.Date = new Proxy(Date, {
      construct: (target, args) => Reflect.construct(target, args.length ? args : [at]),
      apply: (target) => new target(at).toString(),
      get: (target, key, receiver) => (key === "now" ? () => at : Reflect.get(target, key, receiver)),
    });
  }, FIXTURE_NOW);
  errors = pageErrors(opened);
  await opened.goto(`${fixture.url}?locale=${locale}&${query}`);
  await opened.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const reload = async () => {
  await page.waitForLoadState("load");
  await page.locator('main.k2-ui[data-ready="true"]').waitFor();
};
const review = `sec=approvals&id=${FIXTURE_VERSIONS.rueckruf3}`;
const main = () => page.locator("main");
const button = (name: string) => main().getByRole("button", { name, exact: true }).filter({ visible: true });
/** The policy's "Für andere sichtbar" folds under "Lesen und Ändern": open it, then choose "Automatisch" among its values. */
const allowSharedWithoutAsking = async () => {
  const row = main().getByRole("radiogroup", { name: "Für andere sichtbar" });
  if (!(await row.isVisible())) await main().getByText("Lesen und Ändern", { exact: true }).click();
  await row.getByRole("radio", { name: "Automatisch" }).check();
};
const tab = (name: string) =>
  main()
    .getByRole("navigation", { name: name === "Änderungen" ? "Änderungen" : "Ansichten" })
    .getByRole("link", { name: new RegExp(`^${name}\\b`) });

beforeAll(async () => {
  fixture = await codeAreaBrowserFixture();
  browser = await launchBrowser();
}, 120_000);
beforeEach(() => fixture.reset());
// Each test's page closes with it. A test that ran into its limit keeps running: its next step then fails on the closed
// page, and goto() refuses it, so it closes, replaces, and navigates no later page (#6799). Its steps still read the
// shared `page`: one that waited on something other than its own page while the next test opened one could act there.
// That is rare, as every wait in this file is on the page and ends when it closes.
afterEach(async () => {
  endedTests++;
  await page?.close();
  expect(errors).toEqual([]);
});
afterAll(async () => {
  await browser?.close();
  fixture?.close();
});

// One case for each section, so a slow one names itself and runs into a limit of its own.
for (const path of [
  "sec=approvals",
  review,
  `${review}&tab=code`,
  "sec=approvals&tab=decided",
  "sec=code",
  "sec=code&id=c_rechn",
  "sec=code&id=c_portal",
  "sec=policy",
  "sec=groups",
  "sec=groups&id=66666666-6666-4666-8666-666666666666",
  "sec=effective&id=33333333-3333-4333-8333-333333333333",
  "sec=history",
  "sec=cleanup",
  "sec=databases",
  "sec=limits",
  "sec=runners",
  "sec=approvals&state=worst",
  `${review}&state=worst`,
  "sec=code&state=worst",
  "sec=code&id=c_anfrag&state=worst",
  "sec=groups&state=worst",
  "sec=databases&state=worst",
  "sec=runners&state=worst",
  "sec=code&state=huge",
])
  test(`${path}: keeps the v2 rules at every width, with no loader in the first picture`, async () => {
    for (const width of [1440, 1024, 390]) {
      await goto(path, { width, height: 900 });
      // The code field, the line threads and the Code page's refusal notice are @k2b/ui v1 inside a Canvas (k2b-ui gaps).
      const problems = (await measureV2Layout(page, { root: "main.k2-ui", skip: '[data-k2-part="Canvas"]' })).problems;
      expect({ path, width, problems }).toEqual({ path, width, problems: [] });
      expect(await page.locator('main [data-k2-part="Loading"], main [aria-busy="true"]').count()).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // The admin sidebar already names the section, including when a detail is open.
      if (/sec=(code|approvals|cleanup|databases|runners|limits|effective|history)/.test(path))
        expect({ path, width, top: await paneStartsAtTop(page) }).toEqual({ path, width, top: true });
    }
  });

test("one automation list searches, sorts, filters reports and opens the right version", async () => {
  await goto("sec=code");
  const toolbar = main().locator(".ca-toolbar");
  const rows = main().locator(".ca-all tbody tr");
  await toolbar.getByRole("searchbox").fill("Buchhaltung");
  expect(await rows.count()).toBe(1);
  await toolbar.getByRole("searchbox").fill("");
  await main().getByRole("button", { name: "Automation", exact: true }).click();
  expect(await main().locator('th[aria-sort="descending"]').count()).toBe(1);
  await toolbar.getByRole("link", { name: /Meldungen/ }).click();
  await reload();
  expect(await rows.count()).toBe(1);
  await rows.first().getByRole("link").click();
  await reload();
  await tab("Versionen").click();
  await reload();
  const history = main().getByRole("region", { name: /^(Versionen|Aufrufe)$/ });
  await history.getByRole("button", { name: "Suchen" }).click();
  await history.getByRole("searchbox").fill("Version 2");
  expect(await history.getByRole("listitem").filter({ visible: true }).count()).toBe(1);
  expect(await history.getByRole("link").getAttribute("href")).toContain(FIXTURE_VERSIONS.rechnungen2);
  await tab("Aufrufe").click();
  await reload();
  await history.getByRole("button", { name: "Suchen" }).click();
  await history.getByRole("searchbox").fill("Fehlgeschlagen");
  expect(await history.getByRole("listitem").filter({ visible: true }).count()).toBe(1);
  await tab("Freigabe").click();
  await reload();
  expect(new URL(page.url()).searchParams.get("id")).toBe(FIXTURE_VERSIONS.rechnungen2);
  expect(await toolbar.locator("nav [aria-current]").innerText()).toContain("Meldungen");
  await tab("Code").click();
  await page.waitForURL(/tab=code/);
  expect(new URL(page.url()).searchParams.get("view")).toBe("reports");
});

test("automation version and run histories keep their links, dates and searchable exceptions on the phone", async () => {
  for (const kind of ["versions", "runs"]) {
    await goto(`sec=code&id=c_rechn&tab=${kind}`, { width: 390, height: 844 });
    const versions = kind === "versions";
    const history = main().getByRole("region", { name: versions ? "Versionen" : "Aufrufe", exact: true });
    const events = history.getByRole("listitem").filter({ visible: true });
    expect(await events.count()).toBe(2);
    expect(await events.first().locator("time").getAttribute("datetime")).toBe(
      versions ? "2026-10-31T15:42:00.000Z" : "2026-11-01T07:42:00.000Z",
    );
    expect(await events.evaluateAll((rows) => rows.every((row) => row.clientWidth && row.scrollWidth <= row.clientWidth))).toBe(true);
    await history.getByRole("button", { name: "Suchen" }).click();
    const search = history.getByRole("searchbox");
    await search.fill("kein Treffer 12345");
    expect(await events.count()).toBe(0);
    await search.fill(versions ? "Version 2" : "Fehlgeschlagen");
    expect(await events.count()).toBe(1);
    if (versions) expect(await history.getByRole("link").getAttribute("href")).toContain(FIXTURE_VERSIONS.rechnungen2);
    else expect(await events.first().innerText()).toContain("Fehlgeschlagen");
    await search.press("Escape");
    expect(await events.count()).toBe(2);
    expect(await history.getByRole("button", { name: "Suchen" }).evaluate((node) => node === document.activeElement)).toBe(true);
  }
}, 60_000);

test("switching between version and automation details preserves the selected row in either list", async () => {
  await goto("sec=code");
  await main()
    .locator(".ca-all")
    .getByRole("link", { name: /Rückruf/ })
    .click();
  await reload();
  expect(await main().locator(".ca-all tr[data-current]").innerText()).toContain("Rückruf");
  expect(await tab("Freigabe").getAttribute("aria-current")).toBeTruthy();
  await goto(review);
  await tab("Übersicht").click();
  await reload();
  expect(await main().locator(".ca-list tr[data-current]").innerText()).toContain("Rückruf");
  await tab("Aufrufe").click();
  await reload();
  await tab("Freigabe").click();
  await reload();
  expect(new URL(page.url()).searchParams.get("id")).toBe(FIXTURE_VERSIONS.rueckruf3);
  expect(await main().locator(".ca-list tr[data-current]").innerText()).toContain("Rückruf");
});

test("the sections stand nested under Code in the admin bar,with the waiting approvals counted and the open one current", async () => {
  await goto("sec=code");
  const nav = page.locator('[data-k2-part="Nav"]').first();
  // the sections of Code only: "Anmeldung › Gruppen" stands in the same bar
  for (const label of [
    "Automationen",
    "Richtlinie",
    "Gruppen",
    "Wirksame Rechte",
    "Verlauf",
    "Aufräumen",
    "Datenbanken",
    "Grenzen",
    "Runner",
  ])
    await nav
      .getByRole("link", { name: new RegExp(`^${label}`) })
      .and(nav.locator('[href^="/admin/code"]'))
      .waitFor();
  // a screen reader tells Code's "Gruppen" from the people's "Gruppen" by its area
  expect(await nav.getByRole("link", { name: /^Gruppen, Code/ }).count()).toBe(1);
  expect(await nav.getByRole("link", { name: /^Automationen/ }).innerText()).toContain("4");
  expect(await nav.getByRole("link", { name: /^Automationen/ }).getAttribute("aria-current")).toBe("page");
  // The notification links still land on the open entry.
  await goto(`sec=approvals&id=${FIXTURE_VERSIONS.rueckruf3}`);
  await main().getByRole("heading", { name: "Rückruf bestätigen" }).waitFor();
  await goto("sec=code&id=c_rechn");
  await main().getByText("Eine Version wartet auf die Freigabe.", { exact: false }).waitFor();
});

test("switching the review's views keeps the head in place, writes ?tab= without loading, and survives a reload", async () => {
  await goto(review);
  await settled(page);
  const head = await main().getByRole("button", { name: "Version 3 freigeben" }).boundingBox();
  await tab("Code").click();
  await page.locator(".k2b-code-diff").first().waitFor();
  expect(await page.locator(".k2b-code-diff").first().innerText()).toContain("@sdk");
  expect(new URL(page.url()).searchParams.get("tab")).toBe("code");
  // A plain click as a person makes it; Playwright would first scroll the tab into view, which moves the frame itself.
  await tab("Änderungen").dispatchEvent("click", { button: 0 });
  await page.waitForURL(/tab=diff/);
  await settled(page);
  expect(new URL(page.url()).searchParams.get("tab")).toBe("diff");
  expect(await main().getByRole("button", { name: "Version 3 freigeben" }).boundingBox()).toEqual(head);
  expect(fixture.requests).toEqual([]);
  await page.reload();
  await reload();
  expect(await tab("Änderungen").getAttribute("aria-current")).toBeTruthy();
  // The first version has nothing to compare: no changes view.
  await goto(`sec=approvals&id=${FIXTURE_VERSIONS.lieferzeit1}`);
  expect(await tab("Änderungen").count()).toBe(0);
});

// A review's comments grow without end: they draw only those in view, and the older ones load when the end of the
// comments comes near, without a button that grows the list (#5064).
test("a review's older comments load at the end of its comments, without a button", async () => {
  await goto(`${review}&state=long`);
  await page.evaluate(() => {
    const scrollers = [document.scrollingElement, ...document.querySelectorAll(".k2-scroll")];
    for (const scroller of scrollers) if (scroller) scroller.scrollTop = scroller.scrollHeight;
  });
  await main().getByText("Ein älterer Kommentar zur Zeile 5.").first().waitFor();
  expect(await button("Ältere Kommentare laden").count()).toBe(0);
});

test("the + at a line comments on that line, and the focus returns to it", async () => {
  await goto(`${review}&tab=code`);
  await settled(page);
  await page.getByRole("button", { name: "Kommentar zu Zeile 4", exact: true }).click();
  const field = page.getByRole("textbox", { name: "Kommentar zu Zeile 4 …" });
  await field.fill("Warum alle 15 Minuten?");
  await page.locator(".core-code-review__thread").filter({ has: field }).getByRole("button", { name: "Kommentieren" }).click();
  await page.getByText("Warum alle 15 Minuten?", { exact: true }).waitFor();
  expect(fixture.requests.at(-1)).toMatchObject({
    path: "comments/create",
    body: { codeId: "c_rueck", versionId: FIXTURE_VERSIONS.rueckruf3, path: "code.ts", line: 4, body: "Warum alle 15 Minuten?" },
  });
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Kommentar zu Zeile 4");
});

test("a failed reply keeps its text with Try again, and only the author deletes", async () => {
  await goto(`${review}&tab=diff&state=commentfail`);
  await settled(page);
  const thread = page.locator(".core-code-review__thread").filter({ hasText: "Hier bekommt jede ungelesene Mail" });
  const field = thread.getByRole("textbox", { name: "Antworten …" });
  await field.click();
  await field.fill("Gut, dann so.");
  await thread.getByRole("button", { name: "Kommentieren" }).click();
  await thread.getByText("Nicht gespeichert. Dein Text bleibt hier.").waitFor();
  expect(await field.inputValue()).toBe("Gut, dann so.");
  expect(await thread.getByRole("button", { name: "Kommentar löschen" }).count()).toBe(1);
});

test("requesting changes asks for a text that names who gets it, keeps the draft, and sends the outcome", async () => {
  await goto(review);
  await settled(page);
  await button("Änderungen anfordern …").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Lea Muster bekommt deine Nachricht.", { exact: false }).waitFor();
  await dialog.getByText("3 Kommentare am Code gehen mit.").waitFor();
  for (const name of ["Ablehnen …", "Änderungen anfordern …"])
    expect(await dialog.getByRole("radio", { name, exact: true }).count()).toBe(1);
  await dialog.getByRole("button", { name: "Änderungen anfordern" }).click();
  await dialog.getByText("Schreib kurz, was sich ändern soll.").waitFor();
  expect(fixture.requests).toEqual([]);
  await dialog.getByRole("textbox").fill("Bitte nur Rückrufwünsche.");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await button("Änderungen anfordern …").click();
  expect(await page.getByRole("dialog").getByRole("textbox").inputValue()).toBe("Bitte nur Rückrufwünsche.");
  await page.getByRole("dialog").getByRole("button", { name: "Änderungen anfordern" }).click();
  await reload();
  await main().getByText("Jana Probe hat Änderungen an Version 3 angefordert.").waitFor();
  expect(fixture.requests).toEqual([
    {
      path: "decide",
      body: {
        binding: fixtureApprovalDetail().binding,
        approved: false,
        outcome: "changes_requested",
        comment: "Bitte nur Rückrufwünsche.",
      },
    },
  ]);
  // Decided: comments are frozen.
  await tab("Code").click();
  expect(await page.getByRole("button", { name: "Kommentar zu Zeile 4", exact: true }).count()).toBe(0);
});

test("a refused decision keeps the dialog with its text; approving sends the binding and reloads into the result", async () => {
  await goto(`${review}&state=dialogfail`);
  await button("Ablehnen …").click();
  const dialog = page.getByRole("dialog");
  expect(await dialog.getByRole("radio", { name: "Ablehnen …", exact: true }).isChecked()).toBe(true);
  await dialog.getByRole("textbox").fill("Nicht bei uns.");
  await dialog.getByRole("button", { name: "Version 3 ablehnen" }).click();
  await dialog.getByText("Nicht entschieden. Dein Text bleibt hier.", { exact: false }).waitFor();
  expect(await dialog.getByRole("textbox").inputValue()).toBe("Nicht bei uns.");
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  fixture.reset();
  await goto(review);
  await button("Version 3 freigeben").click();
  await reload();
  await main().getByText("Du hast Version 3 freigegeben.", { exact: false }).waitFor();
  expect(fixture.requests).toEqual([
    { path: "decide", body: { binding: fixtureApprovalDetail().binding, approved: true, outcome: "approved" } },
  ]);
  // The waiting count of the admin bar drops with it.
  expect(
    await page
      .locator('[data-k2-part="Nav"]')
      .first()
      .getByRole("link", { name: /^Automationen/ })
      .innerText(),
  ).toContain("3");
});

test("a lost answer leaves only Check state; a conflict and a withdrawal say what happened", async () => {
  await goto(`${review}&state=lost`);
  await button("Version 3 freigeben").click();
  await main().getByText("Cloud weiß noch nicht, ob deine Entscheidung zu Version 3 gespeichert ist.").waitFor();
  await button("Stand prüfen").waitFor();
  expect(await button("Version 3 freigeben").count()).toBe(0);
  await goto(`${review}&state=conflict`);
  await button("Version 3 freigeben").click();
  await reload();
  await main().getByText("Jana Probe hat Version 3 inzwischen entschieden.").waitFor();
  fixture.reset();
  await goto(`${review}&state=gone`);
  await button("Version 3 freigeben").click();
  await reload();
  await main().getByText("Version 3 wurde inzwischen zurückgezogen.", { exact: false }).waitFor();
});

test("an outdated, own or unloaded version cannot be approved and says why", async () => {
  await goto(`${review}&state=newer`);
  await main().getByText("Lea Muster hat Version 4 eingereicht.").waitFor();
  expect(await button("Version 3 freigeben").isDisabled()).toBe(true);
  expect(await main().getByRole("link", { name: "Version 4 prüfen" }).getAttribute("href")).toMatch(/a0000000-0000-4000-8000-000000000004/);
  await goto(`${review}&state=own`);
  await main().getByText("Du hast diese Version geschrieben.").waitFor();
  expect(await button("Version 3 freigeben").isDisabled()).toBe(true);
  await goto(`${review}&state=sole`);
  expect(await button("Version 3 freigeben").isEnabled()).toBe(true);
  await goto(`${review}&state=difffail&tab=code`);
  expect(await button("Version 3 freigeben").isDisabled()).toBe(true);
});

for (const [code, german] of [
  ["SELF_APPROVAL", "Bitte diesen Admin um die Freigabe"],
  ["REAUTHENTICATE", "aus den letzten zehn Minuten"],
  ["REJECT_ONLY", "Öffne diese Version in Cloud im Browser"],
  ["NOT_FOUND", "für dieses Konto nicht mehr verfügbar"],
  ["UNAVAILABLE", "Cloud kann Versionsentscheidungen gerade nicht verarbeiten"],
] as const)
  test(`a refused approval (${code}) says why in place and offers its way out`, async () => {
    await goto(`${review}&decisionRefusal=${code}${code === "REAUTHENTICATE" ? "&state=sole" : ""}`);
    await button("Version 3 freigeben").click();
    await main().getByText(german, { exact: false }).waitFor();
    if (code === "REAUTHENTICATE") await main().getByRole("link", { name: "Erneut anmelden" }).first().waitFor();
    if (code === "NOT_FOUND") await main().getByRole("link", { name: "Zurück zur Liste" }).first().waitFor();
  });

test("a review opens as its own page on the phone, with the way back to the list", async () => {
  await goto(review, { width: 390, height: 844 });
  await main().getByRole("heading", { name: "Rückruf bestätigen" }).waitFor();
  const back = main().getByRole("link", { name: "Freigaben" }).filter({ visible: true }).first();
  expect(await back.getAttribute("href")).toBe("/admin/code?sec=approvals");
  // The decisions stand at the review's foot on the phone too (mockup code-admin v13): both, the approve once on the page.
  const deck = main().locator(".ca-deck");
  await deck.getByRole("button", { name: "Änderungen anfordern …", exact: true }).waitFor();
  expect(await main().getByRole("button", { name: "Version 3 freigeben" }).filter({ visible: true }).count()).toBe(1);
  await deck.getByRole("button", { name: "Version 3 freigeben" }).waitFor();
  await back.click();
  await reload();
  await main()
    .getByRole("link", { name: /^Freigaben 4/ })
    .waitFor();
});

test("the policy preview and full history keep the same author and dates while the full history shows every change", async () => {
  for (const width of [1440, 390]) {
    for (const section of ["policy", "history"]) {
      await goto(`sec=${section}`, { width, height: 900 });
      const entries = main().locator('[data-k2-part="Digest.Entry"]');
      const times = await entries.locator("time").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime")));
      expect(times).toEqual(fixtureHistory().map((entry) => entry.at));
      const first = await entries.first().innerText();
      expect(first.match(/Jana Probe/g)).toHaveLength(1);
      expect(first).toContain("Sendet (Praktikum)");
      if (section === "policy") {
        expect(first).toContain("2 Änderungen");
        const more = main().getByRole("region", { name: "Zuletzt geändert", exact: true }).getByRole("link", { name: "Verlauf" }).first();
        await more.scrollIntoViewIfNeeded();
        await more.click({ trial: true });
        expect(await more.getAttribute("href")).toBe("/admin/code?sec=history");
      } else expect(first).toContain("wie Standard");
      expect(await entries.evaluateAll((rows) => rows.every((row) => row.clientWidth > 0 && row.scrollWidth <= row.clientWidth))).toBe(
        true,
      );
    }
  }
}, 60_000);

test("a finger gets 44 × 44 px on every value of the policy", async () => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await goto("sec=policy", viewport, "de", true);
    const values = main().locator(".cpo-choice input").filter({ visible: true });
    expect({ ...viewport, missed: await missedByFinger(values) }).toEqual({ ...viewport, missed: [] });
  }
});

test("the values of the policy have the quiet look of a segmented control, with a mouse and with a finger", async () => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await goto("sec=policy", viewport, "de", viewport.width === 390);
    await settled(page);
    const choices = await main().locator(".cpo-choice").filter({ visible: true }).all();
    expect(choices.length).toBeGreaterThan(0);
    for (const choice of choices) expect({ ...viewport, off: await offLook(choice.locator("label")) }).toEqual({ ...viewport, off: [] });
  }
}, 30_000);

test("a policy change names what changes and what pauses before saving, and saves at the read revision", async () => {
  await goto("sec=policy");
  await settled(page);
  await allowSharedWithoutAsking();
  await main().getByText("3 Automationen werden pausiert, bis du ihre Version freigibst:", { exact: false }).waitFor();
  await main().getByText("vorher Admin gibt frei", { exact: true }).waitFor();
  await button("Speichern und 3 pausieren").click();
  await page.locator('[data-k2-part="Toast"]').getByText("Gespeichert.").waitFor();
  const update = fixture.requests.find((request) => request.path === "policy/update");
  expect(update?.body).toMatchObject({ revision: 7, definition: { preset: "custom" } });
  expect(JSON.stringify(update?.body)).toContain('{"groupId":null,"row":"silent_shared","value":"automatic"}');
});

test("a concurrent policy change keeps my change and rechecks it on the newer revision", async () => {
  await goto("sec=policy&state=conflict");
  await allowSharedWithoutAsking();
  await main().getByText("Ein anderer Admin hat die Richtlinie inzwischen geändert.").waitFor();
  await button("Meine Änderung neu prüfen").click();
  await button("Speichern und 3 pausieren").click();
  await page.locator('[data-k2-part="Toast"]').getByText("Gespeichert.").waitFor();
  const saved = JSON.stringify(fixture.requests.find((request) => request.path === "policy/update")?.body);
  expect(saved).toContain('"revision":9');
  expect(saved).toContain('{"groupId":null,"row":"internet","value":"automatic"}');
});

test("a refused policy save keeps the change; a lost answer only offers Check state", async () => {
  await goto("sec=policy&state=savefail");
  await allowSharedWithoutAsking();
  await button("Speichern und 3 pausieren").click();
  await main().getByText("Cloud hat die Änderung abgelehnt.").waitFor();
  await button("Erneut speichern").click();
  await page.locator('[data-k2-part="Toast"]').getByText("Gespeichert.").waitFor();
  await goto("sec=policy&state=lost");
  await allowSharedWithoutAsking();
  await button("Speichern und 3 pausieren").click();
  await main().getByText("Cloud weiß noch nicht, ob die Richtlinie gespeichert ist.").waitFor();
  await button("Stand prüfen").waitFor();
});

test("choosing a group opens its rules by address", async () => {
  await goto("sec=groups");
  await button("Gruppe hinzufügen").click();
  await page.getByRole("dialog").getByRole("combobox").or(page.getByRole("dialog").getByRole("searchbox")).first().waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Abbrechen" }).click();
  await main()
    .getByRole("link", { name: /Buchhaltung/ })
    .first()
    .click();
  await reload();
  expect(new URL(page.url()).searchParams.get("id")).toBe("66666666-6666-4666-8666-666666666666");
  await main().getByText("Wie Standard", { exact: false }).first().waitFor();
});

test("filtering all automations writes the address with the old parameter names and loads that list", async () => {
  await goto("sec=code");
  await button("Liste filtern").click();
  await button("Filter").click();
  await page
    .getByRole("menuitem", { name: /Status/ })
    .or(page.getByRole("option", { name: /Status/ }))
    .first()
    .click();
  await page.getByRole("option", { name: "Pausiert" }).click();
  await page.waitForURL(/status=paused/);
  await reload();
  expect(new URL(page.url()).searchParams.get("sec")).toBe("code");
  await main().getByText("Lieferschein bei Abschluss").first().waitFor();
  expect(await main().getByText("Anfragen sortieren").count()).toBe(0);
});

test("an approved version's approval is taken back after asking, for exactly that version", async () => {
  await goto(`${review}&state=approved`);
  await button("Freigabe zurücknehmen …").click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await dialog.getByText("Freigabe von Version 3 zurücknehmen?").waitFor();
  // Cancelling sends nothing.
  await dialog.getByRole("button", { name: "Abbrechen" }).click();
  await dialog.waitFor({ state: "hidden" });
  expect(fixture.requests).toEqual([]);
  await button("Freigabe zurücknehmen …").click();
  await Promise.all([page.waitForEvent("load"), dialog.getByRole("button", { name: "Freigabe zurücknehmen" }).click()]);
  expect(fixture.requests).toEqual([{ path: "revoke", body: { codeId: "c_rueck", versionId: FIXTURE_VERSIONS.rueckruf3 } }]);
});

test("a Cloud admin pauses any automation from its detail, and a refused resume says why", async () => {
  await goto("sec=code&id=c_rechn");
  await button("Automationen pausieren").click();
  await Promise.all([
    page.waitForEvent("load"),
    page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Automationen pausieren" }).click(),
  ]);
  expect(fixture.requests).toEqual([{ path: "pause", body: { codeId: "c_rechn", paused: true } }]);
  await goto("sec=code&id=c_woche&state=savefail");
  await button("Automationen fortsetzen").click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Automationen fortsetzen" }).click();
  await main().getByText("braucht unter der aktuellen Richtlinie eine neue Freigabe", { exact: false }).waitFor();
});

test("deleting an unused database asks first, cancelling keeps it, and a confirmed delete binds the shown incarnation", async () => {
  await goto("sec=databases");
  const remove = button("Jetzt löschen").first();
  await remove.click();
  const confirm = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  expect(await confirm.textContent()).toContain("endgültig löschen");
  await confirm.getByRole("button", { name: "Abbrechen", exact: true }).click();
  expect(fixture.requests).toHaveLength(0);
  await remove.click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Jetzt löschen", exact: true }).click();
  await button("Neu laden").first().waitFor();
  expect(fixture.requests).toEqual([
    {
      path: "/api/code/authoring/database/delete",
      body: { codeId: "c_rueck", namespace: "code_c_rueck_fixture", since: "2026-11-01T12:00:00.000Z" },
    },
  ]);
  await goto("sec=databases&state=lost");
  await button("Jetzt löschen").first().click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: "Jetzt löschen", exact: true }).click();
  await button("Neu laden").first().waitFor();
});

for (const width of [1440, 390]) {
  test(`the huge Cloud at ${width}px loads the next automations and opens the right page`, async () => {
    await goto("sec=code&state=huge", { width, height: 640 });
    const list = main().locator(".ca-all");
    expect(await list.getByRole("link", { name: "Weitere laden" }).count()).toBe(0);
    await main()
      .locator(".ca-toolbar")
      .getByRole("link", { name: /Alle 25.000/ })
      .waitFor();
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.waitForFunction(() => document.querySelector(".ca-all table")?.getAttribute("aria-rowcount") === "41");
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    const last = list.locator('a[href*="c_h00039"]');
    await last.waitFor();
    expect(await last.count()).toBe(1);
    expect(await list.getByRole("row").count()).toBeLessThan(41);
    expect(fixture.requests).toEqual([{ path: "list", body: { list: "code", cursor: "eyJ0IjoiSCJ9" } }]);
    await last.click();
    await reload();
    const url = new URL(page.url());
    expect(url.searchParams.get("id")).toBe("c_h00039");
    expect(url.searchParams.get("after")).toBe("eyJ0IjoiSCJ9");
  });
}

test("a failed subsequent page keeps the automations and retries only that cursor", async () => {
  await goto("sec=code&state=huge&retry=yes&app=mail&status=paused", { width: 1440, height: 480 });
  const list = main().locator(".ca-all");
  await list.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const failure = list.locator('[data-k2-part="Failed"]');
  await failure.waitFor();
  expect(await failure.innerText()).toContain("Die nächste Seite konnte nicht geladen werden.");
  expect(await list.locator("tbody a").count()).toBeGreaterThan(0);
  expect(fixture.requests).toEqual([{ path: "list", body: { list: "code", cursor: "eyJ0IjoiSCJ9", app: "mail", status: "paused" } }]);
  await failure.getByRole("button").click();
  await page.waitForFunction(() => document.querySelector(".ca-all table")?.getAttribute("aria-rowcount") === "41");
  expect(fixture.requests).toHaveLength(2);
  expect(fixture.requests[1]).toEqual(fixture.requests[0]);
  expect(await failure.count()).toBe(0);
});

for (const width of [390, 1440]) {
  test(`review access evidence at ${width} reaches the last source and searches the whole version`, async () => {
    await goto(`${review}&state=huge`, { width, height: 760 });
    const table = main().getByRole("table", { name: "Zugriffe" });
    await table.scrollIntoViewIfNeeded();
    expect(await table.locator("tbody tr").count()).toBeLessThan(100);
    expect(Number(await table.getAttribute("aria-rowcount"))).toBeGreaterThan(200);
    await table.evaluate((element) => element.scrollIntoView({ block: "end" }));
    await table.getByRole("cell", { name: /Beleg 199 lesen/ }).waitFor();
    expect(await table.locator("tbody tr").count()).toBeLessThan(100);
    const search = main().getByRole("searchbox", { name: "Zugriff suchen" });
    await search.fill("Beleg 177 lesen");
    expect(await table.innerText()).toContain("Beleg 177 lesen");
    expect(await table.getAttribute("aria-rowcount")).toBe("2");
    await search.fill("code.ts:5");
    await table.getByRole("button", { name: "code.ts:5" }).click();
    await main().locator('[data-marked="true"]').first().waitFor();
    await page.waitForURL(/tab=code/);
    expect(new URL(page.url()).searchParams.get("tab")).toBe("code");
  });
}

test("review search, source anchors, explanation and the optional exact replacement", async () => {
  await goto("sec=approvals");
  await main().getByRole("searchbox").fill("Rückruf");
  expect(await main().locator(".ca-list tbody tr").count()).toBe(1);
  await goto(`${review}&update=yes`);
  await button("Mit Gustav erklären").click();
  await main().getByText("Legt werktags um 8 Uhr", { exact: false }).first().waitFor();
  expect(fixture.requests).toEqual([]);
  await button("Mit Gustav erklären").click();
  await main().getByRole("searchbox", { name: "Zugriff suchen" }).fill("code.ts:5");
  await main().getByRole("button", { name: "code.ts:5" }).click();
  await page.locator(".k2b-code-diff").waitFor();
  await page.waitForURL(/tab=code/);
  expect(new URL(page.url()).searchParams.get("tab")).toBe("code");
  await main().locator('[data-marked="true"]').first().waitFor();
  const fileSearch = main().getByRole("searchbox", { name: "Dateien und Code durchsuchen" });
  await fileSearch.fill(".test.");
  await main().getByText("code.test.ts", { exact: true }).first().waitFor();
  await fileSearch.fill("owner.message.list");
  await main().locator('[data-marked="true"]').filter({ hasText: "owner.message.list" }).first().waitFor();
  await fileSearch.fill("owner.");
  await fileSearch.press("Enter");
  await main().locator('[data-marked="true"]').filter({ hasText: "owner.conversation.tag" }).first().waitFor();
  await fileSearch.fill("");
  const check = main().getByRole("checkbox", { name: /V2 durch V3/ });
  await check.uncheck();
  await button("Nur freigeben").waitFor();
  await check.check();
  await button("Freigeben und aktualisieren").click();
  await reload();
  expect(fixture.requests).toEqual([
    { path: "approve-and-update", body: { binding: fixtureApprovalDetail().binding, replaceVersionId: FIXTURE_VERSIONS.rueckruf2 } },
  ]);
});
test("an unsuccessful replacement never asks for approval twice", async () => {
  await goto(`${review}&update=fail`);
  await button("Freigeben und aktualisieren").click();
  await reload();
  await main().getByText("Aktualisierung fehlgeschlagen", { exact: false }).waitFor();
  expect(await button("Freigeben und aktualisieren").count()).toBe(0);
});

test("the approval rail keeps search below the tabs and shows selected version and area on one row", async () => {
  for (const width of [1024, 1440]) {
    await goto(review, { width, height: 900 });
    const rail = main().locator(".ca-toolbar").first();
    expect(
      await rail.evaluate((head) => {
        const tabs = head.querySelector("nav")!.getBoundingClientRect();
        const search = head.closest("[data-k2-part=Pane]")!.querySelector("input[type=search]")!.getBoundingClientRect();
        return search.top - tabs.bottom;
      }),
    ).toBeGreaterThanOrEqual(10);
    const row = main().locator(".ca-list tr[data-current]");
    expect((await row.boundingBox())!.height).toBeLessThanOrEqual(72);
    await row.locator("small").waitFor();
    expect(await row.locator(".ca-pill").innerText()).toBe("V3 offen");
  }
});

test("the automation detail starts at the top and gives its title room above and below", async () => {
  for (const width of [390, 1024, 1440]) {
    await goto(review, { width, height: 900 });
    expect(await paneStartsAtTop(page)).toBe(true);
    expect(await main().locator('[data-port="automation-title"]').count()).toBe(0);
    const space = await main()
      .locator(".ca-qhead")
      .evaluate((head) => {
        const style = getComputedStyle(head);
        return Math.min(parseFloat(style.paddingTop), parseFloat(style.paddingBottom));
      });
    expect(space).toBeGreaterThanOrEqual(14);
  }
}, 60000);

test("empty admin panes center one illustration and sentence in their free space", async () => {
  const illustrations = {
    cleanup: "done",
    databases: "done",
    groups: "welcome",
    effective: "search",
    history: "welcome",
    approvals: "done",
    code: "welcome",
  };
  for (const width of [390, 1440]) {
    for (const [sec, name] of Object.entries(illustrations)) {
      await goto("sec=" + sec + "&state=empty", { width, height: 840 });
      const empty = main().locator('[data-k2-part="Empty"]');
      await empty.waitFor();
      expect(await empty.locator('[data-k2-part="Illustration"]').getAttribute("data-name")).toBe(name);
      if (["groups", "effective", "approvals", "code"].includes(sec)) {
        const action = empty.locator("a, button");
        expect(await action.evaluate((el) => getComputedStyle(el).textDecorationLine)).toContain("underline");
      }
      const position = await empty.evaluate((state) => {
        const pane = state.closest('[data-k2-part="Pane"]')!;
        const box = (state.closest(".k2-scroll") ?? pane).getBoundingClientRect();
        const first = state.firstElementChild!.getBoundingClientRect();
        const last = state.lastElementChild!.getBoundingClientRect();
        return {
          x: Math.round((first.left + first.right - box.left - box.right) / 2),
          y: Math.round((first.top + last.bottom - box.top - box.bottom) / 2),
        };
      });
      if (Math.abs(position.x) > 3 || Math.abs(position.y) > 3) throw Error(JSON.stringify({ sec, width, position }));
      if (sec === "cleanup" || sec === "databases") {
        const message = sec === "cleanup" ? "Es warten keine Löschaufträge für Code." : "Keine ungenutzten Datenbanken";
        expect((await main().locator('[data-k2-part="Pane"]').last().innerText()).trim()).toBe(message);
      }
    }
  }
}, 90000);
