import { sql } from "@k2b/cloud";
import {
  ASSISTANT_PLACE_CONTEXT_MAX_BYTES,
  AssistantPlaceSchema,
  type CapabilityExecutionContext,
  CloudResourceReaderViewSchema,
  CODE_LIST_MAX_ITEMS,
  codeOwnerLookup,
  codeOwnerRead,
} from "@k2b/cloud/contracts";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import type { Row } from "../engine/base";
import { v2Paths } from "../frontend/v2/paths";
import { gridsActionReview } from "../integrity-review";
import { baseCaller, listV2BaseManagers, lookupManagedV2Bases, managedV2Bases, requireBase } from "./access";
import { getBase, openBase, openEngine } from "./bases";
import { RecordFilterSchema } from "./record-filter";
import { LIST_MAX, listRecords, OFFSET_LIST_MAX } from "./record-list";
import { createRecord, getRecord, nextRecordNumber, type RecordRefusal, updateRecord } from "./records";
import { baseServiceAccounts } from "./service-accounts";

/**
 * The Grids base as a Cloud resource type (`grids.base`): Core reads it to show and link a base and resolves its
 * managers for the access dialog; the service accounts of a base name it as their owner.
 */
// The old Grids named its bases `grids.base` too, with short IDs that Core still holds in stored references (Code owners,
// recent searches, links). Such an ID reads as a missing base, not as invalid input, so Core shows it as gone.
const BaseId = z.string().uuid();
export const V2BaseReadInputSchema = z
  .object({ id: z.string().min(1).max(200).describe("Base ID; an ID that names no base, such as one of the old Grids, is not found.") })
  .strict();
export const V2BaseReaderDataSchema = z.object({ id: z.string().uuid(), name: z.string(), view: CloudResourceReaderViewSchema }).strict();

const runV2BaseRead = async (input: z.infer<typeof V2BaseReadInputSchema>, context: CapabilityExecutionContext) => {
  const missing = () => fail(err.notFound("Base"));
  if (!BaseId.safeParse(input.id).success) return missing();
  const [base] = await sql<
    { id: string; name: string }[]
  >`SELECT id, name FROM grids.bases WHERE id = ${input.id}::uuid AND deleted_at IS NULL`;
  if (!base) return missing();
  const access = await requireBase(base.id, callerOf(context), "read");
  if (!access?.id) return missing();
  const { id, permission } = access;
  return ok({
    data: { id, name: base.name, view: { title: base.name, permission } },
    summary: base.name,
    refs: [{ type: "grids.base", id }],
    links: [{ rel: "open" as const, href: v2Paths.base(id) }],
  });
};

// These references name table incarnations, never legacy table IDs or reusable names.
// Reading a link produces coordinates, not cell values. record.read checks access again.
const DetailInput = z.object({ id: z.string().min(1).max(512).describe("Resource ID from the current view.") }).strict();
const DetailData = z
  .object({ base: z.uuid(), table: z.string(), record: z.string().optional(), view: CloudResourceReaderViewSchema })
  .strict();
