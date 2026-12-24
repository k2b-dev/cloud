#!/usr/bin/env bun
/**
 * Mail browser regression smoke.
 *
 * The fixture is created through the authenticated API and seeded through the
 * Mail persistence boundary because no public API exists for receiving a
 * provider message. The exact mailbox is removed in finally.
 */
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { parseArgs } from "node:util";
import { sql } from "@k2b/cloud";
import { type BrowserContext, chromium, type Locator, type Page } from "playwright";
import { pageState, pressUntil, relayPublicOrigin } from "../../../../../scripts/fixtures/browser-smoke";
import { newShortId } from "../src/lib/short-id";
import type { ConnectorEnvelope } from "../src/service/connectors";
import { hydrateMessageFromSource } from "../src/service/message-hydration";
import { seedSummary } from "../src/service/summary-fixture";
import { ingestEnvelope } from "../src/service/sync-runtime";

const { values: options } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    "base-url": { type: "string", default: "http://localhost:3000" },
    "app-url": { type: "string" },
    "admin-token-file": { type: "string" },
    "session-token-file": { type: "string" },
    headed: { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    "timeout-ms": { type: "string", default: "20000" },
    help: { type: "boolean", default: false },
  },
});
if (options.help) {
  console.log(`Usage: bun apps/cloud/services/mail/scripts/browser-smoke.ts [options]

Options:
  --base-url <url>             Running Cloud server (default http://localhost:3000)
  --app-url <url>              Public Cloud origin when it differs from the base URL
  --admin-token-file <path>    File containing the dev admin token (default token "dev-admin")
  --session-token-file <path>  File containing an existing session token (skips admin login)
  --headed                     Show the browser window
  --keep                       Keep the fixture after the run
  --timeout-ms <n>             Per-step timeout in milliseconds (default 20000)
  --help                       Show this help
`);
  process.exit(0);
}
const readSecret = async (path: string | undefined): Promise<string | undefined> =>
  path ? (await readFile(path, "utf8")).trim() : undefined;
const BASE_URL = options["base-url"];
const APP_ORIGIN = new URL(options["app-url"] ?? BASE_URL).origin;
const ADMIN_TOKEN = (await readSecret(options["admin-token-file"])) ?? "dev-admin";
const SESSION_TOKEN = await readSecret(options["session-token-file"]);
const HEADLESS = !options.headed;
const KEEP = options.keep;
const TIMEOUT = Number(options["timeout-ms"]);

/** `*Id` fields are the short public IDs the browser sees; `mailboxUuid` is the database key for seeding and cleanup. */
type Fixture = {
  sessionToken: string;
  mailboxId: string;
  mailboxUuid: string;
  mailboxName: string;
  conversationId: string;
  subject: string;
};

/** What Mail says over the list while the fixture's mail server does not answer. */
const HEALTH_TITLE = "Mail server not reachable";

let createdMailboxId: string | null = null;

const ok = (message: string) => console.log(`✓ ${message}`);
// A declaration, not an arrow, so `if (...) fail(...)` narrows the code after it.
function fail(message: string): never {
  throw new Error(message);
}

const assertLocalTarget = () => {
  const url = new URL(BASE_URL);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    fail(`browser smoke only runs against a local loopback URL, received ${url.origin}`);
  }
};

