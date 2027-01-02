import { busyOnLockConflict, sql } from "@k2b/cloud";
import { lockAccessMutationAuthority } from "@k2b/cloud/server";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { GridsBase } from "../engine/base";
import { type BaseSchema, scaleOf, type Table, type TableRules } from "../engine/model";
import { listProducts } from "../engine/page";
import {
  applySchema,
  assertSchemaPreview,
  planSchemaChange,
  previewSchema,
  type SchemaPreview,
  type SchemaStep,
  schemaVersions,
} from "../engine/schema-change";
import { GridsDbError } from "../engine/store";
import { activeTableIdentities } from "../engine/table-lifetimes";
import type { FormulaExample, Field as UiField } from "../frontend/v2/model";
import { scaledText } from "../frontend/v2/number-input";
import { type BaseCaller, requireBase, rulePreview } from "./access";
import { checkBaseBackupCapacity, cleanBaseBackups, openBase, openEngine } from "./bases";
import { notifyChanges } from "./changes";
import { gridsLive, gridsLiveKey } from "./live";
import { actorIdOf, people, type V2Person } from "./people";
import { baseBytes } from "./platform-store";
import { fieldsOfTable, identifierOf, type MapIssue, withTableFields } from "./schema-map";
import { checkPurge, type SchemaContentTarget } from "./trash-contracts";

/** A table's settings for the configuration screens: its fields as the screens edit them, and its versions. */
export type V2TableConfig = {
  id: string;
  name: string;
  recordName: string | null;
  /** The base's schema version; a change sends it back as `version`. */
  schemaVersion: number;
  records: number;
  /** Finalised records; null for a table that does not finalise. */
  finalised: number | null;
  /** Bytes of the whole base (rsql reports no size per table). */
  baseSize: number;
  rules: number;
  fields: UiField[];
  versions: V2SchemaVersion[];
  /** Stored rows of every list column that multiplies two others, by `list/column`, as the field editor's example. */
  examples: Record<string, FormulaExample>;
};

/** A version that changed this table, newest first. The screen words it in its own language. */
export type V2SchemaVersion = {
  version: number;
  at: string;
  by: V2Person;
  /** `before`: for a restore, the version whose backup came back. */
  steps: { kind: SchemaStep["kind"]; field?: { id: string; name: string }; before?: number }[];
  /** The base's backup holds the state before this version (only the latest destructive change keeps one). */
  backup: boolean;
};

/** `clearFailing`: values a type change cannot convert become empty (the dialog's "leeren"). */
export type FieldsChange = { version: number; fields: UiField[]; clearFailing?: boolean };
export type FieldsPreview = { issues: MapIssue[]; preview: SchemaPreview | null };
export type V2TableRules = { id: string; schemaVersion: number; rules: TableRules };
export type RulesChange = { version: number; rules: TableRules };

/** Versions shown per table; the history in the base is longer. */
const VERSIONS = 50;

/** Who changes the schema, as the engine stores it. */
const engineActor = (caller: BaseCaller) => ({ id: actorIdOf(caller.actor) });

/** Engine refusals as answers: what the caller can resolve is a conflict, what the base cannot do now is unavailable. */
const refused = (error: unknown): Result<never> => {
  if (!(error instanceof GridsDbError)) throw error;
  switch (error.code) {
    case "changed":
      return fail(err.conflict("The table configuration changed in the meantime. Reload and try again."));
    case "schema":
      return fail(err.badInput(error.message.replace(/^invalid schema: /, "")));
    case "blocked":
    case "conversion":
    case "schema_rows":
    case "trash_schema":
    case "unique":
    case "reference":
    case "schema_empty":
      return fail({ code: `SCHEMA_${error.code.toUpperCase()}`, message: error.message, status: 409 });
    case "restoring":
      return fail({ code: "BASE_RESTORING", message: "The base is being restored. Try again in a moment.", status: 409 });
    case "too_large":
      return fail({ code: "TOO_LARGE", message: "The change is too large for one step.", status: 413 });
    case "storage_quota":
      return fail({
        code: "BASE_STORAGE_QUOTA",
        message: "The storage quota is full. Ask a Cloud administrator to increase storage, then retry the change.",
        status: 409,
      });
    default:
      return fail(err.unavailable("The base cannot be changed right now."));
  }
};

const tableOf = (base: GridsBase, id: string): Table | undefined => base.schema.tables.find((t) => t.name === id);
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Rows of a list's product the field editor works out as its example. */
export const FORMULA_EXAMPLES = 2;