const detailReader = (kind: "base-table" | "base-record") => ({
  title: kind === "base-table" ? "Identify a Grids table" : "Identify a Grids record",
  description:
    kind === "base-table"
      ? "Resolve a grids.base-table ref to its base and table name."
      : "Resolve a grids.base-record ref to the base, table name and record number for record.read.",
  input: DetailInput,
  data: DetailData,
  code: false as const,
  openWorld: false,
  run: async ({ id }: z.infer<typeof DetailInput>, context: CapabilityExecutionContext) => {
    const missing = () => fail(err.notFound("Resource"));
    const [baseId, tableId, record, ...extra] = id.split(":");
    if (
      !baseId ||
      !tableId ||
      !BaseId.safeParse(baseId).success ||
      !BaseId.safeParse(tableId).success ||
      extra.length ||
      (kind === "base-record"
        ? !record || !RecordId.safeParse(record).success || !Number.isSafeInteger(Number(record))
        : record !== undefined)
    )
      return missing();
    const access = await requireBase(baseId, callerOf(context), "read");
    if (!access?.id) return missing();
    const opened = await openEngine(access.id);
    if (!opened.ok) return opened;
    const engine = opened.data;
    const [active] = await engine.store.query("SELECT name FROM grids_table_lifetimes WHERE id = ? AND last_audit_id IS NULL", [tableId]);
    const table = engine.schema.tables.find((t) => t.name === active?.name);
    if (!table || !TableName.safeParse(table.name).success) return missing();
    if (record) {
      // Check both identities in one snapshot, including after a concurrent schema change.
      const [exists] = await engine.store.query(
        `SELECT 1 FROM "${table.name}" WHERE id = ? AND EXISTS
        (SELECT 1 FROM grids_table_lifetimes WHERE id = ? AND name = ? AND last_audit_id IS NULL)`,
        [Number(record), tableId, table.name],
      );
      if (!exists) return missing();
    }
    const title = record ? `${table.label || table.name} #${record}` : table.label || table.name;
    return ok({
      data: { base: access.id, table: table.name, ...(record ? { record } : {}), view: { title, permission: access.permission } },
      summary: title,
      refs: [{ type: `grids.${kind}`, id, title }],
      links: [
        { rel: "open" as const, href: record ? v2Paths.record(access.id, table.name, record) : v2Paths.table(access.id, table.name) },
      ],
    });
  },
});
export const v2CapabilityTypes = {
  base: {
    title: "Grids base",
    codeAccount: { name: "Code of a Grids base", description: "Service account of a Grids base" },
    description: "A Grids base with its tables.",
    icon: "ti ti-table",
    reader: "base.read",
    assistant: { provider: "base.context", tools: [], skills: [] },
    access: {
      managers: (input: { id: string; afterId?: string; userId?: string; limit: number }, context: { signal: AbortSignal }) =>
        listV2BaseManagers(input, context.signal),
    },
    pages: ["/app/grids/:id"],
    serviceAccounts: baseServiceAccounts,
  },
  "base-table": {
    title: "Grids table",
    description: "A table in a Grids base.",
    icon: "ti ti-table",
    reader: "base-table.read",
    container: "base",
  },
  "base-record": {
    title: "Grids record",
    description: "A record in a Grids table.",
    icon: "ti ti-list-details",
    reader: "base-record.read",
    container: "base-table",
  },
} as const;

export const v2CapabilityQueries = {
  "base-table.read": detailReader("base-table"),
  "base-record.read": detailReader("base-record"),
  "base.context": {
    title: "Current Grids base",
    description: "Table names and row counts in this base. Read individual rows with records.list.",
    target: "base",
    input: z.object({}).strict(),
    data: AssistantPlaceSchema,
    code: false as const,
    openWorld: false,
    run: async (_input: Record<string, never>, context: CapabilityExecutionContext) => {
      const result = await getBase(context.target?.id ?? "", callerOf(context), { activity: false });
      if (!result.ok) return result;
      const base = result.data;
      // Only the catalogue, never cell contents, query text or the people who last edited a row.
      const tables: string[] = [];
      const encoder = new TextEncoder();
      const header = `Grids · ${base.tables.length} tables · Use records.list with table from this base. The result includes matching and total counts.`;
      let remaining = ASSISTANT_PLACE_CONTEXT_MAX_BYTES - encoder.encode(header + "\n…").length;
      for (const { name, label, records } of base.tables) {
        const line = JSON.stringify({ table: name, label, records });
        remaining -= encoder.encode(line).length + 1;
        if (remaining < 0) break;
        tables.push(line);
      }
      if (tables.length < base.tables.length) tables.push("…");
      return ok({ data: { title: base.name.slice(0, 200), context: [header, ...tables].join("\n"), tools: [], skills: [] } });
    },
  },
  "code.owner.lookup": {
    title: "Find a managed Code owner",
    description: "Match an exact base ID or case-insensitive exact base name among bases the caller manages.",
    input: codeOwnerLookup.input,
    data: codeOwnerLookup.data,
    code: false as const,
    openWorld: false,
    run: async (input: z.infer<typeof codeOwnerLookup.input>, context: CapabilityExecutionContext) => {
      const rows = await lookupManagedV2Bases(input.reference, { actor: context.actor, accessSubject: context.accessSubject });
      return ok({
        data: {
          items: rows
            .slice(0, CODE_LIST_MAX_ITEMS)
            .map((row) => ({ ref: { type: "grids.base", id: row.id }, title: row.name.slice(0, 500) })),
          hasMore: rows.length > CODE_LIST_MAX_ITEMS,
        },
      });
    },
  },
  "code.owner.read": {
    title: "Read managed Code owners",
    description: "Read current titles of exact Code owners the caller manages, in one bounded batch.",
    input: codeOwnerRead.input,
    data: codeOwnerRead.data,
    code: false as const,
    openWorld: false,
    run: async (input: z.infer<typeof codeOwnerRead.input>, context: CapabilityExecutionContext) => {
      const ids = input.owners.filter((ref) => ref.type === "grids.base" && BaseId.safeParse(ref.id).success).map((ref) => ref.id);
      const rows = await managedV2Bases(ids, { actor: context.actor, accessSubject: context.accessSubject });
      return ok({ data: { items: rows.map((row) => ({ ref: { type: "grids.base", id: row.id }, title: row.name.slice(0, 500) })) } });
    },
  },
  "base.read": {
    title: "Read Grids base",
    description: "Read one grids.base ref: its name and the caller's permission.",
    input: V2BaseReadInputSchema,
    data: V2BaseReaderDataSchema,
    // The old Grids used this ID with another meaning; approvals given for it do not carry over.
    revision: 2,
    openWorld: false,
    codeResourceTitle: async (tx: SQL, id: string) => {
      if (!BaseId.safeParse(id).success) return null;
      const [base] = await tx<{ name: string }[]>`SELECT name FROM grids.bases WHERE id=${id}::uuid AND deleted_at IS NULL`;
      return base?.name ?? null;
    },
    run: runV2BaseRead,
  },
} as const;

