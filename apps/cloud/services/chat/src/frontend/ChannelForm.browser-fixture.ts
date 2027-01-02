import { expect } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page, Route } from "playwright";
import { settled } from "../../../../../../packages/ui/test/browser";
import type { startChatHarness } from "./ChatWorkspace.browser-fixture";

// What every form for a channel has in common, however it looks: nothing counts who can read along, a refusal comes
// after the press and stands at its field, and no entry is lost. With a folder for pictures the tests also run in the dark
// and in the other language.
export type ChannelFormMode = { width: number; height: number; lang: "de" | "en"; dark: boolean };
export const channelFormModes = (shots: string | undefined): ChannelFormMode[] => [
  { width: 1440, height: 900, lang: "de", dark: false },
  { width: 390, height: 844, lang: "de", dark: false },
  ...(shots
    ? [
        { width: 1440, height: 900, lang: "en" as const, dark: false },
        { width: 390, height: 844, lang: "de" as const, dark: true },
      ]
    : []),
];
export const modeName = (mode: ChannelFormMode) => `${mode.width} px, ${mode.lang}${mode.dark ? ", dark" : ""}`;

/** Presses Enter in the focused field, waits for what it brings and, this pause later, presses it again; or holds it. */
export const enterTwice = async (page: Page, pause: number | "held", then: Locator) => {
  await page.keyboard.down("Enter");
  if (pause !== "held") {
    await page.keyboard.up("Enter");
    // without a pause the second press can come before the answer
    if (pause === 0) await page.keyboard.press("Enter");
    await then.waitFor();
    await page.waitForTimeout(pause);
    await page.keyboard.press("Enter");
  } else {
    // a key that is held down comes again and again, also after the answer
    for (let each = 0; each < 5; each++) await page.keyboard.down("Enter");
    await then.waitFor();
    for (let each = 0; each < 20; each++) {
      await page.waitForTimeout(30);
      await page.keyboard.down("Enter");
    }
    await page.keyboard.up("Enter");
  }
};

/** An open form with the name, the purpose and the audience already entered. */
export type FilledChannelForm = {
  dialog: Locator;
  name: Locator;
  purpose: Locator;
  /** "Create" or "Save", also where it says "Try again". */
  send: Locator;
  /** Who finds the channel, as the form shows it. */
  held: () => Promise<string[]>;
  takeOut: (name: string) => Promise<void>;
  /** Where the focus waits when an entry has to go: nothing that takes one out. */
  correct: Locator;
};
type Audience = { id?: string; name: string };
/** The same audience as the server stores it. */
export const storedAudience = (audience: Audience[]) =>
  audience.map(({ id, name }) => ({
    principal: id ? { type: "group" as const, groupId: id } : { type: "authenticated" as const },
    permission: "read" as const,
    displayName: name,
  }));
type Words = { group: string; everyoneOff: string; signedOut: string; lost: string };
type Harness = Awaited<ReturnType<typeof startChatHarness>>;

let nextGroup = 0;
const newGroup = (harness: Harness, name: string) => {
  const group = { id: `dddddddd-dddd-4ddd-8ddd-${String(++nextGroup).padStart(12, "0")}`, name: `${name} ${nextGroup}`, size: 3 };
  harness.addGroup(group);
  return group;
};
/** The request that creates or changes a channel. */
const saving = /\/api\/chat\/conversations(\/[^/]+\/discovery)?$/;
const onSave = async (page: Page, answer: (route: Route) => Promise<void>) => {
  const handler = (route: Route) => (route.request().method() === "GET" ? route.fallback() : answer(route));
  await page.route(saving, handler);
  return () => page.unroute(saving, handler);
};