const api = async <T>(
  method: string,
  path: string,
  body?: unknown,
  sessionToken?: string,
  expected = method === "DELETE" ? 204 : 200,
): Promise<T> => {
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const text = await response.text();
  if (response.status !== expected) {
    fail(`${method} ${path} expected ${expected}, got ${response.status}: ${text.slice(0, 800)}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
};

const login = async (): Promise<string> => {
  if (SESSION_TOKEN) return SESSION_TOKEN;
  const result = await api<{ session_token: string }>("POST", "/api/auth/admin-login", { token: ADMIN_TOKEN });
  if (!result.session_token) fail("admin-login returned no session token");
  return result.session_token;
};

const createFixture = async (): Promise<Fixture> => {
  const sessionToken = await login();
  const suffix = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const subject = `Mail browser smoke ${suffix}`;
  const mailboxName = `Mail browser smoke ${suffix}`;
  const mailbox = await api<{ id: string }>(
    "POST",
    "/api/mail/mailboxes",
    {
      name: mailboxName,
      description: "Disposable browser regression fixture",
    },
    sessionToken,
  );
  const [mailboxRow] = await sql<{ id: string }[]>`
    SELECT id
    FROM mail.mailboxes
    WHERE short_id = ${mailbox.id}
  `;
  const mailboxUuid = mailboxRow?.id ?? fail(`created mailbox ${mailbox.id} is not in the Mail database`);
  createdMailboxId = mailboxUuid;
  const scope = "a".repeat(64);

  const [connection] = await sql<{ id: string }[]>`
    INSERT INTO mail.provider_connections (
      owner_mailbox_id, name, email, username, imap_host, imap_port,
      imap_tls_mode, smtp_host, smtp_port, smtp_tls_mode, secret_kind,
      encrypted_secret, authenticated_principal, capabilities, server_identity,
      last_verified_at
    ) VALUES (
      ${mailboxUuid}::uuid, 'Browser fixture', 'sender@example.test',
      'sender@example.test', 'imap.example.test', 993, 'implicit',
      'smtp.example.test', 587, 'starttls', 'password', 'browser-fixture',
      'sender@example.test', '{}'::jsonb, '{}'::jsonb, now()
    )
    RETURNING id
  `;
  const [resource] = await sql<{ id: string }[]>`
    INSERT INTO mail.remote_resources (
      mailbox_id, remote_locator, server_identity, scope_fingerprint, status
    ) VALUES (
      ${mailboxUuid}::uuid, '{}'::jsonb, '{}'::jsonb, ${scope}, 'active'
    )
    RETURNING id
  `;
  const [binding] = await sql<{ id: string }[]>`
    INSERT INTO mail.provider_bindings (
      remote_resource_id, connection_id, state, remote_locator, capabilities,
      rights, verification_evidence, verified_scope_fingerprint,
      last_verified_at
    ) VALUES (
      ${resource!.id}::uuid, ${connection!.id}::uuid, 'active', '{}'::jsonb,
      '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ${scope}, now()
    )
    RETURNING id
  `;
  // The smoke owns the mailbox health state; background sync must not race its assertions.
  const [folder] = await sql<{ id: string }[]>`
    INSERT INTO mail.folders (
      short_id, remote_resource_id, stable_key, name, role, selected_for_sync, sync_status
    ) VALUES (
      ${newShortId()}, ${resource!.id}::uuid, 'browser-inbox', 'Inbox', 'inbox', false, 'current'
    )
    RETURNING id
  `;
  await sql`
    INSERT INTO mail.binding_folder_refs (
      binding_id, folder_id, remote_path, uid_validity, uid_next,
      effective_rights, last_verified_at
    ) VALUES (
      ${binding!.id}::uuid, ${folder!.id}::uuid, 'INBOX', 1, 2,
      ARRAY['read', 'write_flags', 'insert', 'move', 'delete_messages']::text[],
      now()
    )
  `;
  const [identity] = await sql<{ id: string }[]>`
    INSERT INTO mail.sender_identities (
      short_id, mailbox_id, label, display_name, from_address, automation_policy,
      is_default, status
    ) VALUES (
      ${newShortId()}, ${mailboxUuid}::uuid, 'Browser fixture', 'Browser Fixture',
      'sender@example.test', 'disabled', true, 'verified'
    )
    RETURNING id
  `;
  await sql`
    INSERT INTO mail.sender_identity_bindings (
      sender_identity_id, binding_id, provider_principal, verified_at,
      saves_sent_automatically
    ) VALUES (
      ${identity!.id}::uuid, ${binding!.id}::uuid, 'sender@example.test',
      now(), true
    )
  `;
  await sql`
    UPDATE mail.mailboxes
    SET
      health = 'degraded',
      health_reason = 'Failed to establish connection in required time',
      updated_at = now()
    WHERE id = ${mailboxUuid}::uuid
  `;

  const internalDate = new Date();
  const envelope: ConnectorEnvelope = {
    remoteRef: {
      kind: "imap",
      folderStableKey: "browser-inbox",
      uidValidity: "1",
      uid: "1",
      modseq: "1",
    },
    providerMessageId: null,
    providerThreadId: null,
    messageId: `<mail-browser-${suffix}@example.test>`,
    inReplyTo: null,
    references: [],
    subject,
    sentAt: internalDate,
    internalDate,
    sizeBytes: 256,
    flags: [],
    labels: [],
    addresses: {
      from: [{ name: "Customer", address: "customer@example.test" }],
      replyTo: [],
      to: [{ name: "Browser Fixture", address: "sender@example.test" }],
      cc: [],
      bcc: [],
    },
    mimeStructure: {},
  };
  const messageId = await ingestEnvelope({
    db: sql,
    mailboxId: mailboxUuid,
    remoteResourceId: resource!.id,
    folderId: folder!.id,
    message: envelope,
    captureWorkflowTriggers: false,
  });
  const messageBody = [
    "Please confirm that the reply composer stays focused.",
    "",
    ...Array.from(
      { length: 24 },
      (_, index) =>
        `Operational note ${index + 1}: keep the message readable in the conversation without introducing a nested vertical scrollbar.`,
    ),
    "",
    "> Previous message content remains available on demand.",
  ].join("\r\n");
  const source = Buffer.from(
    [
      `Message-ID: ${envelope.messageId}`,
      `Date: ${internalDate.toUTCString()}`,
      "From: Customer <customer@example.test>",
      "To: Browser Fixture <sender@example.test>",
      `Subject: ${subject}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      messageBody,
    ].join("\r\n"),
  );
  await hydrateMessageFromSource({
    messageId,
    source: Readable.from([source]),
    expectedSize: source.byteLength,
  });
  const [conversationRow] = await sql<{ id: string; short_id: string }[]>`
    SELECT conversation.id, conversation.short_id
    FROM mail.conversation_messages membership
    JOIN mail.conversations conversation ON conversation.id = membership.conversation_id
    WHERE membership.message_id = ${messageId}::uuid
  `;
  const conversation = conversationRow ?? fail("fixture message has no conversation");
  const summary = [
    "Customer needs confirmation that the reply composer remains stable during the operational review.",
    "",
    "The conversation contains a long message with 24 operational notes and quoted context that can be revealed on demand.",
    "",
    "Next step: review the full message, keep the conversation on one scrolling surface, and prepare a reply without losing context.",
    "",
    "The summary intentionally spans several paragraphs so its expanded state exercises the reader's height and overflow behavior.",
  ].join("\n");
  await seedSummary(sql, mailboxUuid, conversation.id, summary);
  ok("fixture created");
  return {
    sessionToken,
    mailboxId: mailbox.id,
    mailboxUuid,
    mailboxName,
    conversationId: conversation.short_id,
    subject,
  };
};

