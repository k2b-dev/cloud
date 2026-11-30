import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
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
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import { type ComposeTemplate, composeSafetyConfigSchema, type Mailbox, type MailDraft } from "../contracts";
import * as access from "../service/access";
import * as integrations from "../service/app-integrations";
import * as composeTemplates from "../service/compose-templates";
import * as draftUploads from "../service/draft-uploads";
import * as drafts from "../service/drafts";
import * as mailboxes from "../service/mailboxes";
import * as publicResources from "../service/public-resources";
import * as senderIdentities from "../service/sender-identities";

const root = mkdtempSync(join(tmpdir(), "mail-compose-page-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

afterAll(() => rmSync(root, { recursive: true, force: true }));
const { default: seedPage } = await import("./[mailboxId]/compose/local/[seedId]/page");
const { default: draftPage } = await import("./[mailboxId]/compose/[draftId]/page");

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

/** `pilot`: the administrator's list of the Mail v2 pilot (`*` for everyone); without it, nobody is in the pilot. */
const request = (path: string, pilot?: string[]) => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime; settings: unknown } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("user", user);
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "oauth");
    c.set("credentialScopes", ["mail:read"]);
    c.set("runtime", { apps: [] });
    if (pilot) c.set("settings", { mail: { ui_v2_pilot: pilot } });
    await next();
  });
  app.get("/app/mail/:mailboxId/compose/local/:seedId", ...seedPage);
  app.get("/app/mail/:mailboxId/compose/:draftId", ...draftPage);
  return app.request(`https://cloud.example.test/app/mail/${mailboxShortId}/compose/${path}`);
};
let pendingApprovals: ReturnType<typeof spyOn<typeof server, "loadPendingApprovals">>;
beforeEach(() => {
  pendingApprovals = spyOn(server, "loadPendingApprovals").mockResolvedValue({ items: [], nextCursor: null, count: 0, elsewhere: 0 });
  spies.push(pendingApprovals);
});

/** A draft that is no longer a draft keeps its page; every open draft goes to Mail. */
const keepDraftPage = () => spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok({ ...draft, state: "scheduled" })));

test("a draft page asks for the approvals whose review links to this draft", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "assigned", permission: "write", userId: user.id })));

  expect((await request("Drf001?window=1")).status).toBe(302);
  expect(pendingApprovals).toHaveBeenCalledWith(expect.anything(), { app: "mail", link: `/app/mail/${mailboxShortId}/compose/Drf001` });
});

const location = (response: Response) => new URL(response.headers.get("location")!, "https://cloud.example.test");

test("an old link to a reply opens its conversation with the draft open; an open approval keeps the page", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "assigned", permission: "write", userId: user.id })));

  const redirected = await request("Drf001");
  expect(redirected.status).toBe(302);
  const target = location(redirected);
  expect(target.pathname).toBe(`/app/mail/${mailboxShortId}`);
  expect(target.searchParams.get("conversation")).toBe(mailboxShortId);
  expect(target.searchParams.get("draft")).toBe(mailboxShortId);

  pendingApprovals.mockResolvedValue({ items: [], nextCursor: null, count: 1, elsewhere: 0 });
  expect((await request("Drf001")).status).toBe(200);
});

test("an old link to a new message and an old own-window link open the draft's window in Mail", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));

  // `?window=1` of a reply: the reply opens in a window over its mailbox.
  const popout = location(await request("Drf001?window=1"));
  expect(popout.pathname).toBe(`/app/mail/${mailboxShortId}`);
  expect(popout.searchParams.get("draft")).toBe(mailboxShortId);
  expect(popout.searchParams.has("conversation")).toBe(false);

  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok({ ...draft, conversationId: null, intent: "new" })));
  for (const path of ["Drf001", "Drf001?window=1"]) {
    const response = await request(path);
    expect(response.status).toBe(302);
    expect(location(response).search).toBe(`?draft=${mailboxShortId}`);
  }
});

test("a draft that is no longer a draft keeps its page, which explains what happened to it", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
  keepDraftPage();
  const response = await request("Drf001?window=1");
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("MailComposerPage");
});

