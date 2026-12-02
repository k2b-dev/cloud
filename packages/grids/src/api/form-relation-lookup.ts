import type { AuthContext } from "@k2b/cloud/server";
import { getDateConfig, jsonResponse } from "@k2b/cloud/server";
import type { Context } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { ShortIdSchema } from "../contracts";
import { customAppFormRelationScope } from "../service/custom-app-form-relations";
import { listByTable } from "../service/fields";
import type { Form } from "../service/forms";
import { projectPublicIds, resolvePublicIds } from "../service/public-resources";
import type { ExpansionViewer } from "../service/relation-access";
import { buildRelationLabelCacheForIds, lookupRecords } from "../service/relation-labels";
import type { Field } from "../service/types";
import { apiMessages } from "./messages";

export const formRelationLookupDescription = describeRoute({
  tags: ["Grids:Form"],
  summary: "Search eligible records for a filtered relation input",
  responses: {
    200: jsonResponse(z.object({ items: z.array(z.object({ id: ShortIdSchema, label: z.string() })) }), "Eligible record labels"),
  },
});

/** Caller authorizes this Form through Base Write or its active public token. */
export const lookupFilteredFormRelation = async (context: Context<AuthContext>, form: Form) => {
  const fields = await listByTable(form.tableId);
  const scope = await customAppFormRelationScope(form, fields, []);
  const target = scope?.targets.find((target) => target.field.shortId === context.req.param("fieldId") && target.filter);
  if (!target) return context.json({ message: apiMessages(context).formNotFound }, 404);
  const query = z
    .object({
      _search: z.string().max(200).default(""),
      _limit: z.coerce.number().int().min(1).max(50).default(10),
      _exclude: z
        .string()
        .max(7000)
        .default("")
        .transform((value) => value.split(",").filter(Boolean))
        .pipe(z.array(ShortIdSchema).max(1000)),
    })
    .safeParse(context.req.query());
  if (!query.success) return context.json({ message: apiMessages(context).invalidFormSubmission }, 400);
  const excluded = await resolvePublicIds("record", query.data._exclude);
  const result = await lookupRecords({
    targetTableId: target.tableId,
    filter: target.filter,
    timeZone: getDateConfig(context).timeZone,
    q: query.data._search,
    limit: query.data._limit,
    excludeIds: [...excluded.values()],
    labelSnapshot: {
      fields: target.targetFields,
      presentable: target.labels,
      tableKind: target.tableKind,
      recordSource: target.recordSource,
    },
    untitledLabel: apiMessages(context).untitledRecord,
  });
  const ids = await projectPublicIds(
    "record",
    result.items.map((item) => item.id),
  );
  return context.json({ items: result.items.map((item) => ({ id: ids.get(item.id)!, label: item.label })) });
};

/** `lookupRecords` answers at most this many records. */
const LOOKUP_LIMIT = 50;

const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The titles of the linked records a Form starts with, by public record ID, so an answer nobody looked up still has a
 * name. They follow the Form's own picker: a filtered relation names only records inside its filter, any other only
 * with read access to the linked table. A Form may have any number of relations and its page is public, so each record
 * is read once: all unfiltered relations together, and one after another for each filter on a table.
 */
export const initialFormRelationLabels = async (params: {
  form: Pick<Form, "config" | "tableId">;
  fields: Field[];
  viewer: ExpansionViewer;
  timeZone?: string;
  untitledLabel?: string;
}): Promise<Record<string, string>> => {
  const relations = params.form.config.fields.flatMap((entry) => {
    if (entry.kind !== "user_input") return [];
    const field = params.fields.find((field) => field.id === entry.fieldId && field.type === "relation" && !field.deletedAt);
    const recordIds = [entry.defaultValue].flat().filter((id): id is string => typeof id === "string" && RECORD_ID.test(id));
    const tableId = field?.config.targetTableId;
    return field && typeof tableId === "string" && recordIds.length
      ? [{ field, tableId, recordIds, filtered: entry.relationFilter !== undefined }]
      : [];
  });
  if (relations.length === 0) return {};
  const labels = new Map<string, string>();
  const openIds = new Map<string, Set<string>>();
  for (const { tableId, recordIds, filtered } of relations)
    if (!filtered) openIds.set(tableId, new Set([...(openIds.get(tableId) ?? []), ...recordIds]));
  if (openIds.size) {
    const found = await buildRelationLabelCacheForIds(openIds, params.viewer, undefined, undefined, params.untitledLabel);
    for (const [id, label] of Object.entries(found)) labels.set(id, label);
  }
  const filtered = relations.filter((relation) => relation.filtered);
  const scope = filtered.length ? await customAppFormRelationScope(params.form, params.fields, []) : null;
  // relations with the same filter on the same table read the same records
  const lookups = new Map<string, { target: NonNullable<typeof scope>["targets"][number]; ids: Set<string> }>();
  for (const { field, recordIds } of filtered) {
    const target = scope?.targets.find((target) => target.field.id === field.id && target.filter);
    if (!target) continue;
    const key = JSON.stringify([target.tableId, target.filter]);
    const lookup = lookups.get(key) ?? { target, ids: new Set<string>() };
    for (const id of recordIds) lookup.ids.add(id);
    lookups.set(key, lookup);
  }
  for (const { target, ids } of lookups.values()) {
    const recordIds = [...ids];
    for (let start = 0; start < recordIds.length; start += LOOKUP_LIMIT) {
      const { items } = await lookupRecords({
        targetTableId: target.tableId,
        recordIds: recordIds.slice(start, start + LOOKUP_LIMIT),
        limit: LOOKUP_LIMIT,
        filter: target.filter,
        timeZone: params.timeZone,
        labelSnapshot: {
          fields: target.targetFields,
          presentable: target.labels,
          tableKind: target.tableKind,
          recordSource: target.recordSource,
        },
        untitledLabel: params.untitledLabel,
      });
      for (const item of items) labels.set(item.id, item.label);
    }
  }
  const ids = await projectPublicIds("record", [...labels.keys()]);
  return Object.fromEntries([...labels].map(([id, label]) => [ids.get(id)!, label]));
};
