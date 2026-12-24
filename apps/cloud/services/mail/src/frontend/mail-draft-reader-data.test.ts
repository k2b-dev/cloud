import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as server from "@k2b/cloud/server";
import { err, fail, ok } from "@k2b/stdlib";
import type { Context } from "hono";
import type { MailDraft } from "../contracts";
import { drafts, mailboxAccess, mailboxes, senderIdentities } from "../service";
import * as reviewReaders from "../service/capability-review-readers";
import * as publicResources from "../service/public-resources";
import { loadMailDraftReader } from "./mail-draft-reader-data";

// A draft in the mailbox's reader place, read once on the server. Every id is an internal UUID, as the services answer,
// so the page's links prove the public ids (an internal id in a link answers 404).
const mailboxId = "22222222-2222-4222-8222-222222222221";
const otherMailboxId = "22222222-2222-4222-8222-222222222222";
const draftId = "33333333-3333-4333-8333-333333333331";
const attachmentIds = ["55555555-5555-4555-8555-555555555551", "55555555-5555-4555-8555-555555555552"];
const publicOf = new Map([
  [mailboxId, "Box001"],
  [otherMailboxId, "Box002"],
  [draftId, "Drf001"],
  [attachmentIds[0]!, "Att001"],
  [attachmentIds[1]!, "Att002"],
  ["66666666-6666-4666-8666-666666666661", "Sid001"],
]);
const draft = {
  id: draftId,
  mailboxId,
  conversationId: null,
  revision: 3,
  subject: "Re: Treppe Haus am Hang",
  body: "Hallo Herr Winter,\n\nViele Grüße\nJan Kroll",
  format: "markdown",
  to: [{ name: "Architekturbüro Winter", address: "planung@architektur-winter.example" }],
  cc: [{ name: null, address: "jan@solberg-kramer.example" }],
  bcc: [{ name: "Archiv", address: "archiv@solberg-kramer.example" }],
  attachments: attachmentIds.map((id, position) => ({
    id,
    filename: position === 0 ? "Treppe-Hang-v3.pdf" : "Stufenplan.png",
    contentType: position === 0 ? "application/pdf" : "image/png",
    byteLength: 100_000 * (position + 1),
    contentHash: String(position).repeat(64),
    position,
    createdAt: "2026-11-25T16:00:00.000Z",
  })),
  state: "draft",
  senderIdentityId: "66666666-6666-4666-8666-666666666661",
  lastEditedByDisplayName: "Jan Kroll",
  updatedAt: "2026-11-25T16:20:00.000Z",
} as unknown as MailDraft;

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});
let canWrite: boolean;
let scope: "mailbox" | "assigned";
let writable: string[];
beforeEach(() => {
  canWrite = false;
  scope = "mailbox";
  writable = [mailboxId];
  spies.push(
    spyOn(server, "getDateConfig").mockReturnValue({ locale: "de", timeZone: "UTC" }),
    spyOn(server, "loadPendingApprovals").mockResolvedValue({ items: [], nextCursor: null, count: 0, elsewhere: 0 }),
    spyOn(publicResources, "resolveMailboxPublicId").mockResolvedValue(draftId),
    spyOn(publicResources, "publicIds").mockImplementation(
      async (_table, ids) => new Map(ids.flatMap((id) => (id && publicOf.has(id) ? [[id, publicOf.get(id)!] as const] : []))),
    ),
    spyOn(drafts, "getDraft").mockResolvedValue(ok(draft)),
    spyOn(mailboxAccess, "requireMailboxAccess").mockImplementation(async () =>
      canWrite ? ok({ scope, permission: "write" } as never) : fail(err.forbidden("Read only")),
    ),
    spyOn(senderIdentities, "listSenderIdentities").mockResolvedValue(
      ok([{ id: draft.senderIdentityId, displayName: "Kontakt", fromAddress: "kontakt@solberg-kramer.example" }] as never),
    ),
    // as the service answers: the preferred mailbox if the person may start new mail there, else the first one they may
    spyOn(mailboxes, "writableMailboxForNewMail").mockImplementation(async (_context, preferred) =>
      ok(preferred && writable.includes(preferred) ? { id: preferred } : writable[0] ? { id: writable[0] } : null),
    ),
  );
});

const load = (review = "") =>
  loadMailDraftReader({} as Context, {
    context: { actor: { kind: "user", user: { id: "Usr001" } } as never, accessSubject: null as never, requestId: null, locale: "de" },
    mailboxId,
    mailboxShortId: "Box001",
    draftShortId: "Drf001",
    review: new URLSearchParams(review),
    list: { label: "Entwürfe", href: "/app/mail/Box001?folder=Fld001" },
  });

