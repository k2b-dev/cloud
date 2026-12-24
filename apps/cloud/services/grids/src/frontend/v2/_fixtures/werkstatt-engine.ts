import type { Page as Tab } from "playwright";
import { RulesChangeSchema } from "../../../api/v2-tables";
import { GridsBase, type Row } from "../../../engine/base";
import { MemoryHost } from "../../../engine/memory-store";
import type { BaseSchema } from "../../../engine/model";
import { type PageQuery, tablePage, tableTitles } from "../../../engine/page";
import { applySchema, previewSchema } from "../../../engine/schema-change";
import { GridsDbError } from "../../../engine/store";
import { activeTableIdentity } from "../../../engine/table-lifetimes";
import { checkFileRefs, fileOfRecord, readUpload, storeFile, type UploadClaims } from "../../../v2/files";
import type { V2Person } from "../../../v2/people";
import { personIds, readChanges, readNaming, readRecord } from "../../../v2/record-views";
import { fieldsOfTable } from "../../../v2/schema-map";
import { readTableViews } from "../../../v2/views";
import type { TableConfig } from "../model";
import { viewTable } from "../record-values";
import { pageQueryOf, tableQuery } from "../table/query";
import { CUSTOMERS, INVOICES } from "./rechnungen";

/**
 * The invented base "Werkstatt" of the mockups in a real Grids engine on SQLite in process, for the browser tests of the
 * table and record pages: the test stands in for the server, renders the pages' props with the same engine reads as
 * `v2/record-views.ts` and answers the records API from the same base. No real person, company or address is in it.
 */

export const BASE = "werkstatt";

/** Upload claims in memory, as Valkey keeps them for the service (`v2/files.ts`). */
export const memoryClaims = (): UploadClaims & { keys: Set<string> } => {
  const keys = new Set<string>();
  return {
    keys,
    grant: async (key) => {
      keys.add(key);
    },
    held: async (wanted) => wanted.map((key) => keys.has(key)),
    redeem: async (used) => {
      for (const key of used) keys.delete(key);
    },
  };
};
/** The claim key of an upload, as the service writes it. */
export const claimOf = (table: string, field: string, sha256: string, actor = "account:anna") =>
  `grids:v2:upload:${BASE}:${actor}:${table}:${field}:${sha256}`;
/** The largest file the fixture's base takes: 1 MiB, standing in for the admin setting `grids.max_file_size_mb`. */
export const FIXTURE_FILE_LIMIT = 1024 * 1024;

