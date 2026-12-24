import { expect, mock, spyOn, test } from "bun:test";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import { DEFAULT_MAIL_CONTACT_DIRECTORY } from "../../contact-directory-settings";
import type { MailDraft, MailDraftSeed, SenderIdentity } from "../../contracts";
import type { MailComposeIntentProps } from "./mail-compose-intent-state";

if (!isServer)
  test("contact Commands read with current authority, never create a draft, and recover from denied access", async () => {
    const dom = createDomTestHarness();
    const { openCommand } = await import("@k2b/cloud/browser/commands");
    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    let denied = false;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith("/contacts/contact.read"))
          return denied
            ? Response.json({ code: "FORBIDDEN", message: "Not allowed" }, { status: 403 })
            : Response.json({
                data: {
                  id: "cont01",
                  bookId: "book01",
                  displayName: "Ada Example",
                  companyName: null,
                  jobTitle: null,
                  emails: [{ email: "ada@example.test", label: "Work" }],
                  phones: [],
                  updatedAt: "2026-08-18T12:00:00.000Z",
                },
              });
        throw new Error(`Unexpected request: ${url}`);
      },
      { preconnect: originalFetch.preconnect },
    );
    const { createMailComposeIntent } = await import("./mail-compose-intent-state");
    let intent!: ReturnType<typeof createMailComposeIntent>;
    const dispose = render(() => {
      intent = createMailComposeIntent({
        currentUserId: "Usr001",
        mailboxes: [{ id: "mail01", name: "Mailbox", description: null, canManage: false }],
        initialMailboxId: "",
        autoStart: false,
        mailto: null,
        returnHref: null,
        contactDirectory: DEFAULT_MAIL_CONTACT_DIRECTORY,
        currentUserEmail: null,
      });
      return null;
    }, dom.root);
    const target = { command: "mail.compose", input: { contact: { type: "contacts.contact", id: "cont01" } } };
    try {
      await openCommand(target.command, target.input);
      expect(intent.intentData()?.to.map((recipient) => recipient.address)).toEqual(["ada@example.test"]);
      expect(calls).toEqual(["/api/capabilities/v1/queries/contacts/contact.read"]);
      denied = true;
      await openCommand(target.command, target.input);
      expect(intent.intentData()?.to).toEqual([]);
      expect(intent.commandError()).toContain("unavailable");
      denied = false;
      const retry = intent.retryCommand();
      expect(retry).toBeDefined();
      await retry!();
      expect(intent.intentData()?.to.map((recipient) => recipient.address)).toEqual(["ada@example.test"]);
      expect(calls).toHaveLength(3);
      expect(calls.every((url) => url.endsWith("/contacts/contact.read"))).toBe(true);
    } finally {
      dispose();
      globalThis.fetch = originalFetch;
      dom.cleanup();
    }
  });