describe("a draft in the mailbox's reader place", () => {
  test("an ended draft carries only the recovery entry the permission-aware service grants", async () => {
    canWrite = true;
    spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok({ ...draft, state: "sent", refusedRecoveryCopyCount: 1 })));
    expect((await load())?.recovery).toEqual({ revision: 3, currentActor: { kind: "user", id: "Usr001" } });
    scope = "assigned";
    expect((await load())?.recovery).toBeUndefined();
    scope = "mailbox";
    canWrite = false;
    expect((await load())?.recovery).toBeUndefined();
    canWrite = true;
    spies.push(spyOn(drafts, "getDraft").mockResolvedValue(ok({ ...draft, state: "sent", refusedRecoveryCopyCount: 0 })));
    expect((await load())?.recovery).toBeUndefined();
  });

  test("its files lead to their download by public ids, and every recipient stands whole", async () => {
    const shown = await load();
    expect(shown?.attachments.map((file) => file.href)).toEqual([
      "/api/mail/mailboxes/Box001/drafts/Drf001/attachments/Att001",
      "/api/mail/mailboxes/Box001/drafts/Drf001/attachments/Att002",
    ]);
    expect(JSON.stringify(shown)).not.toContain(attachmentIds[0]);
    expect(shown?.message).toEqual({
      face: "Jan Kroll",
      to: "Architekturbüro Winter <planung@architektur-winter.example>",
      copies: ["Cc jan@solberg-kramer.example", "Bcc Archiv <archiv@solberg-kramer.example>"],
    });
  });

  test("its text is the send's own rendering: a single line break stays a break", async () => {
    const shown = await load();
    expect(shown?.body).toEqual({ html: expect.stringContaining("Viele Grüße<br") });
  });

  test("a reader takes it over into this mailbox if they may write here, else into the first one they may", async () => {
    const here = await load();
    expect(here?.facts.find((fact) => fact.label === "Deine Rechte")?.value).toBe("Nur lesen");
    expect(here?.deed).toMatchObject({ kind: "copy", source: { mailboxId: "Box001", draftId: "Drf001" }, targetMailboxId: "Box001" });
    writable = [otherMailboxId];
    expect((await load())?.deed).toMatchObject({ kind: "copy", targetMailboxId: "Box002" });
    writable = [];
    expect((await load())?.deed).toMatchObject({
      kind: "copy",
      targetMailboxId: null,
      reason: "Du darfst in keinem Postfach neue Mails schreiben",
    });
  });

  test("a writer edits it in its window", async () => {
    canWrite = true;
    expect((await load())?.deed).toEqual({ kind: "link", label: "Bearbeiten", icon: "pencil", href: "/app/mail/Box001?draft=Drf001" });
  });

  test("a review shows the version under review with the send's own files, the logo and contact card without a download", async () => {
    const hash = "a".repeat(64);
    spies.push(
      spyOn(reviewReaders, "loadSendReviewContent").mockResolvedValue(
        ok({
          contentHash: hash,
          from: { name: "Kontakt", address: "kontakt@solberg-kramer.example" },
          draft: {
            subject: draft.subject,
            body: "Geprüfter Text",
            format: "markdown",
            to: [{ name: null, address: "geprueft@example.org" }],
            cc: [],
            bcc: [],
            attachments: [
              { filename: "Treppe-Hang-v3.pdf", byteLength: 100_000 },
              { filename: "Stufenplan.png", byteLength: 200_000 },
              { filename: "logo.png", byteLength: 3_000 },
              { filename: "contact.vcf", byteLength: 200 },
            ],
          },
        } as never),
      ),
    );
    const shown = await load(`revision=3&sendContent=${hash}`);
    expect(shown?.attachments.map((file) => [file.name, file.href ?? null])).toEqual([
      ["Treppe-Hang-v3.pdf", "/api/mail/mailboxes/Box001/drafts/Drf001/attachments/Att001"],
      ["Stufenplan.png", "/api/mail/mailboxes/Box001/drafts/Drf001/attachments/Att002"],
      ["logo.png", null],
      ["contact.vcf", null],
    ]);
    expect(shown?.message.to).toBe("geprueft@example.org");
    expect(shown?.facts.map((fact) => fact.value)).toContain("Stand 3");
    expect(shown?.facts.map((fact) => fact.value)).toContain("Kontakt <kontakt@solberg-kramer.example>");
  });

  test("a review whose version is gone says so and leads to the draft as it is now", async () => {
    const shown = await load("revision=2");
    expect(shown?.changed).toEqual({
      title: "Dieser Entwurf hat sich geändert",
      text: "Kehre zur Frage zurück und lass den Assistenten den Entwurf erneut prüfen. Du kannst auch {action}.",
      current: { label: "den aktuellen Entwurf ansehen", href: "/app/mail/Box001?draftView=Drf001" },
    });
    expect(shown?.facts).toEqual([]);
  });

  test("invalid review versions and fingerprints never substitute the current message", async () => {
    const content = spyOn(reviewReaders, "loadSendReviewContent");
    spies.push(content);
    for (const review of [
      "revision=0",
      "revision=abc",
      "revision=1.5",
      "sendContent=" + "a".repeat(64),
      "revision=3&sendContent=invalid",
    ]) {
      expect((await load(review))?.changed).toBeDefined();
    }
    expect(content).not.toHaveBeenCalled();
    content.mockResolvedValue(fail(err.badInput("Draft changed")));
    expect((await load("revision=3&sendContent=" + "a".repeat(64)))?.changed).toBeDefined();
    content.mockResolvedValue(
      ok({
        contentHash: "b".repeat(64),
        from: { address: "sender@example.test" },
        draft,
      }),
    );
    expect((await load("revision=3&sendContent=" + "a".repeat(64)))?.changed).toBeDefined();
  });

  test("a draft the person may not read is none", async () => {
    spies.push(spyOn(drafts, "getDraft").mockResolvedValue(fail(err.notFound("Draft"))));
    expect(await load()).toBeNull();
  });
});