export const werkstattSchema: BaseSchema = {
  version: 1,
  tables: [
    {
      name: "kunden",
      label: "Kunden",
      record: "Kunde",
      fields: [
        { name: "name", label: "Name", type: "text", required: true, maxLength: 200 },
        { name: "e_mail", label: "E-Mail", type: "text", maxLength: 320 },
        { name: "stammkunde", label: "Stammkunde", type: "boolean" },
      ],
      rules: {
        search: ["name"],
        // a rule that names no field: its refusal stands in the record's head
        checks: [
          {
            name: "name_kein_zeichen",
            when: { op: "ne", args: [{ ref: "name" }, { text: "?" }] },
            message: "Ein Name ist mehr als ein Fragezeichen.",
          },
        ],
      },
    },
    {
      name: "rechnungen",
      label: "Rechnungen",
      record: "Rechnung",
      fields: [
        { name: "nr", label: "Nr.", type: "sequence", prefix: "RE-2026-", width: 5 },
        { name: "kunde", label: "Kunde", type: "reference", table: "kunden", required: true },
        { name: "datum", label: "Datum", type: "date", required: true },
        { name: "bestellnummer", label: "Bestellnummer", type: "text", maxLength: 100 },
        { name: "zustaendig", label: "Zuständig", type: "person", multiple: true },
        {
          name: "positionen",
          label: "Positionen",
          type: "list",
          maxItems: 500,
          fields: [
            { name: "bezeichnung", label: "Bezeichnung", type: "text", required: true, maxLength: 500 },
            { name: "menge", label: "Menge", type: "decimal", scale: 3 },
            { name: "einzelpreis", label: "Einzelpreis", type: "money", currency: "EUR", scale: 4 },
            { name: "ust_satz", label: "USt-Satz", type: "decimal", scale: 2, unit: "%" },
            {
              name: "netto",
              label: "Netto",
              type: "money",
              currency: "EUR",
              rounding: "half-up",
              formula: { op: "mul", args: [{ ref: "menge" }, { ref: "einzelpreis" }] },
            },
          ],
        },
        { name: "netto", label: "Netto", type: "sum", list: "positionen", of: "netto", currency: "EUR" },
        { name: "ust", label: "USt", type: "money", currency: "EUR" },
        { name: "brutto", label: "Brutto", type: "money", currency: "EUR" },
        { name: "bezahlt", label: "Bezahlt", type: "refsum", table: "zahlungen", ref: "rechnung", of: "betrag", currency: "EUR" },
        {
          name: "offen",
          label: "Offen",
          type: "money",
          currency: "EUR",
          formula: { op: "sub", args: [{ ref: "brutto" }, { ref: "bezahlt" }] },
        },
        { name: "pdf", label: "PDF", type: "file" },
        // the invoice a reversal cancels; set by the reversal
        { name: "reverses_id", label: "Storno zu", type: "reference", table: "rechnungen" },
      ],
      rules: {
        finalise: { sequenceField: "nr", requires: ["ust", "brutto"] },
        reversal: { negate: ["ust", "brutto"], invert: { list: "positionen", column: "menge" } },
        checks: [
          {
            name: "brutto",
            when: {
              op: "or",
              args: [{ op: "draft" }, { op: "eq", args: [{ ref: "brutto" }, { op: "add", args: [{ ref: "netto" }, { ref: "ust" }] }] }],
            },
            message: "Brutto ist Netto plus USt.",
          },
        ],
        search: ["bestellnummer"],
      },
    },
    {
      // a table whose records may name nothing at all: its rows still link to their records
      name: "notizen",
      label: "Notizen",
      record: "Notiz",
      fields: [
        { name: "titel", label: "Titel", type: "text" },
        { name: "notiz", label: "Notiz", type: "longtext" },
        { name: "wichtig", label: "Wichtig", type: "boolean" },
      ],
      rules: {},
    },
    {
      name: "zahlungen",
      label: "Zahlungen",
      record: "Zahlung",
      fields: [
        { name: "rechnung", label: "Rechnung", type: "reference", table: "rechnungen", required: true },
        { name: "betrag", label: "Betrag", type: "money", currency: "EUR", required: true },
      ],
      rules: {},
    },
  ],
};

export const PEOPLE: Record<string, V2Person> = {
  "account:anna": { id: "account:anna", name: "Anna Roth", kind: "user" },
  "account:ben": { id: "account:ben", name: "Ben Roth", kind: "user" },
  "group:buero": { id: "group:buero", name: "Büro", kind: "group" },
};
const anna = { id: "account:anna" };

/** The lines of the records the mockup opens; every other invoice has one line of its net amount. */
const LINES: Record<string, Row[]> = {
  "re-mia": [
    { bezeichnung: "Arbeitszeit Inspektion", menge: 2_500, einzelpreis: 840_336, ust_satz: 1_900 },
    { bezeichnung: "Kabelbinder schwarz", menge: 3_000, einzelpreis: 3_333, ust_satz: 1_900 },
    { bezeichnung: "Fahrradkarte Bodensee", menge: 1_000, einzelpreis: 62_400, ust_satz: 700 },
  ],
};

/**
 * A fresh base with the customers and the invoices of the fixtures, oldest first, so the newest has the highest id.
 * `names` replaces the customers' names in turn (worst-case data, only in tests).
 */