const addSessionCookie = async (context: BrowserContext, sessionToken: string) => {
  const url = new URL(BASE_URL);
  await context.addCookies([
    {
      name: "session_token",
      value: sessionToken,
      domain: url.hostname,
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure: url.protocol === "https:",
    },
  ]);
};

const watchPage = (page: Page, errors: string[]) => {
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource:")) {
      errors.push(`console.error: ${message.text()}`);
    }
  });
  page.on("response", (response) => {
    if (response.status() >= 500 && !response.url().includes("/favicon")) {
      errors.push(`http ${response.status()}: ${response.url()}`);
    }
  });
};

const expectUrl = async (page: Page, predicate: (url: URL) => boolean, label: string) => {
  const deadline = Date.now() + TIMEOUT;
  while (Date.now() < deadline) {
    if (predicate(new URL(page.url()))) {
      ok(label);
      return;
    }
    await page.waitForTimeout(50);
  }
  fail(`timed out waiting for ${label}; current URL is ${page.url()}`);
};

const waitUntil = async (page: Page, label: string, check: () => Promise<boolean>) => {
  const deadline = Date.now() + TIMEOUT;
  while (!(await check())) {
    if (Date.now() > deadline) fail(`timed out waiting for ${label}`);
    await page.waitForTimeout(100);
  }
};

const openDrafts = async (fixture: Fixture) =>
  await sql<{ short_id: string; body_markdown: string }[]>`
    SELECT short_id, body_markdown
    FROM mail.drafts
    WHERE mailbox_id = ${fixture.mailboxUuid}::uuid AND state = 'draft'
    ORDER BY created_at DESC
  `;

/** Mail says when a draft is stored. Its row in the database follows seconds later, so the text is read back by a reload. */
const saved = (composer: Locator) => composer.locator('[data-mail-save-status="saved"]').waitFor({ state: "attached" });