/*
 * Records of a Grids base for callers of capabilities (Assistant, Code, MCP, `cld capabilities`): the base is the
 * target, the table and record are named in the input. Every call goes through the same permission-aware services as
 * the records API (`v2/records.ts`), with the request's actor for the audit and its access subject for the grants.
 */

const TableName = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,62}$/)
  .describe("Table name in the base, as the table's address has it.");
const RecordId = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/)
  .describe("Record ID.");
const Revision = z
  .number()
  .int()
  .min(0)
  .max(Number.MAX_SAFE_INTEGER)
  .describe("The record's revision the change is made from, from record.read; a record changed since is refused.");
const Values = z
  .record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), z.unknown())
  .describe("Field values keyed by field name; only the named fields change. The table's rules check them.");
const Row = z.record(z.string(), z.unknown());
const Person = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["user", "code", "service_account", "group"]),
  avatarHash: z.string().optional(),
});
/** What a write answers: enough to read the record again or change it next; its values come from record.read. */
const Written = z.object({ id: z.number(), revision: z.number(), state: z.enum(["draft", "final"]).optional() }).strict();

const V2RecordsListInputSchema = z
  .object({
    table: TableName,
    filters: z
      .array(RecordFilterSchema)
      .max(20)
      .optional()
      .describe("Filter before counting and paging, using the same field filters as Grids record pages."),
    search: z.string().min(1).max(200).optional().describe("Search the table's searchable fields."),
    sort: z
      .object({
        field: TableName.describe("Field name to sort by."),
        direction: z.enum(["asc", "desc"]).describe("asc for ascending, desc for descending."),
      })
      .strict()
      .optional()
      .describe("Order of the records; newest first without it."),
    limit: z.number().int().min(1).max(LIST_MAX).default(20).describe(`Records on this page, 1 to ${LIST_MAX}.`),
    offset: z
      .number()
      .int()
      .min(0)
      .max(100_000)
      .default(0)
      .describe(`Records to skip: the previous page's offset plus its rows. Only with a limit up to ${OFFSET_LIST_MAX}.`),
    cursor: z
      .string()
      .min(1)
      .max(2048)
      .optional()
      .describe("page.nextCursor of the page before, with the same table, filters, search and sort. Not with offset."),
  })
  .strict();
const V2RecordsListDataSchema = z
  .object({
    rows: z.array(Row),
    matching: z.number(),
    total: z.number(),
    people: z.record(z.string(), Person),
    titles: z.record(z.string(), z.record(z.string(), z.string())),
    tooLarge: z
      .string()
      .optional()
      .describe("ID of the next record when it alone is too large for a result: rows is empty, and page.nextCursor goes on behind it."),
  })
  .strict();
