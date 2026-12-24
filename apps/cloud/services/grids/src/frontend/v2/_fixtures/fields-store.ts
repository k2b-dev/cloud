import type { FieldsStore } from "../config/fields-store";
import { removedColumns } from "../config/schema-change";
import type { V2Words } from "../messages";
import type { SchemaVersion, TableConfig } from "../model";
import { dryRunFixture } from "./werkstatt";

/**
 * The fields screen against fixtures, for the browser harness: the dry run of "Werkstatt", a new version per change
 * with its words, and a backup to bring back, as the approved mockups show them.
 */
export const fixtureFieldsStore = (
  start: TableConfig,
  person: SchemaVersion["by"],
  t: () => V2Words,
  locale: () => string,
): FieldsStore => {
  let config = start;
  const before = new Map<number, TableConfig>();
  return {
    async read() {
      return { ok: true, config };
    },
    async check(_version, _fields, changes) {
      const retype = changes.find((change) => change.kind === "type");
      const removes = changes.some(
        (change) =>
          change.kind === "remove" ||
          (change.kind === "edit" &&
            change.before.type === "list" &&
            change.after.type === "list" &&
            removedColumns(change.before, change.after).length > 0),
      );
      return {
        ok: true,
        dryRun: retype?.kind === "type" ? dryRunFixture(config.id, retype.before, retype.after) : { backup: removes, conversions: [] },
      };
    },
    async save(version, fields, changes) {
      const made = version + 1;
      const first = changes[0];
      const words: SchemaVersion["words"] =
        first?.kind === "type"
          ? ["", first.before.name, t().isNow({ type: t().type(first.after.type) })]
          : first?.kind === "add"
            ? [`${t().newField} `, first.after.name, ""]
            : first?.kind === "remove"
              ? [`${t().deleteField} `, first.before.name, ""]
              : first && first.kind !== "order"
                ? ["", first.after.name, ""]
                : [t().reorders, "", ""];
      const now = new Date();
      before.set(made, config);
      config = {
        ...config,
        fields,
        schemaVersion: made,
        changed: { at: now.toLocaleDateString(locale(), { day: "2-digit", month: "2-digit" }), by: person.name },
        versions: [
          {
            version: made,
            by: person,
            words,
            at: t().todayAt({ time: now.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) }),
            backup: true,
          },
          ...config.versions,
        ],
      };
      return { ok: true, config };
    },
    async restore(_version, made) {
      const stored = before.get(made);
      if (!stored) return { ok: false, reason: t().changeFailed };
      before.delete(made);
      config = stored;
      return { ok: true, config };
    },
  };
};