const checkMailbox = async (page: Page, fixture: Fixture) => {
  const mailboxPath = `/app/mail/${fixture.mailboxId}`;
  // The server's answer already holds the mailbox and its conversation; the browser only takes over.
  const html = await (await page.context().request.get(mailboxPath)).text();
  for (const text of [fixture.mailboxName, `conversation=${fixture.conversationId}`, HEALTH_TITLE])
    if (!html.includes(text)) fail(`the server-rendered mailbox does not contain ${JSON.stringify(text)}`);

  await page.goto("/app/mail", { waitUntil: "load" });
  const mailboxes = page.getByRole("tree", { name: "Mailboxes", exact: true });
  const mailbox = mailboxes.getByRole("treeitem", { name: fixture.mailboxName, exact: true });
  await mailbox.waitFor();
  await page.goto(mailboxPath, { waitUntil: "load" });
  await mailbox.getByRole("treeitem", { name: "Inbox", exact: true }).waitFor();
  ok("the mailbox and its folders show in the sidebar");

  const notice = page.locator('[data-k2-part="Notice"]').filter({ has: page.getByText(HEALTH_TITLE, { exact: true }) });
  await notice.getByText("The saved account stays connected.", { exact: false }).waitFor();
  const dialog = page.getByRole("dialog");
  await pressUntil(notice.getByRole("button", { name: "View status", exact: true }), dialog, TIMEOUT);
  await dialog.getByRole("tab", { name: "Status", exact: true, selected: true }).waitFor();
  // The status explains the timeout in the reader's language instead of showing the provider's raw reason.
  await dialog.getByText("Mail cannot reach your provider's mail server", { exact: false }).first().waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  ok("a mail server that does not answer is explained over the list and in the mailbox status");

  await mailbox.getByRole("link", { name: "Automations", exact: true }).click();
  await expectUrl(page, (url) => url.pathname === `${mailboxPath}/code`, "the sidebar opens the mailbox's automations");
  await page.goBack({ waitUntil: "load" });
  await expectUrl(page, (url) => url.pathname === mailboxPath, "Back returns to the mailbox");
};

/** The message has no scroll area of its own: the wheel over it moves the whole conversation. */
const assertOneScroller = async (page: Page, message: Locator) => {
  const nested = await message.evaluate(
    (element) =>
      [...element.querySelectorAll("*")].filter(
        (child) => /auto|scroll/.test(getComputedStyle(child).overflowY) && child.scrollHeight > child.clientHeight + 1,
      ).length,
  );
  if (nested) fail("the long message has a vertical scrollbar of its own");
  const top = () => message.evaluate((element) => element.getBoundingClientRect().top);
  const before = await top();
  await message.hover();
  await page.mouse.wheel(0, 300);
  await waitUntil(page, "the wheel over a message to scroll the conversation", async () => (await top()) < before);
};

const conversationLink = (page: Page, fixture: Fixture) =>
  page.getByRole("list", { name: "Conversation list", exact: true }).locator(`a[href*="conversation=${fixture.conversationId}"]`);
const onConversation = (fixture: Fixture) => (url: URL) =>
  url.pathname === `/app/mail/${fixture.mailboxId}` && url.searchParams.get("conversation") === fixture.conversationId;

const checkReader = async (page: Page, fixture: Fixture) => {
  const reader = page.getByRole("region", { name: "Message", exact: true });
  await pressUntil(conversationLink(page, fixture), reader, TIMEOUT);
  await expectUrl(page, onConversation(fixture), "opening a conversation updates the address");
  await reader.getByRole("heading", { level: 1, name: fixture.subject, exact: true }).waitFor();
  const summary = reader.getByRole("note", { name: "Summary", exact: true });
  await summary.getByText("Customer needs confirmation", { exact: false }).waitFor();
  const message = reader.getByRole("article", { name: /^Customer/ });
  await message.getByText("Please confirm that the reply composer stays focused.", { exact: false }).waitFor();
  const quoted = message.getByText("Previous message content remains available on demand.", { exact: false });
  if (await quoted.isVisible()) fail("quoted text shows before anyone asked for it");
  await message.getByText("Show quoted text", { exact: true }).click();
  await quoted.waitFor();
  await assertOneScroller(page, message);
  ok("the reader shows subject, summary and message on one scroll surface and reveals quoted text");
  return reader;
};