const V2RecordReadInputSchema = z.object({ table: TableName, record: RecordId }).strict();
const V2RecordReadDataSchema = z.object({ record: Row, people: z.record(z.string(), Person) }).strict();
const V2NextNumberInputSchema = z.object({ table: TableName }).strict();
const V2NextNumberDataSchema = z.object({ number: z.string() }).strict();
const V2RecordCreateInputSchema = z.object({ table: TableName, values: Values }).strict();
const V2RecordUpdateInputSchema = z.object({ table: TableName, record: RecordId, revision: Revision, values: Values }).strict();
const V2RecordFinalizeInputSchema = z
  .object({
    table: TableName,
    record: RecordId,
    revision: Revision,
    values: Values.optional().describe("Field values that change in the same step; the finalising checks them with the rest."),
    expectNumber: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe("The number from record.next-number; refused when the record would receive another."),
  })
  .strict();

const callerOf = (context: CapabilityExecutionContext) => baseCaller(context.authority);
const de = (context: CapabilityExecutionContext) => context.locale?.startsWith("de") ?? false;

/** The services' refusal as a capability error: the stable code and message, never the record a 409 carries. */
const answered = <T, R>(result: Result<T, RecordRefusal>, data: (value: T) => R) =>
  result.ok ? ok(data(result.data)) : fail({ code: result.error.code, message: result.error.message, status: result.error.status });

const written = (record: Row) => ({
  id: Number(record.id),
  revision: Number(record.revision),
  ...(record.state === "draft" || record.state === "final" ? { state: record.state } : {}),
});

/**
 * A write's review: the table by its label, and the change as the person approves it. It reads the base with Write
 * as the run will, so a caller who may not write sees the refusal before approving anything.
 */
async function writeReview(
  context: CapabilityExecutionContext,
  table: string,
  title: (label: string) => { en: string; de: string },
  proposal: unknown,
) {
  const id = context.target?.id ?? "";
  const opened = await openBase(id, callerOf(context), "write");
  if (!opened.ok) return opened;
  const t = opened.data.schema.tables.find((entry) => entry.name === table);
  if (!t) return fail(err.notFound("Table"));
  const words = title(t.label || t.name);
  return ok(gridsActionReview(context, de(context) ? words.de : words.en, proposal, `v2:${id}:${table}`));
}

export const v2RecordQueries = {
  "records.list": {
    title: "List Grids records",
    description: `Read one page of a Grids table's records with every field, newest first unless sorted; at most ${LIST_MAX} per call. matching counts all records the search finds. To read a whole table, pass page.nextCursor as cursor until page.hasMore is false: records changed meanwhile make no other one repeat or go missing. A page over ${OFFSET_LIST_MAX} records or with a cursor ends early when it would be too large.`,
    target: "base",
    input: V2RecordsListInputSchema,
    data: V2RecordsListDataSchema,
    openWorld: false,
    run: async (input: z.infer<typeof V2RecordsListInputSchema>, context: CapabilityExecutionContext) => {
      const { table, ...query } = input;
      const page = await listRecords(context.target?.id ?? "", table, query, callerOf(context));
      return answered(page, (list) => list);
    },
  },
  "record.read": {
    title: "Read Grids record",
    description: "Read one record of a Grids table with every field, its revision for a change, and the names of the people it names.",
    target: "base",
    input: V2RecordReadInputSchema,
    data: V2RecordReadDataSchema,
    // The old Grids used this ID with another meaning; approvals given for it do not carry over.
    revision: 2,
    openWorld: false,
    run: async (input: z.infer<typeof V2RecordReadInputSchema>, context: CapabilityExecutionContext) => {
      const baseId = context.target?.id ?? "";
      const read = await getRecord(baseId, input.table, input.record, callerOf(context));
      return answered(read, (data) => ({
        data,
        summary: `${input.table} ${input.record}`,
        links: [{ rel: "open" as const, href: v2Paths.record(baseId, input.table, input.record) }],
      }));
    },
  },
  "record.next-number": {
    title: "Preview next Grids number",
    description:
      "Read the number the table's next finalising draws, without reserving it; pass it to record.finalize as expectNumber. Needs Write.",
    target: "base",
    input: V2NextNumberInputSchema,
    data: V2NextNumberDataSchema,
    openWorld: false,
    run: async (input: z.infer<typeof V2NextNumberInputSchema>, context: CapabilityExecutionContext) => {
      const next = await nextRecordNumber(context.target?.id ?? "", input.table, callerOf(context));
      return answered(next, (data) => ({ data, summary: data.number }));
    },
  },
} as const;