export async function werkstattEngine(
  options: { names?: string[] } = {},
): Promise<{ engine: GridsBase; ids: Map<string, number>; at: (iso: string) => void }> {
  let now = "2026-11-01T08:00:00.000Z";
  const engine = await GridsBase.create(new MemoryHost(), BASE, werkstattSchema, () => now);
  const customers = new Map<string, number>();
  for (const [index, customer] of CUSTOMERS.entries())
    customers.set(
      customer.id,
      await engine.insert(anna, "kunden", {
        name: options.names?.[index % options.names.length] ?? customer.name,
        stammkunde: index % 3 === 0,
      }),
    );
  const ids = new Map<string, number>();
  for (const invoice of [...INVOICES].reverse()) {
    now = `${invoice.date}T09:00:00.000Z`;
    // a reversal is made from its original, as the record page makes it (mockup: 00211 cancels 00209)
    const original = invoice.state === "reversal" ? ids.get(`re-${invoice.link}`) : undefined;
    const id = original
      ? await engine.reverse(anna, "rechnungen", original, { datum: invoice.date })
      : await engine.insert(anna, "rechnungen", {
          kunde: customers.get(invoice.customer.id)!,
          datum: invoice.date,
          zustaendig: ["account:anna"],
          positionen: LINES[invoice.id] ?? [
            { bezeichnung: "Werkstattleistung", menge: 1_000, einzelpreis: invoice.net * 100, ust_satz: 1_900 },
          ],
        });
    ids.set(invoice.id, id);
    if (invoice.state === "draft" || invoice.gross === undefined) continue;
    const net = Number((await engine.get("rechnungen", id))!.netto);
    const vat = invoice.gross - net;
    await engine.finalise(anna, "rechnungen", id, { ust: vat, brutto: invoice.gross });
    const paid = invoice.gross - (invoice.open ?? 0);
    if (paid) await engine.insert(anna, "zahlungen", { rechnung: id, betrag: paid });
  }
  for (let n = 0; n < 3; n++) await engine.insert(anna, "notizen", {});
  // the base's clock stays frozen; a test moves it to write at other moments
  return {
    engine,
    ids,
    at: (iso) => {
      now = iso;
    },
  };
}

/** The props of the table page for an address, as `frontend/v2/table/page.tsx` renders them. */
export async function tableProps(engine: GridsBase, path: string, search: string) {
  const name = path.split("/")[4] ?? "";
  const t = engine.schema.tables.find((x) => x.name === name);
  if (!t) return undefined;
  const table = viewTable(t, engine.schema.tables, engine.schema.version, true);
  const { state } = tableQuery(BASE, table, "de").parse(new URLSearchParams(search));
  const page = await tablePage(engine, name, pageQueryOf(table, state));
  // the table has no saved view, so its one tab is the whole table (`viewTabs`)
  const { titleField, display } = await readTableViews(engine, t);
  const views = {
    tabs: [{ id: "", name: "Alle", kind: "table" as const, count: page.total }],
    open: "",
    query: "",
    calendar: display.calendar.start !== null,
  };
  return { table, titleField, views, state, page: { ...page, people: PEOPLE }, today: "2026-12-01", timeZone: "Europe/Berlin" };
}

/** The props of the record page, as `frontend/v2/record/page.tsx` renders them; `neu` is a new record. */
export async function recordProps(engine: GridsBase, path: string) {
  const [, , , , name = "", record = ""] = path.split("/");
  const t = engine.schema.tables.find((x) => x.name === name);
  if (!t) return undefined;
  const table = viewTable(t, engine.schema.tables, engine.schema.version, true);
  const tableId = await activeTableIdentity(engine.store, name);
  if (record === "neu")
    return { table, tableId, ...(await readNaming(engine, t)), record: null, titles: {}, people: PEOPLE, history: [], changes: 0 };
  const read = /^\d+$/.test(record) ? await readRecord(engine, t, Number(record)) : null;
  // as the server reads them: the names of the people the record and its history name, no others
  const named =
    read &&
    personIds(
      t,
      [read.record],
      read.history.map((change) => change.by),
    );
  return read && named
    ? { table, tableId, ...read, people: Object.fromEntries([...named].flatMap((id) => (PEOPLE[id] ? [[id, PEOPLE[id]]] : []))) }
    : undefined;
}

