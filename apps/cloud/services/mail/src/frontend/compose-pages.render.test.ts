import { afterAll, afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as cloudAi from "@k2b/cloud/ai";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as server from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import * as rail from "@k2b/cloud/services/rail-snapshot";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { type ComposeTemplate, composeSafetyConfigSchema, type Mailbox, type MailDraft } from "../contracts";
import * as access from "../service/access";
import * as integrations from "../service/app-integrations";
import * as composeTemplates from "../service/compose-templates";
import * as contactDirectory from "../service/contact-directory";
import * as draftUploads from "../service/draft-uploads";
import * as drafts from "../service/drafts";
import * as mailboxes from "../service/mailboxes";
import * as messages from "../service/messages";
import * as publicResources from "../service/public-resources";
import * as scheduledSends from "../service/scheduled-sends";
import * as senderIdentities from "../service/sender-identities";

const root = mkdtempSync(join(tmpdir(), "mail-compose-page-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

afterAll(() => rmSync(root, { recursive: true, force: true }));
const { default: seedPage } = await import("./[mailboxId]/compose/local/[seedId]/page");
const { default: draftPage } = await import("./[mailboxId]/compose/[draftId]/page");
const { default: draftPanelPage } = await import("./[mailboxId]/compose/[draftId]/panel/page");

const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "writer",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Test",
  sn: "Writer",
  displayName: "Test Writer",
  mail: "writer@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;
const mailboxId = "22222222-2222-4222-8222-222222222222";
const mailboxShortId = "Box001";
const mailbox: Mailbox = {
  accessScope: "assigned",
  id: mailboxId,
  name: "Support",
  description: null,
  health: "active",
  healthReason: null,
  syncEnabled: true,
  searchBackend: "postgres",
  automaticReplyManagementPermission: "admin",
  draftEditMode: "lock",
  composeSafety: composeSafetyConfigSchema.parse({}),
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};
const draftId = "33333333-3333-4333-8333-333333333333";
const draft: MailDraft = {
  id: draftId,
  mailboxId,
  conversationId: "44444444-4444-4444-8444-444444444444",
  intent: "reply",
  sourceMessageId: "55555555-5555-4555-8555-555555555555",
  derivedFromMessageId: null,
  derivationKind: null,
  quoteSource: null,
  senderIdentityId: "66666666-6666-4666-8666-666666666666",
  to: [{ name: null, address: "customer@example.test" }],
  cc: [],
  bcc: [],
  subject: "Re: Order",
  body: "Thanks.",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
  attachments: [],
  suggestion: false,
  suggestedBy: null,
  createdBy: { kind: "user", userId: user.id },
  lastEditedBy: { kind: "user", userId: user.id },
  lastEditedByDisplayName: "Test Writer",
  recoveryCopyCount: 0,
  revision: 1,
  state: "draft",
  deliveryClass: "normal",
  signatureTemplateId: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});
beforeEach(() => {
  spies.push(
    spyOn(contactDirectory, "requestContactDirectory").mockResolvedValue({
      suggest: null,
      resolve: null,
      read: null,
      listWritableBooks: null,
      create: null,
    }),
  );
  spies.push(spyOn(cloudAi, "getLiveDictationStatus").mockResolvedValue({ available: false, reason: "not_configured" }));
  spies.push(spyOn(services.coreSettings, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(services, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(
    spyOn(rail, "readRailSnapshot").mockResolvedValue({
      revision: 0,
      visibility: {},
      shortcuts: [],
      showNames: true,
      managedShortcuts: [],
    }),
  );
  spies.push(spyOn(publicResources, "resolveActiveMailboxId").mockResolvedValue(mailboxId));
  spies.push(
    spyOn(publicResources, "publicIds").mockImplementation(
      async (_table, ids) => new Map(ids.flatMap((id) => (id ? [[id, mailboxShortId] as const] : []))),
    ),
  );
  spies.push(spyOn(mailboxes, "getMailbox").mockResolvedValue(ok(mailbox)));
  spies.push(spyOn(senderIdentities, "listSenderIdentities").mockResolvedValue(ok([])));
  spies.push(spyOn(composeTemplates, "listComposeTemplates").mockResolvedValue(ok([])));
  spies.push(spyOn(composeTemplates, "listComposeSignatureDefaults").mockResolvedValue(ok([])));
  spies.push(spyOn(publicResources, "resolveMailboxPublicId").mockResolvedValue(draftId));
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok(draft)));
  spies.push(spyOn(draftUploads, "listUnfinishedDraftAttachmentUploads").mockResolvedValue(ok([])));
  spies.push(
    spyOn(integrations, "getSpacesMailIntegrationAvailability").mockResolvedValue({
      invitations: false,
      settings: false,
      composer: false,
      context: false,
    }),
  );
});

const request = (path: string) => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("user", user);
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "oauth");
    c.set("credentialScopes", ["mail:read"]);
    c.set("runtime", {
      apps: [
        {
          id: "mail",
          name: "Mail",
          icon: "ti ti-mail",
          description: "Mail",
          routes: ["/app/mail"],
          appearance: { accent: "#0f766e" },
        },
      ],
    });
    await next();
  });
  app.get("/app/mail/:mailboxId/compose/local/:seedId", ...seedPage);
  app.get("/app/mail/:mailboxId/compose/:draftId", ...draftPage);
  app.get("/app/mail/:mailboxId/compose/:draftId/panel", ...draftPanelPage);
  return app.request(`https://cloud.example.test/app/mail/${mailboxShortId}/compose/${path}`);
};
let pendingApprovals: ReturnType<typeof spyOn<typeof server, "loadPendingApprovals">>;
beforeEach(() => {
  pendingApprovals = spyOn(server, "loadPendingApprovals").mockResolvedValue({ items: [], nextCursor: null, count: 0, elsewhere: 0 });
  spies.push(pendingApprovals);
  spies.push(
    spyOn(messages, "listFolders").mockResolvedValue(
      ok([{ id: "44444444-4444-4444-8444-444444444441", configuredRole: "drafts" }] as never),
    ),
  );
});

