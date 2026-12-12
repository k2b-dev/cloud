import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { BaseCaller } from "./access";
import { getBase, listBases, listTrashedBases, openEngine, type TrashBase, type V2Base, type V2BaseListItem } from "./bases";
import { people, type V2Person } from "./people";
import { listTrashedRecords, type TrashRecordsPage } from "./records";
import type { TrashPage, TrashPageInput } from "./trash-contracts";

export type TrashBasesPage = TrashPage<TrashBase> & { people: Record<string, V2Person> };
export type TrashRecordsView = {
  base: V2Base;
  bases: V2BaseListItem[];
  table?: { name: string; label: string; fields: { name: string; type: string }[] };
  page: TrashRecordsPage | null;
};

/** One authorized page and one batched actor lookup, never a lookup per trash entry. */
export async function trashBasesPage(caller: BaseCaller, input: TrashPageInput): Promise<Result<TrashBasesPage>> {
  const page = await listTrashedBases(caller, input);
  if (!page.ok) return page;
  const named = await people(page.data.entries.map((entry) => entry.deletion.deletedBy));
  return ok({ ...page.data, people: Object.fromEntries(named) });
}

/** The standalone trash needs one active base as the destination of its drafts tab. */
export async function trashBasesScreenPage(caller: BaseCaller, input: TrashPageInput) {
  const [page, bases] = await Promise.all([trashBasesPage(caller, input), listBases(caller, { limit: 1 })]);
  if (!page.ok) return page;
  if (!bases.ok) return bases;
  return ok({ page: page.data, bases: bases.data });
}

/** The SSR snapshot uses the same authorized readers as HTTP, with no row-by-row lookups. */
export async function trashRecordsPage(
  baseId: string,
  input: { table?: string; after?: string },
  caller: BaseCaller,
): Promise<Result<TrashRecordsView>> {
  const base = await getBase(baseId, caller, { activity: false });
  if (!base.ok) return base;
  // getBase already authorized this caller; no second permission check to read its schema.
  const opened = await openEngine(base.data.id);
  if (!opened.ok) return opened;
  const selected = input.table ? opened.data.schema.tables.find((item) => item.name === input.table) : opened.data.schema.tables[0];
  if (input.table && !selected) return fail(err.notFound("Table not found."));
  const table = selected
    ? {
        name: selected.name,
        label: selected.record ?? selected.label,
        fields: selected.fields
          .filter((field) => field.type === "text" || field.type === "sequence")
          .map(({ name, type }) => ({ name, type })),
      }
    : undefined;
  const [page, bases] = await Promise.all([
    table ? listTrashedRecords(base.data.id, table.name, { after: input.after, limit: 100 }, caller) : undefined,
    listBases(caller, { limit: 1000 }),
  ]);
  if (page && !page.ok && page.error.status !== 503) return page;
  return ok({
    base: base.data,
    bases: bases.ok ? bases.data : [],
    table,
    page: page ? (page.ok ? page.data : null) : { entries: [], next: null, total: 0, totalCapped: false },
  });
}
