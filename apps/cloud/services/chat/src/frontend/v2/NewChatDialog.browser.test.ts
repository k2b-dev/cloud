import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { commandPath } from "@k2b/cloud/contracts";
import { measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page, Route } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../packages/ui/test/dialog-places";
import { chatMessages } from "../../messages";
import { channelFormModes, holdsEveryRefusal, modeName } from "../ChannelForm.browser-fixture";
import { pinPageClock, startChatHarness, tobias } from "../ChatWorkspace.browser-fixture";
import { chatShellPage } from "../ChatWorkspace.shell-fixture";
import { newChatMessages } from "./new-chat-messages";

// "New chat" on @k2b/ui v2 inside Cloud's real shell: two pictures tell a chat from a channel, and nothing in the
// dialog moves while a person chooses, types or gets an error. With CLOUD_CHAT_V2_SHOTS set to a folder, the test also
// leaves its pictures there.
const shots = process.env.CLOUD_CHAT_V2_SHOTS;

let harness: Awaited<ReturnType<typeof startChatHarness>>;
let shell: Awaited<ReturnType<typeof chatShellPage>>;
let browser: Browser;

const id = (block: string, index: number) =>
  `${block.repeat(8)}-${block.repeat(4)}-4${block.repeat(3)}-8${block.repeat(3)}-${String(index).padStart(12, "0")}`;
const given = ["Ada", "Ben", "Clara", "David", "Emma", "Finn", "Greta", "Hugo", "Ida", "Jan"];
const family = ["Albers", "Brandt", "Conrad", "Dietz", "Ebert", "Franke", "Gerlach", "Hansen", "Ihde", "Jansen"];
/** 300 people of a made-up company, in the order of the directory. */
const directory = Array.from({ length: 300 }, (_, index) => ({
  id: id("a", index + 1),
  name: `${given[index % 10]} ${family[Math.floor(index / 10) % 10]}${index < 100 ? "" : ` ${Math.floor(index / 100) + 1}`}`,
}));
const groups = ["Einkauf", "Vertrieb", "Werkstatt"].map((name, index) => ({ id: id("b", index + 1), name: `Team ${name}`, size: 20 }));

type View = { width: number; height: number };
const desktop: View = { width: 1440, height: 900 };
const phone: View = { width: 390, height: 844 };
type Lang = "en" | "de";
const words = (lang: Lang) => ({ ...chatMessages.resolve([lang]).t, ...newChatMessages.resolve([lang]).t });

beforeAll(async () => {
  shell = await chatShellPage(() => harness.props({}), { ui: "v2", accent: "#7c3aed" });
  harness = await startChatHarness({ renderPage: shell.render });
  for (const person of directory) harness.addPerson(person);
  for (const group of groups) harness.addGroup(group);
  browser = await launchBrowser({ serveShellCatalog: true });
}, 240_000);
afterAll(async () => {
  await browser?.close();
  harness?.stop();
  shell?.stop();
});

/** `contact`: "New chat" opens for this person, as another application's button to contact them does. */
type Options = {
  lang?: Lang;
  dark?: boolean;
  guest?: boolean;
  still?: boolean;
  contact?: { id: string; name: string };
  /** The test moves the page's clock itself. */
  clock?: boolean;
};
/** The field with this label, its hint and its error. */
const fieldOf = (dialog: Locator, label: string) =>
  dialog.locator(".k2-field").filter({ has: dialog.page().locator(".k2-field-name").getByText(label, { exact: true }) });
/** Chat with the "New chat" dialog open. */
const open = async (view: View, { lang = "de", dark, guest, still, contact, clock }: Options = {}) => {
  const touch = view.width < 600;
  const scheme = dark ? "dark" : "light";
  const context = await browser.newContext({
    viewport: view,
    isMobile: touch,
    hasTouch: touch,
    colorScheme: scheme,
    reducedMotion: still ? "reduce" : "no-preference",
  });
  // playwright clock: the time between two presses is what such a test is about
  if (clock) await context.clock.install({ time: harness.now().getTime() + 60_000 });
  else await context.addInitScript(pinPageClock, harness.now().getTime() + 60_000);
  await context.addCookies([{ url: harness.url, name: "theme", value: scheme }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = pageErrors(page);
  await page.goto(new URL("/app/chat", harness.url).href);
  await settled(page);
  if (contact) {
    await page.route(`**/api/chat/people/${contact.id}`, (route) => route.fulfill({ json: { id: contact.id, displayName: contact.name } }));
    const command = commandPath("/app/chat", "chat.conversation.compose", { userId: contact.id });
    await page.evaluate((path) => history.replaceState(null, "", path), command);
  }
  /** Chat as this look shows it: v2, or the one of the installed app. */
  const mount = async (ui?: "v2", asGuest = guest) => {
    await page.evaluate(
      ({ props, lang, ui }) => {
        document.documentElement.lang = lang;
        document.getElementById("root")!.replaceChildren();
        return window.mountChat(props, lang, ui);
      },
      { props: harness.props({}, { guest: asGuest }), lang, ui },
    );
    await settled(page);
  };
  await mount("v2");
  const t = words(lang);
  const start = async (opens = false) => {
    if (!opens) await page.getByRole("button", { name: t.newChat, exact: true }).filter({ visible: true }).first().click();
    const dialog = page.getByRole("dialog", { name: t.newChat });
    await dialog.waitFor();
    // a guest's field for everyone wakes with the idle page
    if (guest) await page.locator('[data-k2-part="Dialog"] [data-search-select] input[id^=ui-sdk]').waitFor({ state: "attached" });
    await settled(page);
    return dialog;
  };
  const dialog = await start(!!contact);
  return {
    page,
    dialog,
    start,
    mount,
    t,
    errors,
    chat: dialog.getByRole("radio", { name: t.chatChoice, exact: true }),
    channel: dialog.getByRole("radio", { name: t.channelChoice, exact: true }),
    people: fieldOf(dialog, guest ? t.people : t.members),
    audience: fieldOf(dialog, t.audience),
    name: dialog.getByRole("textbox", { name: t.name, exact: true }),
    about: dialog.getByRole("textbox", { name: t.about }),
    startChat: dialog.getByRole("button", { name: t.startChat }),
    createChannel: dialog.getByRole("button", { name: t.createChannel }),
    retry: dialog.getByRole("button", { name: t.retry, exact: true }),
    cancel: dialog.getByRole("button", { name: t.cancel }),
    status: dialog.locator(".k2-dialog-status"),
    close: () => context.close(),
  };
};

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `new-chat-${name}.png`) });
};
/** An entry of an open list. The kind stands behind the name, and "Ada Albers" is not "Ada Albers 2". */
const option = (page: Page, name: string) => page.getByRole("option").filter({ has: page.getByText(new RegExp(`^${name}(?! \\d)`)) });
/** The names in a field for people, groups or accounts, as they stand there. */
const held = async (field: Locator) => (await field.locator(".k2-chip").allInnerTexts()).map((text) => text.trim());
const chip = (field: Locator, name: string) => field.locator(".k2-chip").filter({ has: field.page().getByText(name, { exact: true }) });
/** The button that opens the search of such a field. */
const adds = (field: Locator) => field.locator('button[aria-haspopup="dialog"]');
/** The open search of such a field, not the one of the page's sidebar. */
const searchOf = (page: Page) => page.getByRole("searchbox", { name: /^Search .|. suchen$/ });
/** Opens the search of a field, takes these entries and closes it again. */
const pick = async (page: Page, field: Locator, names: readonly string[]) => {
  await adds(field).click();
  const search = searchOf(page);
  await search.waitFor();
  for (const name of names) {
    await search.fill(name);
    await option(page, name).click();
    await chip(field, name).waitFor();
  }
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });
};
const pauses = [0, 200, 400, "held"] as const;
/** Presses Enter in the focused field, waits for what it brings and, this pause later, presses it again; or holds it. */
const enterTwice = async (page: Page, pause: number | "held", then: Locator) => {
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
  await settled(page);
};
/** The dialog itself has the focus, not something in it that a key presses, and it shows no ring. */
const onDialog = (dialog: Locator) =>
  dialog.evaluate((element) => element === document.activeElement && getComputedStyle(element).outlineStyle === "none");
