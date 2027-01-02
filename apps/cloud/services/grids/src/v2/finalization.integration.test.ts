import { afterAll, beforeAll, describe, expect, setSystemTime } from "bun:test";
import { sql } from "@k2b/cloud";
import { ServiceAccountSchema, type User } from "@k2b/cloud/contracts";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import type { AuthContext } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import type { Result } from "@k2b/stdlib";
import { Hono } from "hono";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import v2BasesApi from "../api/v2-bases";
import { gridsCapabilities } from "../capabilities";
import type { Row } from "../engine/base";
import type { Table } from "../engine/model";
import { applySchema } from "../engine/schema-change";
import { v2Paths } from "../frontend/v2/paths";
import { tablePageProps } from "../frontend/v2/table/page";
import { resolveView } from "../frontend/v2/views/page";
import { type BaseCaller, grantBaseAccess } from "./access";
import { testCaller, testIdentity } from "./access.test-fixture";
import { createBase, deleteBase, getBase, openEngine } from "./bases";
import { deliverChanges } from "./changes";
import { clearTestObjects, configureTestObjects } from "./file-objects.test-fixture";
import { uploadFile } from "./files";
import { createRecord, deleteRecord, getRecord, nextRecordNumber, recordHistory, reverseRecord, updateRecord } from "./records";
import { createView } from "./views";

const finalTest = testFor("database", "valkey", "rsql");
const attachmentTest = testFor("s3", "database", "valkey", "rsql");
const must = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const status = (result: Result<unknown>) => (result.ok ? 200 : result.error.status);
const idOf = (row: Row) => String(row.id);
const person = (name: string): BaseCaller => {
  const id = crypto.randomUUID();
  const user: User = {
    id,
    uid: `final-${id}`,
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: name,
    sn: "Test",
    displayName: `${name} Test`,
    mail: null,
    avatarHash: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
    ipa: null,
  };
  return testIdentity({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: id } });
};

const entries: Table = {
  name: "entries",
  label: "Einträge",
  fields: [
    { name: "number", type: "sequence", prefix: "N-", width: 4 },
    { name: "title", type: "text", required: true },
    { name: "amount", type: "integer" },
    { name: "items", type: "list", maxItems: 10, fields: [{ name: "units", type: "integer", required: true }] },
    { name: "total", type: "sum", list: "items", of: "units" },
    { name: "document", type: "file" },
    { name: "reverses_id", type: "reference", table: "entries" },
  ],
  rules: {
    finalise: { sequenceField: "number", requires: ["document"] },
    reversal: { negate: ["amount", "total"], invert: { list: "items", column: "units" } },
    checks: [
      {
        name: "matches",
        message: "Amount must equal the total.",
        when: { op: "or", args: [{ op: "draft" }, { op: "eq", args: [{ ref: "amount" }, { ref: "total" }] }] },
      },
    ],
  },
};
const values = { title: "Eintrag", amount: 3, items: [{ units: 3 }] };
const router = new Hono().route("/api/grids/bases", v2BasesApi);

