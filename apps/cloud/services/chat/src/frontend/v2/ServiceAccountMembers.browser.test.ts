import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { nora, pinPageClock, startChatHarness, tobias, viewer } from "../ChatWorkspace.browser-fixture";
import { chatShellPage } from "../ChatWorkspace.shell-fixture";

// Service accounts as members of a chat on @k2b/ui v2: whoever manages the chat finds their own accounts, and the list
// says whose account a member is and why it pauses. With CLOUD_CHAT_V2_SHOTS set to a folder, the tests also run at
// 1440 px and leave their pictures there.
const shots = process.env.CLOUD_CHAT_V2_SHOTS;
const sizes = shots ? ([390, 1440] as const) : ([390] as const);

let harness: Awaited<ReturnType<typeof startChatHarness>>;
let shell: Awaited<ReturnType<typeof chatShellPage>>;
let browser: Browser;
beforeAll(async () => {
  shell = await chatShellPage((request) => propsFor(new URL(request.url).pathname), { ui: "v2" });
  harness = await startChatHarness({ renderPage: shell.render });
  browser = await launchBrowser({ serveShellCatalog: true });
}, 240_000);
afterEach(() => harness.reset());
afterAll(async () => {
  await browser?.close();
  harness?.stop();
  shell?.stop();
});

const propsFor = (path: string) => harness.props({ chat: /\/c\/([^/]+)/.exec(path)?.[1], panel: "info" });
const accountId = (index: number) => `77777777-7777-4777-8777-${String(index).padStart(12, "0")}`;
const own = (index: number, name: string) => ({ id: accountId(index), name, owner: viewer });

const openInfo = async (chat: string, width: number) => {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone });
  await context.addInitScript(pinPageClock, harness.now().getTime() + 60_000);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = pageErrors(page);
  const path = `/app/chat/c/${chat}`;
  await page.goto(new URL(`${path}?panel=info`, harness.url).href);
  await settled(page);
  await page.evaluate((props) => {
    document.getElementById("root")!.replaceChildren();
    return window.mountChat(props, "en", "v2");
  }, propsFor(path));
  await settled(page);
  const info = page.locator('[data-k2-part="Pane"][aria-label="Chat info"]');
  const openDialog = async () => {
    await info.getByRole("button", { name: "Add people", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Add people" });
    await dialog.waitFor();
    return dialog;
  };
  return { page, info, openDialog, errors, close: () => context.close() };
};
const searchOf = (page: Page) => page.getByRole("searchbox", { name: "Search People", exact: true });
const openSearch = async (page: Page, dialog: Locator) => {
  await dialog.locator('button[aria-haspopup="dialog"]', { hasText: "Add" }).click();
  await searchOf(page).waitFor();
};
const closeSearch = async (page: Page) => {
  await page.keyboard.press("Escape");
  await searchOf(page).waitFor({ state: "hidden" });
  await settled(page);
};
const pick = async (page: Page, dialog: Locator, names: readonly string[]) => {
  await openSearch(page, dialog);
  for (const name of names) {
    await searchOf(page).fill(name);
    await page.getByRole("option").filter({ hasText: name }).click();
  }
  await closeSearch(page);
};
const chosen = (dialog: Locator) => dialog.locator(".k2-chip").allInnerTexts();
const saves = (dialog: Locator) => dialog.locator('button[data-variant="primary"]', { hasText: "Add" });
const rowOf = (info: Locator, name: string) => info.locator('[data-k2-part="Row"]').filter({ hasText: name });
const look = async (page: Page, root: string, name: string, width: number) => {
  await settled(page);
  expect((await measureV2Layout(page, { root })).problems).toEqual([]);
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `service-accounts-${name}-${width}.png`) });
};