/** The field editor's examples of the products in the table's lists, from their newest stored rows, by `list/column`. */
async function formulaExamples(base: GridsBase, t: Table, fields: UiField[]): Promise<Record<string, FormulaExample>> {
  const examples: Record<string, FormulaExample> = {};
  for (const product of await listProducts(base, t.name, FORMULA_EXAMPLES)) {
    const list = t.fields.find((f) => f.name === product.list);
    const shown = fields.find((f) => f.id === product.list);
    const column = shown?.type === "list" ? shown.columns.find((c) => c.id === product.column) : undefined;
    if (list?.type !== "list" || column?.type !== "formula") continue;
    const scale = (name: string) => {
      const factor = list.fields.find((f) => f.name === name);
      return factor ? scaleOf(factor) : 0;
    };
    const [a, b] = product.factors;
    examples[`${product.list}/${product.column}`] = {
      expression: column.expression,
      factors: product.factors,
      pairs: product.rows.map(([x, y]) => [scaledText(x, scale(a)), scaledText(y, scale(b))]),
    };
  }
  return examples;
}

async function config(base: GridsBase, t: Table): Promise<V2TableConfig> {
  const [counts] = await base.store.query(
    t.rules.finalise
      ? `SELECT count(*) AS records, sum(state = 'final') AS finalised FROM ${q(t.name)}`
      : `SELECT count(*) AS records FROM ${q(t.name)}`,
  );
  const all = await schemaVersions(base, VERSIONS);
  // A restore concerns every table; the other steps their own.
  const concerns = (s: SchemaStep) => s.kind === "restore" || s.table === t.name;
  const history = all.filter((v) => v.steps.some((s) => typeof s === "object" && s !== null && concerns(s as SchemaStep)));
  const named = await people(history.map((v) => v.actor));
  const labels = new Map(t.fields.map((f) => [f.name, f.label || f.name]));
  // Only the newest destructive change keeps a backup; older versions name a backup that was replaced.
  const newestBackup = all.find((v) => v.backup)?.version;
  const fields = fieldsOfTable(base.schema, t.name);
  return {
    id: t.name,
    name: t.label,
    recordName: t.record ?? null,
    schemaVersion: base.schema.version,
    records: Number(counts?.records ?? 0),
    finalised: t.rules.finalise ? Number(counts?.finalised ?? 0) : null,
    baseSize: await baseBytes(base.store.name),
    rules: (t.rules.checks?.length ?? 0) + (t.rules.unique?.length ?? 0) + (t.rules.noOverlap?.length ?? 0),
    fields,
    examples: await formulaExamples(base, t, fields),
    versions: history.map((v) => ({
      version: v.version,
      at: v.at,
      by: named.get(v.actor)!,
      steps: (v.steps as SchemaStep[]).filter(concerns).map((s) => ({
        kind: s.kind,
        ...("field" in s ? { field: { id: s.field, name: labels.get(s.field) ?? s.field } } : {}),
        ...(s.kind === "restore" ? { before: s.before } : {}),
      })),
      backup: v.version === newestBackup,
    })),
  };
}

/** A table's configuration; Read is required. */
export const tableConfig = async (baseId: string, table: string, caller: BaseCaller): Promise<Result<V2TableConfig>> => {
  const opened = await openBase(baseId, caller, "read");
  if (!opened.ok) return opened;
  const t = tableOf(opened.data, table);
  if (!t) return fail(err.notFound("Table"));
  try {
    return ok(await config(opened.data, t));
  } catch (error) {
    return refused(error);
  }
};

/** Rules use stable field identifiers and typed condition trees; reading requires Read. */
export const tableRules = async (baseId: string, table: string, caller: BaseCaller): Promise<Result<V2TableRules>> => {
  const opened = await openBase(baseId, caller, "read");
  if (!opened.ok) return opened;
  const t = tableOf(opened.data, table);
  return t ? ok({ id: t.name, schemaVersion: opened.data.schema.version, rules: t.rules }) : fail(err.notFound("Table"));
};

const withRules = (schema: BaseSchema, table: string, rules: TableRules): Result<BaseSchema> =>
  schema.tables.some((t) => t.name === table)
    ? ok({ ...schema, tables: schema.tables.map((t) => (t.name === table ? { ...t, rules } : t)) })
    : fail(err.notFound("Table"));

/**
 * Preview requires a manager with Write scope because opening a base can migrate or recover it. `signal`: the request
 * that asks; once it is gone (an editor that moved on to the next draft), no further scan runs.
 */
export const previewRules = async (
  baseId: string,
  table: string,
  input: RulesChange,
  caller: BaseCaller,
  signal?: AbortSignal,
): Promise<Result<SchemaPreview>> => {
  const admitted = await requireBase(baseId, caller, "write", undefined, rulePreview);
  if (!admitted?.id)
    return (await requireBase(baseId, caller, "read")) ? fail(err.forbidden("This needs Manage.")) : fail(err.notFound("Base"));
  const opened = await openEngine(admitted.id);
  if (!opened.ok) return opened;
  if (opened.data.schema.version !== input.version) return refused(new GridsDbError("changed", "changed"));
  const next = withRules(opened.data.schema, table, input.rules);
  if (!next.ok) return next;
  try {
    return ok(await previewSchema(opened.data, next.data, signal));
  } catch (error) {
    if (signal?.aborted) return fail(err.unavailable("The preview was cancelled."));
    return refused(error);
  }
};