/** The props of the tab "Regeln" of a table's configuration, as `frontend/v2/config/page.tsx` renders them. */
export async function rulesProps(engine: GridsBase, path: string) {
  const name = path.split("/")[4] ?? "";
  const t = engine.schema.tables.find((x) => x.name === name);
  if (!t) return undefined;
  const [count] = await engine.store.query(`SELECT count(*) AS n FROM "${name}"`);
  const config: TableConfig = {
    id: t.name,
    name: t.label ?? t.name,
    recordName: t.record ?? t.label ?? t.name,
    schemaVersion: engine.schema.version,
    changed: { at: "26.11.", by: "Anna Roth" },
    records: Number(count?.n ?? 0),
    ...(t.rules.finalise
      ? { finalised: Number((await engine.store.query(`SELECT count(*) AS n FROM "${name}" WHERE state = 'final'`))[0]?.n ?? 0) }
      : {}),
    size: 3_400_000,
    rules: (t.rules.checks?.length ?? 0) + (t.rules.unique?.length ?? 0) + (t.rules.noOverlap?.length ?? 0),
    fields: fieldsOfTable(engine.schema, t.name),
    versions: [],
    examples: {},
  };
  return {
    config,
    rules: t.rules,
    nextNumber: t.rules.finalise ? await engine.nextNumber(t.name) : null,
    retention: {
      tableId: await activeTableIdentity(engine.store, t.name),
      schemaVersion: engine.schema.version,
      policy: null,
      editable: true,
    },
    editable: true,
  };
}

/** The rules API of a table, by the engine: a dry run, and the save as a new schema version (as `v2/tables.ts`). */
export async function rulesAnswer(engine: GridsBase, method: string, table: string, preview: boolean, body: unknown) {
  // as `api/v2-tables.ts`: a request outside the transport contract (a message too long, say) is refused as input
  const request = RulesChangeSchema.safeParse(body);
  if (!request.success) return { status: 400, json: { code: "VALIDATION_FAILED", message: "Invalid request" } };
  const { version, rules } = request.data;
  // as `v2/tables.ts`: a version the base has moved past is a conflict
  if (version !== engine.schema.version) return { status: 409, json: { code: "CONFLICT", message: "changed" } };
  const next: BaseSchema = { ...engine.schema, tables: engine.schema.tables.map((t) => (t.name === table ? { ...t, rules } : t)) };
  try {
    if (method === "POST" && preview) return { status: 200, json: await previewSchema(engine, next) };
    if (method === "PUT") {
      await applySchema(engine, anna, next, { expectVersion: version, backupName: "rules" });
      const t = engine.schema.tables.find((x) => x.name === table)!;
      return { status: 200, json: { id: table, schemaVersion: engine.schema.version, rules: t.rules } };
    }
  } catch (error) {
    // as `v2/tables.ts`: a schema the engine does not take is bad input in its words, what stored records break a conflict
    if (error instanceof GridsDbError) {
      if (error.code === "schema")
        return { status: 400, json: { code: "BAD_INPUT", message: error.message.replace(/^invalid schema: /, "") } };
      if (["blocked", "conversion", "schema_rows", "trash_schema", "unique", "schema_empty"].includes(error.code))
        return { status: 409, json: { code: `SCHEMA_${error.code.toUpperCase()}`, message: error.message } };
      return { status: 400, json: { code: error.code.toUpperCase(), message: error.message } };
    }
    throw error;
  }
  return { status: 404, json: { message: "Not found" } };
}