describe("Grids v2 finalisation at the service and HTTP boundary", () => {
  const manager = person("Mia");
  const reader = person("Ben");
  const outsider = person("Lia");
  const frozen = new Date("2026-12-03T12:00:00Z");
  const bases: string[] = [];
  const accountId = crypto.randomUUID();
  let token = "";
  let readToken = "";
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    setSystemTime(frozen);
    database = await useMigratedDatabase("grids_v2_finalization");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    await configureTestObjects();
    createAppEventTestHarness("grids", gridsCapabilities);
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const caller of [manager, reader, outsider]) {
      if (caller.actor.kind !== "user") throw new Error("fixture is a person");
      const { user } = caller.actor;
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName}, ${user.givenname}, ${user.sn})`;
    }
    await sql`INSERT INTO auth.service_accounts (id, name, kind) VALUES (${accountId}::uuid, 'Grids test writer', 'standalone')`;
    token = must(
      await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "write", scopes: ["grids:write"] }),
    ).token;
    readToken = must(
      await serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "read", scopes: ["grids:read"] }),
    ).token;
  }, 120_000);

  afterAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    setSystemTime();
    for (const id of bases) await deleteBase(id, manager);
    if (database) await clearTestObjects(bases);
    clearProcessApplicationId();
    await database?.drop();
  }, 120_000);

  const base = async () => {
    const made = must(await createBase({ name: "Finalisieren" }, manager));
    bases.push(made.id);
    const engine = must(await openEngine(made.id));
    await applySchema(
      engine,
      { id: "account:fixture" },
      {
        version: 1,
        tables: [
          entries,
          {
            name: "notes",
            label: "Notizen",
            fields: [
              { name: "title", type: "text" },
              { name: "body", type: "longtext" },
            ],
            rules: {},
          },
        ],
      },
      { expectVersion: made.schemaVersion, backupName: "v2" },
    );
    for (const [principal, permission] of [
      [{ type: "user", userId: reader.accessSubject.type === "user" ? reader.accessSubject.userId : "" }, "read"],
      [{ type: "service_account", serviceAccountId: accountId }, "write"],
    ] as const)
      must(await grantBaseAccess({ baseId: made.id, principal, permission, caller: manager }));
    return made.id;
  };
  const call = (baseId: string, method: string, path: string, body?: unknown, credential = token) =>
    router.request(`/api/grids/bases/${baseId}/tables/entries/records${path}`, {
      method,
      headers: { authorization: `Bearer ${credential}`, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  // a file field takes only a file uploaded to the base for it by the writer, once per upload (`checkFileRefs`): each
  // write sets a document of its own bytes, so concurrent writes never share an upload
  // S3 signs requests against the server clock. Freeze the business date again before finalizing.
  const signedUpload = async <T>(run: () => Promise<T>) => {
    setSystemTime();
    try {
      return await run();
    } finally {
      setSystemTime(frozen);
    }
  };
  const upload = async (baseId: string, name: string, caller: BaseCaller = manager) =>
    signedUpload(async () => {
      return must(
        await uploadFile(
          baseId,
          { table: "entries", field: "document", name, type: "application/pdf", body: new Response(name).body },
          caller,
        ),
      ).ref;
    });

  /** A program that acts with all rights of the manager. */
  const managersProgram = async () => {
    if (manager.actor.kind !== "user") throw new Error("fixture is a person");
    const delegatedId = crypto.randomUUID();
    await sql`INSERT INTO auth.service_accounts (id, name, kind, delegated_user_id)
      VALUES (${delegatedId}::uuid, 'Grids delegated writer', 'user_delegated', ${manager.actor.user.id}::uuid)`;
    const account = ServiceAccountSchema.parse({
      id: delegatedId,
      name: "Grids delegated writer",
      owner: { kind: "person", userId: manager.actor.user.id },
      access: "owner",
      managedBy: null,
      status: "active",
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-12-03T12:00:00Z",
    });
    const caller: BaseCaller = testCaller({
      actor: { kind: "service_account", serviceAccount: account, delegatedUser: manager.actor.user, scopes: ["grids:write"] },
      accessSubject: manager.accessSubject,
    });
    return { delegatedId, caller };
  };

  attachmentTest("fields, file and finalisation commit together; refusals consume neither a number nor an audit row", async () => {
    const id = await base();
    const draft = must(await createRecord(id, "entries", values, manager)).record;
    const record = idOf(draft);
    const update = (patch: Row, options = { finalize: true, expectNumber: "N-0001" }) =>
      updateRecord(id, "entries", record, { revision: 0, values: patch, options }, manager);
    const missing = await update({});
    expect(!missing.ok && missing.error.code).toBe("REQUIRED_BEFORE_FINALISE");
    const one = await upload(id, "one.pdf");
    const invalid = await update({ amount: 4, document: one });
    expect(!invalid.ok && invalid.error.code).toBe("CHECK");
    expect(must(await nextRecordNumber(id, "entries", manager)).number).toBe("N-0001");
    expect(must(await recordHistory(id, "entries", record, {}, manager)).entries).toHaveLength(1);
    // the refused write left the upload unused, so it still sets the file
    const final = must(await update({ document: one })).record;
    expect(final).toMatchObject({ state: "final", number: "N-0001", document: one, revision: 1 });
    expect(must(await nextRecordNumber(id, "entries", manager)).number).toBe("N-0002");
    const locked = await updateRecord(id, "entries", record, { revision: 1, values: { title: "changed" } }, manager);
    expect(!locked.ok && locked.error.code).toBe("LOCKED");
    const deleted = await deleteRecord(id, "entries", record, { revision: 1 }, manager);
    expect(!deleted.ok && deleted.error.code).toBe("FINAL_RECORD");
    expect(!deleted.ok && deleted.error.message).toContain("reversal");
    expect(must(await recordHistory(id, "entries", record, {}, manager)).entries).toHaveLength(2);
  });

  attachmentTest("the base home counts a finalising table's drafts and names when the oldest was made", async () => {
    const id = await base();
    expect(must(await getBase(id, manager)).tables.find((t) => t.name === "entries")).not.toHaveProperty("unfinalised");
    const first = must(await createRecord(id, "entries", values, manager)).record;
    must(await createRecord(id, "entries", values, manager));
    must(await createRecord(id, "notes", { title: "Notiz" }, manager));
    const home = must(await getBase(id, manager));
    expect(home.tables.find((t) => t.name === "entries")?.unfinalised).toEqual({ records: 2, since: String(first.created_at) });
    // a table that does not finalise has nothing waiting
    expect(home.tables.find((t) => t.name === "notes")).not.toHaveProperty("unfinalised");
    const document = await upload(id, "first.pdf");
    must(await updateRecord(id, "entries", idOf(first), { revision: 0, values: { document }, options: { finalize: true } }, manager));
    expect(must(await getBase(id, manager)).tables.find((t) => t.name === "entries")?.unfinalised?.records).toBe(1);
  });

  finalTest("the home's way to the drafts shows every draft as a table, also where the table opens as a calendar", async () => {
    const made = must(await createBase({ name: "Rechnungen" }, manager));
    bases.push(made.id);
    await applySchema(
      must(await openEngine(made.id)),
      { id: "account:fixture" },
      {
        version: 1,
        tables: [
          {
            name: "invoices",
            label: "Rechnungen",
            fields: [
              { name: "number", type: "sequence", prefix: "R-", width: 4 },
              { name: "title", type: "text" },
              { name: "due", type: "date" },
              { name: "document", type: "file" },
            ],
            rules: { finalise: { sequenceField: "number", requires: ["document"] } },
          },
        ],
      },
      { expectVersion: made.schemaVersion, backupName: "v2" },
    );
    // the table opens as a calendar of its due dates: an old draft and one without a date stand in no week of it
    must(await createView(made.id, "invoices", { name: "Fällig", kind: "calendar", config: {} }, manager));
    must(await createRecord(made.id, "invoices", { title: "Alt", due: "2020-01-15" }, manager));
    must(await createRecord(made.id, "invoices", { title: "Ohne Datum" }, manager));
    expect(must(await getBase(made.id, manager)).tables.find((t) => t.name === "invoices")).toMatchObject({
      view: "calendar",
      unfinalised: { records: 2 },
    });
    // the table page as its SSR handler reads it, at the address the home links to
    const pages = new Hono<AuthContext>()
      .use("*", async (c, next) => {
        c.set("actor", manager.actor);
        c.set("accessSubject", manager.accessSubject);
        c.set("credentialKind", manager.actor.kind === "user" ? "session" : "api_key");
        c.set("credentialScopes", manager.actor.kind === "service_account" ? manager.actor.scopes : []);
        await next();
      })
      .get("/:baseId/:tableId", async (c) => {
        const opened = await resolveView(c);
        if (opened instanceof Response) return opened;
        const props = await tablePageProps(c, opened);
        if (props instanceof Response) return props;
        // the kind decides the page: only a table lists every record the filter keeps, a calendar shows one week
        return c.json({ kind: opened?.kind, titles: props.page.rows.map((row) => row.title).sort() });
      });
    const { search } = new URL(v2Paths.drafts(made.id, "invoices"), "https://cloud.example.org");
    expect(await (await pages.request(`/${made.id}/invoices${search}`)).json()).toEqual({ kind: "table", titles: ["Alt", "Ohne Datum"] });
  });

  attachmentTest("competing number previews lose atomically; concurrent finalising leaves no gaps", async () => {
    const id = await base();
    const drafts = await Promise.all(Array.from({ length: 8 }, () => createRecord(id, "entries", values, manager).then(must)));
    // Each signed upload temporarily unfreezes the process clock. Only the finalisations race.
    const documents: string[] = [];
    for (const i of drafts.keys()) documents.push(await upload(id, `entry-${i}.pdf`));
    const competing = await Promise.all(
      drafts.slice(0, 2).map(({ record }, i) =>
        updateRecord(
          id,
          "entries",
          idOf(record),
          {
            revision: 0,
            values: { document: documents[i] },
            options: { finalize: true, expectNumber: "N-0001" },
          },
          manager,
        ),
      ),
    );
    expect(competing.filter((r) => r.ok)).toHaveLength(1);
    expect(competing.filter((r) => !r.ok).map((r) => !r.ok && r.error.code)).toEqual(["NUMBER_CHANGED"]);
    // the loser's upload stayed unused: it sets its document now
    const remaining = drafts.flatMap(({ record }, i) => (i >= 2 || !competing[i]!.ok ? [{ record, document: documents[i] }] : []));
    const finals = await Promise.all(
      remaining.map(({ record, document }) =>
        updateRecord(
          id,
          "entries",
          idOf(record),
          {
            revision: 0,
            values: { document },
            options: { finalize: true },
          },
          manager,
        ).then(must),
      ),
    );
    expect(finals.map(({ record }) => record.number).sort()).toEqual([
      "N-0002",
      "N-0003",
      "N-0004",
      "N-0005",
      "N-0006",
      "N-0007",
      "N-0008",
    ]);
    expect(must(await nextRecordNumber(id, "entries", manager)).number).toBe("N-0009");
  });

  attachmentTest("a reversal is a draft with negated values and a fixed original; its own finalisation locks it", async () => {
    const id = await base();
    const draft = must(await createRecord(id, "entries", values, manager)).record;
    const record = idOf(draft);
    expect(status(await reverseRecord(id, "entries", record, { revision: 0 }, manager))).toBe(400);
    must(
      await updateRecord(
        id,
        "entries",
        record,
        { revision: 0, values: { document: await upload(id, "original.pdf") }, options: { finalize: true } },
        manager,
      ),
    );
    const stale = await reverseRecord(id, "entries", record, { revision: 0 }, manager);
    expect(!stale.ok && stale.error.code).toBe("RECORD_CHANGED");
    const reversal = must(
      await reverseRecord(
        id,
        "entries",
        record,
        { revision: 1, values: { title: "Storno", document: await upload(id, "reversal.pdf"), reverses_id: 999 } },
        manager,
      ),
    ).record;
    expect(reversal).toMatchObject({ state: "draft", amount: -3, total: -3, reverses_id: Number(record) });
    expect(reversal.items).toEqual([{ units: -3 }]);
    expect(status(await reverseRecord(id, "entries", record, { revision: 1 }, manager))).toBe(400);
    expect(
      must(await updateRecord(id, "entries", idOf(reversal), { revision: 0, values: {}, options: { finalize: true } }, manager)).record
        .number,
    ).toBe("N-0002");
    expect(must(await getRecord(id, "entries", record, manager)).record.number).toBe("N-0001");
  });

  finalTest("Read can retrieve history snapshots larger than 512 KiB, oldest and newest first", async () => {
    const id = await base();
    const body = "x".repeat(540 * 1024);
    const row = must(await createRecord(id, "notes", { title: "Large note", body }, manager)).record;
    const record = idOf(row);
    const first = must(await recordHistory(id, "notes", record, { limit: 1 }, reader));
    expect(first.entries[0]!.after?.body).toBe(body);
    must(await updateRecord(id, "notes", record, { revision: 0, values: { body: "short" } }, manager));
    const last = must(await recordHistory(id, "notes", record, { order: "newest", limit: 1 }, reader));
    expect(last.entries[0]!.before?.body).toBe(body);
    expect(last.entries[0]!.after?.body).toBe("short");
  });

  attachmentTest("history uses an exclusive bounded cursor, remains after deletion and resolves a page of names once", async () => {
    const id = await base();
    const row = must(await createRecord(id, "notes", { title: "First" }, manager)).record;
    const record = idOf(row);
    must(await updateRecord(id, "notes", record, { revision: 0, values: { title: "Second" } }, manager));
    must(await deleteRecord(id, "notes", record, { revision: 1 }, manager));
    const first = must(await recordHistory(id, "notes", record, { limit: 2 }, reader));
    expect(first.entries.map((entry) => entry.op)).toEqual(["insert", "update"]);
    expect(first.next).toBe(first.entries[1]!.id);
    expect(first.entries[1]!.before?.title).toBe("First");
    expect(first.entries[1]!.after?.title).toBe("Second");
    const last = must(await recordHistory(id, "notes", record, { after: first.next!, limit: 2 }, reader));
    expect(last.entries.map((entry) => entry.op)).toEqual(["delete"]);
    expect(last.next).toBeNull();
    expect(last.entries[0]!.action).toBe("trash");
    expect(last.entries[0]!.after?._trash).toBeDefined();
    expect(status(await recordHistory(id, "notes", record, { limit: 1001 }, reader))).toBe(400);
    expect(status(await recordHistory(id, "notes", record, {}, outsider))).toBe(404);
    expect(status(await nextRecordNumber(id, "entries", reader))).toBe(403);
    expect(status(await nextRecordNumber(id, "notes", manager))).toBe(400);
    expect(status(await reverseRecord(id, "notes", record, { revision: 1 }, manager))).toBe(400);
    expect(status(await reverseRecord(id, "entries", "1", { revision: 0 }, reader))).toBe(403);
    const meter = await meterSql();
    try {
      expect(
        (
          await meter.during(async () => {
            must(await nextRecordNumber(id, "entries", manager));
          })
        ).length,
      ).toBe(1);
      expect(
        (
          await meter.during(async () => {
            must(await recordHistory(id, "notes", record, {}, manager));
          })
        ).length,
      ).toBe(2);
      const draft = must(await createRecord(id, "entries", values, manager)).record;
      const document = await upload(id, "one.pdf");
      expect(
        (
          await meter.during(async () => {
            must(
              await updateRecord(
                id,
                "entries",
                idOf(draft),
                {
                  revision: 0,
                  values: { document },
                  options: { finalize: true },
                },
                manager,
              ),
            );
          })
        ).length,
      ).toBe(1);
      expect(
        (
          await meter.during(async () => {
            must(await reverseRecord(id, "entries", idOf(draft), { revision: 1 }, manager));
          })
        ).length,
      ).toBe(1);
    } finally {
      await meter.close();
    }
  });

  finalTest("history reads back from the newest with its own cursor, in the same statements as from the oldest", async () => {
    const id = await base();
    const record = idOf(must(await createRecord(id, "notes", { title: "First" }, manager)).record);
    must(await updateRecord(id, "notes", record, { revision: 0, values: { title: "Second" } }, manager));
    must(await updateRecord(id, "notes", record, { revision: 1, values: { title: "Third" } }, manager));
    const latest = must(await recordHistory(id, "notes", record, { order: "newest", limit: 2 }, reader));
    expect(latest.entries.map((entry) => entry.after?.title)).toEqual(["Third", "Second"]);
    expect(latest.next).toBe(latest.entries[1]!.id);
    const rest = must(await recordHistory(id, "notes", record, { order: "newest", before: latest.next!, limit: 2 }, reader));
    expect([rest.entries.map((entry) => entry.op), rest.next]).toEqual([["insert"], null]);
    // each order has its own cursor
    expect(status(await recordHistory(id, "notes", record, { order: "newest", after: 1 }, reader))).toBe(400);
    expect(status(await recordHistory(id, "notes", record, { before: 5 }, reader))).toBe(400);
    expect(status(await recordHistory(id, "notes", record, { order: "newest", limit: 1001 }, reader))).toBe(400);
    const meter = await meterSql();
    try {
      expect(
        (await meter.during(async () => void must(await recordHistory(id, "notes", record, { order: "newest" }, manager)))).length,
      ).toBe(2);
    } finally {
      await meter.close();
    }
  });

  attachmentTest("HTTP validates options, scopes and revisions", async () => {
    const id = await base();
    const draft = must(await createRecord(id, "entries", values, manager)).record;
    const path = `/${idOf(draft)}`;
    expect((await call(id, "GET", "/next-number", undefined, readToken)).status).toBe(403);
    expect((await call(id, "GET", "/next-number")).status).toBe(200);
    expect((await call(id, "PATCH", path, { revision: 0, values: {}, options: { expectNumber: "N-0001" } })).status).toBe(400);
    expect((await call(id, "PATCH", path, { revision: 0, values: {}, options: { finalize: true } }, readToken)).status).toBe(403);
    const uploaded = await signedUpload(async () =>
      router.request(`/api/grids/bases/${id}/tables/entries/files?field=document&name=one.pdf`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/pdf", "x-forwarded-for": uniqueCallerAddress() },
        body: "one",
      }),
    );
    expect(uploaded.status).toBe(200);
    const issued = await call(id, "PATCH", path, {
      revision: 0,
      values: { document: z.object({ ref: z.string() }).parse(await uploaded.json()).ref },
      options: { finalize: true, expectNumber: "N-0001" },
    });
    expect(issued.status).toBe(200);
    expect(z.object({ record: z.object({ finalised_by: z.string() }) }).parse(await issued.json()).record.finalised_by).toBe(
      `service_account:${accountId}`,
    );
    const refusedDelete = await call(id, "DELETE", `${path}?revision=1`);
    expect(refusedDelete.status).toBe(409);
    expect(z.object({ code: z.string() }).parse(await refusedDelete.json()).code).toBe("FINAL_RECORD");
    const other = must(await createRecord(id, "entries", values, manager)).record;
    expect((await call(id, "DELETE", `/${idOf(other)}?revision=0`)).status).toBe(200);
    const deletedHistory = await call(id, "GET", `/${idOf(other)}/history`, undefined, readToken);
    expect(deletedHistory.status).toBe(200);
    expect(
      z
        .object({ entries: z.array(z.object({ action: z.string().optional() })) })
        .parse(await deletedHistory.json())
        .entries.at(-1)?.action,
    ).toBe("trash");
    expect((await call(id, "GET", `${path}/history?limit=1`, undefined, readToken)).status).toBe(200);
    expect((await call(id, "GET", `${path}/history?limit=1001`)).status).toBe(400);
    const changed = await call(id, "POST", `${path}/reversal`, { revision: 0 });
    expect(changed.status).toBe(409);
    expect(z.object({ code: z.string() }).parse(await changed.json()).code).toBe("RECORD_CHANGED");
    expect((await call(id, "POST", `${path}/reversal`, { revision: 1 })).status).toBe(200);
  });

  attachmentTest("finalisation emits saved then finalized exactly once even after a lost cursor acknowledgement", async () => {
    const id = await base();
    const draft = must(await createRecord(id, "entries", values, manager)).record;
    must(
      await updateRecord(
        id,
        "entries",
        idOf(draft),
        { revision: 0, values: { document: await upload(id, "one.pdf") }, options: { finalize: true } },
        manager,
      ),
    );
    const events = () => sql<{ id: string; type: string; data: { change: number } }[]>`
      SELECT id::text AS id, payload->>'type' AS type, payload->'data' AS data FROM events.outbox
      WHERE app_id = 'grids' AND kind = 'event' AND payload->'place'->>'id' = ${id} ORDER BY seq`;
    expect(await deliverChanges(id)).toBe(2);
    const first = await events();
    expect(first.map((event) => event.type)).toEqual(["grids.record.saved", "grids.record.saved", "grids.record.finalized"]);
    expect(first[1]!.data.change).toBe(first[2]!.data.change);
    expect(new Set(first.map((event) => event.id)).size).toBe(3);
    const engine = must(await openEngine(id));
    await engine.store.transaction([{ sql: "UPDATE grids_meta SET value = '0' WHERE key = 'events_sent'" }]);
    expect(await deliverChanges(id)).toBe(2);
    expect(await events()).toEqual(first);
    expect(await deliverChanges(id)).toBe(0);
  });

  attachmentTest("a request's actor names the audit even when a different subject supplies its grants", async () => {
    const id = await base();
    const { delegatedId, caller } = await managersProgram();
    const row = must(await createRecord(id, "entries", values, caller)).record;
    const final = must(
      await updateRecord(
        id,
        "entries",
        idOf(row),
        { revision: 0, values: { document: await upload(id, "one.pdf", caller) }, options: { finalize: true } },
        caller,
      ),
    ).record;
    expect(final.finalised_by).toBe(`service_account:${delegatedId}`);
    const history = must(await recordHistory(id, "entries", idOf(row), {}, manager));
    expect(history.entries.map((entry) => entry.by.id)).toEqual([`service_account:${delegatedId}`, `service_account:${delegatedId}`]);
  });

  attachmentTest("a person and their program set a file that the other one uploaded, in a change and in a reversal", async () => {
    const id = await base();
    const { caller: program } = await managersProgram();
    for (const [name, uploads, writes] of [
      ["program", program, manager],
      ["browser", manager, program],
    ] as const) {
      const record = idOf(must(await createRecord(id, "entries", values, manager)).record);
      const document = await upload(id, `${name}.pdf`, uploads);
      must(await updateRecord(id, "entries", record, { revision: 0, values: { document }, options: { finalize: true } }, writes));
      const reversal = { title: "Storno", document: await upload(id, `${name}-reversal.pdf`, uploads) };
      const reversed = must(await reverseRecord(id, "entries", record, { revision: 1, values: reversal }, writes)).record;
      expect(reversed.document).toBe(reversal.document);
    }
  });
});