for (const width of sizes) {
  test(`whoever manages a chat finds their own accounts before typing and by name, and nobody else's, at ${width} px`, async () => {
    const chat = harness.addChat({ members: [viewer, nora], name: "Planning", count: 1, end: harness.now() });
    harness.addServiceAccount({ id: accountId(90), name: "Nora's report", owner: nora });
    harness.addServiceAccount({ id: accountId(91), name: "Shared report" });
    const { page, openDialog, errors, close } = await openInfo(chat, width);
    try {
      const dialog = await openDialog();
      const options = page.getByRole("option");
      await openSearch(page, dialog);
      await page.getByText("Nothing to choose yet.", { exact: true }).first().waitFor();
      expect(await options.count()).toBe(0);
      await closeSearch(page);

      for (const index of [1, 2, 3]) harness.addServiceAccount(own(index, `Report ${index}`));
      await openSearch(page, dialog);
      await options.nth(2).waitFor();
      expect(await options.allInnerTexts()).toEqual(
        [1, 2, 3].map((index) => expect.stringMatching(new RegExp(`Report ${index}\\s+Your service account · cannot manage`))),
      );
      await look(page, '[data-k2-part="Dialog"]', "own-before-typing", width);
      await searchOf(page).fill("report");
      await options.nth(3).waitFor();
      expect((await options.allInnerTexts()).map((text) => text.split("\n").find((line) => /report/i.test(line)))).toEqual([
        "Report 1",
        "Report 2",
        "Report 3",
        "Shared report",
      ]);
      await closeSearch(page);

      for (let index = 4; index <= 12; index += 1) harness.addServiceAccount(own(index, `Report ${index}`));
      await openSearch(page, dialog);
      await options.nth(9).waitFor();
      expect(await options.count()).toBe(10);
      // Own accounts never take every place, so the account of the organization stays among the ten.
      await searchOf(page).fill("report");
      await options.filter({ hasText: "Shared report" }).waitFor();
      expect(await options.count()).toBe(10);
      await searchOf(page).fill("Report 12");
      await options.filter({ hasText: "Report 12" }).click();
      await closeSearch(page);
      expect(await chosen(dialog)).toEqual(["Report 12"]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`a member that the server refuses says so at the people, and the others stay chosen, at ${width} px`, async () => {
    const chat = harness.addChat({ members: [viewer, nora], name: "Planning", count: 1, end: harness.now() });
    const shared = { id: accountId(1), name: "Stock list" };
    harness.addServiceAccount(shared);
    harness.addServiceAccount(own(2, "Report"));
    const { page, openDialog, errors, close } = await openInfo(chat, width);
    try {
      const dialog = await openDialog();
      await pick(page, dialog, [tobias.name, "Report", shared.name]);
      await dialog.getByText("3 people join and can read the whole chat history.").waitFor();
      // An administrator disables it while the dialog is open.
      harness.addServiceAccount({ ...shared, status: "disabled" });
      await saves(dialog).click();
      await dialog.getByText("A selected account does not exist or is no longer active.").waitFor();
      expect(await chosen(dialog)).toEqual([tobias.name, "Report", shared.name]);
      expect(harness.members(chat)).toHaveLength(2);
      await look(page, '[data-k2-part="Dialog"]', "refused", width);
      await dialog.locator(".k2-chip", { hasText: shared.name }).getByRole("button").click();
      await dialog.getByText("2 people join and can read the whole chat history.").waitFor();
      await saves(dialog).click();
      await dialog.waitFor({ state: "hidden" });
      expect(
        harness
          .members(chat)
          .map((member) => member.displayName)
          .sort(),
      ).toEqual([nora.name, "Report", tobias.name, viewer.name].sort());
      expect(errors.filter((error) => !error.includes("400"))).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`a paused member says why, and only whoever can change it gets a button, at ${width} px`, async () => {
    harness.addServiceAccount(own(1, "Report"));
    harness.addServiceAccount({ id: accountId(2), name: "Stock list", owner: nora });
    const paused = "Paused: this entry gives no access now.";
    for (const permission of ["admin", "read"] as const) {
      const chat = harness.addChat({ members: [viewer, nora], name: `Planning ${permission}`, count: 1, end: harness.now() });
      harness.addPausedAccount(chat, accountId(2));
      if (permission === "admin") harness.addPausedAccount(chat, accountId(1));
      else harness.setPermission(chat, permission);
      const { page, info, errors, close } = await openInfo(chat, width);
      try {
        const other = rowOf(info, "Stock list");
        if (permission === "read") {
          await other.getByText(`Service account of a person · ${paused}`, { exact: true }).waitFor();
          expect(await other.innerText()).not.toContain(nora.name);
          expect(await other.getByRole("button").count()).toBe(0);
          await look(page, '[data-k2-part="Pane"][aria-label="Chat info"]', "paused-reader", width);
          continue;
        }
        await other.getByText(`Belongs to ${nora.name} · ${paused}`).waitFor();
        expect(await other.getByRole("button", { name: /Add again/ }).count()).toBe(0);
        const mine = rowOf(info, "Report");
        await mine.getByText(`Your service account · ${paused} It counts again once`).waitFor();
        await look(page, '[data-k2-part="Pane"][aria-label="Chat info"]', "paused-manager", width);

        await mine
          .getByRole("button", { name: /Report/ })
          .filter({ hasText: "Add again" })
          .press("Enter");
        await mine.getByText("Your service account · Write", { exact: true }).waitFor();
        expect(await mine.getByRole("button", { name: /Add again/ }).count()).toBe(0);
        expect(await mine.evaluate((row) => row.contains(document.activeElement))).toBe(true);

        // Another manager cannot wake it, but they can remove it.
        await other.getByRole("button").click();
        await page.getByRole("menuitem", { name: /^Remove/ }).waitFor();
        expect(await page.getByRole("menuitemradio").count()).toBe(0);
        await page.getByRole("menuitem", { name: /^Remove/ }).click();
        await page.getByRole("button", { name: "Remove", exact: true }).click();
        await other.waitFor({ state: "detached" });
        expect(harness.members(chat).map((member) => member.displayName)).not.toContain("Stock list");
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }
  }, 60_000);
}

test("Add people names the paused account that gets access again beside a new person and a new account", async () => {
  const chat = harness.addChat({ members: [viewer, nora], name: "Planning", count: 1, end: harness.now() });
  harness.addServiceAccount(own(1, "Report"));
  harness.addServiceAccount(own(2, "Stock"));
  harness.addPausedAccount(chat, accountId(1));
  const { page, openDialog, errors, close } = await openInfo(chat, 390);
  try {
    const dialog = await openDialog();
    await pick(page, dialog, [tobias.name, "Report", "Stock"]);
    await dialog.getByText("2 people join and can read the whole chat history.").waitFor();
    await dialog.getByText("Report is paused and gets access again.", { exact: true }).waitFor();
    await saves(dialog).click();
    await dialog.waitFor({ state: "hidden" });
    const members = harness.members(chat).map((member) => [member.displayName, member.atRest ?? false] as const);
    for (const name of [tobias.name, "Report", "Stock"]) expect(members.filter(([member]) => member === name)).toEqual([[name, false]]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("the member list follows the level that the viewer has now", async () => {
  const chat = harness.addChat({ members: [viewer, nora], name: "Planning", count: 1, end: harness.now() });
  harness.addServiceAccount({ id: accountId(2), name: "Stock list", owner: nora });
  harness.addPausedAccount(chat, accountId(2));
  const entryOf = (name: string) => harness.members(chat).find((member) => member.displayName === name)!;
  // Somebody else has to manage the chat, so that the viewer can be lowered.
  entryOf(nora.name).permission = "admin";
  const { page, info, close } = await openInfo(chat, 390);
  try {
    const row = rowOf(info, "Stock list");
    await row.getByText(`Belongs to ${nora.name}`).waitFor();
    let failing = true;
    await page.route(
      (url) => url.pathname === `/api/chat/conversations/${chat}/members`,
      (route) => (failing ? route.fulfill({ status: 503, json: { message: "Unavailable" } }) : route.continue()),
    );
    const lowered = await fetch(new URL(`/api/chat/conversations/${chat}/members/${entryOf(viewer.name).accessId}`, harness.url), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "read" }),
    });
    expect(lowered.status).toBe(200);
    await info.getByText("The members could not be loaded.").waitFor();
    // The account stays in the list, without the name that only a manager reads.
    const hidden = row.getByText("Service account of a person · Paused: this entry gives no access now.", { exact: true });
    await hidden.waitFor();
    expect(await row.innerText()).not.toContain(nora.name);
    failing = false;
    await info.getByRole("button", { name: "Retry", exact: true }).click();
    await info.getByText("The members could not be loaded.").waitFor({ state: "hidden" });
    await hidden.waitFor();
  } finally {
    await close();
  }
}, 60_000);

test("the keyboard alone adds an own account", async () => {
  const chat = harness.addChat({ members: [viewer, nora], name: "Planning", count: 1, end: harness.now() });
  harness.addServiceAccount(own(1, "Report"));
  const { page, info, errors, close } = await openInfo(chat, 390);
  try {
    await info.getByRole("button", { name: "Add people", exact: true }).press("Enter");
    const dialog = page.getByRole("dialog", { name: "Add people" });
    await dialog.locator('button[aria-haspopup="dialog"]', { hasText: "Add" }).press("Enter");
    await page.getByRole("option").waitFor();
    await searchOf(page).press("ArrowDown");
    await page.keyboard.press("Space");
    await dialog.locator(".k2-chip", { hasText: "Report" }).waitFor();
    await closeSearch(page);
    await dialog.getByText("1 person joins and can read the whole chat history.").waitFor();
    await saves(dialog).press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await rowOf(info, "Report").getByText("Your service account · Write", { exact: true }).waitFor();
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);