test("on the v2 pilot a draft that waits for an approval shows itself, its approvals and the way to edit it", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
  const templates = spyOn(composeTemplates, "listComposeTemplates");
  spies.push(templates);
  pendingApprovals.mockResolvedValue({ items: [], nextCursor: null, count: 1, elsewhere: 0 });

  const response = await request("Drf001", ["*"]);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain('data-k2-part="Workspace"');
  // the mockup's "Entwurf" frame: where it stands, then the approvals before its text
  expect(html).toContain("Waits for approval");
  expect(html).toContain("MailDraftApprovals");
  expect(html).toContain("customer@example.test");
  // its one deed edits the draft in Mail, a reply in its conversation
  expect(html).toContain(`href="/app/mail/${mailboxShortId}?conversation=${mailboxShortId}&amp;draft=${mailboxShortId}"`);
  // the read view loads no composer: no templates, no v1 island
  expect(templates).not.toHaveBeenCalled();
  expect(html).not.toContain("MailComposerPage");
});

test("on the v2 pilot a draft that is no longer one says what became of it and leads to its message", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok({ ...draft, state: "sent" })));
  const sent = await (await request("Drf001", ["*"])).text();
  expect(sent).toContain("This message was sent by Test Writer");
  expect(sent).toContain(`href="/app/mail/${mailboxShortId}?conversation=${mailboxShortId}"`);
  expect(sent).not.toContain("MailDraftApprovals");

  // a discarded draft has nothing to open
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok({ ...draft, state: "discarded" })));
  const discarded = await (await request("Drf001", ["*"])).text();
  expect(discarded).toContain("This draft was discarded by Test Writer");
  expect(discarded).not.toContain("?conversation=");

  // an open draft without approvals still goes to Mail, as outside the pilot
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok(draft)));
  expect((await request("Drf001", ["*"])).status).toBe(302);
});

const pages = [
  { path: "local/seed-1", island: "MailDraftSeedComposerPage" },
  // Only a draft that is no longer a draft keeps this page; an open one goes to Mail (tested above).
  { path: "Drf001", island: "MailComposerPage" },
];

for (const page of pages) {
  test(`a writer of assigned conversations opens ${page.island}`, async () => {
    keepDraftPage();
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
    keepDraftPage();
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
    keepDraftPage();
    spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Access denied"))));

    const response = await request(page.path);

    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain(page.island);
  });
}

for (const page of pages) {
  test(`${page.island} answers 404 for a mailbox the caller may not read, as for an unknown address`, async () => {
    keepDraftPage();
    spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Access denied"))));
    spies.push(spyOn(mailboxes, "getMailbox").mockResolvedValue(fail(err.forbidden("Access denied"))));
    const response = await request(page.path);
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(page.island);
  });
}

// The own window of an unsaved message on the pilot: the v2 page, which loads until the browser reads the message.
test("on the v2 pilot an unsaved message's own window is the v2 page; outside it stays v1", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "write", userId: user.id })));
  const piloted = await (await request("local/seed-1?window=1", [user.mail])).text();
  expect(piloted).toContain("MailSeedComposePageV2");
  expect(piloted).not.toContain("MailDraftSeedComposerPage");
  // the message lives in the browser: the server draws the composer's place loading, never the v1 placeholder
  expect(piloted).toContain('data-k2-part="Loading"');
  const outside = await (await request("local/seed-1?window=1", ["someone-else@example.test"])).text();
  expect(outside).toContain("MailDraftSeedComposerPage");
  expect(outside).not.toContain("MailSeedComposePageV2");
});

test("a draft hidden from a member of the mailbox answers 404 on its compose page", async () => {
  spies.push(spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "assigned", permission: "write", userId: user.id })));
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(fail(err.notFound("Draft"))));
  const response = await request("Drf001");
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("MailComposerPage");
});

for (const path of ["Drf001", "local/seed-1"]) {
  test(`compose ${path} keeps resolved credential limits for calendar discovery`, async () => {
    keepDraftPage();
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
