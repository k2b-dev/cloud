import { sql } from "@k2b/cloud";
import {
  type CapabilityExecutionContext,
  CloudResourceReaderViewSchema,
  CODE_LIST_MAX_ITEMS,
  codeOwnerLookup,
  codeOwnerRead,
} from "@k2b/cloud/contracts";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { app } from "../config";
import type { Row } from "../engine/base";
import { v2Paths } from "../frontend/v2/paths";
import { gridsActionReview } from "../integrity-review";
import { basePermission, listV2BaseManagers, lookupManagedV2Bases, managedV2Bases } from "./access";
import { openBase } from "./bases";
import { RecordFilterSchema } from "./record-filter";
import { createRecord, getRecord, nextRecordNumber, type RecordRefusal, recordPage, updateRecord } from "./records";

/**
 * The Grids v2 base as a Cloud resource type (`grids.v2_base`): Core reads it to show and link a base and resolves its
 * managers for the access dialog; resource-bound keys name it. While the switch `grids.v2_preview` is off, no base is
 * found.
 */
export const V2BaseReadInputSchema = z.object({ id: z.string().uuid().describe("Base ID.") }).strict();
export const V2BaseReaderDataSchema = z.object({ id: z.string().uuid(), name: z.string(), view: CloudResourceReaderViewSchema }).strict();

const runV2BaseRead = async (input: z.infer<typeof V2BaseReadInputSchema>, context: CapabilityExecutionContext) => {
  const missing = () => fail(err.notFound("Base"));
  if (!(await app.settings.get("grids.v2_preview"))) return missing();
  const [base] = await sql<
    { id: string; name: string }[]
  >`SELECT id, name FROM grids.v2_bases WHERE id = ${input.id}::uuid AND deleted_at IS NULL`;
  if (!base) return missing();
  const permission = await basePermission(base.id, { actor: context.actor, accessSubject: context.accessSubject });
  if (permission === "none") return missing();
  return ok({
    data: { id: base.id, name: base.name, view: { title: base.name, permission } },
    summary: base.name,
    refs: [{ type: "grids.v2_base", id: base.id }],
    links: [{ rel: "open" as const, href: v2Paths.base(base.id) }],
  });
};

export const v2CapabilityTypes = {
  v2_base: {
    title: "Grids base (v2)",
    codeAccount: { name: "Code of a Grids base", description: "Service account of a Grids base" },
    description: "A Grids v2 base with its tables, while v2 is built beside the old Grids.",
    icon: "ti ti-table",
    reader: "v2.base.read",
    access: {
      managers: (input: { id: string; afterId?: string; userId?: string; limit: number }, context: { signal: AbortSignal }) =>
        listV2BaseManagers(input, context.signal),
    },
    pages: ["/app/grids/v2/:id"],
  },
} as const;

