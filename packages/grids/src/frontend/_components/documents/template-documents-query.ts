/**
 * A template tab's one list declaration: the search and the month the documents were issued in. The month's
 * parameter is `path` (`2026/11`), the name the year and month folders gave it, so their links open the same
 * documents; a year alone (`2026`, an old link) stays a choosable value until it is removed.
 */
import type { DateContext } from "@k2b/stdlib";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { formatDocumentMonth } from "./document-workspace-utils";
import { documentMessages } from "./messages";
import type { TemplateDocumentsState } from "./template-documents-state";

export type DocumentMonth = { year: number; month: number; count: number };

export const templateDocumentsQuery = (locale: string, months: readonly DocumentMonth[], selected: string[], dateConfig?: DateContext) => {
  const { t } = documentMessages.resolve([locale]);
  const options = months.map((each) => {
    const month = String(each.month).padStart(2, "0");
    return {
      value: `${each.year}/${month}`,
      label: `${formatDocumentMonth(String(each.year), month, { ...dateConfig, locale })} ${each.year}`,
    };
  });
  const chosen = selected.join("/");
  return defineListQuery({
    key: "grids.template-documents",
    fields: {
      path: field.choice({
        label: t.filterIssued,
        common: true,
        multiple: false,
        options: chosen && !options.some((option) => option.value === chosen) ? [...options, { value: chosen, label: chosen }] : options,
      }),
    },
    search: { label: t.searchDocuments },
    // newest first, the one order a template's documents have
    sort: { options: { created: { label: t.sortCreated, directions: ["desc"] } }, default: { field: "created", direction: "desc" } },
    pageParams: ["document"],
  });
};

export type TemplateDocumentsQuery = ReturnType<typeof templateDocumentsQuery>;
export type TemplateDocumentsListState = ListQueryStateOf<TemplateDocumentsQuery>;

export const templateListStateOf = (query: TemplateDocumentsQuery, state: TemplateDocumentsState): TemplateDocumentsListState => {
  let next = query.reset();
  if (state.path.length) next = query.set(next, "path", state.path.join("/")) ?? next;
  if (state.q) next = query.set(next, "q", state.q) ?? next;
  return next;
};

export const templateStateOf = (list: TemplateDocumentsListState, before: TemplateDocumentsState): TemplateDocumentsState => ({
  ...before,
  q: list.search ?? "",
  path: list.filters.path ? list.filters.path.split("/") : [],
});
