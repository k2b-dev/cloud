import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import * as layoutHelp from "@k2b/cloud/ssr/help";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { stubRailSnapshot } from "../../../../tests/fixtures/rail-snapshot";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { MailDraft } from "../contracts";
import { drafts, mailboxes, messages } from "../service";
import * as access from "../service/access";
import * as publicResources from "../service/public-resources";

// The draft a review link points to, on UI v2: why it is shown (read only, or the version under review), and a review
// whose version is gone, said in the page with status 409.
const root = mkdtempSync(join(tmpdir(), "mail-draft-review-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./[mailboxId]/drafts/[draftId]/page");

const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "reader",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Test",
  sn: "Reader",
  displayName: "Test Reader",
  mail: "reader@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;
const mailboxId = "22222222-2222-4222-8222-222222222221";
const draftId = "33333333-3333-4333-8333-333333333331";
const draft = {
  id: draftId,
  revision: 3,
  subject: "Angebot Einbauschrank",
  body: "Guten Tag,\n\ngern verlängern wir das Angebot bis Ende Januar.",
  format: "markdown",
  to: [{ name: "Familie Oswald", address: "oswald@example.org" }],
  cc: [],
  bcc: [],
  attachments: [
    {
      id: "55555555-5555-4555-8555-555555555551",
      filename: "Angebot-4471.pdf",
      contentType: "application/pdf",
      byteLength: 212_000,
      contentHash: "0".repeat(64),
      position: 0,
      createdAt: "2026-10-01T09:00:00.000Z",
    },
  ],
  state: "draft",
  lastEditedByDisplayName: "Jan Kroll",
  updatedAt: "2026-10-01T09:30:00.000Z",
  senderIdentityId: null,
} as unknown as MailDraft;

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});
let canWrite: boolean;
beforeEach(() => {
  canWrite = false;
  spies.push(stubRailSnapshot());
  spies.push(spyOn(layoutHelp, "preloadLayoutHelp").mockResolvedValue(null));
  spies.push(spyOn(services.coreSettings, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(spyOn(services, "get").mockResolvedValue("https://cloud.example.test"));
  spies.push(
    spyOn(publicResources, "resolveActiveMailboxId").mockResolvedValue(mailboxId),
    spyOn(publicResources, "resolveMailboxPublicId").mockResolvedValue(draftId),
    spyOn(mailboxes, "getMailbox").mockResolvedValue(ok({ id: mailboxId, name: "Kontakt" } as never)),
    spyOn(drafts, "getDraft").mockResolvedValue(ok(draft)),
    spyOn(access, "requireMailboxAccess").mockImplementation(async () =>
      canWrite ? ok({ scope: "mailbox", permission: "write" } as never) : fail(err.forbidden("Read only")),
    ),
  );
});

const request = (query = "", pilot: string[] = ["*"]) => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime; settings: unknown } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("user", user);
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("credentialScopes", []);
    c.set("runtime", { apps: [{ id: "mail", name: "Mail", icon: "ti ti-mail", description: "Fixture", routes: ["/app/mail"] }] });
    c.set("settings", { mail: { ui_v2_pilot: pilot } });
    await next();
  });
  app.get("/app/mail/:mailboxId/drafts/:draftId", ...handler);
  return app.request(`https://cloud.example.test/app/mail/Box001/drafts/Drf001${query}`, { headers: { "accept-language": "de" } });
};

// On v2 a draft is read in its mailbox: the page leads there, beside the Drafts list (`draftView`), and keeps a review
// link's version, which the mailbox checks; a writer without a review gets the draft's editor.
const draftsFolderId = "44444444-4444-4444-8444-444444444441";
const inMailbox = (review = "") => `/app/mail/Box001?folder=Fld001&draftView=Drf001${review}`;
beforeEach(() => {
  spies.push(
    spyOn(messages, "listFolders").mockResolvedValue(
      ok([
        { id: "44444444-4444-4444-8444-444444444440", configuredRole: "inbox", providerRole: "inbox" },
        { id: draftsFolderId, configuredRole: "drafts", providerRole: "drafts" },
      ] as never),
    ),
    spyOn(publicResources, "publicIds").mockImplementation(
      async (_table, ids) => new Map(ids.includes(draftsFolderId) ? [[draftsFolderId, "Fld001"]] : []),
    ),
  );
});

test("a reader is led to the draft in its mailbox, beside the Drafts list", async () => {
  const response = await request();
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(inMailbox());
});

test("a review link keeps its version on the way, for reader and writer alike", async () => {
  const hash = "a".repeat(64);
  for (const write of [false, true]) {
    canWrite = write;
    const response = await request(`?revision=3&sendContent=${hash}`);
    expect({ write, status: response.status }).toEqual({ write, status: 302 });
    expect(response.headers.get("location")).toBe(inMailbox(`&revision=3&sendContent=${hash}`));
  }
});

test("a writer without a review is led into the draft's editor", async () => {
  canWrite = true;
  const response = await request();
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/app/mail/Box001/compose/Drf001");
});

test("without access the page answers as for an unknown address", async () => {
  spies.push(spyOn(drafts, "getDraft").mockResolvedValue(fail(err.forbidden("No access"))));
  expect((await request()).status).toBe(404);
});

test("outside the pilot the v1 page stays, with its 409 for a changed review", async () => {
  const response = await request("", []);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("gern verlängern wir das Angebot");
  expect(html).toContain("Angebot-4471.pdf");
  expect((await request("?revision=2", [])).status).toBe(409);
});