export const v2CapabilityQueries = {
  "code.owner.lookup": {
    title: "Find a managed Code owner",
    description: "Match an exact base ID or case-insensitive exact base name among bases the caller manages.",
    input: codeOwnerLookup.input,
    data: codeOwnerLookup.data,
    code: false as const,
    openWorld: false,
    run: async (input: z.infer<typeof codeOwnerLookup.input>, context: CapabilityExecutionContext) => {
      if (!(await app.settings.get("grids.v2_preview"))) return ok({ data: { items: [], hasMore: false } });
      const rows = await lookupManagedV2Bases(input.reference, { actor: context.actor, accessSubject: context.accessSubject });
      return ok({
        data: {
          items: rows
            .slice(0, CODE_LIST_MAX_ITEMS)
            .map((row) => ({ ref: { type: "grids.v2_base", id: row.id }, title: row.name.slice(0, 500) })),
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
      if (!(await app.settings.get("grids.v2_preview"))) return ok({ data: { items: [] } });
      const ids = input.owners
        .filter((ref) => ref.type === "grids.v2_base" && V2BaseReadInputSchema.shape.id.safeParse(ref.id).success)
        .map((ref) => ref.id);
      const rows = await managedV2Bases(ids, { actor: context.actor, accessSubject: context.accessSubject });
      return ok({ data: { items: rows.map((row) => ({ ref: { type: "grids.v2_base", id: row.id }, title: row.name.slice(0, 500) })) } });
    },
  },
  "v2.base.read": {
    title: "Read Grids v2 base",
    description: "Read one grids.v2_base ref: its name and the caller's permission.",
    input: V2BaseReadInputSchema,
    data: V2BaseReaderDataSchema,
    openWorld: false,
    codeResourceTitle: async (tx: SQL, id: string) => {
      if (!V2BaseReadInputSchema.shape.id.safeParse(id).success) return null;
      const [base] = await tx<{ name: string }[]>`SELECT name FROM grids.v2_bases WHERE id=${id}::uuid AND deleted_at IS NULL`;
      return base?.name ?? null;
    },
    run: runV2BaseRead,
  },
} as const;

/*
 * Records of a Grids v2 base for callers of capabilities (Assistant, Code, MCP, `cld capabilities`): the base is the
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
  .describe("The record's revision the change is made from, from v2.record.read; a record changed since is refused.");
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
/** What a write answers: enough to read the record again or change it next; its values come from v2.record.read. */
const Written = z.object({ id: z.number(), revision: z.number(), state: z.enum(["draft", "final"]).optional() }).strict();

/** Records a list call brings at most: a page a person or model can read whole. */
const LIST_MAX = 50;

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
    offset: z.number().int().min(0).max(100_000).default(0).describe("Records to skip: the previous page's offset plus its rows."),
  })
  .strict();
const V2RecordsListDataSchema = z
  .object({
    rows: z.array(Row),
    matching: z.number(),
    total: z.number(),
    people: z.record(z.string(), Person),
    titles: z.record(z.string(), z.record(z.string(), z.string())),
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
      .describe("The number from v2.record.next-number; refused when the record would receive another."),
  })
  .strict();

const callerOf = (context: CapabilityExecutionContext) => ({ actor: context.actor, accessSubject: context.accessSubject });
const de = (context: CapabilityExecutionContext) => context.locale?.startsWith("de") ?? false;

/** The services' refusal as a capability error: the stable code and message, never the record a 409 carries. */
const answered = <T, R>(result: Result<T, RecordRefusal>, data: (value: T) => R) =>
  result.ok ? ok(data(result.data)) : fail({ code: result.error.code, message: result.error.message, status: result.error.status });

/** While the switch `grids.v2_preview` is off, a v2 base does not exist for any caller. */
const switchedOff = async () => !(await app.settings.get("grids.v2_preview"));
const missingBase = () => fail(err.notFound("Base"));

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
  if (await switchedOff()) return missingBase();
  const opened = await openBase(context.target?.id ?? "", callerOf(context), "write");
  if (!opened.ok) return opened;
  const t = opened.data.schema.tables.find((entry) => entry.name === table);
  if (!t) return fail(err.notFound("Table"));
  const words = title(t.label || t.name);
  return ok(gridsActionReview(context, de(context) ? words.de : words.en, proposal, `v2:${context.target?.id}:${table}`));
}