test("a draft page asks for the approvals whose review links to this draft", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "assigned", permission: "write", userId: user.id })));

  expect((await request("Drf001?window=1")).status).toBe(302);
  expect(pendingApprovals).toHaveBeenCalledWith(expect.anything(), { app: "mail", link: `/app/mail/${mailboxShortId}/compose/Drf001` });
});

const location = (response: Response) => new URL(response.headers.get("location")!, "https://cloud.example.test");

test("an old link to a reply opens its conversation with the draft open; an open approval opens the reader", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "assigned", permission: "write", userId: user.id })));

  const redirected = await request("Drf001");
  expect(redirected.status).toBe(302);
  const target = location(redirected);
  expect(target.pathname).toBe(`/app/mail/${mailboxShortId}`);
  expect(target.searchParams.get("conversation")).toBe(mailboxShortId);
  expect(target.searchParams.get("draft")).toBe("Drf001");

  pendingApprovals.mockResolvedValue({ items: [], nextCursor: null, count: 1, elsewhere: 0 });
  expect(location(await request("Drf001")).searchParams.get("draftView")).toBe("Drf001");
});

test("an old link to a new message and an old own-window link open the draft's window in Mail", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));

  // `?window=1` of a reply: the reply opens in a window over its mailbox.
  const popout = location(await request("Drf001?window=1"));
  expect(popout.pathname).toBe(`/app/mail/${mailboxShortId}`);
  expect(popout.searchParams.get("draft")).toBe("Drf001");
  expect(popout.searchParams.has("conversation")).toBe(false);

  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok({ ...draft, conversationId: null, intent: "new" })));
  for (const path of ["Drf001", "Drf001?window=1"]) {
    const response = await request(path);
    expect(response.status).toBe(302);
    expect(location(response).search).toBe("?draft=Drf001");
  }
});

// A draft that waits for an approval, and one that is no longer a draft, are read in their mailbox beside
// the Drafts list (`draftView`), where the approvals stand before the text; an open draft goes to its editor.
test("a waiting or completed draft opens in its mailbox; an open one in its editor", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
  const templates = spyOn(composeTemplates, "listComposeTemplates");
  spies.push(templates);
  const inMailbox = `/app/mail/${mailboxShortId}?folder=${mailboxShortId}&draftView=Drf001`;

  pendingApprovals.mockResolvedValue({ items: [], nextCursor: null, count: 1, elsewhere: 0 });
  const waiting = await request("Drf001");
  expect(waiting.status).toBe(302);
  expect(waiting.headers.get("location")).toBe(inMailbox);

  pendingApprovals.mockResolvedValue({ items: [], nextCursor: null, count: 0, elsewhere: 0 });
  for (const state of ["sent", "discarded"] as const) {
    spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok({ ...draft, state })));
    const response = await request("Drf001");
    expect({ state, location: response.headers.get("location") }).toEqual({ state, location: inMailbox });
  }

  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok(draft)));
  const open = await request("Drf001");
  expect(open.status).toBe(302);
  expect(location(open).searchParams.get("draft")).toBe("Drf001");
  // Redirecting loads no composer
  expect(templates).not.toHaveBeenCalled();
});