export const v2RecordActions = {
  "record.create": {
    title: "Create Grids record",
    description:
      "Create one record in a Grids table with values keyed by field name; the table's rules check them. Returns its ID and revision. Reuse the idempotency key only to retry the same create.",
    target: "base",
    input: V2RecordCreateInputSchema,
    data: Written,
    // The old Grids used this ID with another meaning; approvals given for it do not carry over.
    revision: 2,
    destructive: false,
    openWorld: false,
    idempotency: "required",
    policy: { silent: "shared" },
    review: (input: z.infer<typeof V2RecordCreateInputSchema>, context: CapabilityExecutionContext) =>
      writeReview(context, input.table, (label) => ({ en: `Create a record in ${label}`, de: `Datensatz in ${label} anlegen` }), input),
    run: async (input: z.infer<typeof V2RecordCreateInputSchema>, context: CapabilityExecutionContext) => {
      const baseId = context.target?.id ?? "";
      const created = await createRecord(baseId, input.table, input.values, callerOf(context));
      return answered(created, ({ record }) => ({
        data: written(record),
        links: [{ rel: "open" as const, href: v2Paths.record(baseId, input.table, String(record.id)) }],
      }));
    },
  },
  "record.update": {
    title: "Change Grids record",
    description:
      "Change the named fields of one record at the revision from record.read; a record changed since is refused (RECORD_CHANGED): read it again. A finalised record cannot change.",
    target: "base",
    input: V2RecordUpdateInputSchema,
    data: Written,
    // The old Grids used this ID with another meaning; approvals given for it do not carry over.
    revision: 2,
    destructive: false,
    openWorld: false,
    idempotency: "required",
    policy: { silent: "shared" },
    review: (input: z.infer<typeof V2RecordUpdateInputSchema>, context: CapabilityExecutionContext) =>
      writeReview(
        context,
        input.table,
        (label) => ({ en: `Change record ${input.record} in ${label}`, de: `Datensatz ${input.record} in ${label} ändern` }),
        input,
      ),
    run: async (input: z.infer<typeof V2RecordUpdateInputSchema>, context: CapabilityExecutionContext) => {
      const { table, record, ...change } = input;
      const updated = await updateRecord(context.target?.id ?? "", table, record, change, callerOf(context));
      return answered(updated, ({ record: row }) => ({ data: written(row) }));
    },
  },
  "record.finalize": {
    title: "Finalise Grids record",
    description:
      "Finalise one draft at its revision: it draws the table's next number and locks the record for good; a correction is then a reversal. Pass expectNumber from record.next-number. Always asks in a chat.",
    target: "base",
    input: V2RecordFinalizeInputSchema,
    data: Written,
    destructive: true,
    openWorld: false,
    idempotency: "required",
    policy: { ask: "cannot_undo" },
    review: (input: z.infer<typeof V2RecordFinalizeInputSchema>, context: CapabilityExecutionContext) =>
      writeReview(
        context,
        input.table,
        (label) => ({
          en: `Finalise record ${input.record} in ${label} and lock it for good`,
          de: `Datensatz ${input.record} in ${label} finalisieren und endgültig sperren`,
        }),
        input,
      ),
    run: async (input: z.infer<typeof V2RecordFinalizeInputSchema>, context: CapabilityExecutionContext) => {
      const { table, record, revision, values, expectNumber } = input;
      const options = { finalize: true, ...(expectNumber === undefined ? {} : { expectNumber }) };
      const finalised = await updateRecord(
        context.target?.id ?? "",
        table,
        record,
        { revision, values: values ?? {}, options },
        callerOf(context),
      );
      return answered(finalised, ({ record: row }) => ({ data: written(row) }));
    },
  },
} as const;
