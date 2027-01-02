import { hc } from "hono/client";
import type v2BasesApi from "../../../api/v2-bases";
import type { SchemaPreview } from "../../../engine/schema-change";
import type { V2TableConfig } from "../../../v2/tables";
import type { V2Words } from "../messages";
import type { DryRun, Field, SchemaVersion, TableConfig } from "../model";
import type { FieldChange } from "./schema-change";

/** What the fields screen asks before it changes anything: the dry run of the change, or why it cannot be made. */
export type FieldsCheck = { ok: true; dryRun: DryRun } | { ok: false; reason: string };
/** The table after a change, or why the change was refused. */
/** `retry`: the base was busy (a restore holds it, or it is being swapped); the same request may go through soon. */
export type FieldsSaved = { ok: true; config: TableConfig } | { ok: false; reason: string; retry?: boolean; missing?: boolean };

/** Where the fields screen reads and writes: the base's API, or fixtures in the browser harness. */
export type FieldsStore = {
  read(signal?: AbortSignal): Promise<FieldsSaved>;
  check(version: number, fields: Field[], changes: FieldChange[]): Promise<FieldsCheck>;
  /** `clearFailing`: the values a type change cannot convert become empty (the dialog's "leeren"). */
  save(version: number, fields: Field[], changes: FieldChange[], opts?: { clearFailing?: boolean }): Promise<FieldsSaved>;
  /** Brings back the backup from before version `made`; `version` is the schema version the screen shows. */
  restore(version: number, made: number): Promise<FieldsSaved>;
};

/** A colour for a person's initials when Cloud gives none: the same for the same name. */
export const colourOf = (name: string) => `hsl(${[...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360} 45% 38%)`;

/** When a version was made: the time for today, the day otherwise. */
const when = (iso: string, t: V2Words, locale: string) => {
  const at = new Date(iso);
  return at.toDateString() === new Date().toDateString()
    ? t.todayAt({ time: at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) })
    : at.toLocaleDateString(locale, { day: "2-digit", month: "2-digit" });
};

/** A version's words from its first step on this table; the screen sets the field's name apart. */
const wordsOf = (steps: V2TableConfig["versions"][number]["steps"], t: V2Words): SchemaVersion["words"] => {
  const first = steps[0];
  if (first?.kind === "restore") return [t.restoredWords({ version: first.before ?? 0 }), "", ""];
  if (first?.kind === "edit_rules") return [t.rulesChanged, "", ""];
  if (!first?.field) return [t.reorders, "", ""];
  if (first.kind === "add_field") return [`${t.newField} `, first.field.name, ""];
  if (first.kind === "remove_field") return [`${t.deleteField} `, first.field.name, ""];
  return ["", first.field.name, ""];
};

/** A table's configuration from the API as the screens show it; the version with the base's backup offers it back. */
export const tableConfigOf = (config: V2TableConfig, t: V2Words, locale: string): TableConfig => {
  const last = config.versions[0];
  return {
    id: config.id,
    name: config.name,
    recordName: config.recordName ?? config.name,
    schemaVersion: config.schemaVersion,
    changed: { at: last ? when(last.at, t, locale) : "", by: last?.by.name ?? "" },
    records: config.records,
    ...(config.finalised !== null ? { finalised: config.finalised } : {}),
    size: config.baseSize,
    rules: config.rules,
    fields: config.fields,
    examples: config.examples,
    versions: config.versions.map((version) => ({
      version: version.version,
      by: { name: version.by.name, color: colourOf(version.by.name) },
      words: wordsOf(version.steps, t),
      at: when(version.at, t, locale),
      backup: version.backup,
    })),
  };
};

/** The dry run of a change as the dialog shows it: every field it touches, by its stored name. */
export const dryRunOf = (preview: SchemaPreview, table: string, changes: FieldChange[]): DryRun => {
  const stored = new Map(changes.flatMap((change) => ("before" in change ? [[change.before.id, change.before.name] as const] : [])));
  const blocked = preview.blocked.find((entry) => entry.table === table);
  /** The name of a field the base does not know yet: the one new computed field, else the name the base gives it. */
  const added = (id: string) => {
    const computed = changes.flatMap((change) =>
      change.kind === "add" && (change.after.type === "formula" || change.after.type === "sum") ? [change.after.name] : [],
    );
    return computed.length === 1 && computed[0] ? computed[0] : id;
  };
  const refusal = (id: string, finalised: number) => {
    const name = stored.get(id);
    return name === undefined ? { field: added(id), finalised, adds: true } : { field: name, finalised };
  };
  return {
    backup: preview.destructive,
    ...(blocked ? { blocked: refusal(blocked.field ?? "", blocked.finalised) } : {}),
    conversions: preview.conversions
      .filter((run) => run.table === table)
      .map((run) => ({
        field: stored.get(run.field) ?? run.field,
        convertible: run.convertible,
        empty: run.empty,
        failing: run.failingCount,
        samples: run.failing.map((value) => ({ id: String(value.id), title: `#${value.id}`, now: String(value.value) })),
      })),
  };
};

const client = hc<typeof v2BasesApi>("/api/grids/bases");