const pages = [{ path: "local/seed-1", island: "MailSeedComposePageV2" }];

test("the provider draft frame authorizes its writer and renders only PanelLayout with the real composer", async () => {
  const required = spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "assigned", permission: "write", userId: user.id }));
  spies.push(required);
  const response = await request("Drf001/panel");
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("MailDraftPanel");
  expect(html).toContain("data-cloud-panel-page");
  // The panel page is the v2 scope (PanelLayout ui="v2"): its 16 px text edge and v2 states.
  expect(html).toMatch(/class="cloud-panel-page k2-ui"[^>]*data-ui="v2"/);
  expect(html).toContain("--app-accent:#0f766e");
  expect(html).toContain('data-panel-provider="mail"');
  expect(html).not.toContain('id="cloud-panel"');
  expect(html).not.toContain('id="cloud-canvas"');
  expect(html).toContain("customer@example.test");
  // The draft stands in the compose mockup's frame on the server already, as the panel's first render draws it.
  expect(html).toMatch(/data-k2-part="Composer"[^>]*data-variant="fill"|data-variant="fill"[^>]*data-k2-part="Composer"/);
  expect(html).not.toContain("mail-inline-draft-head");
  expect(required).toHaveBeenCalledWith(expect.objectContaining({ accessSubject: { type: "user", userId: user.id } }), mailboxId, "write");
  expect(pendingApprovals).toHaveBeenCalledWith(expect.anything(), { app: "mail", link: `/app/mail/${mailboxShortId}/compose/Drf001` });
});

test("the provider frame fails closed without leaking a composer, mailbox or draft on revoked access", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Access denied"))));
  const response = await request("Drf001/panel");
  expect(response.status).toBe(403);
  const html = await response.text();
  expect(html).toContain("data-cloud-panel-page");
  expect(html).toMatch(
    /data-k2-part="Empty"[\s\S]*data-name="lock"[\s\S]*<h2\b[^>]*>Draft not available<\/h2>[\s\S]*It may be gone, or you may no longer have access\./,
  );
  expect(html).not.toContain("k2b-placeholder");
  expect(html).not.toContain("MailDraftPanel");
  expect(html).not.toContain("customer@example.test");
  expect(html).not.toContain('id="cloud-panel"');
});

// A reload in the Undo window or after scheduling renders the same state the panel showed: from the server's send.
const sentAt = Date.parse("2026-10-11T10:00:00.000Z");
const submission = "44444444-4444-4444-8444-444444444444";
for (const [name, delivery, title, sentence, action] of [
  [
    "in the Undo window",
    { submissionId: submission, scheduledAt: null, undoUntil: new Date(sentAt + 15_000).toISOString(), waiting: true },
    "Message is being sent",
    "The message goes out in 15 s.",
    "Undo",
  ],
  [
    "scheduled",
    { submissionId: submission, scheduledAt: "2026-10-11T11:00:00.000Z", undoUntil: "2026-10-11T11:00:00.000Z", waiting: true },
    "Message scheduled",
    "It goes out on",
    "Change",
  ],
  [
    "on its way",
    { submissionId: submission, scheduledAt: null, undoUntil: new Date(sentAt - 1).toISOString(), waiting: false },
    "Message sent",
    "The message is on its way.",
    null,
  ],
] as const)
  test(`a sent draft's frame renders its send ${name} on the server, as the panel showed it before the reload`, async () => {
    setSystemTime(sentAt);
    try {
      spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
      spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok({ ...draft, state: "scheduled" })));
      const read = spyOn(scheduledSends, "getDraftDelivery").mockResolvedValue(ok(delivery));
      spies.push(read);
      const response = await request("Drf001/panel");
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(read).toHaveBeenCalledWith(expect.objectContaining({ mailboxId, draftId }));
      expect(html).toMatch(/data-k2-part="Empty"[^>]*data-fill/);
      expect(html).toMatch(new RegExp(`<h2\\b[^>]*k2-state-title[^>]*>${title}</h2>`));
      expect(html).toContain(sentence);
      expect(html).toContain(`data-name="${delivery.scheduledAt ? "calendar" : "inbox"}"`);
      if (action) expect(html).toContain(`<span class="k2-btn-label">${action}</span>`);
      else expect(html).not.toMatch(/<span class="k2-btn-label">(Undo|Change)<\/span>/);
      // The send's id reaches the page as its public id only.
      expect(html).not.toContain(submission);
      expect(html).not.toContain("mail-inline-draft");
    } finally {
      setSystemTime();
    }
  });