/** Save through the same authority lock, version check, engine transaction and live invalidation as fields. */
export const changeRules = async (baseId: string, table: string, input: RulesChange, caller: BaseCaller): Promise<Result<V2TableRules>> => {
  const changed = await change(baseId, caller, input.version, (schema) => withRules(schema, table, input.rules));
  if (!changed.ok) return changed;
  return ok({ id: table, schemaVersion: changed.data.schema.version, rules: tableOf(changed.data, table)!.rules });
};

/** What changing a table's fields would do, read before anything changes; Manage is required. */
export const previewFields = async (
  baseId: string,
  table: string,
  change: FieldsChange,
  caller: BaseCaller,
): Promise<Result<FieldsPreview>> => {
  const opened = await openBase(baseId, caller, "admin");
  if (!opened.ok) return opened;
  if (opened.data.schema.version !== change.version) return refused(new GridsDbError("changed", "changed"));
  const mapped = withTableFields(opened.data.schema, table, change.fields);
  if (!mapped.ok)
    return mapped.issues.some((x) => x.code === "table" && !x.field)
      ? fail(err.notFound("Table"))
      : ok({ issues: mapped.issues, preview: null });
  try {
    return ok({ issues: [], preview: await previewSchema(opened.data, mapped.schema) });
  } catch (error) {
    return refused(error);
  }
};

/** One schema change of the whole base; Manage is required. A destructive change takes the base's backup first. */
async function change(
  baseId: string,
  caller: BaseCaller,
  version: number,
  next: (schema: BaseSchema) => Result<BaseSchema>,
  opts: { clearFailing?: boolean } = {},
) {
  let attempted = false;
  try {
    const changed = await sql.begin(async (tx): Promise<Result<GridsBase>> => {
      // As for every grant: the caller's standing is locked first, then the base; Manage is checked under both, so a
      // grant revoked while this change waited for the base counts. One change of a base at a time.
      if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx))) return fail(err.forbidden("This needs Manage."));
      const [row] = await busyOnLockConflict(() => tx`SELECT id FROM grids.bases WHERE id = ${baseId}::uuid FOR UPDATE`);
      const admitted = row ? await requireBase(baseId, caller, "admin", tx) : null;
      if (!row || !admitted) return fail(err.notFound("Base"));
      if (!admitted.id) return fail(err.forbidden("This needs Manage."));
      baseId = admitted.id;
      const opened = await openEngine(baseId);
      if (!opened.ok) return opened;
      const base = opened.data;
      if (base.schema.version !== version) return refused(new GridsDbError("changed", "changed"));
      const schema = next(base.schema);
      if (!schema.ok) return schema;
      const plan = planSchemaChange(base.schema, schema.data);
      let preview: SchemaPreview | undefined;
      if (plan.destructive) {
        preview = await previewSchema(base, schema.data);
        assertSchemaPreview(preview, opts);
        const affected = new Map<string, string[] | null>();
        for (const touch of plan.touches) {
          if (!touch.field) affected.set(touch.table, null);
          else if (tableOf(base, touch.table)?.fields.some((field) => field.name === touch.field)) {
            if (affected.get(touch.table) === null) continue;
            const fields = affected.get(touch.table) ?? [];
            if (!fields.includes(touch.field)) fields.push(touch.field);
            affected.set(touch.table, fields);
          }
        }
        const identities = await activeTableIdentities(base.store, [...affected.keys()]);
        const target: SchemaContentTarget = {
          kind: "schema",
          baseId,
          version,
          tables: [...affected].map(([table, fields]) => ({ table, tableId: identities.get(table)!, fields })),
        };
        const allowed = await checkPurge(target, tx, caller);
        if (!allowed.ok) return allowed;
        // Even a refused admission tries best-effort cleanup after releasing this lock, so a released Hold can recover.
        attempted = true;
        const capacity = await checkBaseBackupCapacity(baseId, base.store.name, `v${version + 1}`);
        if (!capacity.ok) return capacity;
      }
      attempted = true;
      await applySchema(base, engineActor(caller), schema.data, {
        expectVersion: version,
        backupName: `v${version + 1}`,
        clearFailing: opts.clearFailing,
        preview,
      });
      // In the change's transaction, behind any access event before it: open screens read the new fields.
      await gridsLive.publish(tx, { key: gridsLiveKey.base(baseId), data: { type: "schema.changed", version: base.schema.version } });
      return ok(base);
    });
    // Committed: open screens read the new fields; values a change cleared are changes of their records too.
    if (changed.ok) {
      gridsLive.wake();
      notifyChanges(baseId);
    }
    return changed;
  } catch (error) {
    return refused(error);
  } finally {
    // Best-effort cleanup after a change or capacity refusal; held copies remain preserved.
    if (attempted) await cleanBaseBackups(baseId, undefined, caller);
  }
}

