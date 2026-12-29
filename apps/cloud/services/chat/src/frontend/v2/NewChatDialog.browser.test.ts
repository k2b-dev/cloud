import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { commandPath } from "@k2b/cloud/contracts";
import { measureV2Layout, visibleCount } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page, Route } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../packages/ui/test/dialog-places";
import { chatMessages } from "../../messages";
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
  /** A narrow window with a mouse, not a phone. */
  mouse?: boolean;
  contact?: { id: string; name: string };
};
/** Chat with the "New chat" dialog open. */
const open = async (view: View, { lang = "de", dark, guest, still, mouse, contact }: Options = {}) => {
  const touch = view.width < 600 && !mouse;
  const scheme = dark ? "dark" : "light";
  const context = await browser.newContext({
    viewport: view,
    isMobile: touch,
    hasTouch: touch,
    colorScheme: scheme,
    reducedMotion: still ? "reduce" : "no-preference",
  });
  await context.addInitScript(pinPageClock, harness.now().getTime() + 60_000);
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
  await page.evaluate(
    ({ props, lang }) => {
      document.documentElement.lang = lang;
      document.getElementById("root")!.replaceChildren();
      return window.mountChat(props, lang, "v2");
    },
    { props: harness.props({}, { guest }), lang },
  );
  await settled(page);
  const t = words(lang);
  const start = async (opens = false) => {
    if (!opens) await page.getByRole("button", { name: t.newChat, exact: true }).filter({ visible: true }).first().click();
    const dialog = page.getByRole("dialog", { name: t.newChat });
    await dialog.waitFor();
    // the searching fields wake with the idle page
    await page.waitForFunction(
      () => document.querySelectorAll('[data-k2-part="Dialog"] [data-search-select] input[id^=ui-sdk]').length >= 2,
    );
    await settled(page);
    return dialog;
  };
  const dialog = await start(!!contact);
  return {
    page,
    dialog,
    start,
    t,
    errors,
    chat: dialog.getByRole("radio", { name: t.chatChoice, exact: true }),
    channel: dialog.getByRole("radio", { name: t.channelChoice, exact: true }),
    people: dialog.getByRole("combobox", { name: guest ? t.people : t.members }),
    audience: dialog.getByRole("combobox", { name: t.audience }),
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
const option = (page: Page, name: string) => page.getByRole("option", { name, exact: true });
/** Opens the list of a field, takes these entries and closes it again. */
const pick = async (page: Page, field: Locator, names: readonly string[]) => {
  await field.click();
  for (const name of names) {
    await field.pressSequentially(name);
    // the answer to the whole name: the ones before it change the length of the list, and so where the option stands
    await page.waitForFunction((words) => {
      // the closed list of another field keeps its rows
      const rows = [...document.querySelectorAll('[role="option"]')].filter((row) => row.checkVisibility({ visibilityProperty: true }));
      return rows.length > 0 && rows.every((row) => row.textContent?.includes(words));
    }, name);
    await option(page, name).click();
  }
  await page.keyboard.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "detached" });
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
        // the directory has hundreds of people: the list starts with the first ones, and the server searches the rest
        await people.click();
        await option(page, "Ada Albers").waitFor();
        await settled(page);
        expect(await visibleCount(page.getByRole("option"))).toBeLessThanOrEqual(10);
        await same();
        await shoot(page, `people-open-${lang}-${view.width}`);
        const eight = [
          "Greta Jansen 3",
          "Hugo Ebert",
          "Clara Dietz 2",
          "Ida Ihde",
          "Team Einkauf",
          "Ben Conrad",
          "Jan Franke 3",
          "Emma Hansen",
        ];
        for (const [index, next] of eight.entries()) {
          await people.pressSequentially(next);
          await option(page, next).click();
          if (index === 0 || index === 7) await same();
        }
        await page.keyboard.press("Escape");
        await page.getByRole("listbox").waitFor({ state: "detached" });
        await dialog.getByText(lang === "de" ? "Du, 7 Personen und 1 Gruppe" : "You, 7 people, and 1 group").waitFor();
        expect(await people.getAttribute("placeholder")).toBe(eight.toReversed().join(", "));
        await same();
        await rules();
        await shoot(page, `people-chosen-${lang}-${view.width}`);
        await name.fill("Umzug ins neue Lager");
        await same();
        // the name goes with the person to the other way, and everything chosen is kept
        await channel.check();
        expect(await name.inputValue()).toBe("Umzug ins neue Lager");
        await pick(page, audience, ["Team Werkstatt"]);
        await dialog.getByText(t.readers({ count: 42 })).waitFor();
        await same();
        await audience.click();
        await option(page, t.everyone).click();
        await page.keyboard.press("Escape");
        expect(await audience.getAttribute("placeholder")).toBe(`${t.everyone}, Team Werkstatt`);
        await about.fill("Was wann wohin zieht");
        await createChannel.and(page.locator(":not([aria-disabled])")).waitFor();
        await same();
        await rules();
        await shoot(page, `channel-filled-${lang}-${view.width}`);
        await chat.check();
        expect(await people.getAttribute("placeholder")).toBe(eight.toReversed().join(", "));
        await same();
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
      const before = await dialogPlaces(dialog);
      await name.focus();
      await page.keyboard.press("Enter");
      await dialog.getByRole("alert").filter({ hasText: t.audienceMissing }).waitFor();
      await dialog.getByRole("alert").filter({ hasText: t.nameMissing }).waitFor();
      await dialog.getByRole("alert").filter({ hasText: t.aboutMissing }).waitFor();
      await page.keyboard.press("Escape");
      expect(await dialogPlaces(dialog)).toEqual(before);
      await shoot(page, `channel-missing-${view.width}`);
      await pick(page, audience, ["Team Einkauf"]);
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
          await field.getAttribute("placeholder"),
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
            invalid: (await field.getAttribute("aria-invalid")) === "true",
            entries: await entries(),
            places: await dialogPlaces(dialog),
          }).toEqual({
            answer: next.key ?? next.status,
            words: next.words,
            field: [wrong ?? next.text ?? []].flat(),
            invalid: !!wrong,
            entries: filled,
            places: before,
          });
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
        const before = await dialogPlaces(dialog);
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
          expect({ index, words: await saidBy(status), places: await dialogPlaces(dialog) }).toEqual({
            index,
            words: attempt[1],
            places: before,
          });
          expect(await name.isDisabled()).toBe(true);
          expect(await retry.isEnabled()).toBe(true);
          if (index === 0) {
            expect((await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' })).problems).toEqual([]);
            await shoot(page, `lost-${kind}-${view.width}`);
          }
        }
        // the keyboard stays in the dialog, on the button that goes on
        expect(await retry.evaluate((button) => button === document.activeElement)).toBe(true);
        await page.unroute("**/api/chat/conversations");
        const body = await created(page, dialog, () => retry.click());
        expect(new Set([...keys, body.createKey]).size).toBe(1);
        expect(errors.filter((error) => !/Failed to load resource|ERR_FAILED/.test(error))).toEqual([]);
      } finally {
        await close();
      }
    }, 90_000);

  test(`${at}: counting or loading who finds a channel can fail, and is asked for again beside the buttons`, async () => {
    const { page, dialog, channel, audience, name, about, createChannel, status, t, errors, close, start } = await open(view);
    try {
      await page.route("**/api/chat/channels/preview", (route) =>
        route.fulfill({ status: 500, json: { message: "Internal server error" } }),
      );
      await channel.check();
      await name.fill("Ankündigungen");
      await about.fill("Neues aus dem Haus");
      const before = await dialogPlaces(dialog);
      await pick(page, audience, ["Team Einkauf"]);
      await dialog.getByRole("alert").filter({ hasText: t.notCounted }).waitFor();
      expect(await saidBy(status)).toBe(`${t.countFailed} ${t.countAgain}`);
      expect(await createChannel.getAttribute("aria-disabled")).toBe("true");
      expect(await dialogPlaces(dialog)).toEqual(before);
      await shoot(page, `count-failed-${view.width}`);
      await page.unroute("**/api/chat/channels/preview");
      await status.getByRole("button", { name: t.countAgain }).click();
      await dialog.getByText(t.readers({ count: 42 })).waitFor();
      await createChannel.and(page.locator(":not([aria-disabled])")).waitFor();
      expect(await dialogPlaces(dialog)).toEqual(before);
      // Escape keeps nothing, as before
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await page.route("**/api/chat/channels/options", (route) =>
        route.fulfill({ status: 500, json: { message: "Internal server error" } }),
      );
      await start();
      await channel.check();
      await dialog.getByRole("alert").filter({ hasText: t.notLoaded }).waitFor();
      expect(await saidBy(status)).toBe(`${t.optionsFailed} ${t.loadAgain}`);
      expect(await dialogPlaces(dialog)).toEqual(before);
      await page.unroute("**/api/chat/channels/options");
      await status.getByRole("button", { name: t.loadAgain }).click();
      await page.waitForFunction(() => !document.querySelector(".k2-dialog-status")?.textContent);
      expect(await dialogPlaces(dialog)).toEqual(before);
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
        await dialog.getByText(t.existingChats).waitFor();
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
        await page.waitForFunction(() => document.querySelector(".k2-dialog-status")?.textContent);
        expect(await saidBy(status)).toBe(t.forbidden({ kind: "chat" }));
        expect((await dialogPlaces(dialog)).parts.slice(0, 2)).toEqual(before.parts.slice(0, 2));
        await shoot(page, `existing-refused-${count}-${view.width}`);
        await dialog.getByRole("button", { name: t.openExisting }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.waitForURL(new RegExp(`/app/chat/c/(${chats.join("|")})$`));
        expect(errors).toEqual([]);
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
  const { page, dialog, start, name, people, cancel, t, errors, close } = await open(desktop);
  try {
    let sent = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/api/chat/conversations")) sent += 1;
    });
    for (const leave of [() => page.keyboard.press("Escape"), () => page.mouse.click(20, 880), () => cancel.click()]) {
      expect(await name.inputValue()).toBe("");
      expect(await people.getAttribute("placeholder")).toBe(t.chooseMembers);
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

test("the keyboard alone starts a chat, and what is chosen is heard", async () => {
  const { page, dialog, chat, people, name, t, errors, close } = await open(desktop);
  try {
    await chat.focus();
    await page.keyboard.press("Enter");
    expect(await people.evaluate((input) => input === document.activeElement)).toBe(true);
    await page.keyboard.type("Clara Conrad");
    await option(page, "Clara Conrad").waitFor();
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      (label) => [...document.querySelectorAll("input")].some((input) => input.placeholder === label),
      "Clara Conrad",
    );
    // a second Enter neither takes the person out nor sends the form
    await page.keyboard.press("Enter");
    expect(await people.getAttribute("placeholder")).toBe("Clara Conrad");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "visible" });
    const heard = await people.evaluate((input) =>
      (input.getAttribute("aria-describedby") ?? "").split(" ").map((part) => document.getElementById(part)?.textContent?.trim()),
    );
    expect(heard).toEqual([`${t.you} und 1 Person`, "1 ausgewählt Clara Conrad"]);
    await page.keyboard.press("Tab");
    expect(await name.evaluate((input) => input === document.activeElement)).toBe(true);
    const body = await created(page, dialog, () => page.keyboard.press("Enter"));
    expect(body.members).toEqual([{ type: "user", userId: directory.find((person) => person.name === "Clara Conrad")!.id }]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a guest chooses among the people they know, and offers a channel only to everyone, where that is allowed", async () => {
  harness.addChat({ members: [tobias], name: "Mit Gast", count: 1, end: harness.now() });
  const { page, dialog, people, channel, audience, start, status, t, errors, close } = await open(phone, { guest: true });
  try {
    let searched = 0;
    page.on("request", (request) => {
      if (request.url().includes("/api/accounts/entities")) searched += 1;
    });
    await pick(page, people, [tobias.name]);
    await dialog.getByText(`${t.you} und 1 Person`).waitFor();
    await channel.check();
    await audience.click();
    await option(page, t.everyone).click();
    await page.keyboard.press("Escape");
    await dialog.getByText(t.readers({ count: 42 })).waitFor();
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

/** Takes someone out in the open list and chooses them again; the row keeps the name and the face. */
const outAndIn = async (page: Page, field: Locator, name: string) => {
  const face = option(page, name).locator(".k2-av, [data-k2-part='Mark']").first();
  const before = await face.evaluate((element) => element.outerHTML);
  for (const chosen of [false, true]) {
    await option(page, name).click();
    await page.waitForFunction(
      ({ name, chosen }) =>
        [...document.querySelectorAll('[role="option"]')].some(
          (row) => row.getAttribute("aria-label") === name && row.getAttribute("aria-selected") === String(chosen),
        ),
      { name, chosen },
    );
    expect(((await field.getAttribute("placeholder")) ?? "").split(", ").includes(name)).toBe(chosen);
    expect(await face.evaluate((element) => element.outerHTML)).toBe(before);
  }
};
/** The same with the list left open, and closed and opened in between. */
const changesMind = async (page: Page, field: Locator, name: string) => {
  await outAndIn(page, field, name);
  await page.keyboard.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "detached" });
  await field.click();
  await option(page, name).waitFor();
  await outAndIn(page, field, name);
};
/** Chooses someone whom the first entries do not show; `first` is one of those, and the list goes back to them. */
const searchFor = async (page: Page, field: Locator, name: string, first: string) => {
  await field.fill(name);
  await option(page, name).click();
  await option(page, first).waitFor();
  // half a second long a press in the place of the row just taken still means that one
  await page.waitForTimeout(550);
};
const contact = directory[250]!;

for (const view of [desktop, phone]) {
  test(`${view.width} px: whoever is taken out of a new chat can be chosen again, and the chat has exactly those the field shows`, async () => {
    const robot = { id: id("c", 1), name: "Lagerbot", kind: "agent" as const };
    harness.addServiceAccount(robot);
    const { page, dialog, people, startChat, errors, close } = await open(view, { contact });
    try {
      // filled in by the page that opened the dialog, among the first entries, found by a search
      expect(await people.getAttribute("placeholder")).toBe(contact.name);
      await people.click();
      await option(page, contact.name).waitFor();
      await changesMind(page, people, contact.name);
      await option(page, "Ben Albers").click();
      await changesMind(page, people, "Ben Albers");
      for (const name of ["Emma Hansen", "Team Vertrieb", robot.name]) {
        await searchFor(page, people, name, "Ada Albers");
        await changesMind(page, people, name);
      }
      await shoot(page, `again-${view.width}`);
      // and one who is taken out for good
      await option(page, "Ben Albers").click();
      const shown = ((await people.getAttribute("placeholder")) ?? "").split(", ");
      expect(shown.toSorted()).toEqual([contact.name, "Emma Hansen", "Team Vertrieb", robot.name].toSorted());
      await page.keyboard.press("Escape");
      await page.getByRole("listbox").waitFor({ state: "detached" });
      const body = await created(page, dialog, () => startChat.click());
      const members = new Map<string, unknown>([
        ...directory.map((person) => [person.name, { type: "user", userId: person.id }] as const),
        ...groups.map((group) => [group.name, { type: "group", groupId: group.id }] as const),
        [robot.name, { type: "service_account", serviceAccountId: robot.id }],
      ]);
      // the field shows the newest first, the request keeps the order of choice
      expect(body.members).toEqual(shown.toReversed().map((name) => members.get(name)));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`${view.width} px: whoever is taken out of "Who finds it?" can be chosen again, and the channel is offered to exactly those`, async () => {
    const far = { id: id("b", 9), name: "Team Zentrale", size: 20 };
    harness.addGroup(far);
    const { page, dialog, channel, audience, name, about, createChannel, t, errors, close } = await open(view);
    try {
      // a directory whose first entries leave this group out
      await page.route("**/api/accounts/entities*", async (route) => {
        const answer = await route.fetch();
        const body: { items: { group?: { id: string } }[] } = await answer.json();
        const all = new URL(route.request().url()).searchParams.get("search");
        await route.fulfill({ response: answer, json: { ...body, items: body.items.filter((item) => all || item.group?.id !== far.id) } });
      });
      await channel.check();
      await audience.click();
      for (const each of [t.everyone, "Team Einkauf"]) {
        await option(page, each).click();
        await changesMind(page, audience, each);
      }
      await option(page, t.everyone).click();
      await searchFor(page, audience, far.name, t.everyone);
      await changesMind(page, audience, far.name);
      expect(await audience.getAttribute("placeholder")).toBe(`${far.name}, Team Einkauf`);
      await page.keyboard.press("Escape");
      await page.getByRole("listbox").waitFor({ state: "detached" });
      await name.fill("Neues Lager");
      await about.fill("Alles zum Umzug");
      await page.waitForFunction(
        (label) =>
          [...document.querySelectorAll("button")].some(
            (button) => button.textContent?.includes(label) && button.getAttribute("aria-disabled") !== "true",
          ),
        t.createChannel,
      );
      const body = await created(page, dialog, () => createChannel.click());
      expect(body.discovery.map((entry: { principal: unknown }) => entry.principal)).toEqual([
        { type: "group", groupId: groups[0]!.id },
        { type: "group", groupId: far.id },
      ]);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);
}

test("a guest who contacts somebody can take them out and choose them again", async () => {
  // a guest finds only people they already share a chat with
  harness.addChat({ members: [contact, tobias], name: "Mit Kontakt", count: 1, end: harness.now() });
  const { page, dialog, people, startChat, errors, close } = await open(phone, { guest: true, contact });
  try {
    expect(await people.getAttribute("placeholder")).toBe(contact.name);
    await people.click();
    await option(page, contact.name).waitFor();
    await changesMind(page, people, contact.name);
    await page.keyboard.press("Escape");
    await page.getByRole("listbox").waitFor({ state: "detached" });
    const body = await created(page, dialog, () => startChat.click());
    expect(body.members).toEqual([{ type: "user", userId: contact.id }]);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("390 px: with ten people chosen, the name just taken can be read in the field", async () => {
  const { page, dialog, people, startChat, errors, close } = await open(phone, { contact });
  try {
    const field = async () => (await people.getAttribute("placeholder")) ?? "";
    /** The name leads the line and stands whole in what the field shows of it. */
    const reads = async (name: string) => {
      await page.waitForFunction(
        (words) => [...document.querySelectorAll("input")].some((input) => input.placeholder.split(", ")[0] === words),
        name,
      );
      await settled(page);
      expect((await field()).split(", ")[0]).toBe(name);
      const { needs, has, moved } = await people.evaluate((input, words) => {
        if (!(input instanceof HTMLInputElement)) throw new Error("no text input");
        const style = getComputedStyle(input);
        const probe = document.createElement("span");
        Object.assign(probe.style, { position: "fixed", whiteSpace: "pre", font: style.font, letterSpacing: style.letterSpacing });
        probe.textContent = words;
        input.parentElement!.append(probe);
        const needs = probe.getBoundingClientRect().width;
        probe.remove();
        const has = input.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
        return { needs, has, moved: input.scrollLeft };
      }, name);
      expect(needs).toBeGreaterThan(0);
      expect(needs).toBeLessThan(has);
      expect(moved).toBe(0);
    };
    const rows = () =>
      page
        .getByRole("option")
        .evaluateAll((all) =>
          all.filter((row) => row.checkVisibility({ visibilityProperty: true })).map((row) => row.getAttribute("aria-label")),
        );
    // the dialog opens with one person already in the field
    await reads(contact.name);
    const chosen = [contact.name];
    await people.click();
    await option(page, "Ada Albers").waitFor();
    const start = await rows();
    expect(start[0]).toBe(contact.name);
    // four from the first entries: nothing in the list changes its place
    for (const name of ["Ada Albers", "Ben Albers", "Clara Albers", "David Albers"]) {
      await option(page, name).click();
      chosen.push(name);
      await reads(name);
      expect(await rows()).toEqual(start);
    }
    // five by a search: after each, the list begins with the chosen ones in the order of the field
    for (const name of ["Greta Jansen 3", "Hugo Ebert", "Clara Dietz 2", "Ida Ihde", "Jan Franke 3"]) {
      await searchFor(page, people, name, "Ada Albers");
      chosen.push(name);
      await reads(name);
      expect((await rows()).slice(0, chosen.length)).toEqual(chosen.toReversed());
    }
    expect(chosen.length).toBe(10);
    await shoot(page, "ten-open-390");
    // taken out and chosen again they are the newest, and their row stays where it is
    const before = await rows();
    await outAndIn(page, people, "Clara Albers");
    expect(await rows()).toEqual(before);
    chosen.push(...chosen.splice(chosen.indexOf("Clara Albers"), 1));
    await reads("Clara Albers");
    await page.keyboard.press("Escape");
    await page.getByRole("listbox").waitFor({ state: "detached" });
    await reads("Clara Albers");
    await shoot(page, "ten-chosen-390");
    expect(await field()).toBe(chosen.toReversed().join(", "));
    const heard = await people.evaluate((input) =>
      (input.getAttribute("aria-describedby") ?? "").split(" ").map((part) => document.getElementById(part)?.textContent?.trim()),
    );
    expect(heard).toContain(`10 ausgewählt ${chosen.toReversed().join(", ")}`);
    await people.click();
    await option(page, "Ada Albers").waitFor();
    expect((await rows()).slice(0, 10)).toEqual(chosen.toReversed());
    await page.keyboard.press("Escape");
    await page.getByRole("listbox").waitFor({ state: "detached" });
    // the request keeps the order in which they were chosen
    const body = await created(page, dialog, () => startChat.click());
    expect(body.members).toEqual(chosen.map((name) => ({ type: "user", userId: directory.find((person) => person.name === name)!.id })));
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

/**
 * Searches each name and presses its row twice in the same place, with the pauses of a double click, while the directory
 * answers at once, soon and late.
 */
const doubleClicks = async (page: Page, view: View, field: Locator, names: readonly string[], first: string) => {
  let late = 0;
  await page.route("**/api/accounts/entities*", async (route) => {
    if (late && !new URL(route.request().url()).searchParams.get("search")) await new Promise((done) => setTimeout(done, late));
    await route.fallback();
  });
  await field.click();
  await option(page, first).waitFor();
  for (const [index, name] of names.entries()) {
    late = [0, 40, 400][Math.floor(index / 4)]!;
    await field.fill(name);
    await option(page, first).waitFor({ state: "detached" });
    await option(page, name).waitFor();
    await settled(page);
    const { x, y, width, height } = (await option(page, name).boundingBox())!;
    const press = async (count = 1) => {
      const at = [x + width / 2, y + height / 2] as const;
      if (view.width < 600) return page.touchscreen.tap(...at);
      await page.mouse.move(...at);
      // the browser of a real mouse counts the second click of a double click
      await page.mouse.down({ clickCount: count });
      await page.mouse.up({ clickCount: count });
    };
    await press();
    const pause = [0, 80, 150, 300][index % 4]!;
    if (pause) await page.waitForTimeout(pause);
    await press(2);
    await option(page, first).waitFor();
    expect(await field.getAttribute("placeholder")).toBe(
      names
        .slice(0, index + 1)
        .toReversed()
        .join(", "),
    );
  }
  await page.keyboard.press("Escape");
  await page.getByRole("listbox").waitFor({ state: "detached" });
};

for (const view of [desktop, phone]) {
  test(`${view.width} px: a double click on a person found adds them once and nobody else to the new chat`, async () => {
    const { page, dialog, people, startChat, errors, close } = await open(view);
    try {
      // others at each width: a chat with exactly the same people would be found instead
      const from = view === desktop ? 120 : 140;
      const found = directory.slice(from, from + 12);
      await doubleClicks(
        page,
        view,
        people,
        found.map((person) => person.name),
        "Ada Albers",
      );
      const body = await created(page, dialog, () => startChat.click());
      expect(body.members).toEqual(found.map((person) => ({ type: "user", userId: person.id })));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`${view.width} px: a double click on a group found offers the channel to it alone`, async () => {
    const halls = Array.from({ length: 12 }, (_, index) => ({ id: id("d", index + 1), name: `Halle ${index + 11}`, size: 5 }));
    for (const hall of halls) harness.addGroup(hall);
    const { page, dialog, channel, audience, name, about, createChannel, t, errors, close } = await open(view);
    try {
      await channel.check();
      await doubleClicks(
        page,
        view,
        audience,
        halls.map((hall) => hall.name),
        t.everyone,
      );
      await name.fill("Hallen");
      await about.fill("Alles aus den Hallen");
      await page.waitForFunction(
        (label) =>
          [...document.querySelectorAll("button")].some(
            (button) => button.textContent?.includes(label) && button.getAttribute("aria-disabled") !== "true",
          ),
        t.createChannel,
      );
      const body = await created(page, dialog, () => createChannel.click());
      expect(body.discovery.map((entry: { principal: unknown }) => entry.principal)).toEqual(
        halls.map((hall) => ({ type: "group", groupId: hall.id })),
      );
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);
}

// Review of #7152: a press that chose nobody put a person into the chat, because the list changed while it lasted.
test("only who was chosen gets into the chat, also when the directory answers during a press", async () => {
  const { page, dialog, people, startChat, errors, close } = await open(desktop);
  try {
    await page.route("**/api/accounts/entities*", async (route) => {
      await new Promise((done) => setTimeout(done, 60));
      await route.fallback();
    });
    /** Searches for a given name, presses down on one of those found and types on; returns with the answer, still pressed. */
    const pressed = async (first: string, last: string, down: () => Promise<void>) => {
      const name = `${first} ${last}`;
      await people.fill(first);
      await option(page, `${first} Albers`).waitFor();
      await option(page, "Ada Albers").waitFor({ state: "detached" });
      await settled(page);
      const row = option(page, name);
      await row.scrollIntoViewIfNeeded();
      const { x, y, width, height } = (await row.boundingBox())!;
      await page.mouse.move(x + width / 2, y + height / 2);
      const answered = page.waitForResponse((response) => new URL(response.url()).searchParams.get("search") === name);
      await down();
      await people.pressSequentially(` ${last}`);
      await answered;
      await settled(page);
    };
    const holds = async () => ((await people.getAttribute("placeholder")) ?? "").split(", ");
    await people.click();
    await option(page, "Clara Albers").click();
    for (const button of ["right", "middle"] as const) {
      await pressed("Emma", "Hansen", () => page.mouse.down({ button }));
      await page.mouse.up({ button });
      await settled(page);
      expect(await holds()).toEqual(["Clara Albers"]);
    }
    // the press that the list waits for
    await pressed("Greta", "Dietz", () => page.mouse.down());
    await page.mouse.up();
    await option(page, "Ada Albers").waitFor();
    expect(await holds()).toEqual(["Greta Dietz", "Clara Albers"]);
    await page.keyboard.press("Escape");
    await page.getByRole("listbox").waitFor({ state: "detached" });
    const body = await created(page, dialog, () => startChat.click());
    const ids = ["Clara Albers", "Greta Dietz"].map((name) => directory.find((person) => person.name === name)!.id);
    expect(body.members).toEqual(ids.map((userId) => ({ type: "user", userId })));
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

// Review of #7152: the row under a resting mouse was marked, and a second Enter put that person into the chat. A browser
// tells of such a mouse only now and then, so the test does it.
for (const view of [desktop, phone])
  test(`${view.width} px: whoever is only under the mouse does not get into the chat, and a click without a press counts`, async () => {
    const { page, dialog, people, startChat, errors, close } = await open(view, { mouse: true });
    try {
      await people.click();
      const fifth = page.getByRole("option").nth(4);
      await fifth.waitFor();
      await settled(page);
      const { x, y, width, height } = (await fifth.boundingBox())!;
      const at = { x: x + width / 2, y: y + height / 2 };
      const marked = page.locator('[role="option"][data-highlighted]');
      // others at each width: a chat with exactly the same people would be found instead
      const floor = view === desktop ? 3 : 2;
      const ways: [name: string, before: () => Promise<void>, beside: () => Promise<void>][] = [
        [`Ben Conrad ${floor}`, async () => {}, async () => {}],
        [`Clara Dietz ${floor}`, () => page.mouse.wheel(0, -40), async () => {}],
        [`David Ebert ${floor}`, () => page.mouse.wheel(0, 40), async () => {}],
        [`Emma Franke ${floor}`, async () => {}, () => page.mouse.move(at.x + 5, at.y + 2)],
        [`Finn Gerlach ${floor}`, () => page.mouse.move(at.x + 3, at.y - 2), async () => {}],
      ];
      const taken: string[] = [];
      for (const [name, before, beside] of ways) {
        await page.mouse.move(at.x, at.y);
        await before();
        await people.fill(name);
        await option(page, "Ada Albers").waitFor({ state: "detached" });
        await option(page, name).waitFor();
        await settled(page);
        await beside();
        await page.keyboard.press("Enter");
        taken.push(name);
        await option(page, "Ada Albers").waitFor();
        await settled(page);
        const under = await page.evaluate(({ x: clientX, y: clientY }) => {
          const row = document.elementFromPoint(clientX, clientY)?.closest('[role="option"]');
          row?.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", clientX, clientY }));
          return row?.getAttribute("aria-label");
        }, at);
        expect(under).toBeTruthy();
        expect(await visibleCount(marked)).toBe(0);
        await page.keyboard.press("Enter");
        expect(await people.getAttribute("placeholder")).toBe(taken.toReversed().join(", "));
      }
      // as voice control or a screen reader does it
      await option(page, "Ada Albers").evaluate((row) => {
        if (row instanceof HTMLElement) row.click();
      });
      taken.push("Ada Albers");
      expect(await people.getAttribute("placeholder")).toBe(taken.toReversed().join(", "));
      await page.keyboard.press("Escape");
      await page.getByRole("listbox").waitFor({ state: "detached" });
      const body = await created(page, dialog, () => startChat.click());
      const ids = taken.map((name) => directory.find((person) => person.name === name)!.id);
      expect(body.members).toEqual(ids.map((userId) => ({ type: "user", userId })));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);