const checkReply = async (page: Page, fixture: Fixture, reader: Locator) => {
  const box = reader.locator('[data-mail-reply-box="mail"]');
  const editor = box.locator('[contenteditable="true"]').first();
  const reply = reader.getByRole("group", { name: "Reply to Customer", exact: true });
  await pressUntil(reply.getByRole("button", { name: "Reply", exact: true }), editor, TIMEOUT);
  if ((await openDrafts(fixture)).length !== 0) fail("opening an untouched reply persisted a draft");
  ok("an untouched reply leaves no draft");

  const materialized = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/draft-seeds/materialize"),
  );
  await editor.click();
  await page.keyboard.type("A");
  if (!(await editor.evaluate((element) => element.contains(document.activeElement))))
    fail("the reply lost focus after the first keystroke");
  await page.keyboard.type(" stable reply");
  if ((await materialized).status() >= 300) fail(`saving the first keystroke returned ${(await materialized).status()}`);
  await editor.getByText("A stable reply", { exact: false }).waitFor();
  await saved(box);
  if ((await openDrafts(fixture)).length !== 1) fail("one reply left more than one draft");
  ok("the reply keeps focus and text across the first keystroke and is saved as one draft");

  await page.reload({ waitUntil: "load" });
  await editor.getByText("A stable reply", { exact: false }).waitFor();
  if ((await openDrafts(fixture)).length !== 1) fail("the reload created another draft");
  ok("the saved reply is open again after a reload");

  const sent = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" && /\/api\/mail\/mailboxes\/[^/]+\/commands$/.test(new URL(response.url()).pathname),
  );
  await box.getByRole("button", { name: "Send", exact: true }).click();
  if ((await sent).status() >= 300) fail(`sending returned ${(await sent).status()}`);
  const notice = reader.locator('[data-k2-part="Notice"]').filter({ hasText: /Sending in \d+ s/ });
  await notice.waitFor();
  const seconds = async () => Number(/Sending in (\d+) s/.exec((await notice.textContent()) ?? "")?.[1]);
  const first = await seconds();
  if (!Number.isInteger(first) || first < 2) fail(`the undo window did not show a usable deadline: ${first}`);
  await notice.getByRole("button", { name: "Undo", exact: true }).waitFor();
  await waitUntil(page, "the undo window to count down", async () => (await seconds()) < first);
  if ((await openDrafts(fixture)).length !== 0) fail("the sent reply is still an open draft");
  await notice.waitFor({ state: "detached", timeout: (first + 5) * 1_000 });
  await expectUrl(page, onConversation(fixture), "the sent reply leaves the conversation open");
  ok("the sent reply joins its conversation, counts down its undo and lets go when the deadline passes");
};

const checkMailto = async (page: Page, fixture: Fixture) => {
  const mailto = "mailto:recipient@example.test?subject=Browser%20mailto&body=Created%20from%20an%20email%20link";
  await page.goto(`/app/mail/compose?mailbox=${fixture.mailboxId}&mailto=${encodeURIComponent(mailto)}`, { waitUntil: "load" });
  const compose = page.locator("[data-mail-compose-window]");
  await compose.waitFor();
  await expectUrl(page, (url) => url.pathname === `/app/mail/${fixture.mailboxId}`, "an email link opens its message over the mailbox");
  await compose.getByText("recipient@example.test", { exact: false }).first().waitFor();
  if ((await compose.getByRole("textbox", { name: "Subject" }).inputValue()) !== "Browser mailto")
    fail("the email link's subject is missing");
  const editor = compose.locator('[contenteditable="true"]').first();
  await editor.getByText("Created from an email link", { exact: false }).waitFor();
  // The draft shows its text while it still asks for its edit lease, and takes no input until then.
  await compose.locator('button[aria-label="Attach files"]:enabled').waitFor();
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" and edited");
  await saved(compose);
  await page.reload({ waitUntil: "load" });
  await editor.getByText("Created from an email link and edited", { exact: false }).waitFor();
  ok("an email link fills recipient, subject and text of a draft, which keeps its changes across a reload");
};

