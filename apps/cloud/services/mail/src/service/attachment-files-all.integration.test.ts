import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import type { CapabilityExecutionContext, FileProviderEntry, FileProviderEntryPreview, User } from "@k2b/cloud/contracts";
import { fileProviderListsRecent } from "@k2b/cloud/contracts";
import { oauthTokens, toPgTextArray } from "@k2b/cloud/services";
import { deleteWorkflowScope } from "@k2b/cloud/workflows/store";
import { unwrap } from "@k2b/stdlib";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import app from "../api";
import { MAX_IMAGE_PREVIEW_BYTES } from "../attachment-preview-policy";
import { mailCapabilities } from "../capabilities";
import { newShortId } from "../lib/short-id";
import { withAuthority } from "../permissions.test-fixture";
import { png } from "../png.test-fixture";
import { getAccessByMailbox, grantMailboxAccess } from "./access";
import { indexMessageAttachments } from "./attachment-file-index";
import { type AttachmentFileListInput, attachmentFileQueries, listAttachmentFiles } from "./attachment-files";
import type { MailRequestContext } from "./auth";
import { writeConversationAssignees } from "./collaboration";
import { setMailboxPreference } from "./mailbox-preferences";
import { createMailbox } from "./mailboxes";
import { storeReadableBlob } from "./message-blobs";

const suite = suiteFor("database", "nats", "valkey");

type Entry = FileProviderEntry & FileProviderEntryPreview;
type Plan = {
  "Node Type"?: string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows"?: number;
  "Actual Loops"?: number;
  "Rows Removed by Filter"?: number;
  Plans?: Plan[];
};
const planNodes = (plan: Plan): Plan[] => [plan, ...(plan.Plans ?? []).flatMap(planNodes)];
const explain = async (query: Bun.SQL.Query<unknown>): Promise<Plan[]> => {
  const [explained] = await sql<{ "QUERY PLAN": unknown }[]>`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`;
  const raw = explained!["QUERY PLAN"];
  const [plan] = (typeof raw === "string" ? JSON.parse(raw) : raw) as { Plan: Plan }[];
  return planNodes(plan!.Plan);
};
const rowsRead = (nodes: readonly Plan[], table: string): number =>
  nodes
    .filter((node) => node["Relation Name"] === table)
    .reduce((sum, node) => sum + ((node["Actual Rows"] ?? 0) + (node["Rows Removed by Filter"] ?? 0)) * (node["Actual Loops"] ?? 1), 0);
type Box = { id: string; shortId: string; folderId: string };
type ServiceContext = MailRequestContext & { actor: { kind: "service_account" } };

const ALL_FILES = "all-files";