/** What a request of the records API changes or answers, by the engine (the Read/Write checks are the service's). */
async function answer(
  engine: GridsBase,
  method: string,
  path: string,
  search: URLSearchParams,
  body: unknown,
  claims: UploadClaims,
  writer = anna,
) {
  const [table = "", , record, deed] = path.split("/").slice(6);
  const values = (body as { values?: Row })?.values ?? {};
  try {
    if (method === "POST" && record === "query")
      return { status: 200, json: { ...(await tablePage(engine, table, body as PageQuery)), people: PEOPLE } };
    const t = engine.schema.tables.find((x) => x.name === table);
    const refs =
      t && ((method === "POST" && deed === undefined) || method === "PATCH")
        ? await checkFileRefs(engine, t, values, {
            baseId: BASE,
            actor: writer.id,
            claims,
            ...(method === "PATCH" ? { current: () => engine.get(table, Number(record)) } : {}),
          })
        : undefined;
    if (refs && !refs.ok) return { status: refs.error.status, json: { code: refs.error.code, message: refs.error.message } };
    if (method === "POST" && deed === undefined) {
      const id = await engine.insert(writer, table, values);
      return { status: 200, json: { record: await engine.get(table, id) } };
    }
    if (method === "GET" && deed === "changes") {
      // the summaries of a page, newest first from the exclusive cursor `before`, as the service reads them
      const before = search.get("before");
      const page = await readChanges(engine, table, Number(record), {
        limit: Number(search.get("limit") ?? 50),
        ...(before ? { before: Number(before) } : {}),
      });
      const people = Object.fromEntries(page.entries.flatMap((entry) => (PEOPLE[entry.by] ? [[entry.by, PEOPLE[entry.by]]] : [])));
      return { status: 200, json: { ...page, people } };
    }
    if (method === "GET" && record === "next-number") return { status: 200, json: { number: await engine.nextNumber(table) } };
    if (method === "GET" && record === "titles") {
      const query = { search: search.get("search") ?? undefined, limit: search.has("limit") ? Number(search.get("limit")) : undefined };
      return { status: 200, json: { items: await tableTitles(engine, table, query) } };
    }
    const revision = Number((body as { revision?: number })?.revision ?? search.get("revision"));
    if (method === "POST" && deed === "reversal") {
      const id = await engine.reverse(writer, table, Number(record), values, { expectRevision: revision });
      return { status: 200, json: { record: await engine.get(table, id) } };
    }
    if (method === "PATCH") {
      const options = (body as { options?: { finalize?: boolean; expectNumber?: string } })?.options ?? {};
      await engine.update(writer, table, Number(record), values, { ...options, expectRevision: revision });
      return { status: 200, json: { record: await engine.get(table, Number(record)) } };
    }
    if (method === "DELETE") {
      await engine.delete(writer, table, Number(record), { expectRevision: revision });
      return { status: 200, json: null };
    }
  } catch (error) {
    if (error instanceof GridsDbError)
      return {
        status: error.code === "changed" || error.code === "number_changed" ? 409 : 400,
        json: {
          ...(error.code === "changed" ? { current: await engine.get(table, Number(record)) } : {}),
          code: error.code === "changed" ? "RECORD_CHANGED" : error.code === "number_changed" ? "NUMBER_CHANGED" : error.code.toUpperCase(),
          message: error.message,
        },
      };
    throw error;
  }
  return { status: 404, json: { message: "Not found" } };
}

/**
 * Serves the base to a page in the test: `/__grids-view/<address>` with the page's props for the harness, and the
 * records API of the base. Every write the page sends is kept in `calls`.
 */