export const v2RecordQueries = {
  "v2.records.list": {
    title: "List Grids v2 records",
    description: `Read one page of a Grids v2 table's records with every field, newest first unless sorted; at most ${LIST_MAX} per call. matching counts all records the search finds: read on with offset.`,
    target: "v2_base",
    input: V2RecordsListInputSchema,
    data: V2RecordsListDataSchema,
    openWorld: false,
    run: async (input: z.infer<typeof V2RecordsListInputSchema>, context: CapabilityExecutionContext) => {
      if (await switchedOff()) return missingBase();
      const { table, ...query } = input;
      const page = await recordPage(context.target?.id ?? "", table, query, callerOf(context));
      return answered(page, (data) => ({
        data: { rows: data.rows, matching: data.matching, total: data.total, people: data.people, titles: data.titles },
        summary: `${data.rows.length}/${data.matching}`,
      }));
    },
  },
  "v2.record.read": {
    title: "Read Grids v2 record",
    description: "Read one record of a Grids v2 table with every field, its revision for a change, and the names of the people it names.",
    target: "v2_base",
    input: V2RecordReadInputSchema,
    data: V2RecordReadDataSchema,
    openWorld: false,
    run: async (input: z.infer<typeof V2RecordReadInputSchema>, context: CapabilityExecutionContext) => {
      if (await switchedOff()) return missingBase();
      const baseId = context.target?.id ?? "";
      const read = await getRecord(baseId, input.table, input.record, callerOf(context));
      return answered(read, (data) => ({
        data,
        summary: `${input.table} ${input.record}`,
        links: [{ rel: "open" as const, href: v2Paths.record(baseId, input.table, input.record) }],
      }));
    },
  },
  "v2.record.next-number": {
    title: "Preview next Grids v2 number",
    description:
      "Read the number the table's next finalising draws, without reserving it; pass it to v2.record.finalize as expectNumber. Needs Write.",
    target: "v2_base",
    input: V2NextNumberInputSchema,
    data: V2NextNumberDataSchema,
    openWorld: false,
    run: async (input: z.infer<typeof V2NextNumberInputSchema>, context: CapabilityExecutionContext) => {
      if (await switchedOff()) return missingBase();
      const next = await nextRecordNumber(context.target?.id ?? "", input.table, callerOf(context));
      return answered(next, (data) => ({ data, summary: data.number }));
    },
  },
} as const;

export const v2RecordActions = {
  "v2.record.create": {
    title: "Create Grids v2 record",
    description:
      "Create one record in a Grids v2 table with values keyed by field name; the table's rules check them. Returns its ID and revision. Reuse the idempotency key only to retry the same create.",
    target: "v2_base",
    input: V2RecordCreateInputSchema,
    data: Written,
    destructive: false,
    openWorld: false,
    idempotency: "required",
    policy: { silent: "shared" },
    review: (input: z.infer<typeof V2RecordCreateInputSchema>, context: CapabilityExecutionContext) =>
      writeReview(context, input.table, (label) => ({ en: `Create a record in ${label}`, de: `Datensatz in ${label} anlegen` }), input),
    run: async (input: z.infer<typeof V2RecordCreateInputSchema>, context: CapabilityExecutionContext) => {
      if (await switchedOff()) return missingBase();
      const baseId = context.target?.id ?? "";
      const created = await createRecord(baseId, input.table, input.values, callerOf(context));
      return answered(created, ({ record }) => ({
        data: written(record),
        links: [{ rel: "open" as const, href: v2Paths.record(baseId, input.table, String(record.id)) }],
      }));
    },
  },
  "v2.record.update": {
    title: "Change Grids v2 record",
    description:
      "Change the named fields of one record at the revision from v2.record.read; a record changed since is refused (RECORD_CHANGED): read it again. A finalised record cannot change.",
    target: "v2_base",
    input: V2RecordUpdateInputSchema,
    data: Written,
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
      if (await switchedOff()) return missingBase();
      const { table, record, ...change } = input;
      const updated = await updateRecord(context.target?.id ?? "", table, record, change, callerOf(context));
      return answered(updated, ({ record: row }) => ({ data: written(row) }));
    },
  },
  "v2.record.finalize": {
    title: "Finalise Grids v2 record",
    description:
      "Finalise one draft at its revision: it draws the table's next number and locks the record for good; a correction is then a reversal. Pass expectNumber from v2.record.next-number. Always asks.",
    target: "v2_base",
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
      if (await switchedOff()) return missingBase();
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