/** The fields screen against the base's API; every refusal is worded from its code. */
export const apiFieldsStore = (base: string, table: string, t: () => V2Words, locale: () => string): FieldsStore => {
  const codeOf = (body: unknown) => (typeof body === "object" && body !== null && "code" in body ? String(body.code) : "");
  /** A refused write: a base a restore holds, or one that is briefly unavailable, may take it in a moment. */
  const refusedWrite = async (response: { status: number; json(): Promise<unknown> }, held = t().fieldsHeld): Promise<FieldsSaved> => {
    if (response.status === 503) return { ok: false, reason: t().changeFailed, retry: true };
    if (response.status !== 409) return { ok: false, reason: refusal(response) };
    const body: unknown = await response.json().catch(() => undefined);
    const code = codeOf(body);
    // another change stopped this one before anything was saved
    if (code === "CONFLICT" && (body as { retryable?: boolean }).retryable) return { ok: false, reason: t().changeFailed, retry: true };
    if (code === "BASE_RESTORING") return { ok: false, reason: t().baseRestoring, retry: true };
    if (code === "PURGE_HELD") return { ok: false, reason: held };
    if (code === "BASE_BACKUP_CAPACITY") return { ok: false, reason: t().backupCapacity };
    if (code === "BASE_STORAGE_QUOTA") return { ok: false, reason: t().storageQuota };
    if (code === "RESTORE_CONTENT_DESTROYED") return { ok: false, reason: t().restoreContentDestroyed };
    if (code === "RESTORE_DESTRUCTION_PENDING") return { ok: false, reason: t().restoreDestructionPending };
    if (code === "RESTORE_DESTRUCTION_UNKNOWN") return { ok: false, reason: t().restoreDestructionUnknown };
    if (code === "SCHEMA_REFERENCE") return { ok: false, reason: t().referenceTargetMissing };
    if (code === "SCHEMA_TRASH_SCHEMA") return { ok: false, reason: t().referenceTargetTrashed };
    return { ok: false, reason: refusal(response) };
  };
  const refusal = (response: { status: number }) => {
    if (response.status === 403) return t().fieldsNeedManage;
    if (response.status === 409) return t().changedMeanwhile;
    return t().changeFailed;
  };
  const number = (value: number) => value.toLocaleString(locale());
  const read = async (signal?: AbortSignal): Promise<FieldsSaved> => {
    const response = await client[":id"].tables[":table"].$get({ param: { id: base, table } }, { init: { signal } });
    if (!response.ok) return { ok: false, reason: refusal(response), missing: response.status === 404 };
    return { ok: true, config: tableConfigOf(await response.json(), t(), locale()) };
  };
  return {
    read,
    async check(version, fields, changes) {
      try {
        const response = await client[":id"].tables[":table"].fields.preview.$post({
          param: { id: base, table },
          json: { version, fields },
        });
        if (!response.ok) return { ok: false, reason: refusal(response) };
        const { issues, preview } = await response.json();
        const issue = issues[0];
        if (issue) {
          const name = fields.find((field) => field.id === issue.field)?.name ?? issue.field;
          return { ok: false, reason: t().issue({ code: issue.code, field: name }) };
        }
        if (!preview) return { ok: false, reason: t().changeFailed };
        if (preview.trashReferences.some((entry) => entry.records > 0)) return { ok: false, reason: t().referenceTargetTrashed };
        if (preview.references.some((entry) => entry.missing > 0)) return { ok: false, reason: t().referenceTargetMissing };
        const rows = preview.violations.reduce((sum, entry) => sum + entry.rows, 0);
        if (rows > 0) return { ok: false, reason: t().rowsBreak({ count: number(rows) }) };
        const repeat = preview.duplicates[0];
        if (repeat) {
          const names = repeat.fields ?? (repeat.field ? [repeat.field] : []);
          const name = names.map((id) => fields.find((field) => field.id === id)?.name ?? id).join(", ");
          return { ok: false, reason: t().valuesRepeat({ field: name }) };
        }
        return { ok: true, dryRun: dryRunOf(preview, table, changes) };
      } catch {
        return { ok: false, reason: t().changeFailed };
      }
    },
    async save(version, fields, _changes, opts = {}) {
      try {
        const response = await client[":id"].tables[":table"].fields.$put({
          param: { id: base, table },
          json: { version, fields, ...(opts.clearFailing ? { clearFailing: true } : {}) },
        });
        if (!response.ok) return refusedWrite(response);
        return { ok: true, config: tableConfigOf(await response.json(), t(), locale()) };
      } catch {
        return { ok: false, reason: t().changeFailed };
      }
    },
    async restore(version, made) {
      try {
        const restored = await client[":id"].restore.$post({ param: { id: base }, json: { version, before: made } });
        if (!restored.ok) return refusedWrite(restored, t().backupHeld);
        // The table as the backup has it; a table the backup does not know is gone again.
        const read = await client[":id"].tables[":table"].$get({ param: { id: base, table } });
        if (!read.ok) return { ok: false, reason: t().changeFailed };
        return { ok: true, config: tableConfigOf(await read.json(), t(), locale()) };
      } catch {
        return { ok: false, reason: t().changeFailed };
      }
    },
  };
};
