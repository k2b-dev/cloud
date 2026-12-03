import { arg, command, confirmFlag, flag } from "@k2b/cloud/cli";
import type { Row } from "../engine/base";
import type { RecordHistory, V2Record, V2RecordPage, V2Written } from "../v2/records";
import {
  JSON_BODY_INPUT,
  jsonRequest,
  printCliStructured,
  printJsonOrMessage,
  printJsonOrTable,
  queryString,
  readApi,
  readJsonInput,
} from "./runtime";

/**
 * Records of Grids v2 tables (behind the admin switch `grids.v2_preview`), through the records API at
 * `/api/grids/v2/bases/:id/tables/:table/records`. A base is named by its ID and a table by its name; every change
 * names the revision it was made from, as the record page does.
 */

/** Columns every record has; a listing shows them first and a few of the table's own after them. */
const SYSTEM = new Set(["id", "revision", "state", "created_at", "created_by", "updated_at", "updated_by", "finalised_at", "finalised_by"]);
/** How many of a table's own fields a text listing shows beside the record's ID; `--json` has them all. */
const LISTED_FIELDS = 4;

const base = arg.required({ valueLabel: "base", description: "Base ID" });
const table = arg.required({ valueLabel: "table", description: "Table name" });
const record = arg.required({ valueLabel: "record", description: "Record ID" });
const revision = flag.int({ required: true, min: 0, description: "Revision the change was made from (from show)" });

const recordsPath = (baseId: string, tableName: string) =>
  `/v2/bases/${encodeURIComponent(baseId)}/tables/${encodeURIComponent(tableName)}/records`;
const recordPath = (baseId: string, tableName: string, id: string) => `${recordsPath(baseId, tableName)}/${encodeURIComponent(id)}`;

/** A cell for a text table: scalars as they are, lists and objects as compact JSON, cut to one readable line. */
const cell = (value: unknown) => {
  const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
};

const readValues = async (input: Parameters<typeof readJsonInput>[0]) => {
  const values = await readJsonInput<unknown>(input, "values JSON", true);
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("Values must be a JSON object keyed by field name.");
  return values as Row;
};

const sortOf = (value: string | undefined) =>
  value === undefined
    ? undefined
    : value.startsWith("-")
      ? { field: value.slice(1), direction: "desc" }
      : { field: value, direction: "asc" };

