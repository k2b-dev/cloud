import { beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { capabilityCallFromTool, capabilityToolInputSchema } from "@k2b/cloud/capabilities/server";
import { assertResourceOpenLink, assertResourceView, compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  CapabilityActionCallReviewSchema,
  type CapabilityActionDefinition,
  CapabilityActionReviewSchema,
  type CapabilityExecutionContext,
  type CapabilityQueryDefinition,
  capabilityResultSchema,
  type User,
} from "@k2b/cloud/contracts";
import { createAccess } from "@k2b/cloud/server";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { testFor, testInfra } from "../../../scripts/fixtures/test-infra";
import { gridsCapabilities } from "./capabilities";
import {
  BaseListDataSchema,
  BaseReadInputSchema,
  GqlResultDataSchema,
  RecordCreateInputSchema,
  RecordExternalUpsertInputSchema,
} from "./capability-contracts";
import { capabilityOperationKey, externalUpsertRequestHash } from "./capability-idempotency";
import { testShortId } from "./integration-test-utils";
import { migrate } from "./migrate";
import { gridsService } from "./service";
import { enable as enableDurableHistory } from "./service/durable-history";
import { enable as enableFinalization, finalize as finalizeRecord } from "./service/record-finalization";

const zDocument = (value: unknown) => gridsCapabilities.queries["document.read"].data.parse(value);

const postgresTest = testFor("database");
if (testInfra.database) setDefaultTimeout(60_000);
const uuid = () => Bun.randomUUIDv7();

test("uses explicit policies instead of remembered approvals", () => {
  const rememberable = (Object.entries(gridsCapabilities.actions) as Array<[string, CapabilityActionDefinition]>)
    .filter(([, action]) => action.approval === "rememberable")
    .map(([localId]) => localId)
    .sort();
  expect(rememberable).toEqual([]);
});

test("durable capability receipt identities remain stable across target migration", () => {
  const context = {
    accessSubject: { type: "user" as const, userId: "11111111-1111-4111-8111-111111111111" },
    idempotencyKey: "invoice:message-42",
  };
  expect(capabilityOperationKey(context, "document.create")).toBe("568dea4c821a8a574f337584da4c26a8019e0340286db71b39d58b537b44176f");
  expect(capabilityOperationKey(context, "workflow.record-action")).toBe(
    "b8451b290658fea4c55c2b607b447411b891ccddd49d0de813596008086ac3e2",
  );
  expect(
    externalUpsertRequestHash("Table1", {
      externalRef: { provider: "crm", providerAccount: "main", resourceKind: "contact", externalId: "003ABC" },
      values: { Field1: "value" },
    }),
  ).toBe("59c566cf59555385f623913b97948ce40f649e690e256f7a17825187d0ff1137");
});

const testUser = (id: string): User => ({
  id,
  uid: `grids-capability-${id}`,
  roles: ["user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Grids",
  sn: "Capability",
  displayName: "Grids Capability",
  mail: `grids-capability-${id}@example.test`,
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
});

const userContext = (user: User): CapabilityExecutionContext => ({
  actor: { kind: "user", user },
  accessSubject: { type: "user", userId: user.id },
  user,
  locale: "en",
  requestId: "req-test",
  origin: "app",
  signal: new AbortController().signal,
});

const invoke = (kind: "query" | "action", localId: string, input: unknown, context: CapabilityExecutionContext) => {
  const catalog = (kind === "query" ? gridsCapabilities.queries : gridsCapabilities.actions) as unknown as Readonly<
    Record<string, CapabilityQueryDefinition | CapabilityActionDefinition>
  >;
  const operation = catalog[localId];
  if (!operation) throw new Error(`Missing Grids capability ${localId}`);
  const parsed = operation.input.safeParse(input);
  if (!parsed.success) throw new Error(`Invalid test input for ${localId}: ${parsed.error.message}`);
  return Promise.resolve(operation.run(parsed.data, context)).then((result) => {
    if (result.ok) {
      const validated = capabilityResultSchema(operation.data).safeParse(result.data);
      if (!validated.success) throw new Error(`Invalid test result for ${localId}: ${validated.error.message}`);
    }
    return result;
  });
};

const review = (localId: string, input: unknown, context: CapabilityExecutionContext) => {
  const operation = (gridsCapabilities.actions as unknown as Readonly<Record<string, CapabilityActionDefinition>>)[localId];
  if (!operation?.review) throw new Error(`Missing Grids capability review ${localId}`);
  const parsed = operation.input.safeParse(input);
  if (!parsed.success) throw new Error(`Invalid test review input for ${localId}: ${parsed.error.message}`);
  return Promise.resolve(operation.review(parsed.data, context)).then((result) => {
    if (result.ok) {
      const policyReview = CapabilityActionCallReviewSchema.parse(result.data);
      const block = policyReview.view?.blocks[0];
      expect(block?.kind).toBe("Text");
      if (block?.kind !== "Text") throw new Error("Missing review view");
      const validated = CapabilityActionReviewSchema.safeParse((({ input: _input, ...proposal }) => proposal)(JSON.parse(block.text)));
      if (!validated.success) throw new Error(`Invalid complete proposal for ${localId}: ${validated.error.message}`);
      return { ...result, data: validated.data };
    }
    return result;
  });
};

const existingAuthUserId = async (): Promise<string> => {
  const [row] = await sql<{ id: string }[]>`SELECT id::text AS id FROM auth.users ORDER BY id LIMIT 1`;
  if (!row) throw new Error("Grids capability integration test needs one auth.users row for audit foreign keys");
  return row.id;
};

beforeAll(async () => {
  if (testInfra.database) await migrate();
});

const resourceReaders: Record<string, string> = {
  base: "base.read",
  table: "table.read",
  view: "view.read",
  record: "record.read",
  document: "document.read",
  "workflow-run": "workflow.run.read",
  v2_base: "v2.base.read",
};

test("container targets stay out of Grids input and flat tools use the fixed type", () => {
  const manifest = compileCapabilityManifest("grids", gridsCapabilities);
  expect(Object.fromEntries(manifest.actions.map((action) => [action.localId, action.target]))).toEqual({
    "v2.record.create": "v2_base",
    "v2.record.update": "v2_base",
    "v2.record.finalize": "v2_base",
    "v2.file.upload": "v2_base",
    "document.create": "table",
    "record.atomic": "base",
    "record.close": "table",
    "record.finalize": "table",
    "record.correction-draft": "table",
    "document.capture": "base",
    "document.issue": "base",
    "document.confirm": "base",
    "workflow.record-action": "base",
    "view.create": "base",
    "record.create": "table",
    "record.update": "table",
    "record.upsert-external": "table",
  });
  for (const operation of [...manifest.actions, ...manifest.queries.filter((query) => query.localId.startsWith("gql."))]) {
    const fields = operation.inputSchema.properties ?? {};
    expect(fields).not.toHaveProperty(`${operation.target}Id`);
    const tool = capabilityToolInputSchema(operation);
    expect(tool.properties).toHaveProperty(operation.target!);
  }
  const update = manifest.actions.find((action) => action.localId === "record.update")!;
  expect(capabilityCallFromTool("grids", update, { table: "TABLE1", recordId: "RECORD", values: {}, ifVersion: 1 })).toMatchObject({
    target: { type: "grids.table", id: "TABLE1" },
    refs: {},
    input: { recordId: "RECORD", values: {}, ifVersion: 1 },
  });
  expect(
    gridsCapabilities.actions["record.update"].input.safeParse({ tableId: "TABLE2", recordId: "RECORD", values: {}, ifVersion: 1 }).success,
  ).toBeFalse();
});

test("every declared Type has a reader fixture", () => {
  expect(Object.keys(resourceReaders).sort()).toEqual(Object.keys(gridsCapabilities.types).sort());
  for (const [typeId, type] of Object.entries(gridsCapabilities.types)) expect(resourceReaders[typeId]).toBe(type.reader);
});

describe("Grids capabilities", () => {
  test("compiles the full additive capability manifest", () => {
    expect(() => compileCapabilityManifest("grids", gridsCapabilities)).not.toThrow();
  });
  test("daily actions require idempotency and individual approval without running reviews", async () => {
    const context = userContext(testUser(uuid()));
    for (const [name, input] of [
      ["document.create", { templateId: "TMPL01", recordId: "REC001" }],
      ["workflow.record-action", { launcherId: "LAUNCH", recordId: "REC001", expectedRevision: 1 }],
    ] as const) {
      expect((await invoke("action", name, input, context)).ok).toBe(false);
      const action = gridsCapabilities.actions[name];
      expect(action.idempotency).toBe("required");
      expect("approval" in action).toBe(false);
      expect(action.review).toBeFunction();
    }
  });
  postgresTest("daily documents retain permissions, bounded discovery, public IDs and durable issuance replay", async () => {
    const user = testUser(await existingAuthUserId());
    const context = userContext(user);
    const outsider = userContext(testUser(uuid()));
    let v2BaseId: string | undefined;
    let v2AccessId: string | undefined;
    const baseId = uuid();
    const foreignBaseId = uuid();
    const foreignTableId = uuid();
    const foreignBasePublicId = testShortId();
    const foreignTablePublicId = testShortId();
    const dailyFieldPublicId = testShortId();
    const tableId = uuid();
    const recordId = uuid();
    const otherRecordId = uuid();
    const basePublicId = testShortId();
    const tablePublicId = testShortId();
    const recordPublicId = testShortId();
    const otherPublicId = testShortId();
    let accessId: string | undefined;
    const issue = gridsService.document.createDocumentForRecord;
    const renderer = spyOn(gridsService.document, "createDocumentForRecord").mockImplementation((input) =>
      issue({
        ...input,
        renderPdf: async () => ({
          ok: true,
          data: { pdf: new TextEncoder().encode("%PDF-1.7\ntest artifact"), contentType: "application/pdf" },
        }),
      }),
    );
    try {
      await sql`INSERT INTO grids.bases (id,short_id,name) VALUES (${baseId}::uuid,${basePublicId},'Daily capability')`;
      await sql`INSERT INTO grids.bases (id,short_id,name) VALUES (${foreignBaseId}::uuid,${foreignBasePublicId},'Other accessible base')`;
      await sql`INSERT INTO grids.tables (id,short_id,base_id,name) VALUES (${foreignTableId}::uuid,${foreignTablePublicId},${foreignBaseId}::uuid,'Other table')`;
      await sql`INSERT INTO grids.tables (id,short_id,base_id,name) VALUES (${tableId}::uuid,${tablePublicId},${baseId}::uuid,'TestDocs')`;
      await sql`INSERT INTO grids.records (id,short_id,table_id,data,version) VALUES (${recordId}::uuid,${recordPublicId},${tableId}::uuid,'{}'::jsonb,1),(${otherRecordId}::uuid,${otherPublicId},${tableId}::uuid,'{}'::jsonb,1)`;
      const [access] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access (user_id,permission) VALUES (${user.id}::uuid,'write'::auth.permission_level) RETURNING id`;
      accessId = access!.id;
      await sql`INSERT INTO grids.base_access (base_id,access_id) VALUES (${baseId}::uuid,${accessId}::uuid)`;
      await sql`INSERT INTO grids.base_access (base_id,access_id) VALUES (${foreignBaseId}::uuid,${accessId}::uuid)`;
      expect((await invoke("query", "table.read", { id: foreignTablePublicId }, context)).ok).toBe(true);
      const created = await gridsService.document.createTemplate(
        tableId,
        {
          name: "Receipt",
          source: "from table TestDocs",
          renderer: {
            kind: "html",
            body: "<p>{{ document.number }}</p>",
            numberTemplate: "DOC-{{ series.value }}",
            filenameTemplate: "{{ document.number }}.pdf",
          },
        },
        user.id,
      );
      if (!created.ok) throw created.error;
      const templateId = created.data.shortId;
      const input = { templateId, recordId: recordPublicId };
      const wrongTable = { ...context, idempotencyKey: "wrong-container", target: { type: "grids.table", id: foreignTablePublicId } };
      expect(await review("document.create", input, wrongTable)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      expect(await invoke("action", "document.create", input, wrongTable)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      expect((await invoke("query", "document.templates", { tableId: tablePublicId }, outsider)).ok).toBe(false);
      expect((await review("document.create", input, { ...outsider, target: { type: "grids.table", id: tablePublicId } })).ok).toBe(false);
      const found = await invoke("query", "document.templates", { tableId: tablePublicId, limit: 1 }, context);
      expect(found.ok && found.data.data).toEqual({
        items: [{ id: templateId, tableId: tablePublicId, name: "Receipt", enabled: true }],
        nextOffset: null,
      });
      const reviewed = await review("document.create", input, {
        ...context,
        locale: "de",
        target: { type: "grids.table", id: tablePublicId },
      });
      expect(reviewed.ok && reviewed.data.message).toContain("dauerhaftes Dokument");
      expect(renderer).not.toHaveBeenCalled();
      const keyed = { ...context, idempotencyKey: "same-request" };
      const first = await invoke("action", "document.create", input, { ...keyed, target: { type: "grids.table", id: tablePublicId } });
      if (!first.ok) throw first.error;
      const again = await invoke("action", "document.create", input, { ...keyed, target: { type: "grids.table", id: tablePublicId } });
      expect(again).toEqual(first);
      const document = zDocument(first.data.data);
      const read = await invoke("query", "document.read", { id: document.id }, context);
      expect(read).toEqual(first);
      expect(document.downloadUrl).toBe(`/api/grids/documents/${document.id}/download`);
      expect(document.artifacts.map((artifact) => artifact.downloadUrl)).toEqual([`/api/grids/documents/${document.id}/artifacts/pdf`]);
      expect(read.ok && read.data.links).toEqual([
        { rel: "download", href: document.downloadUrl },
        { rel: "open", href: `/app/grids/${basePublicId}/documents?q=${encodeURIComponent(document.number)}` },
      ]);
      expect(read.ok && read.data.refs).toEqual([{ type: "grids.document", id: document.id, title: document.number }]);
      const content = await invoke("query", "document.content.read", { id: document.id }, context);
      if (!content.ok || !content.data.stream) throw new Error("Expected artifact stream");
      const stream = content.data.stream;
      const transfer = gridsCapabilities.queries["document.content.read"].stream.read;
      expect(stream).toMatchObject({
        direction: "read",
        mediaType: "application/pdf",
        size: new TextEncoder().encode("%PDF-1.7\ntest artifact").length,
      });
      expect(await (await transfer(stream, context)).text()).toBe("%PDF-1.7\ntest artifact");
      expect((await invoke("query", "document.content.read", { id: document.id, artifactKey: "missing" }, context)).ok).toBe(false);
      expect((await invoke("query", "document.content.read", { id: document.id }, outsider)).ok).toBe(false);
      await expect(transfer(stream, outsider)).rejects.toBeDefined();
      const explicit = await invoke("query", "document.content.read", { id: document.id, artifactKey: "pdf" }, context);
      expect(explicit.ok && explicit.data.data).toEqual(content.data.data);
      expect(content.data.data).toEqual(document.artifacts[0]);
      await expect(transfer({ ...stream, id: JSON.stringify({ id: document.id, artifactKey: "missing" }) }, context)).rejects.toBeDefined();
      await expect(transfer({ ...stream, id: "invalid" }, context)).rejects.toBeDefined();
      await expect(transfer(stream, { ...context, signal: AbortSignal.abort() })).rejects.toBeDefined();

      expect((await invoke("query", "document.read", { id: document.id }, outsider)).ok).toBe(false);
      expect(JSON.stringify(first)).not.toContain(tableId);
      expect(JSON.stringify(first)).not.toContain(recordId);
      const page = await invoke("query", "document.list", { templateId, limit: 1 }, context);
      expect(page.ok && page.data.data).toEqual([document]);
      expect((await invoke("query", "document.list", { templateId, cursor: "garbage" }, context)).ok).toBe(false);
      expect(
        (
          await invoke(
            "action",
            "document.create",
            { ...input, recordId: otherPublicId },
            { ...keyed, target: { type: "grids.table", id: tablePublicId } },
          )
        ).ok,
      ).toBe(false);
      expect((await invoke("query", "workflow.record-actions", { baseId: basePublicId }, outsider)).ok).toBe(false);
      const actions = await invoke("query", "workflow.record-actions", { baseId: basePublicId, limit: 1 }, context);
      expect(actions.ok && actions.data.data).toEqual({ items: [], nextOffset: null });
      await sql`INSERT INTO grids.fields (id,short_id,table_id,name,type,config) VALUES (${uuid()}::uuid,${dailyFieldPublicId},${tableId}::uuid,'Name','text','{}'::jsonb)`;
      await sql`INSERT INTO grids.fields (id,short_id,table_id,name,type,config) VALUES (${uuid()}::uuid,${testShortId()},${tableId}::uuid,'Corrects','relation',${{ targetTableId: tableId, cardinality: "single" }}::jsonb)`;
      expect((await enableDurableHistory(tableId, user.id)).ok).toBe(true);
      expect((await enableFinalization(tableId, { mode: "direct" }, user.id)).ok).toBe(true);
      expect((await finalizeRecord({ tableId, recordId, actorId: user.id, origin: "direct" })).ok).toBe(true);
      const workflow = await gridsService.workflow.create(
        baseId,
        {
          name: "Review record",
          enabled: true,
          source:
            "inputs:\n  item:\n    type: record\n    table: TestDocs\n    required: true\nsteps:\n  - createCorrectionDraft:\n      original: inputs.item\n      intent: correction\n      typeField: Name\n      typeValue: correction\n      originalField: Corrects",
        },
        user.id,
      );
      if (!workflow.ok) throw workflow.error;
      const launcher = await gridsService.workflow.launcher.create(
        workflow.data,
        { name: "Review record", enabled: true, config: { kind: "record", input: "item", profile: "correctionDraft" } },
        user.id,
      );
      if (!launcher.ok) throw launcher.error;
      const discoveredActions = await invoke("query", "workflow.record-actions", { baseId: basePublicId, limit: 1 }, context);
      expect(discoveredActions.ok && discoveredActions.data.data).toEqual({
        items: [
          {
            id: launcher.data.shortId,
            name: "Review record",
            tableId: tablePublicId,
            expectedRevision: workflow.data.revision,
            intent: "correction",
          },
        ],
        nextOffset: null,
      });
      const actionInput = { launcherId: launcher.data.shortId, recordId: recordPublicId, expectedRevision: workflow.data.revision };
      const wrongBase = { ...context, idempotencyKey: "wrong-container", target: { type: "grids.base", id: foreignBasePublicId } };
      expect(await review("workflow.record-action", actionInput, wrongBase)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      expect(await invoke("action", "workflow.record-action", actionInput, wrongBase)).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
      expect(
        (await review("workflow.record-action", actionInput, { ...outsider, target: { type: "grids.base", id: basePublicId } })).ok,
      ).toBe(false);
      const actionReview = await review("workflow.record-action", actionInput, {
        ...context,
        target: { type: "grids.base", id: basePublicId },
      });
      expect(actionReview.ok).toBe(true);
      expect(
        (
          await review(
            "workflow.record-action",
            { ...actionInput, expectedRevision: workflow.data.revision + 1 },
            { ...context, target: { type: "grids.base", id: basePublicId } },
          )
        ).ok,
      ).toBe(false);
      const executed = await invoke("action", "workflow.record-action", actionInput, {
        ...keyed,
        target: { type: "grids.base", id: basePublicId },
      });
      if (!executed.ok) throw executed.error;
      const runId = executed.data.refs?.[0]?.id;
      expect(runId).toMatch(/^[A-Za-z0-9]{6}$/);
      const repeated = await invoke("action", "workflow.record-action", actionInput, {
        ...keyed,
        target: { type: "grids.base", id: basePublicId },
      });
      expect(repeated.ok && repeated.data.refs?.[0]?.id).toBe(runId);
      const runStatus = await invoke("query", "workflow.run.read", { id: runId }, context);
      expect(runStatus.ok).toBe(true);
      expect((await invoke("query", "workflow.run.read", { id: runId }, outsider)).ok).toBe(false);
      const viewPublicId = testShortId();
      await sql`INSERT INTO grids.views (short_id, table_id, base_id, name, source)
        VALUES (${viewPublicId}, ${tableId}::uuid, ${baseId}::uuid, 'Reader fixture', 'from table TestDocs')`;
      expect(await invoke("query", "gql.view.execute", { viewId: viewPublicId }, wrongBase)).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
      expect(await invoke("query", "gql.context", { kind: "tables", fieldId: dailyFieldPublicId }, wrongBase)).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
      expect(await invoke("query", "gql.context", { kind: "fields", tableId: tablePublicId }, wrongBase)).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND" },
      });
      // A Grids v2 base the user manages, read while its switch is on: its reader needs only the directory.
      const [v2Base] = await sql<{ id: string }[]>`
        INSERT INTO grids.v2_bases (name, created_by) VALUES ('Werkstatt v2', ${user.id}::uuid) RETURNING id::text AS id`;
      const v2Grant = await createAccess({ principal: { type: "user", userId: user.id }, permission: "admin" }, sql);
      if (!v2Grant.ok) throw new Error(v2Grant.error.message);
      v2AccessId = v2Grant.data.id;
      v2BaseId = v2Base!.id;
      await sql`INSERT INTO grids.v2_base_access (base_id, access_id) VALUES (${v2BaseId}::uuid, ${v2AccessId}::uuid)`;
      await writeKey("grids.v2_preview", true);
      await invalidateSettingsCache(["grids.v2_preview"]);
      const resourceIds: Record<string, string> = {
        v2_base: v2BaseId,
        base: basePublicId,
        table: tablePublicId,
        view: viewPublicId,
        record: recordPublicId,
        document: document.id,
        "workflow-run": runId!,
      };
      for (const [typeId, type] of Object.entries(gridsCapabilities.types)) {
        const result = await invoke("query", resourceReaders[typeId]!, { id: resourceIds[typeId] }, context);
        if (!result.ok) throw new Error(`${typeId}: ${result.error.message}`);
        expect(resourceReaders[typeId]).toBe(type.reader);
        assertResourceOpenLink(result.data);
      }

      expect(JSON.stringify(runStatus)).not.toContain(recordId);
      expect(
        (
          await invoke(
            "action",
            "workflow.record-action",
            { ...actionInput, recordId: otherPublicId },
            { ...keyed, target: { type: "grids.base", id: basePublicId } },
          )
        ).ok,
      ).toBe(false);
      await sql`DELETE FROM grids.base_access WHERE base_id=${baseId}::uuid`;
      await expect(transfer(stream, context)).rejects.toBeDefined();
      expect((await invoke("action", "document.create", input, { ...keyed, target: { type: "grids.table", id: tablePublicId } })).ok).toBe(
        false,
      );
      expect((await invoke("query", "document.read", { id: document.id }, context)).ok).toBe(false);
    } finally {
      renderer.mockRestore();
      // Issuance fixtures are immutable too; hide their Base instead of bypassing its retention constraints.
      await sql`UPDATE grids.bases SET deleted_at=now() WHERE id IN (${baseId}::uuid, ${foreignBaseId}::uuid)`;
      if (accessId) await sql`DELETE FROM auth.access WHERE id=${accessId}::uuid`;
      if (v2BaseId) await sql`DELETE FROM grids.v2_bases WHERE id=${v2BaseId}::uuid`;
      if (v2AccessId) await sql`DELETE FROM auth.access WHERE id=${v2AccessId}::uuid`;
      await writeKey("grids.v2_preview", false);
      await invalidateSettingsCache(["grids.v2_preview"]);
    }
  });
  test("declares the curated v1 surface", () => {
    expect(gridsCapabilities.code?.ownerLookup).toBe("code.owner.lookup");
    expect(gridsCapabilities.code?.pages?.v2_base).toBe("/app/grids/v2/{id}/-/automationen");
    expect(gridsCapabilities.queries["code.owner.lookup"].code).toBe(false);
    expect(gridsCapabilities.code?.ownerRead).toBe("code.owner.read");
    expect(gridsCapabilities.queries["code.owner.read"].code).toBe(false);
    expect(gridsCapabilities.protocolVersion).toBe(2);
    expect(Object.keys(gridsCapabilities.types ?? {}).sort()).toEqual([
      "base",
      "document",
      "record",
      "table",
      "v2_base",
      "view",
      "workflow-run",
    ]);
    expect(Object.keys(gridsCapabilities.queries ?? {}).sort()).toEqual([
      "base.containers",
      "base.list",
      "base.read",
      "base.search",
      "code.owner.lookup",
      "code.owner.read",
      "document.content.read",
      "document.list",
      "document.read",
      "document.templates",
      "gql.context",
      "gql.execute",
      "gql.preview",
      "gql.view.execute",
      "record.finalization.read",
      "record.read",
      "table.read",
      "v2.base.read",
      "v2.record.next-number",
      "v2.record.read",
      "v2.records.list",
      "view.read",
      "workflow.record-actions",
      "workflow.run.read",
    ]);
    expect(Object.keys(gridsCapabilities.actions ?? {}).sort()).toEqual([
      "document.capture",
      "document.confirm",
      "document.create",
      "document.issue",
      "record.atomic",
      "record.close",
      "record.correction-draft",
      "record.create",
      "record.finalize",
      "record.update",
      "record.upsert-external",
      "v2.file.upload",
      "v2.record.create",
      "v2.record.finalize",
      "v2.record.update",
      "view.create",
      "workflow.record-action",
    ]);
    expect(
      Object.entries(gridsCapabilities.actions ?? {})
        .filter(([, action]) => "review" in action && action.review)
        .map(([id]) => id),
    ).toEqual(Object.keys(gridsCapabilities.actions));
    expect(gridsCapabilities.queries?.["base.list"]?.description).toContain("Normal entry for base-scoped Grids work");
    expect(gridsCapabilities.queries?.["gql.context"]?.description).toContain("request tables first");
    expect(gridsCapabilities.queries?.["gql.execute"]?.description).toContain("normally gql.preview");
    expect(gridsCapabilities.queries?.["gql.view.execute"]?.description).toContain("direct saved-view path");
  });

  test("accepts semantic links on navigable list and query rows", () => {
    const baseId = "Base01";
    const tableId = "Table1";
    const recordId = "Rec001";
    const links = [{ rel: "open" as const, href: `/app/grids/base/table/table?record=${recordId}` }];
    expect(
      BaseListDataSchema.safeParse([
        {
          id: baseId,
          name: "Base",
          description: null,
          createdAt: "2026-08-04T00:00:00.000Z",
          updatedAt: "2026-08-04T00:00:00.000Z",
          links,
        },
      ]).success,
    ).toBeTrue();
    expect(
      GqlResultDataSchema.safeParse({
        ok: true,
        mode: "rows",
        columns: [],
        rows: [{ recordId, tableId, values: {}, links }],
        limit: 1,
      }).success,
    ).toBeTrue();
  });

  test("accepts only strict public IDs at the capability boundary", () => {
    expect(BaseReadInputSchema.safeParse({ id: "Base01" }).success).toBeTrue();
    expect(BaseReadInputSchema.safeParse({ id: "Base1" }).success).toBeFalse();
    expect(BaseReadInputSchema.safeParse({ id: uuid() }).success).toBeFalse();
    expect(RecordCreateInputSchema.safeParse({ values: { Field1: "value" } }).success).toBeTrue();
    expect(RecordCreateInputSchema.safeParse({ values: { [uuid()]: "value" } }).success).toBeFalse();
    expect(
      RecordExternalUpsertInputSchema.safeParse({
        externalRef: { provider: "crm", providerAccount: "main", resourceKind: "contact", externalId: "003ABC" },
        values: { Field1: "value" },
      }).success,
    ).toBeTrue();
    expect(
      RecordExternalUpsertInputSchema.safeParse({
        externalRef: { provider: " crm", providerAccount: "main", resourceKind: "contact", externalId: "003ABC" },
        values: { Field1: "value" },
      }).success,
    ).toBeFalse();
    for (const part of ["provider", "providerAccount", "resourceKind", "externalId"] as const) {
      const externalRef = { provider: "crm", providerAccount: "main", resourceKind: "contact", externalId: "003ABC" };
      expect(
        RecordExternalUpsertInputSchema.safeParse({
          externalRef: { ...externalRef, [part]: `${externalRef[part]}\0x` },
          values: { Field1: "value" },
        }).success,
      ).toBeFalse();
    }
    expect(
      BaseListDataSchema.safeParse([
        {
          id: "Base01",
          shortId: "Base01",
          name: "Base",
          description: null,
          createdAt: "2026-08-04T00:00:00.000Z",
          updatedAt: "2026-08-04T00:00:00.000Z",
        },
      ]).success,
    ).toBeFalse();
  });

  postgresTest("discovers schema, executes GQL, and mutates records with conflict protection", async () => {
    process.env.APP_SECRET ??= "grids-capability-integration-secret";
    const user = testUser(await existingAuthUserId());
    const context = userContext(user);
    const baseId = uuid();
    const tableId = uuid();
    const secretTableId = uuid();
    const viewId = uuid();
    const fieldId = uuid();
    const selectFieldId = uuid();
    const relationFieldId = uuid();
    const singleRelationFieldId = uuid();
    const auditQuestionId = uuid();
    const auditOptionId = uuid();
    const basePublicId = testShortId();
    const tablePublicId = testShortId();
    const secretTablePublicId = testShortId();
    const viewPublicId = testShortId();
    const fieldPublicId = testShortId();
    const selectFieldPublicId = testShortId();
    const relationFieldPublicId = testShortId();
    const singleRelationFieldPublicId = testShortId();
    const accessIds: string[] = [];

    try {
      await sql`INSERT INTO grids.bases (id, short_id, name, description) VALUES (${baseId}::uuid, ${basePublicId}, 'Capability Base', 'Agent data')`;
      await sql`
        INSERT INTO grids.tables (id, short_id, base_id, name, position)
        VALUES
          (${tableId}::uuid, ${tablePublicId}, ${baseId}::uuid, 'Items', 0),
          (${secretTableId}::uuid, ${secretTablePublicId}, ${baseId}::uuid, 'Secret items', 1)
      `;
      await sql`
        UPDATE grids.tables
        SET audit_policy = ${{
          update: {
            enabled: true,
            scope: "selected",
            fieldIds: [selectFieldId],
            questions: [
              {
                id: auditQuestionId,
                label: "Change reason",
                description: "Explain why the status changed.",
                type: "select",
                required: true,
                options: [{ id: auditOptionId, label: "Reviewed" }],
              },
            ],
          },
        }}::jsonb
        WHERE id = ${tableId}::uuid
      `;
      await sql`
        INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position)
        VALUES
          (${fieldId}::uuid, ${fieldPublicId}, ${tableId}::uuid, 'Name', 'text', '{}'::jsonb, 0),
          (${selectFieldId}::uuid, ${selectFieldPublicId}, ${tableId}::uuid, 'Status', 'select', ${{
            multiple: false,
            options: [
              { id: "open", label: "Open", description: "Work has started." },
              { id: "done", label: "Done", description: "Work is complete." },
            ],
          }}::jsonb, 1),
          (${relationFieldId}::uuid, ${relationFieldPublicId}, ${tableId}::uuid, 'Secret relations', 'relation', ${{
            targetTableId: secretTableId,
            cardinality: "multiple",
          }}::jsonb, 2),
          (${singleRelationFieldId}::uuid, ${singleRelationFieldPublicId}, ${tableId}::uuid, 'Primary secret relation', 'relation', ${{
            targetTableId: secretTableId,
            cardinality: "single",
          }}::jsonb, 3)
      `;
      await sql`
        INSERT INTO grids.views (id, short_id, table_id, name, source, ui, position)
        VALUES (${viewId}::uuid, ${viewPublicId}, ${tableId}::uuid, 'All items', ${`from table {${tablePublicId}}`}, '{}'::jsonb, 0)
      `;
      const [access] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (user_id, permission)
        VALUES (${user.id}::uuid, 'write'::auth.permission_level)
        RETURNING id::text AS id
      `;
      if (!access) throw new Error("Failed to create Grids capability access fixture");
      accessIds.push(access.id);
      await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${baseId}::uuid, ${access.id}::uuid)`;

      const search = await invoke("query", "base.search", { query: "Capability", tags: [], limit: 10 }, context);
      expect(search.ok && search.data.data).toEqual([
        expect.objectContaining({ ref: { type: "grids.base", id: basePublicId }, title: "Capability Base" }),
      ]);

      const listed = await invoke("query", "base.list", { query: "Capability", limit: 25 }, context);
      expect(listed.ok && listed.data.data).toEqual([
        expect.objectContaining({
          id: basePublicId,
          name: "Capability Base",
          links: [{ rel: "open", href: expect.stringMatching(/^\/app\/grids\//) }],
        }),
      ]);

      const loadedBase = await invoke("query", "base.read", { id: basePublicId }, context);
      expect(loadedBase.ok && loadedBase.data.data).toMatchObject({
        id: basePublicId,
        view: { title: "Capability Base", permission: "write" },
      });
      if (loadedBase.ok) {
        expect(assertResourceView(loadedBase.data)).toEqual({ title: "Capability Base", permission: "write" });
        expect(loadedBase.data.data).not.toHaveProperty("shortId");
        expect(loadedBase.data.summary).toBe("Read Grids base “Capability Base”.");
      }

      await sql`UPDATE auth.access SET permission='admin' WHERE id=${access.id}::uuid`;
      const managedBase = await invoke("query", "base.read", { id: basePublicId }, context);
      expect(managedBase).toMatchObject({ ok: true, data: { data: { view: { permission: "admin" } } } });
      await sql`UPDATE auth.access SET permission='write' WHERE id=${access.id}::uuid`;

      const discussionContainers = await invoke("query", "base.containers", { query: basePublicId }, context);
      expect(discussionContainers.ok && discussionContainers.data.data).toEqual({
        items: [{ ref: { type: "grids.base", id: basePublicId }, title: "Capability Base" }],
        next: null,
      });
      const deniedContainers = await invoke("query", "base.containers", { query: basePublicId }, userContext(testUser(uuid())));
      expect(deniedContainers.ok && deniedContainers.data.data).toEqual({ items: [], next: null });

      const tables = await invoke(
        "query",
        "gql.context",
        { kind: "tables", limit: 25 },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(tables.ok && tables.data.data).toMatchObject({ kind: "tables" });
      if (!tables.ok || tables.data.data.kind !== "tables") throw new Error("Expected the Base table catalog");
      expect(tables.data.data.items.find((item: { id: string }) => item.id === tablePublicId)).toMatchObject({
        kind: "table",
        id: tablePublicId,
        name: "Items",
        tableKind: "stored",
      });
      expect(tables.data.data.items.find((item: { id: string }) => item.id === secretTablePublicId)).toMatchObject({
        kind: "table",
        id: secretTablePublicId,
        name: "Secret items",
      });
      expect(tables.data.data.base).toEqual({ id: basePublicId, name: "Capability Base" });
      expect(tables.data.data.items[0]).not.toHaveProperty("permission");
      expect(tables.data.data).not.toHaveProperty("recordWrite");
      const loadedTable = await invoke("query", "table.read", { id: tablePublicId }, context);
      expect(loadedTable.ok && loadedTable.data.summary).toBe("Read Grids Table “Items”.");

      const readFields = await invoke(
        "query",
        "gql.context",
        { kind: "fields", tableId: tablePublicId },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(readFields.ok).toBeTrue();
      if (readFields.ok) {
        expect(readFields.data.data).not.toHaveProperty("recordWrite");
        expect(readFields.data.data.items[0]).not.toHaveProperty("writable");
        expect(readFields.data.data.items[0]).not.toHaveProperty("required");
        expect(readFields.data.data.items[0]).not.toHaveProperty("position");
      }

      const fields = await invoke(
        "query",
        "gql.context",
        { kind: "fields", tableId: tablePublicId, limit: 25, includeWriteContext: true },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(fields.ok && fields.data.data).toMatchObject({
        kind: "fields",
        items: [
          { kind: "field", id: fieldPublicId, name: "Name", writable: true, valueHint: expect.stringContaining("String") },
          { kind: "field", id: selectFieldPublicId, name: "Status", writable: true, valueHint: expect.stringContaining("option IDs") },
          {
            kind: "field",
            id: relationFieldPublicId,
            name: "Secret relations",
            writable: true,
            targetTableId: secretTablePublicId,
            relationCardinality: "multiple",
          },
          {
            kind: "field",
            id: singleRelationFieldPublicId,
            name: "Primary secret relation",
            writable: true,
            targetTableId: secretTablePublicId,
            relationCardinality: "single",
          },
        ],
        recordWrite: {
          tableId: tablePublicId,
          canCreateRecords: true,
          canUpdateRecords: true,
          updateAudit: {
            scope: "selected",
            fieldIds: [selectFieldPublicId],
            questions: [
              {
                id: auditQuestionId,
                label: "Change reason",
                description: "Explain why the status changed.",
                type: "select",
                required: true,
                options: [{ id: auditOptionId, label: "Reviewed" }],
              },
            ],
          },
        },
      });

      const listFieldId = uuid();
      const listFieldPublicId = testShortId();
      const listConfig = {
        minItems: 0,
        maxItems: 5,
        fields: [
          { id: "Amount", name: "Amount", type: "number", required: true, config: { decimalPlaces: 2 } },
          { id: "Total1", name: "Total", type: "number", config: {}, formula: { expression: "Amount * 2" } },
        ],
      };
      await sql`INSERT INTO grids.fields (id, short_id, table_id, name, type, config, required, position)
        VALUES (${listFieldId}::uuid, ${listFieldPublicId}, ${tableId}::uuid, 'Items', 'object_list', ${listConfig}::jsonb, true, 4)`;
      try {
        const fieldPage = await invoke(
          "query",
          "gql.context",
          { tableId: tablePublicId, kind: "fields", fieldId: listFieldPublicId },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(fieldPage.ok && fieldPage.data.data.items).toHaveLength(1);
        expect(fieldPage.ok && fieldPage.data.data.items[0].valueHint).toContain("list-columns");
        const first = await invoke(
          "query",
          "gql.context",
          { tableId: tablePublicId, kind: "list-columns", fieldId: listFieldPublicId, limit: 1 },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(first.ok).toBeTrue();
        if (!first.ok) throw first.error;
        expect(first.data.data.list).toEqual({ fieldId: listFieldPublicId, minItems: 1, maxItems: 5 });
        expect(first.data.data.items).toEqual([{ kind: "list-column", fieldId: listFieldPublicId, column: listConfig.fields[0] }]);
        expect(first.data.page?.hasMore).toBeTrue();
        if (!first.data.page?.hasMore) throw new Error("Expected another column page");
        const next = await invoke(
          "query",
          "gql.context",
          {
            tableId: tablePublicId,
            kind: "list-columns",
            fieldId: listFieldPublicId,
            limit: 1,
            cursor: first.data.page.nextCursor,
          },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(next.ok && next.data.data.items[0].column.formula.expression).toBe("Amount * 2");
        expect(next.ok && next.data.page?.hasMore).toBeFalse();
        const wrongTable = await invoke(
          "query",
          "gql.context",
          { tableId: secretTablePublicId, kind: "list-columns", fieldId: listFieldPublicId },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(wrongTable.ok).toBeFalse();
        const wrongType = await invoke(
          "query",
          "gql.context",
          { tableId: tablePublicId, kind: "list-columns", fieldId: selectFieldPublicId },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(wrongType.ok).toBeFalse();
        const denied = await invoke(
          "query",
          "gql.context",
          {
            tableId: tablePublicId,
            kind: "list-columns",
            fieldId: listFieldPublicId,
          },
          { ...userContext(testUser(uuid())), target: { type: "grids.base", id: basePublicId } },
        );
        expect(denied.ok).toBeFalse();
        const largeFields = Array.from({ length: 15 }, (_, index) => ({
          id: `Col${String(index).padStart(3, "0")}`,
          name: `Column ${index}`,
          type: "text",
          config: { regex: "a".repeat(20_000) },
        }));
        await sql`UPDATE grids.fields SET config = ${{ fields: largeFields }}::jsonb WHERE id = ${listFieldId}::uuid`;
        const bounded = await invoke(
          "query",
          "gql.context",
          { tableId: tablePublicId, kind: "list-columns", fieldId: listFieldPublicId, limit: 100 },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(bounded.ok).toBeTrue();
        if (!bounded.ok) throw bounded.error;
        expect(Buffer.byteLength(JSON.stringify(bounded.data))).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
        expect(bounded.data.page?.hasMore).toBeTrue();
        if (!bounded.data.page?.hasMore) throw new Error("Expected byte-budget pagination");
        const remainder = await invoke(
          "query",
          "gql.context",
          {
            tableId: tablePublicId,
            kind: "list-columns",
            fieldId: listFieldPublicId,
            limit: 100,
            cursor: bounded.data.page.nextCursor,
          },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(remainder.ok && remainder.data.data.items.length + bounded.data.data.items.length).toBe(15);
        await sql`UPDATE grids.fields SET config = ${{ fields: [{ ...largeFields[0], config: { regex: "a".repeat(CAPABILITY_MAX_RESULT_BYTES) } }] }}::jsonb WHERE id = ${listFieldId}::uuid`;
        const oversized = await invoke(
          "query",
          "gql.context",
          { tableId: tablePublicId, kind: "list-columns", fieldId: listFieldPublicId },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(oversized.ok).toBeFalse();
        if (!oversized.ok) expect(oversized.error.code).toBe("BAD_INPUT");
      } finally {
        await sql`DELETE FROM grids.fields WHERE id = ${listFieldId}::uuid`;
      }

      const options = await invoke(
        "query",
        "gql.context",
        { kind: "options", tableId: tablePublicId, fieldId: selectFieldPublicId, limit: 1 },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(options.ok && options.data.data).toMatchObject({
        kind: "options",
        items: [{ kind: "option", id: "open", fieldId: selectFieldPublicId, label: "Open", description: "Work has started." }],
      });
      if (!options.ok || !options.data.page?.hasMore) throw new Error("Expected a second select-option page");
      const nextCursor = options.data.page.nextCursor;
      const remainingOptions = await invoke(
        "query",
        "gql.context",
        {
          kind: "options",
          tableId: tablePublicId,
          fieldId: selectFieldPublicId,
          limit: 1,
          cursor: nextCursor,
        },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(remainingOptions.ok && remainingOptions.data.data).toMatchObject({
        kind: "options",
        items: [{ kind: "option", id: "done", fieldId: selectFieldPublicId, label: "Done" }],
      });

      const views = await invoke(
        "query",
        "gql.context",
        { kind: "views", limit: 25 },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(views.ok && views.data.data).toMatchObject({
        kind: "views",
        items: [{ kind: "view", id: viewPublicId, name: "All items" }],
      });
      const loadedView = await invoke("query", "view.read", { id: viewPublicId }, context);
      expect(loadedView.ok && loadedView.data.summary).toBe("Read Grids View “All items”.");

      const created = await invoke(
        "action",
        "record.create",
        { values: { [fieldPublicId]: "First" } },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(created.ok).toBe(true);
      if (!created.ok) throw new Error(created.error.message);
      const record = created.data.data as { id: string; version: number };
      expect(record.id).toMatch(/^[A-Za-z0-9]{6}$/);
      expect(record.version).toBe(1);
      expect(created.data.summary).toBe(`Created Record ${record.id} in “Items”.`);
      expect(record).not.toHaveProperty("data");

      const externalInput = {
        externalRef: { provider: "crm", providerAccount: "main", resourceKind: "contact", externalId: "capability-1" },
        values: { [fieldPublicId]: "External capability" },
      };
      const externalContext = { ...context, idempotencyKey: "external-capability-create" };
      const externalCreated = await invoke("action", "record.upsert-external", externalInput, {
        ...externalContext,
        target: { type: "grids.table", id: tablePublicId },
      });
      expect(externalCreated).toMatchObject({
        ok: true,
        data: { data: { created: true, changed: true, replayed: false, tableId: tablePublicId, version: 1 } },
      });
      const externalRetry = await invoke("action", "record.upsert-external", externalInput, {
        ...externalContext,
        target: { type: "grids.table", id: tablePublicId },
      });
      expect(externalRetry).toMatchObject({
        ok: true,
        data: { data: { created: true, changed: true, replayed: true, tableId: tablePublicId, version: 1 } },
      });
      const externalMismatch = await invoke(
        "action",
        "record.upsert-external",
        { ...externalInput, values: { [fieldPublicId]: "Different request" } },
        { ...externalContext, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(externalMismatch).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_CONFLICT", status: 409 } });
      const externalScopeMismatch = await invoke(
        "action",
        "record.upsert-external",
        { ...externalInput, externalRef: { ...externalInput.externalRef, providerAccount: "secondary" } },
        { ...externalContext, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(externalScopeMismatch).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_CONFLICT", status: 409 } });
      if (!externalCreated.ok) throw new Error("Expected external Record capability create");
      const externalUpdated = await invoke(
        "action",
        "record.upsert-external",
        { ...externalInput, values: { [fieldPublicId]: "External capability updated" }, ifVersion: 1 },
        { ...context, idempotencyKey: "external-capability-update", target: { type: "grids.table", id: tablePublicId } },
      );
      expect(externalUpdated).toMatchObject({
        ok: true,
        data: { data: { created: false, changed: true, replayed: false, version: 2 } },
      });
      const externalOldReplay = await invoke("action", "record.upsert-external", externalInput, {
        ...externalContext,
        target: { type: "grids.table", id: tablePublicId },
      });
      expect(externalOldReplay).toMatchObject({
        ok: true,
        data: { data: { created: true, changed: true, replayed: true, version: 1 } },
      });

      const loadedRecord = await invoke("query", "record.read", { id: record.id }, context);
      expect(loadedRecord.ok && loadedRecord.data.data).toMatchObject({ id: record.id, version: 1 });
      if (loadedRecord.ok) {
        expect(assertResourceView(loadedRecord.data, { type: "grids.base", id: basePublicId }).permission).toBe("write");
        expect(loadedRecord.data.data).not.toHaveProperty("data");
        expect(loadedRecord.data.summary).toBe("Read a Record in “Items” at version 1.");
      }
      const relatedA = await invoke(
        "action",
        "record.create",
        { values: {} },
        { ...context, target: { type: "grids.table", id: secretTablePublicId } },
      );
      const relatedB = await invoke(
        "action",
        "record.create",
        { values: {} },
        { ...context, target: { type: "grids.table", id: secretTablePublicId } },
      );
      if (!relatedA.ok || !relatedB.ok) throw new Error("Expected related Record fixtures");
      const relatedAId = relatedA.data.data.id;
      const relatedBId = relatedB.data.data.id;
      const wrongTableUpdate = { recordId: relatedAId, values: { [fieldPublicId]: "Wrong table" }, ifVersion: 1 };
      const tableTarget = { ...context, target: { type: "grids.table", id: tablePublicId } };
      expect(await review("record.update", wrongTableUpdate, tableTarget)).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND", status: 404 },
      });
      expect(await invoke("action", "record.update", wrongTableUpdate, tableTarget)).toMatchObject({
        ok: false,
        error: { code: "NOT_FOUND", status: 404 },
      });
      expect(await invoke("query", "record.read", { id: relatedAId }, context)).toMatchObject({
        ok: true,
        data: { data: { version: 1 } },
      });

      const relationCreated = await invoke(
        "action",
        "record.create",
        {
          values: {
            [relationFieldPublicId]: [relatedAId, relatedBId],
            [singleRelationFieldPublicId]: relatedAId,
          },
        },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(relationCreated).toMatchObject({ ok: true, data: { data: { version: 1 } } });
      if (!relationCreated.ok) throw new Error(relationCreated.error.message);

      const relationUpdated = await invoke(
        "action",
        "record.update",
        {
          recordId: relationCreated.data.data.id,
          values: {
            [relationFieldPublicId]: [relatedBId],
            [singleRelationFieldPublicId]: relatedBId,
          },
          ifVersion: 1,
        },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(relationUpdated.ok && relationUpdated.data.data).toMatchObject({ version: 2 });
      if (relationUpdated.ok) {
        expect(relationUpdated.data.summary).toBe(
          `Updated 2 Fields on Record ${relationCreated.data.data.id} in “Items”; the Record is now version 2.`,
        );
      }

      const [relatedInternal] = await sql<{ id: string }[]>`
        SELECT id::text AS id FROM grids.records WHERE short_id = ${relatedAId}
      `;
      if (!relatedInternal) throw new Error("Expected related Record internal fixture");
      const rejectedUuidRelation = await invoke(
        "action",
        "record.create",
        { values: { [relationFieldPublicId]: [relatedInternal.id] } },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(rejectedUuidRelation).toMatchObject({ ok: false, error: { code: "BAD_INPUT", status: 400 } });
      const rejectedFiveCharacterRelation = await invoke(
        "action",
        "record.create",
        { values: { [singleRelationFieldPublicId]: "Ab123" } },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(rejectedFiveCharacterRelation).toMatchObject({ ok: false, error: { code: "BAD_INPUT", status: 400 } });
      const rejectedUnknownRelation = await invoke(
        "action",
        "record.create",
        { values: { [singleRelationFieldPublicId]: "ZZZZZZ" } },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(rejectedUnknownRelation).toMatchObject({ ok: false, error: { code: "BAD_INPUT", status: 400 } });

      const relationQuery = await invoke(
        "query",
        "gql.execute",
        {
          query: `from table {${tablePublicId}}\nselect {${relationFieldPublicId}}, {${singleRelationFieldPublicId}}\nwhere record.id = '${relationCreated.data.data.id}'`,
          pageSize: 25,
        },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(relationQuery.ok).toBe(true);
      if (!relationQuery.ok || !relationQuery.data.data.ok) throw new Error("Expected relation GQL rows");
      const relationColumn = relationQuery.data.data.columns.find(
        (column: { fieldId?: string; key: string }) => column.fieldId === relationFieldPublicId,
      );
      const singleRelationColumn = relationQuery.data.data.columns.find(
        (column: { fieldId?: string; key: string }) => column.fieldId === singleRelationFieldPublicId,
      );
      if (!relationColumn || !singleRelationColumn) throw new Error("Expected both relation GQL columns");
      expect(relationQuery.data.data.rows[0]?.values[relationColumn.key]).toEqual([relatedBId]);
      expect(relationQuery.data.data.rows[0]?.values[singleRelationColumn.key]).toEqual([relatedBId]);

      for (const operation of ["gql.preview", "gql.execute"] as const) {
        const parameterized = await invoke(
          "query",
          operation,
          {
            query: `from table {${tablePublicId}}\nselect {${relationFieldPublicId}}\nwhere record.id = @params.selected`,
            parameters: { selected: relationCreated.data.data.id },
          },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(parameterized.ok).toBe(true);
        if (!parameterized.ok || !parameterized.data.data.ok) throw new Error("Expected parameterized capability rows");
        expect(parameterized.data.data.rows).toHaveLength(1);
        expect(parameterized.data.data.rows[0]?.recordId).toBe(relationCreated.data.data.id);
        expect(parameterized.data.links?.some((link: { href: string }) => link.href.includes("/query?"))).not.toBe(true);
      }

      const groupedRelationQuery = await invoke(
        "query",
        "gql.execute",
        {
          query: `from table {${tablePublicId}}\ngroup by {${relationFieldPublicId}}\naggregate count(*) as records`,
          pageSize: 25,
        },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(groupedRelationQuery.ok).toBe(true);
      if (!groupedRelationQuery.ok || !groupedRelationQuery.data.data.ok) throw new Error("Expected grouped relation GQL rows");
      const groupedRelationColumn = groupedRelationQuery.data.data.columns.find(
        (column: { fieldId?: string; key: string }) => column.fieldId === relationFieldPublicId,
      );
      if (!groupedRelationColumn) throw new Error("Expected grouped relation GQL column");
      expect(groupedRelationColumn).not.toHaveProperty("sqlType");
      expect(
        groupedRelationQuery.data.data.rows.map((row: { values: Record<string, unknown> }) => row.values[groupedRelationColumn.key]),
      ).toEqual([relatedBId]);

      const preview = await invoke(
        "query",
        "gql.preview",
        { query: `from table {${tablePublicId}}\nselect {${fieldPublicId}}`, pageSize: 25 },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(preview.ok).toBe(true);
      if (!preview.ok || !preview.data.data.ok) throw new Error("Expected preview GQL rows");
      const previewColumn = preview.data.data.columns.find(
        (column: { fieldId?: string; key: string; tableId?: string }) => column.fieldId === fieldPublicId,
      );
      const previewRow = preview.data.data.rows.find(
        (row: { recordId?: string; tableId?: string; values: Record<string, unknown>; links?: Array<{ href: string }> }) =>
          row.recordId === record.id,
      );
      if (!previewColumn || !previewRow) throw new Error("Expected the created Record in the GQL preview");
      expect(previewColumn.tableId).toBe(tablePublicId);
      expect(previewRow.tableId).toBe(tablePublicId);
      expect(previewRow.values[previewColumn.key]).toBe("First");
      expect(previewRow).not.toHaveProperty("recordMeta");
      expect(previewColumn).not.toHaveProperty("sqlType");
      expect(preview.data.refs).toContainEqual(expect.objectContaining({ type: "grids.record", id: record.id, title: "First" }));
      expect(previewRow.links?.[0]?.href).toContain(`record=${record.id}`);
      expect(preview.data.summary).toContain("Previewed Grids GQL in “Capability Base”");
      expect(preview.data.view).toBeUndefined();
      expect(preview.data.links?.[0]?.href).toContain("/query?q=");

      const statusOnly = await invoke(
        "query",
        "gql.preview",
        {
          query: `from table {${tablePublicId}}\nselect {${selectFieldPublicId}}\nwhere record.id = '${record.id}'`,
        },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(statusOnly.ok).toBeTrue();
      if (statusOnly.ok) {
        expect(statusOnly.data.refs).toContainEqual(expect.objectContaining({ type: "grids.record", id: record.id, title: "First" }));
        expect(statusOnly.data.data.rows[0].values).not.toHaveProperty(fieldPublicId);
      }

      const gql = await invoke(
        "query",
        "gql.execute",
        { query: `from table {${tablePublicId}}\nselect {${fieldPublicId}}`, pageSize: 100 },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(gql.ok && gql.data.data.ok && gql.data.data.rows.some((row: { recordId?: string }) => row.recordId === record.id)).toBe(true);
      if (gql.ok) expect(gql.data.summary).toContain("Executed Grids GQL in “Capability Base”");

      const savedView = await invoke(
        "query",
        "gql.view.execute",
        { viewId: viewPublicId, pageSize: 100 },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(
        savedView.ok && savedView.data.data.ok && savedView.data.data.rows.some((row: { recordId?: string }) => row.recordId === record.id),
      ).toBe(true);
      if (savedView.ok) {
        expect(savedView.data.summary).toContain("Executed saved Grids View “All items”");
        expect(savedView.data.refs).toContainEqual({ type: "grids.view", id: viewPublicId, title: "All items" });
      }

      for (const operation of ["gql.preview", "gql.execute"] as const) {
        const invalid = await invoke(
          "query",
          operation,
          { query: "not valid GQL" },
          {
            ...context,
            target: { type: "grids.base", id: basePublicId },
          },
        );
        expect(invalid.ok).toBeTrue();
        if (!invalid.ok) throw new Error("Expected GQL diagnostics");
        expect(invalid.data.data.ok).toBeFalse();
        expect(invalid.data.page).toEqual({ hasMore: false });
      }

      for (const [operation, args] of [
        ["gql.preview", { query: `from table {${tablePublicId}}` }],
        ["gql.execute", { query: `from table {${tablePublicId}}` }],
        ["gql.view.execute", { viewId: viewPublicId }],
      ] as const) {
        const hidden = await invoke("query", operation, args, { ...context, target: { type: "grids.base", id: basePublicId } });
        const explicitHidden = await invoke(
          "query",
          operation,
          { ...args, showTableToUser: false },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        const visible = await invoke(
          "query",
          operation,
          { ...args, showTableToUser: true },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(hidden.ok && explicitHidden.ok && visible.ok).toBeTrue();
        if (!hidden.ok || !explicitHidden.ok || !visible.ok) throw new Error("Expected GQL results");
        expect(hidden.data.view).toBeUndefined();
        expect(explicitHidden.data.view).toBeUndefined();
        expect(visible.data.view).toMatchObject({
          version: 1,
          blocks: [{ kind: "Table", rows: { from: ["rows"] }, rowHref: ["links", "0", "href"] }],
        });
        expect(visible.data.data).toEqual(hidden.data.data);
        expect(explicitHidden.data.data).toEqual(hidden.data.data);
        expect(visible.data.links).toEqual(hidden.data.links);
      }

      const missingAudit = await invoke(
        "action",
        "record.update",
        {
          recordId: record.id,
          values: { [selectFieldPublicId]: ["open"] },
          ifVersion: record.version,
        },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(missingAudit).toMatchObject({ ok: false, error: { code: "BAD_INPUT", status: 400 } });

      const statusUpdated = await invoke(
        "action",
        "record.update",
        {
          recordId: record.id,
          values: { [selectFieldPublicId]: ["open"] },
          ifVersion: record.version,
          audit: { answers: { [auditQuestionId]: auditOptionId } },
        },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(statusUpdated.ok && statusUpdated.data.data).toMatchObject({ version: 2 });
      if (statusUpdated.ok) expect(statusUpdated.data.data).not.toHaveProperty("data");
      if (!statusUpdated.ok) throw new Error(statusUpdated.error.message);

      const updated = await invoke(
        "action",
        "record.update",
        {
          recordId: record.id,
          values: { [fieldPublicId]: "Second" },
          ifVersion: statusUpdated.data.data.version,
        },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(updated.ok && updated.data.data).toMatchObject({ version: 3 });
      if (updated.ok) expect(updated.data.data).not.toHaveProperty("data");

      const stale = await invoke(
        "action",
        "record.update",
        { recordId: record.id, values: { [fieldPublicId]: "Stale" }, ifVersion: record.version },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(stale).toMatchObject({ ok: false, error: { code: "CONFLICT", status: 409 } });

      const largeCreated = await invoke(
        "action",
        "record.create",
        { values: { [fieldPublicId]: "x".repeat(261_800) } },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(largeCreated.ok).toBe(true);
      if (!largeCreated.ok) throw new Error(largeCreated.error.message);
      expect(largeCreated.data.data).not.toHaveProperty("data");
      expect(new TextEncoder().encode(JSON.stringify(largeCreated.data)).byteLength).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);

      const oversizedRow = await invoke(
        "query",
        "gql.execute",
        {
          query: `from table {${tablePublicId}}\nselect {${fieldPublicId}}\nwhere record.id = '${largeCreated.data.data.id}'`,
          pageSize: 100,
        },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(oversizedRow).toMatchObject({
        ok: false,
        error: { code: "BAD_INPUT", message: expect.stringContaining("Select fewer fields") },
      });

      const shortIds = Array.from({ length: 30 }, () => testShortId());
      await sql`
        INSERT INTO grids.records (id, short_id, table_id, data)
        SELECT gen_random_uuid(), item.short_id, ${tableId}::uuid,
               jsonb_build_object(${fieldId}::text, 'page-' || item.n::text || repeat('x', 10000))
        FROM unnest(${sql.array(shortIds, "TEXT")}) WITH ORDINALITY AS item(short_id, n)
      `;
      const pagedQuery = `from table {${tablePublicId}}\nselect {${fieldPublicId}}\nwhere contains({${fieldPublicId}}, 'page-')`;
      for (const query of [
        pagedQuery,
        `${pagedQuery}\nlimit 10`,
        `from table {${tablePublicId}}\nwhere contains({${fieldPublicId}}, 'page-')\ngroup by {${fieldPublicId}}\naggregate count(*) as records`,
      ]) {
        const capped = await invoke(
          "query",
          "gql.execute",
          { query, limit: 1 },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(capped).toMatchObject({ ok: true, data: { data: { ok: true, limit: 1 }, page: { hasMore: false } } });
        if (!capped.ok || !capped.data.data.ok) throw new Error("Expected capped result");
        expect(capped.data.data.rows).toHaveLength(1);
        const editorLink = capped.data.links?.find((link: { href: string }) => link.href.includes("/query?"));
        expect(editorLink).toBeDefined();
        const editorQuery = new URL(editorLink!.href, "http://localhost").searchParams.get("q");
        const reopened = await invoke(
          "query",
          "gql.execute",
          { query: editorQuery },
          { ...context, target: { type: "grids.base", id: basePublicId } },
        );
        expect(reopened).toMatchObject({ ok: true, data: { page: { hasMore: false } } });
        if (!reopened.ok || !reopened.data.data.ok) throw new Error("Expected editor result");
        expect(reopened.data.data.rows).toHaveLength(1);
      }
      const tighterQuery = await invoke(
        "query",
        "gql.execute",
        { query: `${pagedQuery}\nlimit 1`, limit: 5 },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      if (!tighterQuery.ok || !tighterQuery.data.data.ok) throw new Error("Expected tighter query limit");
      expect(tighterQuery.data.data.rows).toHaveLength(1);
      expect(tighterQuery.data.page).toEqual({ hasMore: false });
      const cappedFirst = await invoke(
        "query",
        "gql.execute",
        { query: pagedQuery, pageSize: 2, limit: 3 },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      if (!cappedFirst.ok || !cappedFirst.data.data.ok || !cappedFirst.data.page?.hasMore) throw new Error("Expected capped cursor");
      expect(cappedFirst.data.data.rows).toHaveLength(2);
      const cappedNext = await invoke(
        "query",
        "gql.execute",
        {
          query: pagedQuery,
          pageSize: 2,
          limit: 3,
          cursor: cappedFirst.data.page.nextCursor,
        },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      if (!cappedNext.ok || !cappedNext.data.data.ok) throw new Error("Expected final capped page");
      expect(cappedNext.data.data.rows).toHaveLength(1);
      expect(cappedNext.data.page).toEqual({ hasMore: false });
      const changedCap = await invoke(
        "query",
        "gql.execute",
        {
          query: pagedQuery,
          pageSize: 2,
          limit: 4,
          cursor: cappedFirst.data.page.nextCursor,
        },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(changedCap.ok && changedCap.data.data.ok).toBe(false);
      const firstPage = await invoke(
        "query",
        "gql.execute",
        { query: pagedQuery, pageSize: 100 },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(firstPage.ok).toBe(true);
      if (!firstPage.ok || !firstPage.data.page?.hasMore) throw new Error("Expected a byte-bounded first GQL page");
      expect(new TextEncoder().encode(JSON.stringify(firstPage.data)).byteLength).toBeLessThan(CAPABILITY_MAX_RESULT_BYTES);
      const firstIds = (firstPage.data.data.ok ? firstPage.data.data.rows : []).flatMap((row: { recordId?: string }) =>
        row.recordId ? [row.recordId] : [],
      );
      const secondPage = await invoke(
        "query",
        "gql.execute",
        { query: pagedQuery, pageSize: 100, cursor: firstPage.data.page.nextCursor },
        { ...context, target: { type: "grids.base", id: basePublicId } },
      );
      expect(secondPage.ok).toBe(true);
      if (!secondPage.ok) throw new Error(secondPage.error.message);
      const secondIds = (secondPage.data.data.ok ? secondPage.data.data.rows : []).flatMap((row: { recordId?: string }) =>
        row.recordId ? [row.recordId] : [],
      );
      expect(new Set([...firstIds, ...secondIds]).size).toBe(30);
      expect(secondIds.some((id: string) => firstIds.includes(id))).toBe(false);

      // Reviews must stay usable with opaque IDs, long labels and wide records.
      const wideValues: Record<string, string> = {};
      for (let index = 0; index < 25; index++) {
        const publicId = testShortId();
        await sql`INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position)
          VALUES (${uuid()}::uuid, ${publicId}, ${tableId}::uuid, ${`${index}-${"Label".repeat(35)}`}, 'text', '{}'::jsonb, ${index + 100})`;
        wideValues[publicId] = `Value ${index}`;
      }
      for (const [action, input] of [
        ["record.create", { values: wideValues }],
        ["record.update", { recordId: record.id, values: wideValues, ifVersion: 3 }],
        ["record.upsert-external", { ...externalInput, values: wideValues, ifVersion: 3 }],
      ] as const) {
        const checked = await review(action, input, { ...context, target: { type: "grids.table", id: tablePublicId } });
        expect(checked.ok).toBeTrue();
        if (checked.ok) {
          expect(checked.data.details!.length).toBeLessThanOrEqual(20);
          expect(checked.data.details!.every((detail) => detail.label.length <= 120)).toBeTrue();
          expect(checked.data.details!.at(-1)!.value).toContain("Value 24");
        }
      }
      const createReview = await review(
        "record.create",
        { values: { [fieldPublicId]: "Reviewed only" } },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(createReview).toMatchObject({
        ok: true,
        data: { details: expect.arrayContaining([{ label: "Name", value: "Reviewed only" }]) },
      });
      const requestIds = [uuid(), uuid()];
      const concurrentCreates = await Promise.all(
        requestIds.map((requestId) =>
          invoke(
            "action",
            "record.create",
            { values: { [fieldPublicId]: requestId } },
            { ...context, requestId, target: { type: "grids.table", id: tablePublicId } },
          ),
        ),
      );
      expect(concurrentCreates.every((result) => result.ok)).toBeTrue();
      const correlated = await sql<{ request_id: string; value: string }[]>`
        SELECT a.request_id, r.data->>${fieldId}::text AS value FROM grids.audit_log a
        JOIN grids.records r ON r.id = a.record_id
        WHERE a.table_id = ${tableId}::uuid AND a.request_id = ANY(${sql.array(requestIds, "TEXT")})`;
      expect(correlated).toHaveLength(2);
      for (const entry of correlated) expect(entry.value).toBe(entry.request_id);
      const reviewInput = { [fieldPublicId]: "changed" };
      const updateReview = await review(
        "record.update",
        { recordId: record.id, values: reviewInput, ifVersion: 3 },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      const externalReview = await review("record.upsert-external", externalInput, {
        ...context,
        target: { type: "grids.table", id: tablePublicId },
      });
      expect(externalReview).toMatchObject({ ok: true, data: { approvalScope: `table:${tablePublicId}` } });
      expect(updateReview.ok).toBe(true);
      expect(updateReview).toMatchObject({ ok: true, data: { approvalScope: `table:${tablePublicId}` } });
      if (updateReview.ok) {
        expect(updateReview.data.details).toContainEqual({
          label: "Name",
          value: "changed",
        });
      }
      const viewInput = {
        query: `from table {${tablePublicId}}\nselect {${fieldPublicId}}`,
        name: "Saved by Assistant",
        shared: false,
      };
      expect(await review("view.create", viewInput, { ...context, target: { type: "grids.base", id: basePublicId } })).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
      expect(
        await invoke("action", "view.create", viewInput, { ...context, target: { type: "grids.base", id: basePublicId } }),
      ).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
      await sql`UPDATE auth.access SET permission = 'admin'::auth.permission_level WHERE id = ${accessIds[0]!}::uuid`;
      const before = await gridsService.view.listForTable({ tableId, userId: user.id });
      expect(
        (await review("view.create", viewInput, { ...userContext(user), target: { type: "grids.base", id: basePublicId } })).ok,
      ).toBeTrue();
      const sharedView = await review(
        "view.create",
        { ...viewInput, shared: true },
        { ...userContext(user), target: { type: "grids.base", id: basePublicId } },
      );
      expect(sharedView.ok && sharedView.data.approvalScope).toBeUndefined();
      expect(await gridsService.view.listForTable({ tableId, userId: user.id })).toHaveLength(before.length);
      expect(
        await review(
          "view.create",
          { ...viewInput, query: "not a query" },
          { ...userContext(user), target: { type: "grids.base", id: basePublicId } },
        ),
      ).toMatchObject({
        ok: false,
        error: { code: "BAD_INPUT" },
      });
      const saved = await invoke("action", "view.create", viewInput, {
        ...userContext(user),
        target: { type: "grids.base", id: basePublicId },
      });
      expect(saved.ok).toBeTrue();
      if (!saved.ok) throw new Error(saved.error.message);
      const storedView = await gridsService.view.getByShortId(saved.data.data.id);
      expect(storedView?.ownerUserId).toBe(user.id);
      expect(storedView?.source).toContain(tablePublicId);
      expect(
        (await invoke("action", "view.create", viewInput, { ...userContext(user), target: { type: "grids.base", id: basePublicId } })).ok,
      ).toBeFalse();
      const shared = await invoke(
        "action",
        "view.create",
        { ...viewInput, name: "Shared by Assistant", shared: true },
        { ...userContext(user), target: { type: "grids.base", id: basePublicId } },
      );
      expect(shared.ok).toBeTrue();
      if (shared.ok) expect((await gridsService.view.getByShortId(shared.data.data.id))?.ownerUserId).toBeNull();
    } finally {
      await sql`DELETE FROM grids.bases WHERE id = ${baseId}::uuid`;
      for (const accessId of accessIds) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
    }
  });

  postgresTest("confines resource-bound credentials and applies their permission cap", async () => {
    const boundBaseId = uuid();
    const otherBaseId = uuid();
    const tableId = uuid();
    const otherTableId = uuid();
    const fieldId = uuid();
    const boundBasePublicId = testShortId();
    const otherBasePublicId = testShortId();
    const tablePublicId = testShortId();
    const otherTablePublicId = testShortId();
    const fieldPublicId = testShortId();
    const accessIds: string[] = [];
    const [serviceAccount] = await sql<{ id: string; createdAt: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES ('Grids capability bound test', 'resource_bound', 'grids', 'base', ${boundBaseId})
      RETURNING id::text AS id, created_at::text AS "createdAt"
    `;
    if (!serviceAccount) throw new Error("Failed to create resource-bound capability fixture");
    try {
      await sql`
        INSERT INTO grids.bases (id, short_id, name)
        VALUES
          (${boundBaseId}::uuid, ${boundBasePublicId}, 'Bound capability Base'),
          (${otherBaseId}::uuid, ${otherBasePublicId}, 'Other capability Base')
      `;
      await sql`
        INSERT INTO grids.tables (id, short_id, base_id, name, position)
        VALUES (${tableId}::uuid, ${tablePublicId}, ${boundBaseId}::uuid, 'Bound items', 0),
          (${otherTableId}::uuid, ${otherTablePublicId}, ${otherBaseId}::uuid, 'Other items', 0)
      `;
      await sql`
        INSERT INTO grids.fields (id, short_id, table_id, name, type, config, position)
        VALUES (${fieldId}::uuid, ${fieldPublicId}, ${tableId}::uuid, 'Name', 'text', '{}'::jsonb, 0)
      `;
      for (const baseId of [boundBaseId, otherBaseId]) {
        const [access] = await sql<{ id: string }[]>`
          INSERT INTO auth.access (service_account_id, permission)
          VALUES (${serviceAccount.id}::uuid, 'admin'::auth.permission_level)
          RETURNING id::text AS id
        `;
        if (!access) throw new Error("Failed to create service-account access fixture");
        accessIds.push(access.id);
        await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${baseId}::uuid, ${access.id}::uuid)`;
      }

      const context: CapabilityExecutionContext = {
        actor: {
          kind: "service_account",
          serviceAccount: {
            id: serviceAccount.id,
            name: "Grids capability bound test",
            kind: "resource_bound",
            status: "active",
            delegatedUserId: null,
            appId: "grids",
            resourceType: "base",
            resourceId: boundBaseId,
            createdBy: null,
            createdAt: serviceAccount.createdAt,
          },
          delegatedUser: null,
          scopes: ["grids:read"],
        },
        accessSubject: { type: "service_account", serviceAccountId: serviceAccount.id },
        user: null,
        locale: "en",
        requestId: "req-test",
        origin: "app",
        signal: new AbortController().signal,
      };

      const listed = await invoke("query", "base.list", { limit: 25 }, context);
      expect(listed.ok && listed.data.data).toEqual([expect.objectContaining({ id: boundBasePublicId })]);
      const crossBase = await invoke("query", "base.read", { id: otherBasePublicId }, context);
      expect(crossBase).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });
      for (const kind of ["tables", "fields", "views"] as const) {
        expect(
          await invoke(
            "query",
            "gql.context",
            { kind, tableId: otherTablePublicId },
            {
              ...context,
              target: { type: "grids.base", id: boundBasePublicId },
            },
          ),
        ).toMatchObject({ ok: false, error: { code: "NOT_FOUND", status: 404 } });
      }
      const tables = await invoke(
        "query",
        "gql.context",
        { kind: "tables", limit: 25 },
        { ...context, target: { type: "grids.base", id: boundBasePublicId } },
      );
      expect(tables.ok && tables.data.data).toMatchObject({
        items: [{ id: tablePublicId, tableKind: "stored" }],
      });
      const fields = await invoke(
        "query",
        "gql.context",
        { kind: "fields", tableId: tablePublicId, limit: 25, includeWriteContext: true },
        { ...context, target: { type: "grids.base", id: boundBasePublicId } },
      );
      expect(fields.ok && fields.data.data).toMatchObject({
        items: [{ id: fieldPublicId, writable: false }],
        recordWrite: { canCreateRecords: false, canUpdateRecords: false, updateAudit: null },
      });
      const write = await invoke(
        "action",
        "record.create",
        { values: {} },
        { ...context, target: { type: "grids.table", id: tablePublicId } },
      );
      expect(write).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });
      const externalWrite = await invoke(
        "action",
        "record.upsert-external",
        {
          externalRef: { provider: "crm", providerAccount: "main", resourceKind: "contact", externalId: "denied" },
          values: {},
        },
        { ...context, idempotencyKey: "denied-external-write", target: { type: "grids.table", id: tablePublicId } },
      );
      expect(externalWrite).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });

      for (const [templateTableId, publicTableId, publicBaseId, allowed] of [
        [tableId, tablePublicId, boundBasePublicId, true],
        [otherTableId, otherTablePublicId, otherBasePublicId, false],
      ] as const) {
        const template = await gridsService.document.createTemplate(
          templateTableId,
          {
            name: "Credential-scoped receipt",
            source: `from table {${publicTableId}}`,
            renderer: {
              kind: "html",
              body: "<p>Receipt</p>",
              numberTemplate: "DOC-{{ series.value }}",
              filenameTemplate: "{{ document.number }}.pdf",
            },
          },
          null,
        );
        if (!template.ok) throw template.error;
        const templates = await invoke("query", "document.templates", { tableId: publicTableId }, context);
        const documents = await invoke("query", "document.list", { templateId: template.data.shortId }, context);
        const actions = await invoke("query", "workflow.record-actions", { baseId: publicBaseId }, context);
        if (allowed) {
          expect(templates.ok && templates.data.data).toMatchObject({ items: [{ id: template.data.shortId }], nextOffset: null });
          expect(documents.ok && documents.data.data).toEqual([]);
          expect(actions.ok && actions.data.data).toEqual({ items: [], nextOffset: null });
        } else {
          for (const result of [templates, documents, actions])
            expect(result).toMatchObject({ ok: false, error: { code: "FORBIDDEN", status: 403 } });
        }
        // The scope gate must run before resolving a record or issuing anything.
        const input = { templateId: template.data.shortId, recordId: "REC001" };
        expect(await review("document.create", input, { ...context, target: { type: "grids.table", id: publicTableId } })).toMatchObject({
          ok: false,
          error: { code: "FORBIDDEN", status: 403 },
        });
        expect(
          await invoke("action", "document.create", input, {
            ...context,
            idempotencyKey: "denied-daily-issuance",
            target: { type: "grids.table", id: publicTableId },
          }),
        ).toMatchObject({
          ok: false,
          error: { code: "FORBIDDEN", status: 403 },
        });
      }
    } finally {
      await sql`DELETE FROM grids.bases WHERE id IN (${boundBaseId}::uuid, ${otherBaseId}::uuid)`;
      for (const accessId of accessIds) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id = ${serviceAccount.id}::uuid`;
    }
  });
});