/** Creates or changes a channel again and again, each time with another reason why the first press fails. */
export const holdsEveryRefusal = async (input: {
  page: Page;
  harness: Harness;
  /** The folder for pictures, and how the form is named there. */
  shots: string | undefined;
  form: string;
  mode: ChannelFormMode;
  everyone: string;
  words: Words;
  fill: (audience: Audience[], texts: { name: string; purpose: string }) => Promise<FilledChannelForm>;
}) => {
  const { page, harness, words, shots } = input;
  const counted: string[] = [];
  const saves: { entries: unknown[]; createKey?: string }[] = [];
  const watch = (request: { url: () => string; method: () => string; postDataJSON: () => unknown }) => {
    const path = new URL(request.url()).pathname;
    if (path === "/api/chat/channels/preview") counted.push(path);
    if (request.method() === "GET" || !saving.test(path)) return;
    const body = request.postDataJSON() as { entries?: unknown[]; discovery?: unknown[]; createKey?: string };
    saves.push({ entries: body.entries ?? body.discovery ?? [], createKey: body.createKey });
  };
  page.on("request", watch);
  const shoot = async (name: string) => {
    if (!shots) return;
    await settled(page);
    mkdirSync(shots, { recursive: true });
    const { width, lang, dark } = input.mode;
    await page.screenshot({ path: join(shots, `${input.form}-${name}-${width}-${lang}${dark ? "-dark" : ""}.png`) });
  };
  const everyone: Audience = { name: input.everyone };
  // `gone`: which of the two entries has to go. `enter`: the form is sent with Enter, which comes again or is held.
  type Case = { reason: string; gone?: 0 | 1; enter?: number | "held" };
  const cases = [
    { reason: "group gone", gone: 0 },
    { reason: "group gone", gone: 1, enter: 200 },
    { reason: "group gone", gone: 1, enter: "held" },
    { reason: "everyone off", gone: 0, enter: 200 },
    { reason: "everyone off", gone: 0, enter: "held" },
    { reason: "signed out" },
    { reason: "no network" },
    { reason: "slow answer" },
  ] as const satisfies Case[];
  try {
    for (const each of cases) {
      const { reason, gone, enter }: Case & Pick<(typeof cases)[number], "reason"> = each;
      const first = reason === "everyone off" ? everyone : newGroup(harness, "Werkstatt");
      const second = newGroup(harness, "Einkauf");
      const texts = { name: `Lagerumzug ${nextGroup}`, purpose: "Alles zum Umzug" };
      const form = await input.fill([first, second], texts);
      const entries = async () => ({
        name: await form.name.inputValue(),
        purpose: await form.purpose.inputValue(),
        held: await form.held(),
      });
      const filled = { ...texts, held: [first.name, second.name] };
      expect({ reason, ...(await entries()) }).toEqual({ reason, ...filled });
      // nothing is waited for: the button works as soon as the last entry stands there, and no number of accounts shows
      expect(await form.send.isEnabled()).toBe(true);
      expect(await form.dialog.innerText()).not.toMatch(/\d+ (accounts?|people|person|Kont(o|en)|Person(en)?)\b/);
      if (reason === "group gone" && !gone) await shoot("filled");
      const chats = harness.chatCount();
      saves.length = 0;
      let stop = async () => {};
      if (reason === "slow answer") {
        const release = Promise.withResolvers<void>();
        stop = await onSave(page, async (route) => {
          await release.promise;
          await route.continue();
        });
        try {
          // two quick presses ask once, and the form stays with every entry for as long as the answer takes
          const sent = page.waitForRequest((request) => request.method() !== "GET" && saving.test(new URL(request.url()).pathname));
          await form.send.dblclick();
          await sent;
          await page.waitForFunction(() => document.querySelector('[role="dialog"] [aria-busy="true"]'));
          expect({ reason, ...(await entries()) }).toEqual({ reason, ...filled });
          expect(await form.name.isDisabled()).toBe(true);
          await shoot("waiting");
        } finally {
          release.resolve();
        }
        await form.dialog.waitFor({ state: "hidden" });
        expect(saves).toHaveLength(1);
        await stop();
        continue;
      }
      if (reason === "group gone") harness.deleteGroup([first, second][gone!]!.id!);
      if (reason === "everyone off") harness.setAllowAuthenticated(false);
      if (reason === "signed out")
        stop = await onSave(page, (route) => route.fulfill({ status: 401, json: { code: "UNAUTHORIZED", message: "Sign in" } }));
      if (reason === "no network") stop = await onSave(page, (route) => route.abort("internetdisconnected"));
      const said = {
        "group gone": words.group,
        "everyone off": words.everyoneOff,
        "signed out": words.signedOut,
        "no network": words.lost,
      };
      const shown = form.dialog.getByText(said[reason]).filter({ visible: true }).first();
      if (enter === undefined) {
        await form.send.click();
        await shown.waitFor();
        await settled(page);
      } else {
        await form.purpose.focus();
        await enterTwice(page, enter, shown);
        await settled(page);
        // a button that opens the search of a field did so at the second Enter
        if ((await form.correct.getAttribute("aria-expanded")) === "true") await page.keyboard.press("Escape");
        await settled(page);
        expect({ reason, enter, sent: saves.length }).toEqual({ reason, enter, sent: 1 });
      }
      // nothing covers it, and it does not stand below the part of a long form that can be seen
      const seen = await shown.evaluate((words) => {
        const { x, y, width, height } = words.getBoundingClientRect();
        return [y + 4, y + height - 4].every((at) => words.contains(document.elementFromPoint(x + Math.min(width / 2, 20), at)));
      });
      expect({ reason, seen }).toEqual({ reason, seen: true });
      expect({ reason, ...(await entries()) }).toEqual({ reason, ...filled });
      await shoot(`${reason.replace(" ", "-")}${gone ? `-enter-${enter}` : ""}`);
      const wrong = gone === undefined ? undefined : [first, second][gone]!;
      if (wrong) {
        expect({ reason, focus: await form.correct.evaluate((element) => element === document.activeElement) }).toEqual({
          reason,
          focus: true,
        });
        await form.takeOut(wrong.name);
      }
      await stop();
      await form.send.click();
      await form.dialog.waitFor({ state: "hidden" });
      // the corrected entries arrived, and a repeated request creates nothing twice
      expect({ reason, sent: saves.at(-1)!.entries.length }).toEqual({ reason, sent: wrong ? 1 : 2 });
      if (reason === "no network") expect(new Set(saves.map((save) => save.createKey)).size).toBe(1);
      expect(harness.chatCount() - chats).toBe(saves[0]!.createKey ? 1 : 0);
      harness.setAllowAuthenticated(true);
    }
    expect(counted).toEqual([]);
  } finally {
    harness.setAllowAuthenticated(true);
    page.off("request", watch);
  }
};

/** The stored settings come with a count. When that fails, the form says so and can be tried again. */
export const opensAfterFailedCount = async (
  page: Page,
  open: () => Promise<Locator>,
  words: { failed: string; retry: string; save: string },
) => {
  const stored = /\/conversations\/[^/]+\/discovery$/;
  await page.route(stored, (route) => route.fulfill({ status: 503, json: { code: "AUDIENCE_UNAVAILABLE", message: "Unavailable" } }));
  const dialog = await open();
  const save = dialog.getByRole("button", { name: words.save, exact: true });
  await dialog.getByText(words.failed, { exact: true }).waitFor();
  expect(await save.isEnabled()).toBe(false);
  await page.unroute(stored);
  await dialog.getByRole("button", { name: words.retry, exact: true }).click();
  await dialog.getByText("All signed-in people", { exact: true }).waitFor();
  expect(await save.isEnabled()).toBe(true);
  await save.click();
  await dialog.waitFor({ state: "hidden" });
};
