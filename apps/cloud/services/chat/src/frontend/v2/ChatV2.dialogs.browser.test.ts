import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../../packages/ui/test/dialog-small-window";
import { nora, pinPageClock, startChatHarness, tobias, viewer } from "../ChatWorkspace.browser-fixture";
import { chatShellPage } from "../ChatWorkspace.shell-fixture";

// Chat's dialogs on @k2b/ui v2 inside Cloud's real shell: a new chat or channel, adding people, a channel's audience,
// a new thread, editing and deleting a message, the chat's details and leaving it. Deleting and leaving ask v2's
// question; the notifications of a chat stand in a dialog that saves each choice at once; the last manager chooses a successor in a dialog; a failed request keeps its dialog with the reason and a
// retry. With CLOUD_CHAT_V2_SHOTS set to a folder, the test also leaves its pictures there.
const shots = process.env.CLOUD_CHAT_V2_SHOTS;

let harness: Awaited<ReturnType<typeof startChatHarness>>;
let shell: Awaited<ReturnType<typeof chatShellPage>>;
let browser: Browser;

const lena = { id: "44444444-4444-4444-8444-444444444444", name: "Lena Hoffmann" };
const jonas = { id: "55555555-5555-4555-8555-555555555555", name: "Jonas Keller" };
const mira = { id: "77777777-7777-4777-8777-777777777777", name: "Mira Schulz" };
const studio = { id: "66666666-6666-4666-8666-666666666666", name: "Studio group", size: 7 };

const propsFor = (path: string) => {
  const url = new URL(path, "https://chat.test");
  return harness.props({
    chat: /\/c\/([^/]+)/.exec(url.pathname)?.[1],
    panel: url.searchParams.get("panel") === "info" ? "info" : undefined,
  });
};

beforeAll(async () => {
  shell = await chatShellPage(
    (request) => {
      const url = new URL(request.url);
      return propsFor(url.pathname + url.search);
    },
    { ui: "v2" },
  );
  harness = await startChatHarness({ renderPage: shell.render });
  harness.addPerson(lena);
  harness.addPerson(jonas);
  harness.addPerson(mira);
  harness.addGroup(studio);
  browser = await launchBrowser({ serveShellCatalog: true });
  void viewer;
}, 240_000);
afterAll(async () => {
  await browser?.close();
  harness?.stop();
  shell?.stop();
});

const load = async (path: string, width: number, height: number) => {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, colorScheme: "light" });
  await context.addInitScript(pinPageClock, harness.now().getTime() + 60_000);
  await context.addCookies([{ url: harness.url, name: "theme", value: "light" }]);
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = pageErrors(page);
  await page.goto(new URL(path, harness.url).href);
  await settled(page);
  await page.evaluate(
    ({ props }) => {
      document.getElementById("root")!.replaceChildren();
      return window.mountChat(props, "en", "v2");
    },
    { props: propsFor(path) },
  );
  await settled(page);
  return { page, errors, close: () => context.close() };
};