/**
 * The installed app's form has a right for each group and keeps its attempt in the same place of this tab. Here such an
 * attempt gets no answer. Returns what it asked for.
 */
const lostElsewhere = async (page: Page, rights: readonly (readonly [group: string, right: "read" | "write"])[]) => {
  const t = chatMessages.resolve(["de"]).t;
  let asked: { createKey: string; discovery: unknown } | undefined;
  await page.route("**/api/chat/conversations", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    asked = route.request().postDataJSON();
    return route.abort();
  });
  await page.getByRole("button", { name: t.newChat, exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: t.channelChoice, exact: true }).click();
  await dialog.getByRole("textbox", { name: t.name, exact: true }).fill("Neues Lager");
  await dialog.getByRole("textbox", { name: t.purpose, exact: true }).fill("Alles zum Umzug");
  for (const [group, right] of rights) {
    await dialog.getByRole("combobox", { name: t.joiningPermission, exact: true }).click();
    await page.getByRole("option", { name: right === "read" ? t.permissionRead : t.permissionWrite, exact: true }).click();
    await dialog.getByRole("combobox", { name: t.findGroup, exact: true }).fill(group);
    await page.getByRole("option", { name: group, exact: true }).click();
  }
  await dialog.getByRole("button", { name: t.newChannel, exact: true }).click();
  await dialog.getByText(t.createRecovery, { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.unroute("**/api/chat/conversations");
  return asked!;
};
/**
 * The server refuses the attempt that was taken up, because a group is gone. The first try may have worked, so it stays
 * as it was: nothing in it can be changed, and only "Cancel" ends it.
 */
const refused = async (
  page: Page,
  { audience, retry, status, t }: Pick<Awaited<ReturnType<typeof open>>, "audience" | "retry" | "status" | "t">,
) => {
  await page.route("**/api/chat/conversations", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({ status: 400, json: { code: "BAD_INPUT", message: chatMessages.resolve(["de"]).t.groupUnavailable } })
      : route.fallback(),
  );
  await retry.click();
  await status.getByText(t.locked).waitFor();
  expect(await adds(audience).count()).toBe(0);
  expect(await audience.locator(".k2-chip button:enabled").count()).toBe(0);
  expect(await audience.locator("input:enabled").count()).toBe(0);
  await page.unroute("**/api/chat/conversations");
};
/** The created chat's request, and the dialog gone. */
const created = async (page: Page, dialog: Locator, act: () => Promise<void>) => {
  const answer = page.waitForResponse(
    (response) => response.url().endsWith("/api/chat/conversations") && response.request().method() === "POST",
  );
  await act();
  const body = (await answer).request().postDataJSON();
  await dialog.waitFor({ state: "hidden" });
  await page.waitForURL(/\/app\/chat\/c\/[^/?]+$/);
  return body;
};
const saidBy = async (status: Locator) => (await status.innerText()).replace(/\s+/g, " ").trim();

for (const view of [desktop, phone]) {
  const at = `${view.width} px`;

  for (const lang of ["de", "en"] as const)
    test(`${at}, ${lang}: nothing in "New chat" moves while a person chooses, searches and types`, async () => {
      const { page, dialog, chat, channel, people, audience, name, about, createChannel, startChat, cancel, t, errors, close } = await open(
        view,
        { lang },
      );
      try {
        const rules = async () => expect((await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' })).problems).toEqual([]);
        const before = await dialogPlaces(dialog);
        const same = async () => expect(await dialogPlaces(dialog)).toEqual(before);
        expect(await chat.isChecked()).toBe(true);
        await dialog.getByText(t.justYou).waitFor();
        await rules();
        await shoot(page, `chat-${lang}-${view.width}`);
        // the arrow keys choose, and Enter goes on to the first field
        await chat.focus();
        await page.keyboard.press("ArrowRight");
        expect(await channel.isChecked()).toBe(true);
        await same();
        await rules();
        await shoot(page, `channel-${lang}-${view.width}`);
        expect(await createChannel.getAttribute("aria-disabled")).toBe("true");
        await chat.check();
        await same();
        // the directory has hundreds of people, and the server searches them
        await adds(people).click();
        const search = searchOf(page);
        await search.fill("Albers");
        await option(page, "Ada Albers").waitFor();
        await settled(page);
        expect(await visibleCount(page.getByRole("option"))).toBeLessThanOrEqual(10);
        await shoot(page, `people-open-${lang}-${view.width}`);
        await page.keyboard.press("Escape");
        await search.waitFor({ state: "hidden" });
        await same();
        await pick(page, people, ["Greta Jansen 3"]);
        await same();
        const others = ["Hugo Ebert", "Clara Dietz 2", "Ida Ihde", "Team Einkauf", "Ben Conrad", "Jan Franke 3", "Emma Hansen"];
        await pick(page, people, others);
        await dialog.getByText(lang === "de" ? "Du, 7 Personen und 1 Gruppe" : "You, 7 people, and 1 group").waitFor();
        expect(await held(people)).toEqual(["Greta Jansen 3", ...others]);
        await rules();
        await shoot(page, `people-chosen-${lang}-${view.width}`);
        // the names may need more lines than one: the field grows by them, and nothing else moves the dialog
        const grown = await dialogPlaces(dialog);
        const still = async () => expect(await dialogPlaces(dialog)).toEqual(grown);
        await name.fill("Umzug ins neue Lager");
        await still();
        // the name goes with the person to the other way, and everything chosen is kept
        await channel.check();
        await still();
        expect(await name.inputValue()).toBe("Umzug ins neue Lager");
        await pick(page, audience, ["Team Werkstatt", t.everyone]);
        expect(await held(audience)).toEqual(["Team Werkstatt", t.everyone]);
        // the right beside it stays one line high, however many lines the names take
        const right = (await dialog.getByRole("combobox", { name: t.joining }).boundingBox())!;
        expect(Math.round(right.height)).toBe(view === desktop ? 36 : 44);
        const both = await dialogPlaces(dialog);
        await about.fill("Was wann wohin zieht");
        await createChannel.and(page.locator(":not([aria-disabled])")).waitFor();
        expect(await dialogPlaces(dialog)).toEqual(both);
        await rules();
        await shoot(page, `channel-filled-${lang}-${view.width}`);
        await chat.check();
        expect(await held(people)).toEqual(["Greta Jansen 3", ...others]);
        expect(await dialogPlaces(dialog)).toEqual(both);
        expect(await startChat.isEnabled()).toBe(true);
        await cancel.click();
        await dialog.waitFor({ state: "hidden" });
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 90_000);

  test(`${at}: a chat takes the chosen people and groups, and a channel one right for everybody who joins, reading unless chosen`, async () => {
    const { page, dialog, start, people, audience, channel, name, about, startChat, createChannel, t, errors, close } = await open(view);
    try {
      await pick(page, people, ["Ada Albers", "Team Vertrieb"]);
      await name.fill(`Angebote ${view.width}`);
      // Enter in the name starts the chat
      expect(await created(page, dialog, () => name.press("Enter"))).toMatchObject({
        name: `Angebote ${view.width}`,
        members: [
          { type: "user", userId: directory[0]!.id },
          { type: "group", groupId: groups[1]!.id },
        ],
      });
      expect(await startChat.count()).toBe(0);
      for (const [right, chosen] of [
        ["read", undefined],
        ["write", t.readAndWrite],
      ] as const) {
        await page.goBack();
        await start();
        await channel.check();
        await pick(page, audience, ["Team Einkauf"]);
        const joining = dialog.getByRole("combobox", { name: t.joining });
        expect(await joining.innerText()).toBe(t.read);
        if (chosen) {
          await joining.click();
          await option(page, chosen).click();
        }
        // chosen after the right, and it holds for this group as well
        await pick(page, audience, ["Team Werkstatt"]);
        await name.fill(`Ankündigungen ${right} ${view.width}`);
        await about.fill("Neues aus dem Haus");
        await createChannel.and(page.locator(":not([aria-disabled])")).waitFor();
        expect(await created(page, dialog, () => createChannel.click())).toMatchObject({
          name: `Ankündigungen ${right} ${view.width}`,
          purpose: "Neues aus dem Haus",
          members: [],
          discovery: [groups[0]!, groups[2]!].map((group) => ({ principal: { type: "group", groupId: group.id }, permission: right })),
        });
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 90_000);

  test(`${at}: Enter on a channel that is not complete says at each field what is missing, and nothing is sent`, async () => {
    const { page, dialog, channel, audience, name, about, createChannel, t, errors, close } = await open(view);
    try {
      let sent = 0;
      page.on("request", (request) => {
        if (request.method() === "POST" && request.url().endsWith("/api/chat/conversations")) sent += 1;
      });
      await channel.check();
      const empty = await dialogPlaces(dialog);
      await name.focus();
      await page.keyboard.press("Enter");
      await dialog.getByRole("alert").filter({ hasText: t.audienceMissing }).waitFor();
      await dialog.getByRole("alert").filter({ hasText: t.nameMissing }).waitFor();
      await dialog.getByRole("alert").filter({ hasText: t.aboutMissing }).waitFor();
      expect(await adds(audience).evaluate((button) => button === document.activeElement)).toBe(true);
      expect(await dialogPlaces(dialog)).toEqual(empty);
      await shoot(page, `channel-missing-${view.width}`);
      await pick(page, audience, ["Team Einkauf"]);
      const before = await dialogPlaces(dialog);
      await name.focus();
      await page.keyboard.press("Enter");
      expect(await name.evaluate((input) => input === document.activeElement)).toBe(true);
      await name.fill("Ankündigungen");
      expect(await dialog.getByRole("alert").filter({ visible: true }).allInnerTexts()).toEqual([t.aboutMissing]);
      await page.keyboard.press("Enter");
      expect(await about.evaluate((input) => input === document.activeElement)).toBe(true);
      // the button says why it waits, and pressing it sends nothing
      expect(await createChannel.getAttribute("aria-description")).toBe(t.sayAbout);
      await createChannel.click({ force: true });
      expect(await dialogPlaces(dialog)).toEqual(before);
      expect(sent).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  type Refusal = {
    status: number;
    code?: string;
    key?: string;
    message?: string;
    people?: string;
    audience?: string;
    text?: string;
    words: string;
  };
  const refusals = (kind: "chat" | "channel"): Refusal[] => {
    const t = words("de");
    const common: Refusal[] = [
      { status: 400, key: "invalidInput", words: t.refused({ kind }) },
      { status: 400, key: "personalAccountRequired", words: t.personalAccount },
      { status: 401, message: "Authentication required", words: `${t.signedOut} ${t.signInAgain}` },
      { status: 403, code: "FORBIDDEN", key: "forbidden", words: t.forbidden({ kind }) },
      { status: 404, code: "NOT_FOUND", key: "notFound", words: t.gone({ kind }) },
      { status: 409, code: "CONFLICT", key: "createIntentChanged", words: t.otherDetails({ kind }) },
      { status: 422, message: "Unprocessable", words: t.refused({ kind }) },
    ];
    return kind === "chat"
      ? [
          { status: 400, key: "memberUnavailable", people: t.memberGone, words: t.takeOutAccount },
          { status: 400, key: "guestCoMembers", people: t.memberUnknown, words: t.takeOutPerson },
          { status: 400, key: "fullAccountGroups", people: t.noGroups, words: t.takeOutGroups },
          { status: 400, key: "groupUnavailable", people: t.groupGone, words: t.takeOutGroup({ kind }) },
          { status: 400, key: "groupTooLarge", people: t.groupTooLarge, words: t.useChannel },
          { status: 400, key: "participantLimit", people: t.tooMany, words: t.fewerMembers },
          ...common,
        ]
      : [
          { status: 400, key: "groupUnavailable", audience: t.audienceGone, words: t.takeOutGroup({ kind }) },
          { status: 400, key: "fullAccountGroups", audience: t.audienceGuest, words: t.askFullAccount },
          { status: 400, key: "authenticatedDiscoveryDisabled", audience: t.everyoneOff, words: t.chooseGroups },
          { status: 400, key: "channelNameRequired", text: t.nameMissing, words: t.fillIn({ kind }) },
          { status: 400, key: "channelPurposeRequired", text: t.aboutMissing, words: t.fillIn({ kind }) },
          ...common,
        ];
  };
  const answer = (route: Route, refusal: Refusal, lang: Lang = "de") => {
    // the server answers in the language of the account, which need not be the one of the page
    const catalog: Record<string, unknown> = chatMessages.resolve([lang]).t;
    return route.fulfill({
      status: refusal.status,
      json: { code: refusal.code ?? "BAD_INPUT", message: refusal.key ? catalog[refusal.key] : refusal.message },
    });
  };
  for (const kind of ["chat", "channel"] as const)
    test(`${at}: a ${kind} the server refuses keeps every entry, and says why where it belongs`, async () => {
      const { page, dialog, channel, people, audience, name, about, startChat, createChannel, status, t, errors, close } = await open(view);
      try {
        const field = kind === "chat" ? people : audience;
        const main = kind === "chat" ? startChat : createChannel;
        if (kind === "chat") await pick(page, people, ["Ada Albers", "Team Vertrieb"]);
        else {
          await channel.check();
          await pick(page, audience, ["Team Vertrieb"]);
          await about.fill("Was es Neues gibt");
        }
        await name.fill("Lagerumzug");
        const entries = async () => [
          ...(await held(field)),
          await name.inputValue(),
          ...(kind === "channel" ? [await about.inputValue()] : []),
        ];
        const filled = await entries();
        await main.and(page.locator(":not([aria-disabled])")).waitFor();
        const before = await dialogPlaces(dialog);
        let refusal = refusals(kind)[0]!;
        let lang: Lang = "de";
        await page.route("**/api/chat/conversations", (route) =>
          route.request().method() === "POST" ? answer(route, refusal, lang) : route.fallback(),
        );
        for (const [index, next] of refusals(kind).entries()) {
          refusal = next;
          lang = index % 2 ? "en" : "de";
          await main.and(page.locator(":not([aria-disabled])")).click();
          await page.waitForFunction(
            (said) => document.querySelector(".k2-dialog-status")?.textContent?.replace(/\s+/g, " ").includes(said),
            next.words.slice(0, 20),
          );
          const wrong = next.people ?? next.audience;
          expect({
            answer: next.key ?? next.status,
            words: await saidBy(status),
            field: await dialog.getByRole("alert").filter({ visible: true }).allInnerTexts(),
            wrong: await field.getByRole("alert").allInnerTexts(),
            entries: await entries(),
            places: await dialogPlaces(dialog),
          }).toEqual({
            answer: next.key ?? next.status,
            words: next.words,
            field: [wrong ?? next.text ?? []].flat(),
            wrong: [wrong ?? []].flat(),
            entries: filled,
            places: before,
          });
          // the field of a channel that was refused waits for the correction
          const corrected = next.audience ? adds(audience) : next.text === t.nameMissing ? name : next.text && about;
          if (corrected) expect(await corrected.evaluate((element) => element === document.activeElement)).toBe(true);
          // the words have two lines, and one line at the field
          const lines = await status.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return Math.round(range.getBoundingClientRect().height / 20);
          });
          expect({ words: next.words, few: lines <= 2 }).toEqual({ words: next.words, few: true });
          if (index === 0 || next.status === 401) {
            expect((await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' })).problems).toEqual([]);
            await shoot(page, `refused-${kind}-${next.status}-${view.width}`);
          }
          // the sign-in opens beside the dialog, which stays as it is
          const signIn = status.getByRole("link", { name: t.signInAgain });
          expect(await signIn.count()).toBe(next.status === 401 ? 1 : 0);
          if (next.status === 401)
            expect(await signIn.evaluate((link) => [link.getAttribute("href"), link.getAttribute("target")])).toEqual([
              `/auth/login?${new URLSearchParams({ redirectTo: "/app/chat" })}`,
              "_blank",
            ]);
          // an edit takes the words back, and nothing moves then either
          await name.press("End");
          await name.press("!");
          await name.press("Backspace");
          await page.waitForFunction(() => !document.querySelector(".k2-dialog-status")?.textContent);
          expect(await dialogPlaces(dialog)).toEqual(before);
        }
        // the same entries go through once the reason is gone
        await page.unroute("**/api/chat/conversations");
        const body = await created(page, dialog, () => main.and(page.locator(":not([aria-disabled])")).click());
        expect(body.name).toBe("Lagerumzug");
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 120_000);

  for (const kind of ["chat", "channel"] as const)
    test(`${at}: a ${kind} whose answer is lost is sent again as the same one, never twice`, async () => {
      const { page, dialog, channel, people, audience, name, about, startChat, createChannel, retry, status, t, errors, close } =
        await open(view);
      try {
        if (kind === "chat") await pick(page, people, [view === desktop ? "Hugo Ebert" : "Ida Ebert"]);
        else {
          await channel.check();
          await pick(page, audience, ["Team Vertrieb"]);
          await about.fill("Was es Neues gibt");
        }
        await name.fill(`Verloren ${kind} ${view.width}`);
        // the locked field for people and groups has no "Add", so it can lose that button's line; after that nothing moves
        let locked: Awaited<ReturnType<typeof dialogPlaces>> | undefined;
        const lost: [act: (route: Route) => Promise<void>, words: string][] = [
          [(route) => route.abort(), t.uncertain({ kind })],
          [(route) => route.fulfill({ status: 500, json: { message: "Internal server error" } }), t.uncertain({ kind })],
          [(route) => route.fulfill({ status: 504, json: { message: "upstream" } }), t.uncertain({ kind })],
          [(route) => route.fulfill({ status: 503, json: { message: "maintenance" } }), t.unavailable({ kind })],
          [(route) => route.fulfill({ status: 429, json: { message: "Rate limit exceeded" } }), t.tooFast],
          [
            (route) => route.fulfill({ status: 429, json: { code: "RATE_LIMITED", message: chatMessages.resolve(["en"]).t.rateLimited } }),
            t.hourLimit,
          ],
          // refused now, but the first attempt may have worked, so the entries stay as they were sent
          [(route) => answer(route, { status: 400, key: "groupUnavailable", words: "" }), t.locked],
        ];
        const keys: string[] = [];
        let next = lost[0]!;
        await page.route("**/api/chat/conversations", (route) => {
          if (route.request().method() !== "POST") return route.fallback();
          keys.push(route.request().postDataJSON().createKey);
          return next[0](route);
        });
        const main = kind === "chat" ? startChat : createChannel;
        for (const [index, attempt] of lost.entries()) {
          next = attempt;
          await (index ? retry : main.and(page.locator(":not([aria-disabled])"))).click();
          await page.waitForFunction((said) => document.querySelector(".k2-dialog-status")?.textContent?.includes(said), attempt[1]);
          const places = await dialogPlaces(dialog);
          locked ??= places;
          expect({ index, words: await saidBy(status), places }).toEqual({ index, words: attempt[1], places: locked });
          expect(await name.isDisabled()).toBe(true);
          expect(await retry.isEnabled()).toBe(true);
          if (index === 0) {
            expect((await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' })).problems).toEqual([]);
            await shoot(page, `lost-${kind}-${view.width}`);
          }
        }
        await page.unroute("**/api/chat/conversations");
        const body = await created(page, dialog, () => retry.click());
        expect(new Set([...keys, body.createKey]).size).toBe(1);
        expect(errors.filter((error) => !/Failed to load resource|ERR_FAILED/.test(error))).toEqual([]);
      } finally {
        await close();
      }
    }, 90_000);

  test(`${at}: loading who a channel can be offered to can fail, and is asked for again beside the buttons`, async () => {
    const { page, dialog, channel, start, status, t, errors, close } = await open(view);
    try {
      await channel.check();
      const empty = await dialogPlaces(dialog);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await page.route("**/api/chat/channels/options", (route) =>
        route.fulfill({ status: 500, json: { message: "Internal server error" } }),
      );
      await start();
      await channel.check();
      await dialog.getByRole("alert").filter({ hasText: t.notLoaded }).waitFor();
      expect(await saidBy(status)).toBe(`${t.optionsFailed} ${t.loadAgain}`);
      expect(await dialogPlaces(dialog)).toEqual(empty);
      await page.unroute("**/api/chat/channels/options");
      await status.getByRole("button", { name: t.loadAgain }).click();
      await page.waitForFunction(() => !document.querySelector(".k2-dialog-status")?.textContent);
      expect(await dialogPlaces(dialog)).toEqual(empty);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  for (const count of [3, 10])
    test(`${at}: the ${count} chats that exist take the place of the form, and the dialog keeps its size`, async () => {
      const person = directory[(view.width === 1440 ? 20 : 30) + count]!;
      const chats = Array.from({ length: count }, (_, index) =>
        harness.addChat({ members: [person], count: 2 + index, end: harness.now() }),
      );
      const { page, dialog, people, name, startChat, status, t, errors, close } = await open(view);
      try {
        await pick(page, people, [person.name]);
        await name.fill("Noch einer");
        const before = await dialogPlaces(dialog);
        await startChat.click();
        await dialog.locator("form").getByText(t.existingChats).waitFor();
        const found = await dialogPlaces(dialog);
        // the dialog and its content; the buttons in its foot are other ones
        expect(found.parts.slice(0, 2)).toEqual(before.parts.slice(0, 2));
        expect(await dialog.getByRole("radio").count()).toBe(0);
        expect(await visibleCount(dialog.getByRole("listitem"))).toBe(count);
        expect((await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' })).problems).toEqual([]);
        await shoot(page, `existing-${count}-${view.width}`);
        await dialog.getByRole("button", { name: t.back }).click();
        expect(await dialogPlaces(dialog)).toEqual(before);
        expect(await name.inputValue()).toBe("Noch einer");
        await startChat.click();
        // another one all the same: a refusal keeps the place, and says why beside the buttons
        await page.route("**/api/chat/conversations", (route) =>
          route.request().method() === "POST"
            ? answer(route, { status: 403, code: "FORBIDDEN", key: "forbidden", words: "" })
            : route.fallback(),
        );
        await dialog.getByRole("button", { name: t.createAnyway }).click();
        await status.getByText(t.forbidden({ kind: "chat" })).waitFor();
        expect(await saidBy(status)).toBe(t.forbidden({ kind: "chat" }));
        expect((await dialogPlaces(dialog)).parts.slice(0, 2)).toEqual(before.parts.slice(0, 2));
        await shoot(page, `existing-refused-${count}-${view.width}`);
        await dialog.getByRole("button", { name: t.openExisting }).press("Enter");
        await dialog.waitFor({ state: "hidden" });
        await page.waitForURL(new RegExp(`/app/chat/c/(${chats.join("|")})$`));
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  for (const count of [1, 3])
    test(`${at}: a second or a held Enter in the name opens none of the ${count} chats that exist`, async () => {
      const person = directory[(view === desktop ? 100 : 120) + count]!;
      for (let each = 0; each < count; each++) harness.addChat({ members: [person], count: 1, end: harness.now() });
      const { page, dialog, people, name, status, t, errors, close } = await open(view);
      try {
        let sent = 0;
        page.on("request", (request) => {
          if (request.method() === "POST" && request.url().endsWith("/api/chat/conversations")) sent += 1;
        });
        await pick(page, people, [person.name]);
        await name.fill("Noch einer");
        const words = count === 1 ? t.existingChat : t.existingChats;
        for (const [index, pause] of pauses.entries()) {
          await name.focus();
          await enterTwice(page, pause, dialog.locator("form").getByText(words));
          // the live region says that the list came
          expect({
            pause,
            rows: await visibleCount(dialog.getByRole("listitem")),
            focus: await onDialog(dialog),
            said: await saidBy(status),
            path: new URL(page.url()).pathname,
            sent,
          }).toEqual({ pause, rows: count, focus: true, said: words, path: "/app/chat", sent: index + 1 });
          if (index === 0) await shoot(page, `enter-${count}-${view.width}`);
          // the keyboard goes on from here, and the name is still there
          await dialog.getByRole("button", { name: t.back }).press("Enter");
          expect(await name.inputValue()).toBe("Noch einer");
        }
        expect(errors).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  test(`${at}: a double press stays where it is, and a single press counts however soon`, async () => {
    const person = directory[view === desktop ? 40 : 41]!;
    const old = harness.addChat({ members: [person], count: 1, end: harness.now() });
    const { page, dialog, people, name, startChat, cancel, t, errors, close } = await open(view, { clock: true });
    try {
      await pick(page, people, [person.name]);
      await name.fill("Noch einer");
      const back = dialog.getByRole("button", { name: t.back });
      const openExisting = dialog.getByRole("button", { name: t.openExisting });
      const list = dialog.locator("form").getByText(t.existingChat);
      const centre = async (button: Locator) => {
        const box = (await button.boundingBox())!;
        return [box.x + box.width / 2, box.y + box.height / 2] as const;
      };
      /** A click of the mouse, or a tap on the phone. `count` as the browser gives it in a double click. */
      const press = async ([x, y]: readonly [number, number], count = 1) => {
        if (view === phone) return page.touchscreen.tap(x, y);
        await page.mouse.move(x, y);
        await page.mouse.down({ clickCount: count });
        await page.mouse.up({ clickCount: count });
      };
      // from here on time passes only where the test says so
      await page.clock.pauseAt(harness.now().getTime() + 3_600_000);
      const stillThere = async () => {
        expect(new URL(page.url()).pathname).toBe("/app/chat");
        await openExisting.waitFor({ state: "visible" });
      };
      await startChat.waitFor();
      const at = await centre(startChat);
      for (const gap of [100, 260]) {
        // two and three quick presses
        for (const presses of [2, 3]) {
          await press(at);
          await list.waitFor();
          for (let each = 2; each <= presses; each++) {
            await page.clock.fastForward(gap);
            await press(at, each);
            await stillThere();
          }
          await page.clock.fastForward(1_000);
          await back.press("Enter");
          expect(await name.inputValue()).toBe("Noch einer");
          await page.clock.fastForward(1_000);
        }
      }
      // a double press on "Back" leaves the form, although "Cancel" now stands where "Back" stood
      await press(at);
      await list.waitFor();
      await page.clock.fastForward(1_000);
      await back.waitFor();
      const backAt = await centre(back);
      await press(backAt);
      await cancel.waitFor();
      await page.clock.fastForward(200);
      await press(backAt, 2);
      expect(await name.inputValue()).toBe("Noch einer");
      expect(await held(people)).toEqual([person.name]);
      expect(await dialog.getByRole("radio", { name: t.chatChoice, exact: true }).isChecked()).toBe(true);
      // Enter and then a click are one press twice as well
      await page.clock.fastForward(1_000);
      await name.press("Enter");
      await list.waitFor();
      await press(at);
      await stillThere();
      // Enter held down on the button presses it once
      await page.clock.fastForward(1_000);
      await back.press("Enter");
      await startChat.focus();
      for (let each = 0; each < 5; each++) await page.keyboard.down("Enter");
      await list.waitFor();
      for (let each = 0; each < 5; each++) await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      await stillThere();
      // a pause, and the next press is a new one: "Cancel" closes as before
      await page.clock.fastForward(1_000);
      await back.press("Enter");
      expect(await name.inputValue()).toBe("Noch einer");
      await press(at);
      await list.waitFor();
      // a click without a pointer, as voice control and a screen reader send it, counts at once
      await openExisting.dispatchEvent("click");
      await page.clock.resume();
      await page.waitForURL(`**/app/chat/c/${old}`);
      await dialog.waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 90_000);

  test(`${at}: a press of the pointer on "Open existing" counts after a moment`, async () => {
    const person = directory[view === desktop ? 42 : 43]!;
    const old = harness.addChat({ members: [person], count: 1, end: harness.now() });
    const { page, dialog, people, startChat, t, errors, close } = await open(view, { clock: true });
    try {
      await pick(page, people, [person.name]);
      await page.clock.pauseAt(harness.now().getTime() + 3_600_000);
      await startChat.click();
      await dialog.locator("form").getByText(t.existingChat).waitFor();
      await page.clock.fastForward(600);
      await dialog.getByRole("button", { name: t.openExisting }).click({ force: true });
      await page.clock.resume();
      await page.waitForURL(`**/app/chat/c/${old}`);
      await dialog.waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`${at}: a second or a held Enter after an attempt without an answer sends nothing again`, async () => {
    const { page, dialog, start, name, retry, cancel, status, t, errors, close } = await open(view);
    try {
      let sent = 0;
      await page.route("**/api/chat/conversations", (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        sent += 1;
        return route.abort();
      });
      for (const [index, pause] of pauses.entries()) {
        if (index) await start();
        await name.fill("Neues");
        await enterTwice(page, pause, status.getByText(t.uncertain({ kind: "chat" })));
        expect({ pause, focus: await onDialog(dialog), sent }).toEqual({ pause, focus: true, sent: index + 1 });
        if (index < pauses.length - 1) {
          await cancel.click();
          await dialog.waitFor({ state: "detached" });
        }
      }
      // pressed on purpose, the button sends it and keeps the focus
      const again = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/chat/conversations"));
      await retry.press("Enter");
      await again;
      await retry.and(page.locator(":not([aria-busy])")).waitFor();
      expect(await retry.evaluate((button) => button === document.activeElement)).toBe(true);
      expect(sent).toBe(pauses.length + 1);
      expect(errors.filter((error) => !/Failed to load resource|ERR_FAILED/.test(error))).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`${at}: a held Enter in the name sends a refused chat once, and a new Enter sends it again`, async () => {
    const { page, name, status, t, errors, close } = await open(view);
    try {
      let sent = 0;
      await page.route("**/api/chat/conversations", (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        sent += 1;
        return answer(route, { status: 403, code: "FORBIDDEN", key: "forbidden", words: "" });
      });
      await name.fill("Neues");
      await enterTwice(page, "held", status.getByText(t.forbidden({ kind: "chat" })));
      expect(await name.evaluate((input) => input === document.activeElement)).toBe(true);
      expect(sent).toBe(1);
      const again = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/chat/conversations"));
      await page.keyboard.press("Enter");
      await again;
      expect(sent).toBe(2);
      expect(errors.filter((error) => !/Failed to load resource/.test(error))).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  for (const [first, second] of [
    ["read", "write"],
    ["write", "read"],
  ] as const)
    test(`${at}: an attempt of another form with ${first} for one group and ${second} for the next says so, and is sent as it was`, async () => {
      const { page, dialog, start, mount, channel, audience, retry, status, t, errors, close } = await open(view);
      try {
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await mount();
        const asked = await lostElsewhere(page, [
          ["Team Einkauf", first],
          ["Team Vertrieb", second],
        ]);
        await mount("v2");
        await start();
        await channel.check();
        const joining = fieldOf(dialog, t.joining);
        const [reads, writes] = first === "read" ? ["Team Einkauf", "Team Vertrieb"] : ["Team Vertrieb", "Team Einkauf"];
        expect(await joining.locator(".k2-text").innerText()).toBe(`${t.read}: ${reads}\n${t.readAndWrite}: ${writes}`);
        // no one right for all of them
        expect(await joining.getByRole("combobox").count()).toBe(0);
        expect(await held(audience)).toEqual(["Team Einkauf", "Team Vertrieb"]);
        expect((await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' })).problems).toEqual([]);
        await shoot(page, `rights-${first}-${view.width}`);
        await refused(page, { audience, retry, status, t });
        expect(await held(audience)).toEqual(["Team Einkauf", "Team Vertrieb"]);
        expect(await joining.locator(".k2-text").innerText()).toBe(`${t.read}: ${reads}\n${t.readAndWrite}: ${writes}`);
        const body = await created(page, dialog, () => retry.click());
        expect(body).toEqual(asked);
        expect(body.discovery).toEqual([
          { principal: { type: "group", groupId: groups[0]!.id }, permission: first },
          { principal: { type: "group", groupId: groups[1]!.id }, permission: second },
        ]);
        expect(errors.filter((error) => !/Failed to load resource|ERR_FAILED/.test(error))).toEqual([]);
      } finally {
        await close();
      }
    }, 60_000);

  test(`in a window ${at} wide and 420 px high the content of "New chat" scrolls and its buttons stay in view`, async () => {
    const { page, dialog, channel, audience, about, name, createChannel, cancel, errors, close } = await open({ ...view, height: 420 });
    try {
      await channel.check();
      await pick(page, audience, ["Team Einkauf"]);
      for (const field of [name, about]) {
        await field.focus();
        await settled(page);
        const foot = (await createChannel.boundingBox())!;
        for (const part of [field, createChannel, cancel]) {
          const box = (await part.boundingBox())!;
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.y + box.height).toBeLessThanOrEqual(420);
        }
        const box = (await field.boundingBox())!;
        expect(box.y + box.height).toBeLessThanOrEqual(foot.y);
      }
      const before = await dialogPlaces(dialog);
      expect(before.scrolled).toBeGreaterThan(0);
      await about.pressSequentially("Neues");
      expect(await dialogPlaces(dialog)).toEqual(before);
      await shoot(page, `low-${view.width}`);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`${at}, dark and with less motion: both ways of "New chat" keep the rules of the look`, async () => {
    const { page, channel, errors, close } = await open(view, { dark: true, still: true });
    try {
      for (const kind of ["chat", "channel"]) {
        if (kind === "channel") await channel.check();
        await settled(page);
        expect((await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' })).problems).toEqual([]);
        await shoot(page, `${kind}-dark-${view.width}`);
      }
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);
}

test("Escape, a click beside and Cancel close the dialog also with something entered, and it opens empty again", async () => {
  const { page, dialog, start, name, people, cancel, errors, close } = await open(desktop);
  try {
    let sent = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/chat/conversations")) sent += 1;
    });
    for (const leave of [() => page.keyboard.press("Escape"), () => page.mouse.click(20, 880), () => cancel.click()]) {
      expect(await name.inputValue()).toBe("");
      expect(await held(people)).toEqual([]);
      await pick(page, people, ["Ada Albers"]);
      await name.fill("Doch nicht");
      await leave();
      await dialog.waitFor({ state: "detached" });
      await start();
    }
    expect(sent).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("the keyboard alone starts a chat, and Enter in the search sends nothing", async () => {
  const { page, dialog, chat, people, name, t, errors, close } = await open(desktop);
  try {
    let sent = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/chat/conversations")) sent += 1;
    });
    await chat.focus();
    await page.keyboard.press("Enter");
    expect(await adds(people).evaluate((button) => button === document.activeElement)).toBe(true);
    await page.keyboard.press("Enter");
    await searchOf(page).and(page.locator(":focus")).waitFor();
    await page.keyboard.type("Clara Conrad");
    await option(page, "Clara Conrad").waitFor();
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await held(people)).toEqual([]);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await chip(people, "Clara Conrad").waitFor();
    await dialog.getByText(`${t.you} und 1 Person`).waitFor();
    await page.keyboard.press("Escape");
    await searchOf(page).waitFor({ state: "hidden" });
    expect(await adds(people).evaluate((button) => button === document.activeElement)).toBe(true);
    await page.keyboard.press("Tab");
    expect(await name.evaluate((input) => input === document.activeElement)).toBe(true);
    expect(sent).toBe(0);
    const body = await created(page, dialog, () => page.keyboard.press("Enter"));
    expect(body.members).toEqual([{ type: "user", userId: directory.find((person) => person.name === "Clara Conrad")!.id }]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

/** A guest's field for people: a search over those they share a chat with, and the chosen ones in a list below it. */
const guestPicks = async (page: Page, dialog: Locator, name: string) => {
  const search = dialog.getByRole("combobox", { name: words("de").addPerson });
  await search.fill(name);
  await page.getByRole("option", { name }).click();
  await dialog
    .getByRole("list", { name: words("de").chosenPeople })
    .getByText(name, { exact: true })
    .waitFor();
};

for (const view of [desktop, phone])
  test(`${view.width} px: a guest chooses among the people they know, and offers a channel only to everyone, where that is allowed`, async () => {
    harness.addChat({ members: [tobias], name: "Mit Gast", count: 1, end: harness.now() });
    const { page, dialog, channel, audience, start, status, t, errors, close } = await open(view, { guest: true });
    try {
      let searched = 0;
      page.on("request", (request) => {
        if (request.url().includes("/api/accounts/entities")) searched += 1;
      });
      await guestPicks(page, dialog, tobias.name);
      await dialog.getByText(`${t.you} und 1 Person`).waitFor();
      await shoot(page, `guest-${view.width}`);
      await channel.check();
      await audience.getByRole("combobox").click();
      await option(page, t.everyone).click();
      await page.keyboard.press("Escape");
      expect(await held(audience)).toEqual([t.everyone]);
      await shoot(page, `guest-channel-${view.width}`);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      harness.setAllowAuthenticated(false);
      await start();
      await channel.check();
      await dialog.getByRole("alert").filter({ hasText: t.audienceGuest }).waitFor();
      expect(await saidBy(status)).toBe(t.askFullAccount);
      expect(searched).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      harness.setAllowAuthenticated(true);
      await close();
    }
  }, 60_000);

for (const mode of channelFormModes(shots))
  test(`${modeName(mode)}: a channel is created without a count, and every refusal stands at its field`, async () => {
    const { page, start, mount, channel, audience, name, about, t, errors, close, dialog } = await open(mode, mode);
    try {
      await holdsEveryRefusal({
        page,
        harness,
        shots,
        form: "new-v2",
        mode,
        everyone: t.everyone,
        words: { group: t.audienceGone, everyoneOff: t.everyoneOff, signedOut: t.signedOut, lost: t.uncertain({ kind: "channel" }) },
        fill: async (chosen, texts) => {
          // on the phone the new channel takes the place of the list
          await page.goto(new URL("/app/chat", harness.url).href);
          await settled(page);
          await mount("v2");
          await start();
          await channel.check();
          await name.fill(texts.name);
          await about.fill(texts.purpose);
          await pick(
            page,
            audience,
            chosen.map((each) => each.name),
          );
          return {
            dialog,
            name,
            purpose: about,
            send: dialog.locator('button[data-variant="primary"]'),
            held: () => held(audience),
            takeOut: async (entry) => {
              await chip(audience, entry).getByRole("button").click();
              await chip(audience, entry).waitFor({ state: "detached" });
            },
            correct: () => adds(audience),
          };
        },
      });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 120_000);

const contact = directory[250]!;

for (const view of [desktop, phone]) {
  test(`${view.width} px: whoever is taken out of a new chat can be chosen again, and the chat has exactly those the field shows`, async () => {
    const robot = { id: id("c", 1), name: "Lagerbot", kind: "agent" as const };
    harness.addServiceAccount(robot);
    const { page, dialog, people, startChat, errors, close } = await open(view, { contact });
    try {
      // filled in by the page that opened the dialog
      expect(await held(people)).toEqual([contact.name]);
      await pick(page, people, ["Ben Albers", "Team Vertrieb", robot.name]);
      for (const name of [contact.name, robot.name]) {
        await chip(people, name).getByRole("button").click();
        await chip(people, name).waitFor({ state: "detached" });
        await pick(page, people, [name]);
      }
      // and one who is taken out for good
      await chip(people, "Ben Albers").getByRole("button").click();
      await chip(people, "Ben Albers").waitFor({ state: "detached" });
      expect(await held(people)).toEqual(["Team Vertrieb", contact.name, robot.name]);
      const body = await created(page, dialog, () => startChat.click());
      expect(body.members).toEqual([
        { type: "group", groupId: groups[1]!.id },
        { type: "user", userId: contact.id },
        { type: "service_account", serviceAccountId: robot.id },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`${view.width} px: whoever is taken out of "Who finds it?" is not offered the channel`, async () => {
    const { page, dialog, channel, audience, name, about, createChannel, t, errors, close } = await open(view);
    try {
      await channel.check();
      await pick(page, audience, [t.everyone, "Team Einkauf", "Team Werkstatt"]);
      for (const each of [t.everyone, "Team Einkauf"]) {
        await chip(audience, each).getByRole("button").click();
        await chip(audience, each).waitFor({ state: "detached" });
      }
      await pick(page, audience, ["Team Einkauf"]);
      await name.fill("Neues Lager");
      await about.fill("Alles zum Umzug");
      await createChannel.and(page.locator(":not([aria-disabled])")).waitFor();
      const body = await created(page, dialog, () => createChannel.click());
      expect(body.discovery).toEqual(
        [groups[2]!, groups[0]!].map((group) => ({ principal: { type: "group", groupId: group.id }, permission: "read" })),
      );
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  // The names need more lines than one: the field grows by them, and the content scrolls rather than push the buttons out.
  test(`${view.width} px: with ten people chosen every name can be read, and the buttons stay in view`, async () => {
    const { page, dialog, people, name, startChat, cancel, errors, close } = await open(view, { contact });
    try {
      const nine = directory.slice(view === desktop ? 60 : 80, view === desktop ? 69 : 89);
      await pick(
        page,
        people,
        nine.map((person) => person.name),
      );
      expect(await held(people)).toEqual([contact.name, ...nine.map((person) => person.name)]);
      await name.focus();
      await settled(page);
      for (const part of [startChat, cancel, name]) {
        const { y, height } = (await part.boundingBox())!;
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y + height).toBeLessThanOrEqual(view.height);
      }
      const cut = await people
        .locator(".k2-chip")
        .evaluateAll((chips) => chips.filter((each) => each.scrollWidth > each.clientWidth).length);
      expect(cut).toBe(0);
      expect((await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' })).problems).toEqual([]);
      await shoot(page, `ten-${view.width}`);
      const body = await created(page, dialog, () => startChat.click());
      expect(body.members).toEqual([contact, ...nine].map((person) => ({ type: "user", userId: person.id })));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);
}

test("a guest who contacts somebody can take them out and choose them again", async () => {
  // a guest finds only people they already share a chat with
  harness.addChat({ members: [contact, tobias], name: "Mit Kontakt", count: 1, end: harness.now() });
  const { page, dialog, startChat, t, errors, close } = await open(phone, { guest: true, contact });
  try {
    await dialog.getByRole("button", { name: t.removeName({ name: contact.name }) }).click();
    await dialog.getByText(t.justYou).waitFor();
    await guestPicks(page, dialog, contact.name);
    const body = await created(page, dialog, () => startChat.click());
    expect(body.members).toEqual([{ type: "user", userId: contact.id }]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a guest whose attempt with a full account got no answer sees its groups, not everyone", async () => {
  const { page, dialog, start, mount, channel, audience, retry, status, t, errors, close } = await open(phone, { guest: true });
  try {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await mount(undefined, false);
    const asked = await lostElsewhere(page, [
      ["Team Vertrieb", "write"],
      ["Team Werkstatt", "write"],
    ]);
    await mount("v2");
    await start();
    await channel.check();
    expect(await held(audience)).toEqual(["Team Vertrieb", "Team Werkstatt"]);
    expect(await fieldOf(dialog, t.joining).getByRole("combobox").innerText()).toBe(t.readAndWrite);
    await refused(page, { audience, retry, status, t });
    expect(await held(audience)).toEqual(["Team Vertrieb", "Team Werkstatt"]);
    const request = page.waitForRequest((sent) => sent.method() === "POST" && sent.url().endsWith("/api/chat/conversations"));
    await retry.click();
    expect((await request).postDataJSON()).toEqual(asked);
    expect(errors.filter((error) => !/Failed to load resource|ERR_FAILED/.test(error))).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);