const checkPhone = async (page: Page, fixture: Fixture) => {
  await page.goto(`/app/mail/${fixture.mailboxId}`, { waitUntil: "load" });
  const menu = page.getByRole("dialog", { name: fixture.mailboxName, exact: true });
  await pressUntil(page.getByRole("button", { name: "Open apps", exact: true }), menu, TIMEOUT);
  await menu.getByRole("link", { name: /^Inbox/ }).waitFor();
  await menu.getByRole("link", { name: "Automations", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  const reader = page.getByRole("region", { name: "Message", exact: true });
  await pressUntil(conversationLink(page, fixture), reader, TIMEOUT);
  const message = reader.getByRole("article", { name: /^Customer/ });
  await message.getByText("Please confirm that the reply composer stays focused.", { exact: false }).waitFor();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (overflow > 0) fail(`the phone's conversation is ${overflow}px wider than its screen`);
  await page.goBack();
  await conversationLink(page, fixture).waitFor();
  ok("the phone offers the mailbox's folders and opens a conversation as its own page");
};

const runSmoke = async (fixture: Fixture) => {
  const browser = await chromium.launch({ headless: HEADLESS });
  const context = await browser.newContext({
    baseURL: BASE_URL,
    viewport: { width: 1440, height: 900 },
    locale: "en",
    timezoneId: "UTC",
  });
  await addSessionCookie(context, fixture.sessionToken);
  // Cloud reloads a browser once when it learns a new timezone; that reload would abort the smoke's next navigation.
  await context.addCookies([{ name: "cloud.timezone", value: "UTC", url: BASE_URL, sameSite: "Lax" }]);
  await relayPublicOrigin(context, { baseUrl: BASE_URL, appOrigin: APP_ORIGIN, sessionToken: fixture.sessionToken });
  const errors: string[] = [];
  let page: Page;
  const openPage = async () => {
    page = await context.newPage();
    page.setDefaultTimeout(TIMEOUT);
    watchPage(page, errors);
    return page;
  };
  page = await openPage();

  try {
    await checkMailbox(page, fixture);
    const reader = await checkReader(page, fixture);
    await checkReply(page, fixture, reader);
    await checkMailto(page, fixture);
    // A tab keeps its open message, which covers a phone's screen, so the phone gets a tab of its own.
    await openPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await checkPhone(page, fixture);
    if (errors.length > 0) fail(`browser errors:\n${errors.join("\n")}`);
    ok("browser smoke complete");
  } catch (error) {
    // The page's outline leaves out what an editor holds, and a lost keystroke shows only beside the saved draft.
    const typed = await page.locator('[contenteditable="true"]').allInnerTexts();
    console.error(
      [
        `browser errors so far: ${errors.join("\n") || "none"}`,
        `open drafts: ${JSON.stringify(await openDrafts(fixture))}`,
        `editors: ${JSON.stringify(typed)}`,
        `The page at the failure:\n${await pageState(page)}`,
      ].join("\n"),
    );
    throw error;
  } finally {
    await context.close();
    await browser.close();
  }
};

const cleanup = async (fixture: Fixture | null) => {
  const mailboxId = fixture?.mailboxUuid ?? createdMailboxId;
  if (!mailboxId || KEEP) return;
  await sql.begin(async (tx) => {
    const accessRows = await tx<{ access_id: string }[]>`
      SELECT access_id
      FROM mail.mailbox_access
      WHERE mailbox_id = ${mailboxId}::uuid
    `;
    await tx`
      DELETE FROM mail.mailboxes
      WHERE id = ${mailboxId}::uuid
    `;
    for (const access of accessRows) {
      await tx`
        DELETE FROM auth.access
        WHERE id = ${access.access_id}::uuid
      `;
    }
    const [remainingMailbox] = await tx<{ count: number }[]>`
      SELECT count(*)::int AS count
      FROM mail.mailboxes
      WHERE id = ${mailboxId}::uuid
    `;
    if (!remainingMailbox || remainingMailbox.count !== 0) fail(`fixture cleanup incomplete for mailbox ${mailboxId}`);
    for (const access of accessRows) {
      const [remainingAccess] = await tx<{ count: number }[]>`
        SELECT count(*)::int AS count
        FROM auth.access
        WHERE id = ${access.access_id}::uuid
      `;
      if (!remainingAccess || remainingAccess.count !== 0) {
        fail(`fixture cleanup incomplete for access ${access.access_id}`);
      }
    }
  });
  createdMailboxId = null;
  ok("fixture removed");
};

let fixture: Fixture | null = null;
try {
  assertLocalTarget();
  const { initializePlatform } = await import("@k2b/cloud/start");
  await initializePlatform({ appId: "mail", source: "env" });
  fixture = await createFixture();
  await runSmoke(fixture);
} catch (error) {
  console.error(`\nMail browser smoke failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  await cleanup(fixture).catch((error) => {
    console.error(`fixture cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