export const v2RecordCommands = [
  command("v2 records ls", {
    summary: "List records of a Grids v2 table",
    description:
      "One page of records, newest first unless --sort says otherwise. --json returns every field, the people named and the counts.",
    args: { base, table },
    flags: {
      search: flag.string({ aliases: ["q"], description: "Search the table's searchable fields" }),
      sort: flag.string({ description: "Field to sort by; a leading - sorts descending" }),
      limit: flag.int({ default: 50, min: 1, max: 1000, description: "Records per page" }),
      offset: flag.int({ default: 0, min: 0, max: 100_000, description: "Records to skip" }),
    },
    examples: [
      "cld grids v2 records ls <base-id> rechnungen --sort -betrag --limit 20",
      "cld grids v2 records ls <base-id> rechnungen --json",
    ],
    async run({ ctx, args, flags }) {
      const query = { search: flags.search, sort: sortOf(flags.sort), limit: flags.limit, offset: flags.offset };
      const page = await readApi<V2RecordPage>(ctx, `${recordsPath(args.base, args.table)}/query`, jsonRequest("POST", query));
      const own = [...new Set(page.rows.flatMap((row) => Object.keys(row)).filter((key) => !SYSTEM.has(key)))].slice(0, LISTED_FIELDS);
      printJsonOrTable(
        ctx,
        page,
        page.rows.map((row) => Object.fromEntries(["id", "revision", ...own].map((key) => [key, cell(row[key])]))),
        [{ key: "id", label: "ID" }, { key: "revision", label: "REVISION" }, ...own.map((key) => ({ key, label: key.toUpperCase() }))],
      );
      if (ctx.options.output === "text") {
        const shown = (flags.offset ?? 0) + page.rows.length;
        ctx.print(`${page.rows.length} of ${page.matching} records${shown < page.matching ? `; next page: --offset ${shown}` : ""}.`);
      }
    },
  }),
  command("v2 records show", {
    summary: "Show a record of a Grids v2 table",
    description: "Every field with its stored value, and the revision a change names.",
    args: { base, table, record },
    examples: ["cld grids v2 records show <base-id> rechnungen 12 --json"],
    async run({ ctx, args }) {
      const read = await readApi<V2Record>(ctx, recordPath(args.base, args.table, args.record));
      if (printCliStructured(ctx, read)) return;
      for (const [key, value] of Object.entries(read.record))
        ctx.print(`${key}: ${value !== null && typeof value === "object" ? JSON.stringify(value) : String(value)}`);
    },
  }),
  command("v2 records create", {
    summary: "Create a record in a Grids v2 table",
    description: "Pass the values as a JSON object keyed by field name. The table's rules check them as on the record page.",
    args: { base, table },
    flags: { body: JSON_BODY_INPUT },
    examples: [
      'cld grids v2 records create <base-id> rechnungen --body \'{"titel":"Werkstatt Mai","betrag":12000}\'',
      "cld grids v2 records create <base-id> rechnungen --body-file record.json",
    ],
    async run({ ctx, args, flags }) {
      const values = await readValues(flags.body);
      const written = await readApi<V2Written>(ctx, recordsPath(args.base, args.table), jsonRequest("POST", { values }));
      printJsonOrMessage(ctx, written, `Created record ${String(written.record.id)} (revision ${String(written.record.revision)}).`);
    },
  }),
  command("v2 records update", {
    summary: "Change fields of a record in a Grids v2 table",
    description:
      "Only the fields in the JSON object change. A record changed since --revision is refused; read it again with show and repeat the change.",
    args: { base, table, record },
    flags: { body: JSON_BODY_INPUT, revision },
    examples: ["cld grids v2 records update <base-id> rechnungen 12 --revision 3 --body '{\"betrag\":12500}'"],
    async run({ ctx, args, flags }) {
      const values = await readValues(flags.body);
      const written = await readApi<V2Written>(
        ctx,
        recordPath(args.base, args.table, args.record),
        jsonRequest("PATCH", { revision: flags.revision, values }),
      );
      printJsonOrMessage(ctx, written, `Updated record ${args.record} (revision ${String(written.record.revision)}).`);
    },
  }),
  command("v2 records finalize", {
    summary: "Finalise a record of a Grids v2 table",
    description:
      "Draws the table's next number and locks the record for good; a correction is then a reversal. --body changes fields in the same step. --expect-number refuses the step when the number drawn would differ (see next-number).",
    args: { base, table, record },
    flags: {
      body: JSON_BODY_INPUT,
      revision,
      expectNumber: flag.string({ name: "expect-number", description: "Number the record must receive" }),
      yes: confirmFlag("Finalise this record and lock it for good"),
    },
    examples: ["cld grids v2 records finalize <base-id> rechnungen 12 --revision 3 --expect-number R-0042 --yes"],
    async run({ ctx, args, flags }) {
      if (!flags.yes) throw new Error("Pass --yes to finalise the record and lock it for good.");
      const values = flags.body.provided ? await readValues(flags.body) : {};
      const options = { finalize: true, ...(flags.expectNumber ? { expectNumber: flags.expectNumber } : {}) };
      const written = await readApi<V2Written>(
        ctx,
        recordPath(args.base, args.table, args.record),
        jsonRequest("PATCH", { revision: flags.revision, values, options }),
      );
      printJsonOrMessage(ctx, written, `Finalised record ${args.record} (revision ${String(written.record.revision)}).`);
    },
  }),
  command("v2 records next-number", {
    summary: "Show the number a Grids v2 table's next finalising draws",
    description: "A preview, not a reservation: someone else may finalise first. Pass it to finalize --expect-number. Needs Write.",
    args: { base, table },
    async run({ ctx, args }) {
      const next = await readApi<{ number: string }>(ctx, `${recordsPath(args.base, args.table)}/next-number`);
      printJsonOrMessage(ctx, next, next.number);
    },
  }),
  command("v2 records history", {
    summary: "Show the writes of a record of a Grids v2 table, newest first",
    description: "One page of the record's history, also after it was deleted. --json returns each write's stored values before and after.",
    args: { base, table, record },
    flags: {
      limit: flag.int({ default: 20, min: 1, max: 1000, description: "Writes per page" }),
      before: flag.int({ min: 1, description: "Cursor from the previous page: writes older than this one" }),
    },
    async run({ ctx, args, flags }) {
      const page = await readApi<RecordHistory>(
        ctx,
        `${recordPath(args.base, args.table, args.record)}/history${queryString({ order: "newest", limit: flags.limit, before: flags.before })}`,
      );
      printJsonOrTable(
        ctx,
        page,
        page.entries.map((entry) => ({ id: entry.id, at: entry.at, by: entry.by.name, op: entry.op })),
        [
          { key: "id", label: "ID" },
          { key: "at", label: "AT" },
          { key: "by", label: "BY" },
          { key: "op", label: "OP" },
        ],
      );
      if (ctx.options.output === "text" && page.next !== null) ctx.print(`next page: --before ${page.next}`);
    },
  }),
];