suite("All files and recent files of Mail", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  const users = new Map<string, User>();
  const services = new Map<string, ServiceContext>();
  const requestIds: string[] = [];
  const blobs = new Set<string>();
  const messages = new Map<string, { id: string; conversationId: string }>();
  let tokenSpy: { mockRestore: () => void } | undefined;
  let sequence = 0;
  let sales: Box;
  let support: Box;

  const contextOf = (name: string): MailRequestContext => {
    const service = services.get(name);
    if (service) return service;
    const user = users.get(name)!;
    return { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id }, requestId: `mail-all-files-${user.uid}` };
  };
  const capabilityContext = (name: string): CapabilityExecutionContext => {
    const context = contextOf(name);
    return withAuthority({
      ...context,
      requestId: `mail-all-files-${suffix}`,
      user: users.get(name) ?? null,
      locale: "en",
      origin: "assistant",
      signal: AbortSignal.timeout(30_000),
    });
  };

  const createBox = async (name: string): Promise<Box> => {
    const { id } = unwrap(await createMailbox(contextOf("owner"), { name: `${name} ${suffix}` }));
    const [row] = await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${id}::uuid`;
    const [resource] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_resources (mailbox_id, remote_locator, server_identity, scope_fingerprint, status)
      VALUES (${id}::uuid, '{}'::jsonb, '{}'::jsonb, ${"f".repeat(64)}, 'active') RETURNING id
    `;
    const [folder] = await sql<{ id: string }[]>`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      VALUES (${newShortId()}, ${resource!.id}::uuid, ${`inbox-${id}`}, 'Inbox', 'inbox', 'current') RETURNING id
    `;
    return { id, shortId: row!.short_id, folderId: folder!.id };
  };
  const grant = async (box: Box, name: string, scope?: "assigned") =>
    unwrap(
      await grantMailboxAccess({
        context: contextOf("owner"),
        mailboxId: box.id,
        principal: contextOf(name).accessSubject,
        permission: "read",
        ...(scope ? { scope } : {}),
      }),
    );

  /** One message in a conversation of its own with one attachment, as a finished import stores it. */
  const file = async (
    box: Box,
    name: string,
    at: string,
    options: {
      type?: string;
      bytes?: Buffer;
      from?: { name: string; email: string } | null;
      assignedTo?: string[];
      indexed?: boolean;
    } = {},
  ) => {
    sequence += 1;
    const type = options.type ?? "text/plain";
    const bytes = options.bytes ?? Buffer.from(`Content of ${name}`);
    const from = options.from === undefined ? { name: "Ada Example", email: "ada@sender.example" } : options.from;
    const [message] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_contents (short_id, mailbox_id, message_id, subject, normalized_subject, internal_date, sent_at, size_bytes, content_hash, hydration_status, plain_text)
      VALUES (${newShortId()}, ${box.id}::uuid, ${`<all-${suffix}-${sequence}@example.test>`}, 'All files', 'all files', ${at}::timestamptz, ${at}::timestamptz,
        ${bytes.length}, encode(sha256(convert_to(${`${suffix}-${sequence}`}, 'UTF8')), 'hex'), 'complete', 'Body') RETURNING id
    `;
    const [conversation] = await sql<{ id: string }[]>`
      INSERT INTO mail.conversations (short_id, mailbox_id, subject, participant_summary, latest_message_at)
      VALUES (${newShortId()}, ${box.id}::uuid, 'All files', 'Customer', ${at}::timestamptz) RETURNING id
    `;
    await sql`INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      VALUES (${conversation!.id}::uuid, ${message!.id}::uuid, 0, 'headers')`;
    if (from)
      await sql`INSERT INTO mail.message_addresses (message_id, role, position, display_name, email, normalized_email)
        VALUES (${message!.id}::uuid, 'from', 0, ${from.name}, ${from.email}, ${from.email})`;
    const [ref] = await sql<{ id: string }[]>`
      INSERT INTO mail.remote_message_refs (folder_id, message_id, uid_validity, uid)
      VALUES (${box.folderId}::uuid, ${message!.id}::uuid, 1, ${sequence}) RETURNING id
    `;
    await sql`INSERT INTO mail.message_placements (remote_message_ref_id, folder_id, message_id, flags)
      VALUES (${ref!.id}::uuid, ${box.folderId}::uuid, ${message!.id}::uuid, ARRAY[]::text[])`;
    const blob = await storeReadableBlob(Readable.from([bytes]), bytes.length);
    blobs.add(blob.id);
    const [part] = await sql<{ id: string }[]>`
      INSERT INTO mail.message_parts (message_id, part_path, content_type, disposition, filename, size_bytes, blob_id, hydration_status)
      VALUES (${message!.id}::uuid, '1', ${type}, 'attachment', ${name}, ${bytes.length}, ${blob.id}::uuid, 'complete') RETURNING id
    `;
    await sql`INSERT INTO mail.attachments (short_id, message_id, part_id, filename, content_type, disposition, checksum, size_bytes, blob_id)
      VALUES (${newShortId()}, ${message!.id}::uuid, ${part!.id}::uuid, ${name}, ${type}, 'attachment', ${blob.contentHash}, ${bytes.length}, ${blob.id}::uuid)`;
    await indexMessageAttachments(sql, message!.id, { contentIds: [], linkDomains: [] });
    if (options.assignedTo)
      await sql.begin((tx) =>
        writeConversationAssignees(tx, {
          mailboxId: box.id,
          conversationId: conversation!.id,
          userIds: options.assignedTo!.map((user) => users.get(user)!.id),
        }),
      );
    messages.set(name, { id: message!.id, conversationId: conversation!.id });
  };

  const list = (name: string, input: Partial<AttachmentFileListInput>, locale = "en") =>
    listAttachmentFiles(contextOf(name), { limit: 50, ...input }, locale);
  /** Every page of one listing. */
  const walk = async (name: string, input: Partial<AttachmentFileListInput>): Promise<Entry[]> => {
    const items: Entry[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 60; pages++) {
      const page = unwrap(await list(name, { ...input, ...(cursor ? { cursor } : {}) }));
      items.push(...page.items);
      if (!page.next) return items;
      cursor = page.next;
    }
    throw new Error("The listing never ended");
  };
  const names = (entries: readonly Entry[]) => entries.map((entry) => entry.name);

  const opens = async (name: string, id: string) =>
    (await mailCapabilities.queries["attachment.content.read"].run({ id }, capabilityContext(name))).ok;
  const pictureStatus = async (name: string, href: string) => {
    const response = await app.request(href.replace(/^\/api\/mail/, ""), {
      headers: { authorization: `Bearer ${name}`, "x-forwarded-for": uniqueCallerAddress() },
    });
    await response.arrayBuffer();
    return response.status;
  };
  /**
   * What the person sees in "All files" and as recent files: the same files, each of which opens through the read
   * function, and each picture through its route. One listing has one file per page, which the newest files fill, and
   * the other all files on one page, which they do not.
   */
  const seen = async (name: string) => {
    const files = await walk(name, { parent: ALL_FILES });
    expect(await walk(name, { recent: true, limit: 1 })).toEqual(files);
    for (const entry of files) {
      expect({ name: entry.name, opens: await opens(name, entry.id) }).toEqual({ name: entry.name, opens: true });
      if (entry.thumbnailHref)
        expect({ name: entry.name, picture: await pictureStatus(name, entry.thumbnailHref) }).toEqual({ name: entry.name, picture: 200 });
    }
    return names(files);
  };

  // Newest first, over both mailboxes. The three "tie" files share one moment.
  const everything = [
    "support-photo.png",
    "sales-photo.png",
    "sales-plan.pdf",
    "support-plan.pdf",
    ...["tie-sales-1.txt", "tie-sales-2.txt", "tie-support.txt"],
    "nobody.txt",
  ];
  const ties = new Set(["tie-sales-1.txt", "tie-sales-2.txt", "tie-support.txt"]);
  // Files of one moment follow their stored ID, which a test cannot foresee.
  const settled = (list: readonly string[]) => {
    const tied = list.filter((name) => ties.has(name)).sort();
    return list.map((name) => (ties.has(name) ? tied.shift()! : name));
  };

  beforeAll(async () => {
    for (const name of ["owner", "assigned", "mixed", "withdrawn", "stranger", "boundary"]) {
      const uid = `mail-all-${name}-${suffix}`;
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.users (uid, provider, profile, display_name, admin) VALUES (${uid}, 'local', 'user', ${name}, false) RETURNING id
      `;
      requestIds.push(`mail-all-files-${uid}`);
      users.set(name, {
        id: row!.id,
        uid,
        roles: ["user"],
        provider: "local",
        profile: "user",
        givenname: name,
        sn: "Test",
        displayName: name,
        mail: `${uid}@example.test`,
        avatarHash: null,
        ipa: null,
        accountExpires: null,
        lastLoginLocal: null,
        memberofGroup: [],
        memberofGroupIds: [],
        manages: [],
        managesGroupIds: [],
      });
    }
    sales = await createBox("Sales");
    support = await createBox("Support");
    for (const [name, kind, scopes] of [
      ["agent", "agent", ["mail:read"]],
      ["bound", "resource_bound", ["mail:read"]],
      ["unscoped", "agent", []],
    ] as const) {
      const bound = kind === "resource_bound";
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
        VALUES (${`All files ${name} ${suffix}`}, ${kind}, ${bound ? "mail" : null}, ${bound ? "mailbox" : null}, ${bound ? sales.id : null}::uuid)
        RETURNING id
      `;
      services.set(name, {
        actor: {
          kind: "service_account",
          serviceAccount: {
            id: row!.id,
            name: `All files ${name} ${suffix}`,
            kind,
            status: "active",
            delegatedUserId: null,
            appId: bound ? "mail" : null,
            resourceType: bound ? "mailbox" : null,
            resourceId: bound ? sales.id : null,
            createdBy: null,
            createdAt: "2026-11-27T10:00:00.000Z",
          },
          delegatedUser: null,
          scopes: [...scopes],
        },
        accessSubject: { type: "service_account", serviceAccountId: row!.id },
        requestId: `mail-all-files-${row!.id}`,
      });
      for (const box of [sales, support]) await grant(box, name);
    }
    tokenSpy = spyOn(oauthTokens, "verifyAccessToken").mockImplementation(async (token) => {
      const user = users.get(token);
      if (user) return { kind: "user", payload: {}, user, scopes: ["read"] };
      const service = services.get(token);
      if (!service) return null;
      const { serviceAccount, scopes } = service.actor;
      return { kind: "service_account", payload: {}, serviceAccount, oauthClientId: "all-files", delegatedUser: null, scopes };
    });
    for (const box of [sales, support]) for (const name of ["assigned", "boundary"]) await grant(box, name, "assigned");
    await grant(sales, "mixed");
    await grant(support, "mixed", "assigned");
    await grant(sales, "withdrawn");

    await file(sales, "sales-plan.pdf", "2026-03-10T09:00:00Z", {
      type: "application/pdf",
      bytes: Buffer.alloc(5000, 1),
      assignedTo: ["assigned"],
    });
    await file(sales, "sales-photo.png", "2026-03-11T09:00:00Z", { type: "image/png", bytes: png(1) });
    await file(support, "support-plan.pdf", "2026-03-09T09:00:00Z", { type: "application/pdf", bytes: Buffer.alloc(5000, 2) });
    await file(support, "support-photo.png", "2026-03-12T09:00:00Z", {
      type: "image/png",
      bytes: png(2),
      assignedTo: ["assigned", "mixed"],
    });
    for (const [box, name] of [
      [sales, "tie-sales-1.txt"],
      [sales, "tie-sales-2.txt"],
      [support, "tie-support.txt"],
    ] as const)
      await file(box, name, "2026-03-01T09:00:00Z", {
        from: { name: "", email: "bob@blocked.example" },
        assignedTo: ["assigned", "mixed"],
      });
    await file(support, "nobody.txt", "2025-12-31T09:00:00Z", { from: null });
    // Stored, but never offered: a small signature picture that is the newest attachment of all.
    await file(sales, "signature.png", "2026-03-20T09:00:00Z", { type: "image/png", bytes: png(3, 1, 1), assignedTo: ["assigned"] });
  }, 60_000);

  afterAll(async () => {
    tokenSpy?.mockRestore();
    for (const box of [sales, support]) {
      if (!box) continue;
      const grants = await sql<{ access_id: string }[]>`
        SELECT access_id FROM mail.mailbox_access WHERE mailbox_id = ${box.id}::uuid
        UNION ALL SELECT access_id FROM mail.mailbox_assigned_access WHERE mailbox_id = ${box.id}::uuid
      `;
      await sql`DELETE FROM mail.mailboxes WHERE id = ${box.id}::uuid`;
      await deleteWorkflowScope({ appId: "mail", scopeId: box.id });
      for (const { access_id } of grants) await sql`DELETE FROM auth.access WHERE id = ${access_id}::uuid`;
    }
    for (const id of blobs) await sql`DELETE FROM mail.message_part_blobs WHERE id = ${id}::uuid`;
    for (const { accessSubject } of services.values())
      if (accessSubject.type === "service_account")
        await sql`DELETE FROM auth.service_accounts WHERE id = ${accessSubject.serviceAccountId}::uuid`;
    await sql`DELETE FROM audit.events WHERE request_id IN (SELECT jsonb_array_elements_text(${[...requestIds, `mail-all-files-${suffix}`]}::jsonb))`;
    for (const user of users.values()) await sql`DELETE FROM auth.users WHERE id = ${user.id}::uuid`;
  });

  test("the list offers recent files to any consumer that reads the manifest", () => {
    expect(fileProviderListsRecent(compileCapabilityManifest("mail", mailCapabilities))).toBe(true);
  });

  test("the folder of all files stands before the mailboxes, also with one entry per page and in German", async () => {
    const root = unwrap(await list("owner", {})).items;
    expect(root.map((entry) => entry.name)).toEqual(["All files", `Sales ${suffix}`, `Support ${suffix}`]);
    expect(root[0]).toEqual({ kind: "folder", id: ALL_FILES, name: "All files" });
    expect(unwrap(await list("owner", {}, "de")).items[0]?.name).toBe("Alle Dateien");
    for (const limit of [1, 2]) expect(await walk("owner", { limit })).toEqual(root);
    // The name filter of the first level covers it like any other folder there.
    expect(names(await walk("owner", { query: "all f" }))).toEqual(["All files"]);
    expect(names(await walk("owner", { query: "support", limit: 1 }))).toEqual([`Support ${suffix}`]);
    // Nobody without a mailbox is offered an empty folder, whatever they look for.
    expect(await walk("stranger", {})).toEqual([]);
    expect(await walk("stranger", { query: "all" })).toEqual([]);
    expect(await walk("unscoped", {})).toEqual([]);
  });

  test("its ID is no mailbox's, and a folder below it does not exist", async () => {
    expect(ALL_FILES).not.toMatch(/^[0-9A-Za-z]{6}$/);
    expect(await list("owner", { parent: `${ALL_FILES}/2026` })).toMatchObject({ ok: false, error: { status: 404 } });
  });

  test("a reader of whole mailboxes sees the attachments of all of them, newest first, each once", async () => {
    expect(settled(await seen("owner"))).toEqual(everything);
    const files = await walk("owner", { parent: ALL_FILES });
    expect(files.map((entry) => entry.updatedAt)).toEqual(
      files
        .map((entry) => entry.updatedAt)
        .sort()
        .reverse(),
    );
    // Every page size meets the three files of one moment at another place.
    for (const limit of [1, 2, 3, 4, 5, 6]) expect(await walk("owner", { parent: ALL_FILES, limit })).toEqual(files);
  });

  test("a file carries its sender as a line and a picture only where the preview has one", async () => {
    const files = new Map((await walk("owner", { parent: ALL_FILES })).map((entry) => [entry.name, entry]));
    expect(files.get("sales-photo.png")?.thumbnailHref).toMatch(
      new RegExp(`^/api/mail/mailboxes/${sales.shortId}/messages/[0-9A-Za-z]{6}/attachments/[0-9A-Za-z]{6}/thumbnail$`),
    );
    expect(files.get("sales-plan.pdf")).not.toHaveProperty("thumbnailHref");
    expect(files.get("nobody.txt")).not.toHaveProperty("thumbnailHref");
    expect(files.get("sales-photo.png")?.detail).toBe("Ada Example (ada@sender.example)");
    expect(files.get("tie-support.txt")?.detail).toBe("bob@blocked.example");
    expect(files.get("nobody.txt")?.detail).toBe("Unknown sender");
    const german = unwrap(await list("owner", { recent: true }, "de")).items as Entry[];
    expect(german.find((entry) => entry.name === "nobody.txt")?.detail).toBe("Unbekannter Absender");
    // The folder of a sender says the same about the same file.
    const folder = `${sales.shortId}/2026/03/e:${encodeURIComponent("ada@sender.example")}`;
    expect((await walk("owner", { parent: folder })).find((entry) => entry.name === "sales-photo.png")).toEqual(
      files.get("sales-photo.png")!,
    );
  });

  test("a picture the preview refuses as too large is not named", async () => {
    const photo = messages.get("sales-photo.png")!.id;
    const sized = async (size: number) => {
      await sql`UPDATE mail.attachment_files SET size_bytes = ${size} WHERE message_id = ${photo}::uuid`;
      return (await walk("owner", { recent: true })).find((entry) => entry.name === "sales-photo.png");
    };
    try {
      expect(await sized(MAX_IMAGE_PREVIEW_BYTES)).toHaveProperty("thumbnailHref");
      expect(await sized(MAX_IMAGE_PREVIEW_BYTES + 1)).not.toHaveProperty("thumbnailHref");
    } finally {
      await sized(png(1).length);
    }
  });

  test("the name filter works in the folder, over pages", async () => {
    expect(names(await walk("owner", { parent: ALL_FILES, query: "PLAN", limit: 1 }))).toEqual(["sales-plan.pdf", "support-plan.pdf"]);
    expect(await walk("owner", { parent: ALL_FILES, query: "nothing like this" })).toEqual([]);
  });

  test("recent files take no folder, and a cursor of another listing is refused", async () => {
    expect(await list("owner", { recent: true, parent: sales.shortId })).toMatchObject({ ok: false, error: { status: 400 } });
    for (const cursor of ["not a cursor", "null", JSON.stringify({ month: 3 })])
      expect(await list("owner", { recent: true, cursor })).toMatchObject({ ok: false, error: { status: 400 } });
  });

  test("an assigned-only reader sees only the files of their conversations, from every mailbox", async () => {
    const own = everything.filter((name) => !["sales-photo.png", "support-plan.pdf", "nobody.txt"].includes(name));
    expect(settled(await seen("assigned"))).toEqual(own);
    for (const limit of [1, 2, 3, 4]) expect(names(await walk("assigned", { recent: true, limit })).length).toBe(own.length);
    // What the list leaves out is what the read function and the picture refuse.
    const hidden = (await walk("owner", { recent: true })).filter((entry) => !own.includes(entry.name));
    expect(hidden).toHaveLength(3);
    for (const entry of hidden) expect(await opens("assigned", entry.id)).toBe(false);
    expect([403, 404]).toContain(await pictureStatus("assigned", hidden.find((entry) => entry.thumbnailHref)!.thumbnailHref!));
  });

  test("a reader of one whole mailbox and of assigned conversations in another sees both, and no more", async () => {
    const own = everything.filter((name) => !["support-plan.pdf", "nobody.txt"].includes(name));
    expect(settled(await seen("mixed"))).toEqual(own);
    const files = await walk("mixed", { parent: ALL_FILES });
    for (const limit of [1, 2, 3, 4, 5]) expect(await walk("mixed", { parent: ALL_FILES, limit })).toEqual(files);
  });

  test("a mailbox the person hid stays out, and comes back with it", async () => {
    unwrap(await setMailboxPreference(contextOf("owner"), support.id, { hidden: true }));
    try {
      expect(settled(await seen("owner"))).toEqual(
        everything.filter((name) => !name.startsWith("support") && name !== "nobody.txt" && name !== "tie-support.txt"),
      );
      // Another reader's list does not change with it.
      expect(await seen("mixed")).toContain("support-photo.png");
    } finally {
      unwrap(await setMailboxPreference(contextOf("owner"), support.id, { hidden: false }));
    }
    expect(await seen("owner")).toHaveLength(everything.length);
  });

  test("access that ends between two pages ends the listing", async () => {
    const first = unwrap(await list("withdrawn", { recent: true, limit: 1 }));
    expect(names(first.items)).toEqual(["sales-photo.png"]);
    const [removed] = await sql<{ access_id: string }[]>`
      DELETE FROM mail.mailbox_access grants USING auth.access a
      WHERE a.id = grants.access_id AND grants.mailbox_id = ${sales.id}::uuid AND a.user_id = ${users.get("withdrawn")!.id}::uuid
      RETURNING grants.access_id
    `;
    try {
      expect(removed).toBeDefined();
      expect(unwrap(await list("withdrawn", { recent: true, limit: 1, cursor: first.next! }))).toEqual({
        writable: false,
        items: [],
        next: null,
      });
      expect(await opens("withdrawn", first.items[0]!.id)).toBe(false);
    } finally {
      await sql`INSERT INTO mail.mailbox_access (mailbox_id, access_id) VALUES (${sales.id}::uuid, ${removed!.access_id}::uuid)`;
    }
    // An unassigned conversation leaves the list the same way.
    const { conversationId } = messages.get("support-photo.png")!;
    const assign = (userIds: string[]) =>
      sql.begin((tx) => writeConversationAssignees(tx, { mailboxId: support.id, conversationId, userIds }));
    try {
      await assign([]);
      expect(await seen("mixed")).not.toContain("support-photo.png");
    } finally {
      await assign([users.get("assigned")!.id, users.get("mixed")!.id]);
    }
  });

  test("a service account sees what its grants, its binding and its scopes allow", async () => {
    expect(settled(await seen("agent"))).toEqual(everything);
    // Granted on both mailboxes, but bound to one.
    expect(settled(await seen("bound"))).toEqual(["sales-photo.png", "sales-plan.pdf", "tie-sales-1.txt", "tie-sales-2.txt"]);
    expect(await seen("unscoped")).toEqual([]);
  });

  test("files of a blocked sender stay out while the rule is on", async () => {
    const [rule] = await sql<{ id: string }[]>`
      INSERT INTO mail.security_policies (disposition, target, value) VALUES ('deny', 'sender_domain', 'blocked.example') RETURNING id
    `;
    try {
      for (const name of ["owner", "assigned", "mixed", "agent"]) expect((await seen(name)).filter((file) => ties.has(file))).toEqual([]);
    } finally {
      await sql`DELETE FROM mail.security_policies WHERE id = ${rule!.id}::uuid`;
    }
    expect((await seen("mixed")).filter((file) => ties.has(file))).toHaveLength(3);
  });

  test("a deny rule matches a domain and what lies below it, letter by letter", async () => {
    const { id } = messages.get("sales-plan.pdf")!;
    const hidden = async (target: string, value: string, sender: string, links: string[] = []) => {
      const [rule] = await sql<{ id: string }[]>`
        INSERT INTO mail.security_policies (disposition, target, value) VALUES ('deny', ${target}, ${value}) RETURNING id
      `;
      await sql`UPDATE mail.attachment_files SET sender_email = ${sender}, link_domains = ${toPgTextArray(links)}::text[] WHERE message_id = ${id}::uuid`;
      try {
        return !names(await walk("owner", { recent: true })).includes("sales-plan.pdf");
      } finally {
        await sql`DELETE FROM mail.security_policies WHERE id = ${rule!.id}::uuid`;
      }
    };
    try {
      for (const [target, value, address, links, expected] of [
        ["sender_domain", "a_b.example", "x@a_b.example", [], true],
        ["sender_domain", "a_b.example", "x@mail.a_b.example", [], true],
        ["sender_domain", "a_b.example", "x@acb.example", [], false],
        ["sender_domain", "b.example", "x@ab.example", [], false],
        ["sender_domain", "b.example", "x@b.example.org", [], false],
        ["sender_domain", "b.example", "", [], false],
        ["sender_domain", "b.example", "b.example", [], false],
        ["sender_domain", "b.example", "www.b.example", [], false],
        ["sender_domain", "b.example", "x@", [], false],
        ["sender_domain", "b.example", "x@c.example@b.example", [], true],
        ["sender_domain", "b.example", "x@b.example@c.example", [], false],
        ["sender_address", "x@b.example", "x@b.example", [], true],
        ["sender_address", "x@b.example", "y@b.example", [], false],
        ["link_domain", "b.example", "", ["c.example", "www.b.example"], true],
        ["link_domain", "b.example", "x@b.example", ["c.example"], false],
      ] as const)
        expect({ target, value, address, links, hidden: await hidden(target, value, address, [...links]) }).toEqual({
          target,
          value,
          address,
          links,
          hidden: expected,
        });
    } finally {
      await sql`UPDATE mail.attachment_files SET sender_email = 'ada@sender.example', link_domains = '{}' WHERE message_id = ${id}::uuid`;
    }
  });

  test("files of a message that lies in no folder any more stay out", async () => {
    const { id } = messages.get("support-photo.png")!;
    await sql`UPDATE mail.message_placements SET deleted_at = now() WHERE message_id = ${id}::uuid`;
    try {
      for (const name of ["owner", "assigned", "mixed"]) expect(await seen(name)).not.toContain("support-photo.png");
    } finally {
      await sql`UPDATE mail.message_placements SET deleted_at = NULL WHERE message_id = ${id}::uuid`;
    }
  });

  test("the statements stay few and do not grow with the mailboxes or the page", async () => {
    const meter = await meterSql();
    try {
      // The reader's mailboxes, whether they are active, their grants, one query for the files.
      for (const name of ["withdrawn", "owner", "mixed", "assigned"])
        for (const limit of [1, 100])
          expect({ name, limit, statements: (await meter.during(() => list(name, { recent: true, limit }))).length }).toEqual({
            name,
            limit,
            statements: 4,
          });
    } finally {
      await meter.close();
    }
  });

  test("the files stay the same wherever the look through the newest files ends", async () => {
    // It looks at one file for every two assigned conversations. After that, the conversations themselves take over.
    const reader = users.get("boundary")!.id;
    const assign = (name: string) =>
      sql`INSERT INTO mail.conversation_assignees (conversation_id, user_id) VALUES (${messages.get(name)!.conversationId}::uuid, ${reader}::uuid)`;
    const extra = async () => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO mail.conversations (short_id, mailbox_id, subject, participant_summary, latest_message_at)
        VALUES (${newShortId()}, ${support.id}::uuid, 'Without files', 'Customer', '2020-01-01') RETURNING id
      `;
      await sql`INSERT INTO mail.conversation_assignees (conversation_id, user_id) VALUES (${row!.id}::uuid, ${reader}::uuid)`;
      return row!.id;
    };
    const conversations: string[] = [];
    try {
      for (const theirs of [
        ["nobody.txt"],
        ["support-photo.png", "nobody.txt"],
        ["sales-plan.pdf", "tie-sales-1.txt", "tie-support.txt"],
      ]) {
        await sql`DELETE FROM mail.conversation_assignees WHERE principal_id = ${reader}::uuid`;
        for (const name of theirs) await assign(name);
        for (let more = 0; more <= 2 * everything.length; more++) {
          for (const limit of [1, 2, 3, 50])
            expect({ theirs, more, limit, files: settled(names(await walk("boundary", { recent: true, limit }))) }).toEqual({
              theirs,
              more,
              limit,
              files: theirs,
            });
          conversations.push(await extra());
        }
      }
    } finally {
      await sql`DELETE FROM mail.conversation_assignees WHERE principal_id = ${reader}::uuid`;
      for (const id of conversations) await sql`DELETE FROM mail.conversations WHERE id = ${id}::uuid`;
    }
  });

  test("a page reads the newest rows of each mailbox, not the whole mailbox", async () => {
    const plain = messages.get("nobody.txt")!.id;
    const [source] = await sql<{ blob_id: string }[]>`SELECT blob_id FROM mail.attachments WHERE message_id = ${plain}::uuid`;
    // 3,000 more attachments of one old message.
    await sql`
      WITH parts AS (
        INSERT INTO mail.message_parts (message_id, part_path, content_type, disposition, filename, size_bytes, blob_id, hydration_status)
        SELECT ${plain}::uuid, 'bulk-' || g, 'text/plain', 'attachment', 'bulk-' || g || '.txt', 1, ${source!.blob_id}::uuid, 'complete'
        FROM generate_series(1, 3000) g
        RETURNING id, part_path, filename
      )
      INSERT INTO mail.attachments (short_id, message_id, part_id, filename, content_type, disposition, size_bytes, blob_id)
      SELECT 'A' || lpad(substr(part_path, 6), 5, '0'), ${plain}::uuid, id, filename, 'text/plain', 'attachment', 1, ${source!.blob_id}::uuid
      FROM parts
    `;
    await indexMessageAttachments(sql, plain, { contentIds: [], linkDomains: [] });
    // The service builds this index in the background after it started; a test database starts without it.
    await sql`CREATE INDEX IF NOT EXISTS attachment_files_newest_idx ON mail.attachment_files (mailbox_id, internal_date DESC, attachment_id DESC)`;
    await sql`ANALYZE mail.attachment_files`;
    const access = await getAccessByMailbox(contextOf("owner"), [sales.id, support.id]);
    const nodes = await explain(attachmentFileQueries.all(access, { query: null, cursor: null, limit: 3 }));
    const reads = nodes.filter((node) => node["Relation Name"] === "attachment_files");
    expect(reads.map((node) => node["Index Name"])).toEqual(["attachment_files_newest_idx", "attachment_files_newest_idx"]);
    // Four files, the signature picture on the way, and the next file of each mailbox.
    expect(rowsRead(nodes, "attachment_files")).toBeLessThanOrEqual(8);

    // The same holds for a reader of assigned conversations, however many they have. Only their number is counted, once.
    await sql`
      WITH old AS (
        INSERT INTO mail.conversations (short_id, mailbox_id, subject, participant_summary, latest_message_at)
        SELECT 'C' || lpad(g::text, 5, '0'), ${support.id}::uuid, 'Old', 'Old', '2020-01-01' FROM generate_series(1, 3000) g
        RETURNING id
      )
      INSERT INTO mail.conversation_assignees (conversation_id, user_id) SELECT id, ${users.get("assigned")!.id}::uuid FROM old
    `;
    await sql`
      INSERT INTO mail.message_contents (short_id, mailbox_id, subject, normalized_subject, internal_date, size_bytes, content_hash, hydration_status)
      SELECT short_id, mailbox_id, 'Old', 'old', latest_message_at, 1, encode(sha256(convert_to(id::text, 'UTF8')), 'hex'), 'complete'
      FROM mail.conversations WHERE mailbox_id = ${support.id}::uuid AND subject = 'Old'
    `;
    await sql`
      INSERT INTO mail.conversation_messages (conversation_id, message_id, position, added_by)
      SELECT c.id, m.id, 0, 'headers' FROM mail.conversations c JOIN mail.message_contents m USING (mailbox_id, short_id)
      WHERE c.mailbox_id = ${support.id}::uuid AND c.subject = 'Old'
    `;
    for (const table of ["conversations", "conversation_assignees", "conversation_messages", "message_contents"])
      await sql.unsafe(`ANALYZE mail.${table}`);
    const theirs = await getAccessByMailbox(contextOf("assigned"), [sales.id, support.id]);
    const walked = await explain(attachmentFileQueries.all(theirs, { query: null, cursor: null, limit: 1 }));
    for (const [table, most] of [
      ["attachment_files", 20],
      ["conversation_messages", 20],
      ["conversation_assignees", 3_020],
    ] as const)
      expect({ table, few: rowsRead(walked, table) <= most }).toEqual({ table, few: true });

    // All the newest files of a mailbox can come from one blocked domain. A page passes them without reading the rules
    // again for each of them. With few folders, PostgreSQL once built a hash of the message's folders for each file.
    const blocked = `bulk-${suffix}.example`;
    await sql`UPDATE mail.attachment_files SET sender_email = ${`news@mail.${blocked}`}, internal_date = '2026-04-01' WHERE filename LIKE 'bulk-%'`;
    await sql`
      INSERT INTO mail.folders (short_id, remote_resource_id, stable_key, name, role, sync_status)
      SELECT 'F' || lpad(g::text, 5, '0'), folder.remote_resource_id, 'more-' || g, 'More', 'other', 'current'
      FROM mail.folders folder, generate_series(1, 18) g WHERE folder.id = ${support.folderId}::uuid
    `;
    const [rule] = await sql<{ id: string }[]>`
      INSERT INTO mail.security_policies (disposition, target, value) VALUES ('deny', 'sender_domain', ${blocked}) RETURNING id
    `;
    try {
      for (const table of ["attachment_files", "folders"]) await sql.unsafe(`ANALYZE mail.${table}`);
      const [rules] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM mail.security_policies`;
      const passed = await explain(attachmentFileQueries.all(access, { query: null, cursor: null, limit: 3 }));
      expect(rowsRead(passed, "attachment_files")).toBeGreaterThan(3000);
      // Once for each of the three targets.
      expect(rowsRead(passed, "security_policies")).toBeLessThanOrEqual(3 * rules!.count);
      expect(passed.filter((node) => node["Node Type"] === "Hash" && (node["Actual Loops"] ?? 0) > 1)).toEqual([]);
    } finally {
      await sql`DELETE FROM mail.security_policies WHERE id = ${rule!.id}::uuid`;
    }

    // 3,000 files of one moment page without a gap or a repeat.
    const files = await walk("owner", { parent: ALL_FILES, query: "bulk-", limit: 100 });
    expect(new Set(files.map((entry) => entry.id)).size).toBe(3000);
    expect(files).toHaveLength(3000);
  });
});