export async function serveWerkstatt(
  tab: Tab,
  engine: GridsBase,
  calls: { method: string; path: string; body: unknown }[] = [],
  /** Before the base answers a write: a test holds a save here to type while it runs. */
  hold?: () => Promise<void>,
  /** Hears every address whose page props the harness reads. */
  onView?: (path: string) => void,
  /** Who writes: Anna, who made every record, unless a test writes as someone the record does not name yet. */
  writer = anna,
  /** Who may set which uploaded file, as Valkey holds it for the service. */
  claims: UploadClaims = memoryClaims(),
) {
  await tab.route("**/__grids-view/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice("/__grids-view".length);
    const props = path.includes("/konfiguration/regeln")
      ? await rulesProps(engine, path)
      : path.split("/").length > 5
        ? await recordProps(engine, path)
        : await tableProps(engine, path, url.search);
    onView?.(path);
    // `?live=1`: the page follows the base, as Cloud's pages do with the cursor their server read took
    const live = url.searchParams.has("live") ? { liveCursor: "0" } : {};
    // `?as=read`: a table or record page as a reader of the base sees it (the rules tab carries no `table`)
    if (props && "table" in props && url.searchParams.get("as") === "read") props.table = { ...props.table, canWrite: false };
    return props ? route.fulfill({ json: { ...props, ...live } }) : route.fulfill({ status: 404, json: { message: "Not found" } });
  });
  // One route per part of the API, each with its own names: a route registered later answers first (Playwright), so the
  // records' route comes first and the rules and files take their own addresses after it.
  await tab.route("**/api/grids/bases/werkstatt/tables/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.postData() ? JSON.parse(request.postData()!) : null;
    // the writes: a page of records and the next number are reads
    const write = request.method() !== "GET" && !(request.method() === "POST" && url.pathname.endsWith("/query"));
    if (write) calls.push({ method: request.method(), path: url.pathname, body });
    if (write) await hold?.();
    const { status, json } = await answer(engine, request.method(), url.pathname, url.searchParams, body, claims, writer);
    return route.fulfill({ status, json });
  });
  await tab.route("**/api/grids/bases/werkstatt/tables/*/rules**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const body = request.postData() ? JSON.parse(request.postData()!) : null;
    const [table = "", , deed] = url.pathname.split("/").slice(6);
    calls.push({ method: request.method(), path: url.pathname, body });
    const { status, json } = await rulesAnswer(engine, request.method(), table, deed === "preview", body);
    return route.fulfill({ status, json });
  });
  await tab.route("**/api/grids/bases/werkstatt/tables/*/files**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const [table = "", , record, field] = url.pathname.split("/").slice(6);
    if (request.method() === "POST") {
      // the body is the file, its field and name stand in the address, as in the service
      const body = new Response(new Uint8Array(request.postDataBuffer() ?? [])).body;
      const read = await readUpload(body, FIXTURE_FILE_LIMIT);
      if (!read.ok) return route.fulfill({ status: read.error.status, json: { code: read.error.code, message: read.error.message } });
      const name = url.searchParams.get("name") ?? "";
      const fileField = url.searchParams.get("field") ?? "";
      calls.push({ method: "POST", path: url.pathname, body: { field: fileField, name, size: read.data.bytes.byteLength } });
      const stored = await storeFile(
        engine,
        {
          table,
          field: fileField,
          name,
          type: (request.headers()["content-type"] ?? "").split(";")[0]!,
          ...read.data,
          maxBytes: FIXTURE_FILE_LIMIT,
        },
        writer.id,
      );
      if (stored.ok) await claims.grant(claimOf(table, fileField, read.data.sha256, writer.id), 60);
      return route.fulfill(
        stored.ok
          ? { json: stored.data }
          : { status: stored.error.status, json: { code: stored.error.code, message: stored.error.message } },
      );
    }
    const read = await fileOfRecord(engine, { table, record: record ?? "", field: field ?? "" });
    if (!read.ok) return route.fulfill({ status: read.error.status, json: { message: read.error.message } });
    return route.fulfill({
      body: Buffer.from(await new Response(read.data.stream()).arrayBuffer()),
      headers: { "content-type": read.data.type, "content-disposition": `attachment; filename="${read.data.name}"` },
    });
  });
}
