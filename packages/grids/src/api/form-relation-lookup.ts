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

/** One title query reads at most this many records; `lookupRecords` takes no more than 50. */
const LABEL_BATCH = 500;
const LOOKUP_BATCH = 50;
const batches = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The titles of the linked records a Form starts with, by public record ID, so an answer nobody looked up still has a
 * name. They follow the Form's own picker: a filtered relation names only records inside its filter, any other only
 * with read access to the linked table. The unfiltered ones share their queries; a filtered one has a query of its own
 * (its filter), and these run one after another, since a Form may have any number of them and its page is public.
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
  const open = relations.filter((relation) => !relation.filtered);
  const openIds = open.flatMap(({ tableId, recordIds }) => recordIds.map((id) => ({ tableId, id })));
  for (const batch of batches(openIds, LABEL_BATCH)) {
    const idsByTable = new Map<string, Set<string>>();
    for (const { tableId, id } of batch) idsByTable.set(tableId, (idsByTable.get(tableId) ?? new Set()).add(id));
    const found = await buildRelationLabelCacheForIds(idsByTable, params.viewer, undefined, undefined, params.untitledLabel);
    for (const [id, label] of Object.entries(found)) labels.set(id, label);
  }
  const filtered = relations.filter((relation) => relation.filtered);
  const scope = filtered.length ? await customAppFormRelationScope(params.form, params.fields, []) : null;
  for (const { field, recordIds } of filtered) {
    const target = scope?.targets.find((target) => target.field.id === field.id && target.filter);
    if (!target) continue;
    for (const batch of batches(recordIds, LOOKUP_BATCH)) {
      const { items } = await lookupRecords({
        targetTableId: target.tableId,
        recordIds: batch,
        limit: batch.length,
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