test("a draft still being written loads no send", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
  const read = spyOn(scheduledSends, "getDraftDelivery");
  spies.push(read);
  const response = await request("Drf001/panel");
  expect(response.status).toBe(200);
  expect(read).not.toHaveBeenCalled();
});

test("a failed draft read shows the error illustration without the composer", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(fail(err.internal("Database unavailable"))));
  const response = await request("Drf001/panel");
  expect(response.status).toBe(500);
  const html = await response.text();
  expect(html).toMatch(/data-k2-part="Empty"[\s\S]*data-name="error"/);
  expect(html).not.toContain("MailDraftPanel");
  expect(html).not.toContain("Database unavailable");
});

for (const page of pages) {
  test(`a writer of assigned conversations opens ${page.island}`, async () => {
    const required = spyOn(access, "requireMailboxAccess").mockResolvedValue(
      ok({ scope: "assigned", permission: "write", userId: user.id }),
    );
    spies.push(required);

    const response = await request(page.path);

    expect(required).toHaveBeenCalledWith(
      expect.objectContaining({ accessSubject: { type: "user", userId: user.id } }),
      mailboxId,
      "write",
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(page.island);
  });

  test(`${page.island} loads only signature names and personal defaults, with empty lists on failure`, async () => {
    spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
    const signatureId = "77777777-7777-4777-8777-777777777777";
    const template: ComposeTemplate = {
      id: signatureId,
      mailboxId,
      kind: "signature",
      scope: "private",
      ownerUserId: user.id,
      name: "Personal sign-off",
      shortcut: "sig",
      body: "Private template source",
      revision: 1,
      archivedAt: null,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
    };
    const templates = spyOn(composeTemplates, "listComposeTemplates").mockResolvedValue(
      ok([template, { ...template, kind: "snippet", name: "Snippet name" }]),
    );
    const entry = { mailboxId, senderIdentityId: draft.senderIdentityId, templateId: signatureId, revision: 1, updatedAt: draft.updatedAt };
    const defaults = spyOn(composeTemplates, "listComposeSignatureDefaults").mockResolvedValue(
      ok([
        { ...entry, userId: user.id },
        { ...entry, userId: null },
      ]),
    );
    spies.push(templates, defaults);
    const html = await (await request(page.path)).text();
    expect(templates).toHaveBeenCalledWith(expect.objectContaining({ actor: { kind: "user", user } }), mailboxId);
    expect(defaults).toHaveBeenCalledWith(expect.objectContaining({ actor: { kind: "user", user } }), mailboxId);
    expect(html).toContain("Personal sign-off");
    expect(html).not.toContain("Private template source");
    expect(html).not.toContain("Snippet name");
    expect(html).toContain("personalDefaults");
    templates.mockResolvedValue(fail(err.forbidden("Unavailable")));
    defaults.mockResolvedValue(fail(err.forbidden("Unavailable")));
    const fallback = await request(page.path);
    expect(fallback.status).toBe(200);
    expect(await fallback.text()).not.toContain("Personal sign-off");
  });

  test(`a reader without write access gets the shared 403 page instead of ${page.island}`, async () => {
    spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Access denied"))));

    const response = await request(page.path);

    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(page.island);
  });
}

for (const page of pages) {
  test(`${page.island} answers 404 for a mailbox the caller may not read, as for an unknown address`, async () => {
    spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Access denied"))));
    spies.push(spyOn(mailboxes, "getMailbox").mockResolvedValue(fail(err.forbidden("Access denied"))));
    const response = await request(page.path);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(page.island);
  });
}

test("an unsaved message's own window uses UI v2 while the browser reads the message", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
  const html = await (await request("local/seed-1?window=1")).text();
  expect(html).toContain("MailSeedComposePageV2");
  expect(html).not.toContain("MailDraftSeedComposerPage");
  expect(html).toContain('data-k2-part="Loading"');
});

test("a draft hidden from a member of the mailbox answers 404 on its compose page", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "assigned", permission: "write", userId: user.id })));
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(fail(err.notFound("Draft"))));
  const response = await request("Drf001");
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("MailComposerPage");
});

for (const path of ["local/seed-1"]) {
  test(`compose ${path} keeps resolved credential limits for calendar discovery`, async () => {
    spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ permission: "write", scope: "assigned", userId: user.id })));
    expect((await request(path)).status).toBe(200);
    expect(integrations.getSpacesMailIntegrationAvailability).toHaveBeenCalledWith({
      actor: { kind: "user", user },
      accessSubject: { type: "user", userId: user.id },
      credentialKind: "oauth",
      scopes: ["mail:read"],
    });
  });
}