const unverifiedIdentity = (statusReason: SenderIdentity["statusReason"]): SenderIdentity => ({
  id: "Send01",
  mailboxId: "mail01",
  label: "Support",
  displayName: "Support",
  fromAddress: "support@example.test",
  replyTo: null,
  defaultCc: [],
  defaultBcc: [],
  defaultFormat: "markdown",
  defaultPriority: "normal",
  defaultDeliveryReceipt: false,
  defaultReadReceipt: false,
  vcard: null,
  envelopeSender: null,
  defaultSignatureTemplateId: null,
  transport: {
    mode: "mailbox",
    host: null,
    port: null,
    tlsMode: null,
    username: null,
    secret: { kind: null, isSet: false },
    revision: 0,
    status: "active",
    capabilities: { dsn: false, size: false, maxMessageBytes: null },
    lastVerifiedAt: null,
    lastError: null,
  },
  authenticationPolicy: { automation: "mailbox" },
  sentFolderId: null,
  draftsFolderId: null,
  isDefault: true,
  status: "unverified",
  statusReason,
  pendingVerificationCommandId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const verifiedIdentity = (id: string, label: string): SenderIdentity => ({
  ...unverifiedIdentity(null),
  id,
  label,
  isDefault: false,
  status: "verified",
});

const intentSeed = (mailboxId: string, senderIdentityId: string): MailDraftSeed => ({
  id: "20000000-0000-4000-8000-000000000002",
  mailboxId,
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  content: {
    quoteSource: null,
    senderIdentityId,
    to: [{ name: null, address: "ada@example.test" }],
    cc: [],
    bcc: [],
    subject: "Hello",
    body: "",
    format: "markdown",
    priority: "normal",
    requestDeliveryReceipt: false,
    requestReadReceipt: false,
  },
  attachments: [],
  origin: { kind: "compose", input: { quoteSource: null, senderIdentityId, to: [], cc: [], bcc: [], subject: "", body: "" } },
  createdAt: "2026-11-06T10:00:00.000Z",
});

/** The draft the server materializes from the seed; Mail then opens it as a window (`?draft=`). */
const materializedDraft = (mailboxId: string, senderIdentityId: string): MailDraft => ({
  id: "Drf0New1",
  mailboxId,
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  quoteSource: null,
  senderIdentityId,
  to: [{ name: null, address: "ada@example.test" }],
  cc: [],
  bcc: [],
  subject: "Hello",
  body: "",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
  attachments: [],
  suggestion: false,
  suggestedBy: null,
  createdBy: { kind: "user", userId: "Usr001" },
  lastEditedBy: { kind: "user", userId: "Usr001" },
  lastEditedByDisplayName: "Reader",
  recoveryCopyCount: 0,
  revision: 1,
  state: "draft",
  deliveryClass: "normal",
  signatureTemplateId: null,
  createdAt: "2026-11-06T10:00:00.000Z",
  updatedAt: "2026-11-06T10:00:00.000Z",
});

/** Renders the compose page against a fake Mail API and records each request and the final redirect. */
const renderIntentPage = async (
  props: {
    mailboxIds: string[];
    initialMailboxId: string;
    directIdentityId?: string | null;
    returnHref?: string | null;
    mailto?: string | null;
    /** A Command link the page opens with, as another app builds it. */
    commandLink?: string;
  },
  api: { identities?: SenderIdentity[]; seedStatus?: number } = {},
) => {
  const dom = createDomTestHarness();
  if (props.commandLink) dom.window.history.replaceState(null, "", props.commandLink);
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
  const replace = spyOn(dom.window.location, "replace").mockImplementation(() => {});
  const originalFetch = globalThis.fetch;
  const requests: Array<{ method: string; url: string; body: unknown }> = [];
  let releaseSeed = () => {};
  const seedGate = new Promise<void>((resolve) => {
    releaseSeed = resolve;
  });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
      const url = new URL(request.url).pathname;
      const body = request.method === "POST" ? await request.json() : null;
      requests.push({ method: request.method, url, body });
      if (url.endsWith("/sender-identities")) return Response.json(api.identities ?? []);
      if (url.endsWith("/contacts/contact.read"))
        return Response.json({
          data: {
            id: "cont01",
            bookId: "book01",
            displayName: "Ada Example",
            companyName: null,
            jobTitle: null,
            emails: [{ email: "ada@example.test", label: "Work" }],
            phones: [],
            updatedAt: "2026-08-18T12:00:00.000Z",
          },
        });
      if (url.endsWith("/draft-seeds")) {
        await seedGate;
        const mailboxId = url.split("/").at(-2)!;
        const senderIdentityId = (body as { origin: { input: { senderIdentityId: string } } }).origin.input.senderIdentityId;
        return api.seedStatus
          ? Response.json({ code: "INTERNAL", message: "Mail is unavailable" }, { status: api.seedStatus })
          : Response.json(intentSeed(mailboxId, senderIdentityId));
      }
      if (url.endsWith("/draft-seeds/materialize")) {
        const mailboxId = url.split("/").at(-3)!;
        return Response.json(materializedDraft(mailboxId, (body as { draft: { senderIdentityId: string } }).draft.senderIdentityId));
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const { MailComposeDialogV2 } = await import("./v2/MailComposeDialogV2");
  const opened = mock((_draft: MailDraft) => {});
  const closed = mock(() => {});
  const View = (view: MailComposeIntentProps) => <MailComposeDialogV2 {...view} open={opened} onClose={closed} />;
  delegateEvents(["click"]);
  const dispose = render(
    () => (
      <View
        currentUserId="Usr001"
        mailboxes={props.mailboxIds.map((id) => ({ id, name: `Mailbox ${id}`, description: null, canManage: false }))}
        initialMailboxId={props.initialMailboxId}
        directIdentityId={props.directIdentityId}
        commandPending={Boolean(props.commandLink)}
        autoStart={true}
        mailto={props.mailto === undefined ? "mailto:ada@example.test?subject=Hello" : props.mailto}
        returnHref={props.returnHref ?? null}
        contactDirectory={DEFAULT_MAIL_CONTACT_DIRECTORY}
        currentUserEmail={null}
      />
    ),
    dom.root,
  );
  // The test's own timeout bounds the wait.
  const waitFor = async (condition: () => boolean) => {
    while (!condition()) await Bun.sleep(5);
  };
  return {
    dom,
    requests,
    replace,
    opened,
    closed,
    releaseSeed,
    waitFor,
    seedPosts: () => requests.filter((request) => request.url.endsWith("/draft-seeds")),
    materializePosts: () => requests.filter((request) => request.url.endsWith("/draft-seeds/materialize")),
    labels: () => Array.from(dom.root.querySelectorAll("label")).map((label) => label.textContent),
    // a v2 dialog stands outside the page's root
    button: (name: string) =>
      Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.includes(name)),
    notice: (tone: string) => document.querySelector(`[data-k2-part="Notice"][data-tone="${tone}"]`),
    cleanup: async () => {
      dispose();
      // a closing v2 dialog still asks the document for the focus a moment later
      await Bun.sleep(20);
      releaseSeed();
      globalThis.fetch = originalFetch;
      if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
      dom.cleanup();
    },
  };
};

if (!isServer)
  test("on UI v2 New message opens the draft at once from the remembered sender, with what the email link brings", async () => {
    const page = await renderIntentPage(
      { mailboxIds: ["mail01"], initialMailboxId: "mail01", directIdentityId: null },
      { identities: [verifiedIdentity("Send01", "Support"), verifiedIdentity("Send02", "Sales")] },
    );
    // remembered before the senders arrive (their request answers later)
    localStorage.setItem("cloud:mail:last-sender:mail01", "Send02");
    try {
      page.releaseSeed();
      await page.waitFor(() => page.opened.mock.calls.length === 1);
      // nothing to choose first: no dialog, one draft from the remembered sender, opened over the mailbox
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(page.seedPosts()).toHaveLength(1);
      expect(page.seedPosts()[0]!.body).toMatchObject({
        origin: { input: { senderIdentityId: "Send02", to: [{ address: "ada@example.test" }], subject: "Hello" } },
      });
      expect(page.opened.mock.calls[0]![0]).toMatchObject({ id: "Drf0New1", mailboxId: "mail01" });
      expect(page.replace).not.toHaveBeenCalled();
    } finally {
      await page.cleanup();
    }
  });

if (!isServer)
  test("a missing sender points a writer without Manage access to an administrator and opens no draft", async () => {
    const page = await renderIntentPage({ mailboxIds: ["mail01"], initialMailboxId: "mail01", directIdentityId: null }, { identities: [] });
    try {
      await page.waitFor(() => Boolean(page.button("Cancel")));
      expect(page.dom.document.body.textContent).toContain("Sender missing");
      expect(page.dom.document.body.textContent).toContain("Someone with Manage access");
      expect(page.button("Set up sender")).toBeUndefined();
      expect(page.seedPosts()).toHaveLength(0);
      page.button("Cancel")!.click();
      expect(page.closed).toHaveBeenCalledTimes(1);
    } finally {
      await page.cleanup();
    }
  });

if (!isServer)
  test("on UI v2 an email link that is not valid says why and starts nothing", async () => {
    const page = await renderIntentPage({ mailboxIds: ["mail01"], initialMailboxId: "mail01", mailto: "mailto:not an address" });
    try {
      await page.waitFor(() => Boolean(page.notice("bad")));
      await Bun.sleep(20);
      expect(page.seedPosts()).toHaveLength(0);
    } finally {
      await page.cleanup();
    }
  });