/** Change a table's fields to the screen's draft; answers the new configuration. */
export const changeFields = async (
  baseId: string,
  table: string,
  input: FieldsChange,
  caller: BaseCaller,
): Promise<Result<V2TableConfig>> => {
  const changed = await change(
    baseId,
    caller,
    input.version,
    (schema) => {
      const mapped = withTableFields(schema, table, input.fields);
      if (mapped.ok) return ok(mapped.schema);
      const first = mapped.issues[0]!;
      return first.code === "table" && !first.field ? fail(err.notFound("Table")) : fail(err.badInput(first.message));
    },
    { clearFailing: input.clearFailing },
  );
  if (!changed.ok) return changed;
  return ok(await config(changed.data, tableOf(changed.data, table)!));
};

const cleanName = (name: string) => name.trim();

/** A new, empty table; its identifier comes from its name. */
export const addTable = async (
  baseId: string,
  input: { version: number; name: string; recordName?: string },
  caller: BaseCaller,
): Promise<Result<V2TableConfig>> => {
  let id = "";
  const changed = await change(baseId, caller, input.version, (schema) => {
    const label = cleanName(input.name);
    if (!label || label.length > 200) return fail(err.badInput("A table name has 1 to 200 characters."));
    if (schema.tables.some((t) => t.label === label)) return fail(err.conflict(`A table named ${label} exists.`));
    id = identifierOf(label, new Set(schema.tables.map((t) => t.name)));
    const record = input.recordName?.trim();
    return ok({ ...schema, tables: [...schema.tables, { name: id, label, ...(record ? { record } : {}), fields: [], rules: {} }] });
  });
  if (!changed.ok) return changed;
  return ok(await config(changed.data, tableOf(changed.data, id)!));
};

/** Rename a table or what one record is called. */
export const renameTable = async (
  baseId: string,
  table: string,
  input: { version: number; name: string; recordName?: string | null },
  caller: BaseCaller,
): Promise<Result<V2TableConfig>> => {
  const changed = await change(baseId, caller, input.version, (schema) => {
    const label = cleanName(input.name);
    if (!label || label.length > 200) return fail(err.badInput("A table name has 1 to 200 characters."));
    const t = schema.tables.find((x) => x.name === table);
    if (!t) return fail(err.notFound("Table"));
    if (schema.tables.some((x) => x !== t && x.label === label)) return fail(err.conflict(`A table named ${label} exists.`));
    const record = input.recordName === undefined ? t.record : input.recordName?.trim() || undefined;
    const { record: _old, ...rest } = t;
    return ok({ ...schema, tables: schema.tables.map((x) => (x === t ? { ...rest, label, ...(record ? { record } : {}) } : x)) });
  });
  if (!changed.ok) return changed;
  return ok(await config(changed.data, tableOf(changed.data, table)!));
};

/** Remove a table and its records; the base's backup keeps them until the next destructive change. */
export const removeTable = async (baseId: string, table: string, input: { version: number }, caller: BaseCaller): Promise<Result<void>> => {
  const changed = await change(baseId, caller, input.version, (schema) =>
    schema.tables.some((t) => t.name === table)
      ? ok({
          ...schema,
          tables: schema.tables.filter((t) => t.name !== table),
          // The table leaves its group with it; the group itself stays, also when it is empty now.
          ...(schema.groups ? { groups: schema.groups.map((g) => ({ ...g, tables: g.tables.filter((t) => t !== table) })) } : {}),
        })
      : fail(err.notFound("Table")),
  );
  return changed.ok ? ok() : changed;
};

/** The groups of the base's navigation, replaced as a whole; Manage is required. Unknown tables are refused. */
export const setGroups = async (
  baseId: string,
  input: { version: number; groups: { name: string; tables: string[] }[] },
  caller: BaseCaller,
): Promise<Result<{ schemaVersion: number; groups: { name: string; tables: string[] }[] }>> => {
  const changed = await change(baseId, caller, input.version, (schema) =>
    ok({ ...schema, groups: input.groups.map((g) => ({ name: g.name.trim(), tables: g.tables })) }),
  );
  return changed.ok ? ok({ schemaVersion: changed.data.schema.version, groups: changed.data.schema.groups ?? [] }) : changed;
};
