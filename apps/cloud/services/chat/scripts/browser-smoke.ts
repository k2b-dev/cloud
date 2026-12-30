#!/usr/bin/env bun

/**
 * Chat browser regression smoke against a loopback Cloud stack.
 *
 * Two people sign in through Core, start and reopen chats, add members, and exchange messages through the UI.
 * Accounts creates and deletes the disposable person. Only chat cleanup uses
 * SQL, because Chat has no public delete API; its access grants go with it.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { sql } from "@k2b/cloud";
import { initializePlatform } from "@k2b/cloud/start";
import { type BrowserContext, chromium, type Locator, type Page, webkit } from "playwright";
import { z } from "zod";
import { pageState, pressUntil, relayPublicOrigin } from "../../../../../scripts/fixtures/browser-smoke";
import { CreateOutcomeSchema, SEND_CONVERSATION_WINDOW_SECONDS } from "../src/service/contracts";

const { values: options } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    "base-url": { type: "string", default: "http://localhost:3000" },
    "app-url": { type: "string" },
    "admin-token-file": { type: "string" },
    "webkit-endpoint": { type: "string" },
    headed: { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    "timeout-ms": { type: "string", default: "20000" },
    help: { type: "boolean", default: false },
  },
});
if (options.help) {
  console.log(`Usage: bun apps/cloud/services/chat/scripts/browser-smoke.ts [options]

Checks: UI chat creation, duplicate reopening, live membership on another browser,
        messaging, unread state, and layout in light and dark themes.
With DATABASE_URL set, cleanup removes every chat the run created and its access grants.

Options:
  --base-url <url>             Running Cloud server (default http://localhost:3000)
  --app-url <url>              Public Cloud origin for legal consent (default base URL)
  --admin-token-file <path>    File containing the admin token (default token "dev-admin")
  --webkit-endpoint <ws-url>   Connect to a \`playwright run-server\` for WebKit instead of launching it
  --headed                     Show the browser windows
  --keep                       Keep the person and all created chats after the run
  --timeout-ms <n>             Per-step timeout in milliseconds (default 20000)
  --help                       Show this help without contacting the stack
`);
  process.exit(0);
}

const BASE_URL = options["base-url"];
const APP_ORIGIN = new URL(options["app-url"] ?? BASE_URL).origin;
const TIMEOUT = Number(options["timeout-ms"]);
const relay = (context: BrowserContext, sessionToken: string) =>
  relayPublicOrigin(context, { baseUrl: BASE_URL, appOrigin: APP_ORIGIN, sessionToken });
const ok = (message: string) => console.log(`✓ ${message}`);
function fail(message: string): never {
  throw new Error(message);
}

const assertLocalTarget = () => {
  const url = new URL(BASE_URL);
  if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    fail(`browser smoke only runs against a local loopback URL, received ${url.origin}`);
  if (!Number.isSafeInteger(TIMEOUT) || TIMEOUT <= 0) fail("--timeout-ms must be a positive integer");
};

const api = async (method: string, path: string, body?: unknown, sessionToken?: string, expected = 200): Promise<unknown> => {
  const response = await fetch(new URL(path, BASE_URL), {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      Origin: APP_ORIGIN,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT),
  });
  // Authentication responses contain credentials, so failures never print their bodies.
  if (response.status !== expected) fail(`${method} ${path} expected ${expected}, got ${response.status}`);
  return expected === 204 ? undefined : response.json();
};

/** Mirror nightly's consent flow, without following a redirect to the public origin. */
const acceptLegal = async (sessionToken: string) => {
  const response = await fetch(new URL("/auth/continue", BASE_URL), {
    headers: { Cookie: `session_token=${sessionToken}` },
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (response.status === 302 && response.headers.get("location") === "/") return;
  if (response.status !== 200) fail(`GET /auth/continue expected consent, got ${response.status}`);
  const version = /data-legal-version="([a-f0-9]{64})"/.exec(await response.text())?.[1];
  if (!version) fail("legal consent page returned no document version");
  await api("POST", "/api/auth/legal-consent", { accepted: true, version }, sessionToken, 204);
};

const SessionSchema = z.object({ session_token: z.string().min(1) });
let adminToken: string | null = null;
let personId: string | null = null;
let chatId: string | null = null;
const createdChats = new Set<string>();

const createFixture = async () => {
  const tokenFile = options["admin-token-file"];
  const token = tokenFile ? (await readFile(tokenFile, "utf8")).trim() : "dev-admin";
  adminToken = SessionSchema.parse(await api("POST", "/api/auth/admin-login", { token })).session_token;
  await acceptLegal(adminToken);
  ok("admin session ready");

  const suffix = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const personName = `Chat smoke ${suffix}`;
  personId = z.object({ id: z.uuid() }).parse(
    await api(
      "POST",
      "/api/accounts/users",
      {
        provider: "local",
        profile: "user",
        givenname: "Chat smoke",
        sn: suffix,
        displayName: personName,
        email: `chat-smoke-${suffix}@example.test`,
        autoSendNotification: false,
      },
      adminToken,
      201,
    ),
  ).id;
  const loginToken = z
    .object({ token: z.string().min(1) })
    .parse(await api("POST", `/api/accounts/users/${personId}/login-token`, undefined, adminToken)).token;
  const personToken = SessionSchema.parse(await api("POST", "/api/auth/verify-token", { token: loginToken })).session_token;
  await acceptLegal(personToken);
  ok("disposable person signed in and accepted the legal documents");

  return { adminToken, personToken, personId, personName };
};

const addCookies = async (context: BrowserContext, sessionToken: string, theme: string) => {
  await context.addCookies([
    { name: "session_token", value: sessionToken, url: BASE_URL, httpOnly: true, sameSite: "Lax" },
    { name: "theme", value: theme, url: BASE_URL, sameSite: "Lax" },
    // Prevent Cloud's one-time timezone reload from interrupting the smoke.
    { name: "cloud.timezone", value: "UTC", url: BASE_URL, sameSite: "Lax" },
  ]);
};

// The DOM types do not know this entry yet; only Chromium reports it.
type LayoutShift = PerformanceEntry & {
  hadRecentInput: boolean;
  value: number;
  sources: { node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }[];
};
declare global {
  interface Window {
    chatSmokeMembershipMarker: string;
    chatSmokeShifts: {
      moved: string[];
      record: (entries: PerformanceEntryList) => void;
      observer: PerformanceObserver;
      supported: boolean;
    };
  }
}
const settle = (page: Page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
const observeShifts = (page: Page) =>
  page.evaluate(() => {
    const supported = PerformanceObserver.supportedEntryTypes.includes("layout-shift");
    const moved: string[] = [];
    const place = ({ x, y, width, height }: DOMRectReadOnly) => [x, y, width, height].map(Math.round).join(" ");
    const record = (entries: PerformanceEntryList) => {
      for (const { hadRecentInput, value, sources } of entries as LayoutShift[]) {
        if (hadRecentInput) continue;
        // A chat shorter than its view stands at its lower edge: a new message lifts the ones above it, and only that.
        const lifted = sources.every(
          ({ node, previousRect, currentRect }) =>
            node instanceof Element && node.matches(".k2b-virtual-feed__feed") && previousRect.bottom === currentRect.bottom,
        );
        if (sources.length && lifted) continue;
        const parts = sources.map(({ node, previousRect, currentRect }) => {
          const element = node instanceof Element ? node : node?.parentElement;
          return `<${element?.localName} class="${element?.getAttribute("class")}"> from ${place(previousRect)} to ${place(currentRect)}`;
        });
        moved.push(`${value}: ${parts.join("; ")}`);
      }
    };
    const observer = new PerformanceObserver((list) => record(list.getEntries()));
    window.chatSmokeShifts = { moved, record, observer, supported };
    if (supported) observer.observe({ type: "layout-shift" });
  });

const composer = (page: Page) => page.locator('.chat-conversation__composer textarea:not([aria-hidden="true"])');
// A line break renders as <br>, which text matching reads as any whitespace.
const textPattern = (text: string) =>
  new RegExp(
    `^${text
      .split("\n")
      .map((line) => line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s*")}$`,
  );
const seeMessage = (page: Page, text: string) => page.locator(".chat-conversation__feed").getByText(textPattern(text)).waitFor();
const sendMessage = async (page: Page, text: string, touch = false) => {
  const field = composer(page);
  if (touch) await field.tap();
  else await field.click();
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (index > 0) await field.press(touch ? "Enter" : "Shift+Enter");
    await field.pressSequentially(line);
  }
  if ((await field.inputValue()) !== text) fail("composer did not preserve the typed message and line breaks");
  const sent = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && new URL(response.url()).pathname === `/api/chat/conversations/${chatId}/messages`,
  );
  if (touch) await page.getByRole("button", { name: "Send message", exact: true }).tap();
  else await field.press("Enter");
  if ((await sent).status() !== 201) fail("composer send did not return 201");
  await page.waitForFunction(
    () => document.querySelector<HTMLTextAreaElement>('.chat-conversation__composer textarea:not([aria-hidden="true"])')?.value === "",
  );
  await seeMessage(page, text);
};

const assertComposerInViewport = async (page: Page) => {
  const bounds = await page.locator(".chat-conversation__composer").evaluate((element) => {
    const box = element.getBoundingClientRect();
    const viewport = window.visualViewport;
    if (!viewport) throw new Error("visual viewport unavailable");
    return {
      top: box.top,
      bottom: box.bottom,
      left: box.left,
      right: box.right,
      viewportTop: viewport.offsetTop,
      viewportBottom: viewport.offsetTop + viewport.height,
      viewportLeft: viewport.offsetLeft,
      viewportRight: viewport.offsetLeft + viewport.width,
    };
  });
  if (
    bounds.top < bounds.viewportTop ||
    bounds.bottom > bounds.viewportBottom ||
    bounds.left < bounds.viewportLeft ||
    bounds.right > bounds.viewportRight
  )
    fail(`phone composer escaped the visual viewport: ${JSON.stringify(bounds)}`);
};

/** Header and composer edges of the open chat; on WebKit, which has no Layout Instability API, these must not move. */
const frameGeometry = (page: Page) =>
  page.evaluate(() =>
    ['[data-k2-part="Pane"][data-detail] [data-slot="head"]', ".chat-conversation__composer"].map((selector) => {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      if (!box) throw new Error(`${selector} is missing`);
      return { selector, top: box.top, bottom: box.bottom, left: box.left, right: box.right };
    }),
  );
const assertGeometryKept = async (page: Page, before: Awaited<ReturnType<typeof frameGeometry>>) => {
  const after = await frameGeometry(page);
  for (const [index, box] of after.entries()) {
    const start = before[index]!;
    if ((["top", "bottom", "left", "right"] as const).some((edge) => Math.abs(box[edge] - start[edge]) > 0.5))
      fail(`phone ${box.selector} moved while messages arrived: ${JSON.stringify({ before: start, after: box })}`);
  }
};

/** A chat's row in the list; its link covers the row. */
const chatRow = (page: Page, id: string | null) =>
  page.locator('[data-k2-part="Row"]').filter({ has: page.locator(`a[href^="/app/chat/c/${id}"]`) });

const newChatDialog = async (page: Page) => {
  const dialog = page.getByRole("dialog", { name: "New chat", exact: true });
  await pressUntil(
    page.getByRole("navigation", { name: "Chat", exact: true }).getByRole("button", { name: "New chat", exact: true }),
    dialog,
    TIMEOUT,
  );
  return dialog;
};

/** Takes a person with the platform's picker; its search stays open for the next one until Escape. */
const pick = async (page: Page, dialog: Locator, personName: string, field: "People and groups" | "People") => {
  // Only the picker's "Add" opens something; "Add people" also saves with a button of that name. A role never matches
  // what the dialog keeps without showing it, such as the channel's picker in "New chat".
  await dialog.getByRole("button", { name: "Add", exact: true }).and(dialog.locator('[aria-haspopup="dialog"]')).click();
  const search = page.getByRole("searchbox", { name: `Search ${field}`, exact: true });
  await search.fill(personName);
  await page.getByRole("option", { name: personName }).click();
  await page.keyboard.press("Escape");
  await search.waitFor({ state: "hidden" });
  await dialog.locator('[data-k2-part="Chip"]', { hasText: personName }).waitFor();
};

/** Every successful UI creation is tracked before asserting navigation, so failed steps still clean up. */
const startThroughDialog = async (page: Page, personName?: string) => {
  const dialog = await newChatDialog(page);
  if (personName) await pick(page, dialog, personName, "People and groups");
  const result = async (action: "Start chat" | "Create a new chat anyway") => {
    const response = page.waitForResponse(
      (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/chat/conversations",
    );
    await dialog.getByRole("button", { name: action, exact: true }).click();
    const answer = await response;
    if (![200, 201].includes(answer.status())) fail(`new chat returned ${answer.status()}`);
    const outcome = CreateOutcomeSchema.parse(await answer.json());
    if (outcome.outcome === "created") createdChats.add(outcome.conversation.id);
    return outcome;
  };
  let outcome = await result("Start chat");
  // The admin can already have a self-chat on this disposable stack.
  if (outcome.outcome === "existing" && !personName) outcome = await result("Create a new chat anyway");
  if (outcome.outcome !== "created") fail("first chat with the disposable person unexpectedly exists");
  await page.waitForURL(`**/app/chat/c/${outcome.conversation.id}`);
  await composer(page).waitFor();
  await dialog.waitFor({ state: "hidden" });
  return outcome.conversation.id;
};

const startAndManage = async (
  adminPage: Page,
  desktop: Awaited<ReturnType<typeof chromium.launch>>,
  fixture: Awaited<ReturnType<typeof createFixture>>,
  theme: string,
) => {
  chatId = await startThroughDialog(adminPage, fixture.personName);
  const pair = chatId;
  ok(`chat ${pair} created through New chat and opened`);
  const duplicate = await newChatDialog(adminPage);
  await pick(adminPage, duplicate, fixture.personName, "People and groups");
  const checked = adminPage.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/chat/conversations",
  );
  await duplicate.getByRole("button", { name: "Start chat", exact: true }).click();
  const response = await checked;
  const outcome = CreateOutcomeSchema.parse(await response.json());
  // A regression that creates instead of matching must still clean up that chat.
  if (outcome.outcome === "created") createdChats.add(outcome.conversation.id);
  if (response.status() !== 200) fail("duplicate lookup did not return 200");
  if (outcome.outcome !== "existing" || outcome.matches[0]?.id !== pair) fail("duplicate lookup did not find the UI-created chat");
  const open = duplicate.getByRole("button", { name: "Open existing", exact: true });
  await open.waitFor();
  if ((await open.getAttribute("data-variant")) !== "primary") fail("Open existing is not the primary action");
  // "Open existing" stands where "Start chat" stood and ignores the rest of a double click: a person reads the list first.
  await adminPage.waitForTimeout(600);
  await open.click();
  await duplicate.waitFor({ state: "hidden" });
  await composer(adminPage).waitFor();
  if (new URL(adminPage.url()).pathname !== `/app/chat/c/${pair}`) fail("Open existing did not land in the same chat");
  ok("New chat with the same person offers Open existing and returns to the same chat");

  const self = await startThroughDialog(adminPage);
  const head = adminPage.locator('[data-k2-part="RecordHead"]');
  await head.getByText("You", { exact: true }).waitFor();
  const secondPerson = await desktop.newContext({
    baseURL: BASE_URL,
    viewport: { width: 1440, height: 900 },
    locale: "en",
    timezoneId: "UTC",
  });
  try {
    await addCookies(secondPerson, fixture.personToken, theme);
    await relay(secondPerson, fixture.personToken);
    const listPage = await secondPerson.newPage();
    listPage.setDefaultTimeout(TIMEOUT);
    const errors: string[] = [];
    listPage.on("pageerror", (error) => errors.push(error.message));
    await listPage.goto("/app/chat", { waitUntil: "load" });
    await chatRow(listPage, pair).waitFor();
    await settle(listPage);
    const added = chatRow(listPage, self);
    if (await added.count()) fail("person B sees the self-chat before being added");
    await listPage.evaluate(() => {
      window.chatSmokeMembershipMarker = "waiting-for-membership";
    });
    await adminPage.getByRole("button", { name: "Chat actions", exact: true }).click();
    await adminPage.getByRole("menuitem", { name: "Add people", exact: true }).click();
    const addition = adminPage.getByRole("dialog", { name: "Add people", exact: true });
    await pick(adminPage, addition, fixture.personName, "People");
    await addition.getByText("1 person joins and can read the whole chat history.", { exact: true }).waitFor();
    const saved = adminPage.waitForResponse(
      (response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === `/api/chat/conversations/${self}/members`,
    );
    // The picker's own "Add" only opens its search.
    await addition.getByRole("button", { name: "Add", exact: true }).and(addition.locator('[data-variant="primary"]')).click();
    if ((await saved).status() !== 200) fail("Add people did not return 200");
    await addition.waitFor({ state: "hidden" });
    await added.waitFor();
    if ((await listPage.evaluate(() => window.chatSmokeMembershipMarker)) !== "waiting-for-membership")
      fail("person B's list reloaded to discover the new membership");
    if (errors.length) fail(`person B's second browser errors: ${errors.join("\n")}`);
    ok("a self-chat opens as You; Add people makes it appear live in person B's second browser context");
  } finally {
    await secondPerson.close();
  }
  await adminPage.goto(`/app/chat/c/${pair}?panel=info`, { waitUntil: "load" });
  const info = adminPage.getByRole("region", { name: "Chat info", exact: true });
  await info.getByRole("list", { name: "Members", exact: true }).getByRole("listitem").filter({ hasText: fixture.personName }).waitFor();
  ok("Chat info opens from its address after a reload");
  await adminPage.goto(`/app/chat/c/${pair}`, { waitUntil: "load" });
};

const runSmoke = async (fixture: Awaited<ReturnType<typeof createFixture>>) => {
  const desktop = await chromium.launch({ headless: !options.headed, timeout: TIMEOUT });
  try {
    // Hosts without WebKit's system libraries run it in the Playwright image, as CI does.
    const endpoint = options["webkit-endpoint"];
    const phone = endpoint
      ? await webkit.connect(endpoint, { timeout: TIMEOUT })
      : await webkit.launch({ headless: !options.headed, timeout: TIMEOUT });
    try {
      for (const theme of ["light", "dark"]) {
        // Each round sends eight messages into the same chat; the next one waits out the chat's send window.
        if (theme !== "light") await Bun.sleep(SEND_CONVERSATION_WINDOW_SECONDS * 1000);
        const admin = await desktop.newContext({
          baseURL: BASE_URL,
          viewport: { width: 1440, height: 900 },
          locale: "en",
          timezoneId: "UTC",
        });
        try {
          const person = await phone.newContext({
            baseURL: BASE_URL,
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
            locale: "en",
            timezoneId: "UTC",
          });
          try {
            await addCookies(admin, fixture.adminToken, theme);
            await addCookies(person, fixture.personToken, theme);
            await relay(admin, fixture.adminToken);
            await relay(person, fixture.personToken);
            const adminPage = await admin.newPage();
            const personPage = await person.newPage();
            const errors: string[] = [];
            for (const { name, page } of [
              { name: "admin", page: adminPage },
              { name: "person", page: personPage },
            ]) {
              page.setDefaultTimeout(TIMEOUT);
              page.on("pageerror", (error) => errors.push(`${name}: ${error.message}`));
              if (name === "admin" && theme === "light") {
                await page.goto("/app/chat", { waitUntil: "load" });
                await startAndManage(page, desktop, fixture, theme);
              } else await page.goto(`/app/chat/c/${chatId}`, { waitUntil: "load" });
              await composer(page).waitFor();
              // followVisualViewport installs this style on mount, after SSR was replaced with the interactive view.
              await page.waitForFunction(() =>
                document.querySelector<HTMLElement>(".chat-conversation")?.style.getPropertyValue("--chat-viewport-height"),
              );
              await settle(page);
              if (!(await page.locator("html").evaluate((element, theme) => element.classList.contains(theme), theme)))
                fail(`theme cookie did not apply ${theme}`);
              await observeShifts(page);
            }
            const hello = `${theme} desktop hello`;
            const reply = `${theme} phone reply\non two lines`;
            const messages = [hello, reply];
            await sendMessage(adminPage, hello);
            await seeMessage(personPage, hello);
            await sendMessage(personPage, reply, true);
            await seeMessage(adminPage, reply);
            await assertComposerInViewport(personPage);
            // Layout Instability excludes the 500 ms after input. Let the phone become idle before arrivals.
            await personPage.waitForTimeout(600);
            const phoneFrame = await frameGeometry(personPage);
            for (let index = 1; index <= 5; index += 1) {
              const text = `${theme} idle arrival ${index}`;
              messages.push(text);
              await sendMessage(adminPage, text);
              await seeMessage(personPage, text);
              await settle(personPage);
              await assertComposerInViewport(personPage);
              await assertGeometryKept(personPage, phoneFrame);
            }
            for (const page of [adminPage, personPage]) {
              for (const text of messages) await seeMessage(page, text);
              await settle(page);
              const shifts = await page.evaluate(() => {
                const { moved, record, observer, supported } = window.chatSmokeShifts;
                record(observer.takeRecords());
                observer.disconnect();
                return { moved, supported };
              });
              if (shifts.moved.length) fail(`${theme}: content moved without input at ${page.url()}:\n${shifts.moved.join("\n")}`);
              if (!shifts.supported) console.log("WebKit has no Layout Instability API; header and composer geometry checked instead.");
            }
            // Another context of the first person stays on the list while device 1 reads.
            const secondDevice = await desktop.newContext({
              baseURL: BASE_URL,
              viewport: { width: 1440, height: 900 },
              locale: "en",
              timezoneId: "UTC",
            });
            try {
              await addCookies(secondDevice, fixture.adminToken, theme);
              await relay(secondDevice, fixture.adminToken);
              const listPage = await secondDevice.newPage();
              listPage.setDefaultTimeout(TIMEOUT);
              listPage.on("pageerror", (error) => errors.push(`second device: ${error.message}`));
              const unread = (page: Page) => chatRow(page, chatId).and(page.locator("[data-unread]"));
              await unread(adminPage).waitFor({ state: "detached" });
              await adminPage.goto("/app/chat", { waitUntil: "load" });
              await listPage.goto("/app/chat", { waitUntil: "load" });
              await chatRow(listPage, chatId).waitFor();
              await sendMessage(personPage, `${theme} another device unread`, true);
              await unread(listPage).getByText("1", { exact: true }).waitFor();
              await adminPage.bringToFront();
              const reading = adminPage.waitForResponse(
                (response) =>
                  response.request().method() === "POST" && new URL(response.url()).pathname === `/api/chat/conversations/${chatId}/read`,
              );
              await chatRow(adminPage, chatId).getByRole("link").click();
              if ((await reading).status() !== 200) fail("opening the chat did not report visible messages read");
              await unread(listPage).waitFor({ state: "detached" });
              await chatRow(listPage, chatId).waitFor();
              ok(`${theme}: device 2's unread count appears and clears after device 1 reads, without reload`);
            } finally {
              await secondDevice.close();
            }
            if (errors.length) fail(`browser errors:\n${errors.join("\n")}`);
            ok(`${theme}: both people see all seven messages; phone header and composer stay in place; nothing moves without input`);
          } catch (error) {
            for (const page of [...admin.pages(), ...person.pages()]) console.error(`A page at the failure:\n${await pageState(page)}`);
            throw error;
          } finally {
            await person.close();
          }
        } finally {
          await admin.close();
        }
      }
    } finally {
      await phone.close();
    }
  } finally {
    await desktop.close();
  }
};

const cleanup = async () => {
  if (options.keep) return;
  try {
    if (personId && adminToken) {
      await api("DELETE", `/api/accounts/users/${personId}`, undefined, adminToken);
      ok("disposable person deleted");
    }
  } finally {
    const failures: unknown[] = [];
    let databaseReady = false;
    if (createdChats.size) {
      try {
        await initializePlatform({ appId: "chat", source: "env" });
        databaseReady = true;
      } catch {
        console.log(
          `Database cleanup could not start; chats ${[...createdChats].join(", ")} stay (Chat has no delete API). Supply DATABASE_URL and REDIS_URL.`,
        );
      }
    }
    for (const createdId of databaseReady ? createdChats : []) {
      try {
        await sql.begin(async (tx) => {
          // Deleting a conversation cascades to messages, participants and conversation_access, but not auth.access.
          const accessRows = await tx<{ access_id: string }[]>`
            SELECT access_id FROM chat.conversation_access
            WHERE conversation_id = (SELECT id FROM chat.conversations WHERE short_id = ${createdId})
          `;
          await tx`DELETE FROM chat.conversations WHERE short_id = ${createdId}`;
          for (const access of accessRows) await tx`DELETE FROM auth.access WHERE id = ${access.access_id}::uuid`;
        });
        ok(`chat ${createdId} and its access grants deleted`);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "chat cleanup failed");
  }
};

try {
  assertLocalTarget();
  await runSmoke(await createFixture());
  ok("browser smoke complete");
} catch (error) {
  console.error(`\nChat browser smoke failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await cleanup().catch((error) => {
    console.error(`fixture cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