const shoot = async (page: Page, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

/** The info pane's "…", whose entries are the chat's own deeds. */
const infoMenu = async (page: Page, entry: string) => {
  const info = page.locator('[data-k2-part="Pane"][aria-label="Chat info"]');
  await info.waitFor();
  await info.locator('[data-slot="head"] button[aria-haspopup="menu"]').first().click();
  // on the phone the menu is a sheet that slides in, and the head's "…" draws its entries again once the bar has
  // measured what it folds: the entry is pressed once the page is still
  await page.getByRole("menuitem", { name: entry, exact: true }).waitFor();
  await settled(page);
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
};

const memberOf = (chat: string, userId: string) =>
  harness.members(chat).find((member) => member.principal.type === "user" && member.principal.userId === userId);

const messageMenu = async (page: Page, text: string, entry: string) => {
  const row = page.locator(".k2b-message-row", { hasText: text });
  await row.hover();
  await row.getByRole("button", { name: "Message actions", exact: true }).click();
  await page.getByRole("menuitem", { name: entry, exact: true }).click();
};

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`a new thread is a v2 dialog that keeps the v2 rules, and Enter creates it, at ${width} px`, async () => {
    const chat = harness.addChat({ members: [tobias, lena], name: `Projekt ${width}`, count: 3, end: harness.now() });
    const { page, errors, close } = await load(`/app/chat/c/${chat}?panel=info`, width, height);
    try {
      await infoMenu(page, "New thread");
      const dialog = page.getByRole("dialog", { name: `New thread in Projekt ${width}` });
      await dialog.waitFor();
      expect(await dialog.getAttribute("data-k2-part")).toBe("Dialog");
      const layout = await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      await shoot(page, `20-dialog-thread-light-${width}`);
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Angebot");
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "hidden" });
      await page.waitForURL(new RegExp(`/app/chat/c/${chat}/t/`));
      // the dialog's own host leaves the page once it has closed
      await page.waitForFunction(() => !document.querySelector('[data-k2-part="Dialog"]'));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

test("an edit that fails keeps the dialog with the reason, and its retry saves the same attempt", async () => {
  const chat = harness.addChat({ members: [nora], name: "Bearbeiten", count: 0, end: harness.now() });
  harness.receive(chat, viewer, "The meeting starts at nine.");
  const { page, errors, close } = await load(`/app/chat/c/${chat}`, 1440, 900);
  try {
    await messageMenu(page, "The meeting starts", "Edit message");
    const dialog = page.getByRole("dialog", { name: "Edit message" });
    const field = dialog.getByRole("textbox", { name: "Message", exact: true });
    await field.fill("The meeting starts at ten.");
    harness.failMutations();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await dialog.getByRole("alert").waitFor();
    await shoot(page, "21-dialog-edit-failed-light-1440");
    expect(await field.inputValue()).toBe("The meeting starts at ten.");
    await dialog.getByRole("button", { name: "Try again", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.locator(".k2b-message-row__edited").waitFor();
    expect(await page.locator(".k2b-message-row", { hasText: "The meeting starts at ten." }).count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("deleting asks v2's question: no keeps the message, yes deletes it, and a failure offers a retry", async () => {
  const chat = harness.addChat({ members: [nora], name: "Löschen", count: 0, end: harness.now() });
  harness.receive(chat, viewer, "Please ignore this one.");
  const { page, errors, close } = await load(`/app/chat/c/${chat}`, 1440, 900);
  try {
    await messageMenu(page, "Please ignore", "Delete message");
    const question = page.getByRole("alertdialog", { name: "Delete message" });
    await question.waitFor();
    await shoot(page, "22-confirm-delete-light-1440");
    await question.getByRole("button", { name: "Cancel", exact: true }).click();
    await question.waitFor({ state: "hidden" });
    expect(await page.getByText("Please ignore this one.", { exact: true }).count()).toBe(1);

    harness.failMutations();
    await messageMenu(page, "Please ignore", "Delete message");
    await question.getByRole("button", { name: "Delete message", exact: true }).click();
    const failed = page.getByRole("dialog", { name: "Delete message" });
    await failed.getByRole("alert").waitFor();
    await failed.getByRole("button", { name: "Try again", exact: true }).click();
    await failed.waitFor({ state: "hidden" });
    await page.locator(".k2b-message-row [data-deleted]").waitFor();
    expect(await page.getByText("Please ignore this one.", { exact: true }).count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("the chat's details save from a v2 dialog", async () => {
  const chat = harness.addChat({ members: [tobias, lena], name: "Alter Name", count: 2, end: harness.now() });
  const { page, errors, close } = await load(`/app/chat/c/${chat}?panel=info`, 1440, 900);
  try {
    await infoMenu(page, "Edit details");
    const dialog = page.getByRole("dialog", { name: "Chat details" });
    const name = dialog.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Neuer Name");
    await dialog.getByRole("textbox", { name: "Purpose", exact: true }).fill("Where the new name lives.");
    const icon = dialog.getByRole("button", { name: /^Icon / });
    await icon.click();
    const picker = page.getByRole("dialog", { name: "Pick an icon..." });
    await picker.getByRole("searchbox", { name: "Search", exact: true }).fill("Archive");
    await picker.getByRole("gridcell", { name: "Archive", exact: true }).click();
    expect(await icon.innerText()).toContain("Archive");
    await dialog.waitFor();
    const layout = await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' });
    expect(layout.problems).toEqual([]);
    await shoot(page, "23-dialog-details-light-1440");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    const conversation = harness.props({ chat }).open!.conversation;
    expect({ name: conversation.name, purpose: conversation.purpose, icon: conversation.icon }).toEqual({
      name: "Neuer Name",
      purpose: "Where the new name lives.",
      icon: "ti ti-archive",
    });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

test("a member who is no manager leaves after v2's question", async () => {
  const chat = harness.addChat({ members: [tobias, lena], name: "Verlassen", count: 2, end: harness.now(), permission: "write" });
  const { page, errors, close } = await load(`/app/chat/c/${chat}?panel=info`, 1440, 900);
  try {
    await infoMenu(page, "Leave chat");
    const question = page.getByRole("alertdialog", { name: "Leave this chat?" });
    await question.waitFor();
    expect(await page.getByRole("dialog").count()).toBe(0);
    const left = page.waitForResponse((response) => response.url().endsWith(`/conversations/${chat}/leave`));
    await question.getByRole("button", { name: "Leave chat", exact: true }).click();
    await question.waitFor({ state: "hidden" });
    const response = await left;
    expect({ status: response.status(), body: response.request().postDataJSON() }).toEqual({ status: 200, body: {} });
    expect(errors).toEqual([]);
  } finally {
    await close();
  }
}, 60_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`the last manager chooses a successor in a v2 dialog before leaving, at ${width} px`, async () => {
    const chat = harness.addChat({ members: [tobias, lena], name: `Übergabe ${width}`, count: 2, end: harness.now() });
    const { page, errors, close } = await load(`/app/chat/c/${chat}?panel=info`, width, height);
    try {
      await infoMenu(page, "Leave chat");
      const dialog = page.getByRole("dialog", { name: "Leave this chat?" });
      const candidate = dialog.locator('[data-k2-part="Row"]', { hasText: lena.name });
      await candidate.waitFor();
      const leave = dialog.getByRole("button", { name: "Leave chat", exact: true });
      expect(await leave.isDisabled()).toBe(true);
      await candidate.locator("a, button").first().click();
      await dialog.getByText(`${lena.name} manages the chat after you.`).waitFor();
      const layout = await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      await shoot(page, `24-dialog-successor-light-${width}`);
      const successor = memberOf(chat, lena.id)!.accessId;
      const left = page.waitForResponse((response) => response.url().endsWith(`/conversations/${chat}/leave`));
      await leave.click();
      const response = await left;
      expect({ status: response.status(), body: response.request().postDataJSON() }).toEqual({ status: 200, body: { successor } });
      await dialog.waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

/** On a phone a message's menu opens on a held finger: Playwright taps only as a whole, so the pointer is held here. */
const holdMessage = async (page: Page, text: string) => {
  const bubble = page.locator(".k2b-message-row", { hasText: text }).locator(".k2b-message-row__text");
  await bubble.scrollIntoViewIfNeeded();
  await settled(page);
  const box = (await bubble.boundingBox())!;
  const point = { x: box.x + 8, y: box.y + box.height / 2 };
  await page.evaluate(async (point) => {
    const target = document.elementFromPoint(point.x, point.y)!;
    const init: PointerEventInit = {
      pointerType: "touch",
      isPrimary: true,
      pointerId: 1,
      bubbles: true,
      cancelable: true,
      clientX: point.x,
      clientY: point.y,
    };
    target.dispatchEvent(new PointerEvent("pointerdown", init));
    await new Promise((resolve) => setTimeout(resolve, 650));
    target.dispatchEvent(new PointerEvent("pointerup", init));
  }, point);
};

// The dialogs as a person sees them, at both widths, each held to v2's layout rules: editing a message, the chat's
// details, the question before leaving, and the toast when a dialog's chunk does not load.
/** The head's New chat (on the phone its round button). */
const newChat = async (page: Page) => {
  await page.getByRole("button", { name: "New chat", exact: true }).filter({ visible: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New chat" });
  await dialog.waitFor();
  return dialog;
};

/** A full account picks people with the platform's v2 picker: "Add" opens its search, an option takes the person. */
const pick = async (page: Page, dialog: ReturnType<Page["getByRole"]>, name: string) => {
  // the picker's "Add" opens its search (the dialog's own "Add" button saves)
  await dialog.locator('button[aria-haspopup="dialog"]', { hasText: "Add" }).click();
  const search = page.getByRole("searchbox", { name: "Search People", exact: true });
  await search.waitFor();
  await search.fill(name);
  await page.getByRole("option", { name }).first().click();
  // the search stays open for the next person; Escape closes it and leaves the dialog
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });
};

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`the edit, details and leave dialogs and the failed load keep v2's rules at ${width} px`, async () => {
    const chat = harness.addChat({
      members: [tobias, lena],
      name: `Werkstatt ${width}`,
      count: 2,
      end: harness.now(),
      permission: "write",
    });
    harness.receive(chat, viewer, "The delivery comes on Thursday.");
    const { page, errors, close } = await load(`/app/chat/c/${chat}`, width, height);
    try {
      const rules = async (root: string) => {
        const layout = await measureV2Layout(page, { root });
        expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      };
      // edit a message
      if (width < 1024) {
        await holdMessage(page, "The delivery comes");
        await page.getByRole("menuitem", { name: "Edit message", exact: true }).click();
      } else await messageMenu(page, "The delivery comes", "Edit message");
      const edit = page.getByRole("dialog", { name: "Edit message" });
      await edit.waitFor();
      await settled(page);
      await rules('[data-k2-part="Dialog"]');
      await shoot(page, `25-dialog-edit-light-${width}`);
      await page.keyboard.press("Escape");
      await edit.waitFor({ state: "hidden" });
      // the chat's details and leaving it, from the info's "…"
      await page.goto(new URL(`/app/chat/c/${chat}?panel=info`, harness.url).href);
      await settled(page);
      await page.evaluate(
        ({ props }) => {
          document.getElementById("root")!.replaceChildren();
          return window.mountChat(props, "en", "v2");
        },
        { props: propsFor(`/app/chat/c/${chat}?panel=info`) },
      );
      await settled(page);
      await infoMenu(page, "Edit details");
      const details = page.getByRole("dialog", { name: "Chat details" });
      await details.waitFor();
      await settled(page);
      await rules('[data-k2-part="Dialog"]');
      await shoot(page, `26-dialog-details-light-${width}`);
      await page.keyboard.press("Escape");
      await details.waitFor({ state: "hidden" });
      await infoMenu(page, "Leave chat");
      const leave = page.getByRole("alertdialog", { name: "Leave this chat?" });
      await leave.waitFor();
      await settled(page);
      await rules('[role="alertdialog"]');
      await shoot(page, `27-confirm-leave-light-${width}`);
      await leave.getByRole("button", { name: "Cancel", exact: true }).click();
      await leave.waitFor({ state: "hidden" });
      // a dialog whose chunk does not load: a toast with a title says so, and nothing opens. A fresh page, since this
      // one already holds the chunk; the scripts after its first view do not load.
      await page.goto(new URL(`/app/chat/c/${chat}?panel=info`, harness.url).href);
      await settled(page);
      await page.evaluate(
        ({ props }) => {
          document.getElementById("root")!.replaceChildren();
          return window.mountChat(props, "en", "v2");
        },
        { props: propsFor(`/app/chat/c/${chat}?panel=info`) },
      );
      await settled(page);
      // Only the dialogs' chunk fails: the page's other parts load their code on demand too (the info, and the chunks
      // its code asks for), and a cut of every script reached them in WebKit, whose toast then covered the head (#4635).
      await page.route("**/ChatDialogsV2-*.js", (route) => route.abort());
      await infoMenu(page, "Edit details");
      await page.getByText("Not opened", { exact: true }).waitFor();
      await page.getByText("This window could not be loaded. Try again.", { exact: true }).waitFor();
      expect(await page.getByRole("dialog", { name: "Chat details" }).count()).toBe(0);
      // the dialog's own toast, never the one of a part of the page that could not load
      expect(await page.getByText("Part of this page could not load", { exact: false }).count()).toBe(0);
      await settled(page);
      await shoot(page, `28-toast-dialog-failed-light-${width}`);
      expect(
        errors.filter(
          (error) =>
            !/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(
              error,
            ),
        ),
      ).toEqual([]);
    } finally {
      await close();
    }
  }, 90_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`a new chat with chosen people starts from a v2 dialog that keeps the v2 rules, at ${width} px`, async () => {
    // one person per width: the second chat with the same person would offer the first one instead
    const person = width === 1440 ? jonas : tobias;
    const { page, errors, close } = await load("/app/chat", width, height);
    try {
      const dialog = await newChat(page);
      await pick(page, dialog, person.name);
      // the chosen person stands as a chip of the platform's picker
      await dialog.locator('[data-k2-part="Chip"]', { hasText: person.name }).waitFor();
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(`Neu ${width}`);
      const layout = await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      await shoot(page, `30-dialog-new-chat-light-${width}`);
      await dialog.getByRole("button", { name: "Start chat", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForURL(/\/app\/chat\/c\/[^/?]+$/);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`a new chat with the same people offers the chat that exists, and Open existing opens it, at ${width} px`, async () => {
    // one person per width: each width finds exactly its own chat
    const person = width === 1440 ? lena : mira;
    const existing = harness.addChat({ members: [person], count: 2, end: harness.now() });
    const { page, errors, close } = await load("/app/chat", width, height);
    try {
      const dialog = await newChat(page);
      await pick(page, dialog, person.name);
      await dialog.getByRole("button", { name: "Start chat", exact: true }).click();
      await dialog.getByText("You already have a chat with these people.").waitFor();
      // the choice between chat and channel gives way to the found chats
      expect(await dialog.getByRole("radio").count()).toBe(0);
      const layout = await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      await shoot(page, `31-dialog-existing-chat-light-${width}`);
      await dialog.getByRole("button", { name: "Open existing", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.waitForURL(new RegExp(`/app/chat/c/${existing}`));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`a new channel takes its audience from a group and the signed-in people, with the level of each, at ${width} px`, async () => {
    const { page, errors, close } = await load("/app/chat", width, height);
    try {
      const dialog = await newChat(page);
      await dialog.getByRole("radio", { name: "Channel" }).check();
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(`Studio news ${width}`);
      await dialog.getByRole("textbox", { name: "Purpose", exact: true }).fill("News for the studio");
      await dialog.getByRole("searchbox", { name: "Find a directory group" }).fill("Studio");
      const found = dialog.getByRole("list", { name: "Find a directory group" }).locator('[data-k2-part="Row"]', { hasText: studio.name });
      await found.getByRole("button", { name: "Add" }).click();
      const audience = dialog.getByRole("list", { name: "Discoverable by" });
      const entry = audience.locator('[data-k2-part="Row"]', { hasText: studio.name });
      await entry.getByText("Write", { exact: true }).waitFor();
      // the audience is counted anew after each change, on a line that keeps its height: the dialog stays where it is
      const counted = dialog.getByText("42 accounts can find this channel.");
      await counted.waitFor();
      await settled(page);
      const places = await dialog.getByRole("button", { name: "New channel", exact: true }).evaluateHandle((button) => {
        const seen = new Set<number>();
        const look = () => {
          if (!button.isConnected) return;
          seen.add(Math.round(button.getBoundingClientRect().y));
          requestAnimationFrame(look);
        };
        look();
        return seen;
      });
      // the level of one entry changes in its menu; on the phone the menu is a sheet that slides in
      await entry.getByRole("button", { name: `Permission after joining: ${studio.name}` }).click();
      const menu = page.getByRole("menu");
      await menu.getByRole("menuitemradio", { name: "Read" }).waitFor();
      await settled(page);
      const recounted = page.waitForResponse((response) => response.url().endsWith("/api/chat/channels/preview"));
      await menu.getByRole("menuitemradio", { name: "Read" }).click();
      // the menu stands in the row and has a "Read" of its own: once it has left the page, the row says it
      await menu.waitFor({ state: "detached" });
      await entry.getByText("Read", { exact: true }).waitFor();
      await recounted;
      await counted.waitFor();
      expect(await places.evaluate((seen) => seen.size)).toBe(1);
      await settled(page);
      const layout = await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      await shoot(page, `32-dialog-new-channel-light-${width}`);
      const created = page.waitForResponse(
        (response) => response.url().endsWith("/api/chat/conversations") && response.request().method() === "POST",
      );
      await dialog.getByRole("button", { name: "New channel", exact: true }).click();
      const body = (await created).request().postDataJSON();
      expect(body.discovery).toEqual([{ principal: { type: "group", groupId: studio.id }, permission: "read" }]);
      await dialog.waitFor({ state: "hidden" });
      await page.waitForURL(/\/app\/chat\/c\/[^/?]+$/);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`a manager adds people from a v2 dialog that says who joins, at ${width} px`, async () => {
    const chat = harness.addChat({ members: [tobias, lena], name: `Zuwachs ${width}`, count: 2, end: harness.now() });
    const { page, errors, close } = await load(`/app/chat/c/${chat}?panel=info`, width, height);
    try {
      const info = page.locator('[data-k2-part="Pane"][aria-label="Chat info"]');
      await info.getByRole("button", { name: "Add people", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Add people" });
      await pick(page, dialog, jonas.name);
      await dialog.getByText("1 person joins and can read the whole chat history.").waitFor();
      const layout = await measureV2Layout(page, { root: '[data-k2-part="Dialog"]' });
      expect({ width, problems: layout.problems }).toEqual({ width, problems: [] });
      await shoot(page, `33-dialog-add-people-light-${width}`);
      // the dialog's own "Add" saves; the picker's "Add" only opens its search
      await dialog.locator('button[data-variant="primary"]', { hasText: "Add" }).click();
      await dialog.waitFor({ state: "hidden" });
      expect(memberOf(chat, jonas.id)?.permission).toBe("write");
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

/** The dialog about the chat's notifications, opened from its row in the info. */
const openNotifications = async (page: Page) => {
  const info = page.locator('[data-k2-part="Pane"][aria-label="Chat info"]');
  await info.getByRole("button", { name: /^Change/ }).click();
  const dialog = page.getByRole("dialog", { name: "Notifications" });
  await dialog.waitFor();
  await settled(page);
  return dialog;
};

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`at ${width} px each choice of notifications saves what it saved before, and nothing moves`, async () => {
    const chat = harness.addChat({ members: [tobias, lena], name: `Notifications ${width}`, count: 2, end: harness.now() });
    harness.setNotifications(chat, { level: "all", choice: null, until: null, defaultLevel: "all", following: null });
    const written = harness.notificationWrites.length;
    const writes = () => harness.notificationWrites.slice(written);
    const { page, errors, close } = await load(`/app/chat/c/${chat}?panel=info`, width, height);
    try {
      const dialog = await openNotifications(page);
      const all = dialog.getByRole("radio", { name: "All messages" });
      const mentions = dialog.getByRole("radio", { name: "Mentions only" });
      const off = dialog.getByRole("radio", { name: "Off" });
      const howLong = dialog.getByRole("combobox", { name: "For how long?" });
      expect(await all.isChecked()).toBe(true);
      expect(await all.evaluate((input) => input === document.activeElement)).toBe(true);
      const before = await dialogPlaces(dialog);
      await shoot(page, `30-notifications-all-light-${width}`);
      const saves = async (choose: () => Promise<void>) => {
        const answered = page.waitForResponse((response) => response.url().endsWith(`/conversations/${chat}/notifications`));
        await choose();
        expect((await answered).status()).toBe(200);
        expect(await dialogPlaces(dialog)).toEqual(before);
      };
      await saves(() => page.keyboard.press("ArrowRight"));
      expect(await mentions.isChecked()).toBe(true);
      await shoot(page, `31-notifications-mentions-light-${width}`);
      await saves(() => off.check());
      await dialog
        .getByRole("status")
        .getByText(/^Off until /)
        .waitFor();
      expect(await howLong.innerText()).toContain("8 hours");
      expect(await dialogPlaces(dialog)).toEqual(before);
      await shoot(page, `32-notifications-off-light-${width}`);
      for (const duration of ["1 hour", "1 week", "Until I change it", "8 hours"]) {
        await howLong.click();
        await saves(() => page.getByRole("option", { name: duration, exact: true }).click());
      }
      await saves(() => all.check());
      // what the panel of before sent for the same choices
      expect(writes()).toEqual([
        { level: "mentions" },
        { level: "none", for: "8h" },
        { level: "none", for: "1h" },
        { level: "none", for: "1w" },
        { level: "none", for: "forever" },
        { level: "none", for: "8h" },
        { level: "default" },
      ]);
      expect(await inSmallWindow(dialog)).toEqual({ buttons: true, end: true });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);

  test(`at ${width} px a mute that runs keeps its end, and a save that fails keeps the choice and tries again`, async () => {
    const chat = harness.addChat({ members: [tobias, lena], name: `Muted ${width}`, count: 2, end: harness.now() });
    const until = new Date(harness.now().getTime() + 3 * 3_600_000).toISOString();
    harness.setNotifications(chat, { level: "none", choice: "none", until, defaultLevel: "all", following: null });
    const written = harness.notificationWrites.length;
    const writes = () => harness.notificationWrites.slice(written);
    const { page, errors, close } = await load(`/app/chat/c/${chat}?panel=info`, width, height);
    try {
      let dialog = await openNotifications(page);
      const howLong = dialog.getByRole("combobox", { name: "For how long?" });
      expect(await howLong.innerText()).toMatch(/Until .*\d/);
      await shoot(page, `33-notifications-running-light-${width}`);
      await dialog.getByRole("button", { name: "Done", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
      expect(writes()).toEqual([]);
      expect(harness.props({ chat }).open!.conversation.notifications?.until).toBe(until);

      dialog = await openNotifications(page);
      const before = await dialogPlaces(dialog);
      harness.failNotifications(1);
      await dialog.getByRole("radio", { name: "Mentions only" }).check();
      await dialog.getByRole("status").getByText("Not saved.").waitFor();
      expect(await dialog.getByRole("radio", { name: "Mentions only" }).isChecked()).toBe(true);
      expect(await dialogPlaces(dialog)).toEqual(before);
      await shoot(page, `34-notifications-failed-light-${width}`);
      const again = dialog.getByRole("button", { name: "Try again", exact: true });
      // every other answer to a save: the server's own reason, or that it is not known what became of the choice
      const refusals = [
        [400, "Invalid input."],
        [403, "Only members of this chat can change this."],
        [404, "Not found"],
      ] as const;
      await page.route("**/api/chat/conversations/*/notifications", async (route) => {
        const refusal = answers.shift();
        if (refusal === "lost") await route.abort();
        else if (refusal && "code" in refusal)
          await route.fulfill({
            status: refusal.status,
            contentType: "application/problem+json",
            body: JSON.stringify({ type: "about:blank", title: "Request failed", ...refusal, appId: "chat" }),
          });
        else if (refusal) await route.fulfill({ status: refusal[0], json: { message: refusal[1] } });
        else await route.fallback();
      });
      const answers: ("lost" | { status: number; code: string } | (typeof refusals)[number])[] = [];
      for (const refusal of refusals) {
        answers.push(refusal);
        await again.click();
        await dialog.getByRole("status").getByText(`Not saved. ${refusal[1]}`).waitFor();
        expect(await dialogPlaces(dialog)).toEqual(before);
      }
      // the gateway answers for Chat: it got no answer, or it never asked
      for (const [answer, says] of [
        [{ status: 504, code: "upstream_timeout" }, "It is not certain that this was saved."],
        [{ status: 503, code: "maintenance" }, "Not saved. “Off” still applies."],
        [{ status: 503, code: "upstream_connection_closed" }, "It is not certain that this was saved."],
        [{ status: 503, code: "gateway_resource_exhausted" }, "Not saved. “Off” still applies."],
        [{ status: 503, code: "app_unavailable" }, "It is not certain that this was saved."],
        [refusals[0], "Not saved. Invalid input."],
        ["lost", "It is not certain that this was saved."],
      ] as const) {
        answers.push(answer);
        await again.click();
        await dialog.getByRole("status").getByText(says).waitFor();
        expect(await dialogPlaces(dialog)).toEqual(before);
      }
      // The button goes when the save begins: only its answer says that the server has it.
      const saved = page.waitForResponse((response) => response.url().endsWith(`/conversations/${chat}/notifications`));
      await again.click();
      expect((await saved).status()).toBe(200);
      await again.waitFor({ state: "detached" });
      expect(writes()).toEqual([{ level: "mentions" }, { level: "mentions" }]);
      expect(await dialogPlaces(dialog)).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  }, 60_000);
}
