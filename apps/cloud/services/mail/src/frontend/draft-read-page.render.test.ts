import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import * as rail from "@k2b/cloud/services/rail-snapshot";
import { buildProjectedUser } from "@k2b/cloud/services/session/user";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import type { MailDraft } from "../contracts";
import * as access from "../service/access";
import * as drafts from "../service/drafts";
import * as mailboxes from "../service/mailboxes";
import * as messages from "../service/messages";
import * as publicResources from "../service/public-resources";

const root = mkdtempSync(join(tmpdir(), "mail-draft-read-page-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

afterAll(() => rmSync(root, { recursive: true, force: true }));
// The real Mail page router, so a missing route registration fails here.
const { default: mailPages } = await import("./index");

const userId = "11111111-1111-4111-8111-111111111111";
const mailboxId = "22222222-2222-4222-8222-222222222222";
const draftId = "33333333-3333-4333-8333-333333333333";
const draft: MailDraft = {
  id: draftId,
  mailboxId,
  conversationId: null,
  intent: "new",
  sourceMessageId: null,
  derivedFromMessageId: null,
  derivationKind: null,
  quoteSource: null,
  senderIdentityId: "66666666-6666-4666-8666-666666666666",
  to: [{ name: "Ada Customer", address: "customer@example.test" }],
  cc: [{ name: null, address: "copy@example.test" }],
  bcc: [],
  subject: "Quarterly offer",
  body: "Please find **our offer** attached.",
  format: "markdown",
  priority: "normal",
  requestDeliveryReceipt: false,
  requestReadReceipt: false,
  attachments: [],
  suggestion: false,
  suggestedBy: null,
  createdBy: { kind: "user", userId },
  lastEditedBy: { kind: "user", userId },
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
  const user = buildProjectedUser({ id: userId, provider: "local", profile: "user", uid: "reader", display_name: "Test Reader" });
  spies.push(spyOn(services.session, "getToken").mockReturnValue("test-session"));
  spies.push(
    spyOn(services.session, "authenticateRequest").mockResolvedValue({
      user,
      data: { userId, sid: "test", authEpoch: 0, kind: "web", expiresAt: "2099-01-01T00:00:00Z" },
    }),
  );
  spies.push(
    spyOn(rail, "readRailSnapshot").mockResolvedValue({
      revision: 0,
      visibility: {},
      shortcuts: [],
      showNames: true,
      managedShortcuts: [],
    }),
  );
  spies.push(spyOn(messages, "listFolders").mockResolvedValue(ok([])));
  spies.push(spyOn(publicResources, "resolveActiveMailboxId").mockResolvedValue(mailboxId));
  spies.push(spyOn(publicResources, "resolveMailboxPublicId").mockResolvedValue(draftId));
  spies.push(
    spyOn(mailboxes, "getMailbox").mockResolvedValue(
      ok({
        accessScope: "mailbox",
        id: mailboxId,
        name: "Vertrieb Nord",
        description: null,
        health: "active",
        healthReason: null,
        syncEnabled: true,
        searchBackend: "postgres",
        automaticReplyManagementPermission: "admin",
        draftEditMode: "lock",
        composeSafety: { internalDomains: [], largeRecipientThreshold: 20 },
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-10-01T00:00:00.000Z",
      }),
    ),
  );
});

const request = (locale = "en", query = "") =>
  new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>()
    .use("*", async (c, next) => {
      c.set("runtime", { apps: [] });
      await next();
    })
    .route("/app/mail", mailPages)
    .request("https://cloud.example.test/app/mail/Box001/drafts/Drf001" + query, { headers: { "accept-language": locale } });

test("the registered draft route leads a reader to the draft in its mailbox", async () => {
  const required = spyOn(access, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Read only")));
  spies.push(required, spyOn(drafts, "getDraft").mockResolvedValue(ok(draft)));
  const response = await request();
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/app/mail/Box001?draftView=Drf001");
  expect(required).toHaveBeenCalledWith(expect.anything(), mailboxId, "write");
});

test("review links reach the mailbox unchanged, where its reader checks the version", async () => {
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok(draft)));
  for (const query of ["?revision=2", "?revision=0", "?revision=abc", "?revision=1.5", "?revision=1&sendContent=" + "a".repeat(64)]) {
    const response = await request("de", query);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/app/mail/Box001?draftView=Drf001&" + query.slice(1));
  }
});

test("a draft the caller may not read shows nothing of it", async () => {
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(fail(err.notFound("Draft"))));

  const response = await request();

  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("Quarterly offer");
});

test("a mailbox the caller may not read answers 404 and shows neither its name nor the draft", async () => {
  const draftRead = spyOn(drafts, "getDraft").mockResolvedValue(ok(draft));
  // The service's real answer for a caller without access is 403; the page answers as for an unknown address.
  spies.push(
    draftRead,
    spyOn(mailboxes, "getMailbox").mockResolvedValue(fail(err.forbidden("Access denied"))),
    spyOn(access, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Access denied"))),
  );
  const response = await request();
  expect(response.status).toBe(404);
  const html = await response.text();
  expect(html).not.toContain("Vertrieb Nord");
  expect(html).not.toContain("Quarterly offer");
});

test("a draft read refused for access answers 404 as well", async () => {
  spies.push(
    spyOn(drafts, "getDraft").mockResolvedValue(fail(err.forbidden("Access denied"))),
    spyOn(access, "requireMailboxAccess").mockResolvedValue(fail(err.forbidden("Access denied"))),
  );
  const response = await request();
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain("Quarterly offer");
});

test("a refusal for a caller who can read the mailbox keeps 403, through the shared page mapping", async () => {
  spies.push(
    spyOn(drafts, "getDraft").mockResolvedValue(fail(err.forbidden("Access denied"))),
    spyOn(access, "requireMailboxAccess").mockResolvedValue(ok({ scope: "mailbox", permission: "read", userId })),
  );
  expect((await request()).status).toBe(403);
});
