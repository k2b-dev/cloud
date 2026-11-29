import { PUBLIC_DOCUMENT_PAGE_LIMIT } from "../../../api/document-public-contracts";
import type { DocumentTemplate } from "../../../contracts";
import type { Table } from "../../../service";
import { gridsService } from "../../../service";
import { parseDocumentCatalogUrlState } from "../documents/document-catalog-url-state";
import { parseTemplateDocumentsState } from "../documents/template-documents-state";
import { resolveWorkspaceMessages } from "./messages";
import { resolveBaseLevel } from "./workspace-state-access";
import { okState } from "./workspace-state-helpers";
import type { GridsWorkspaceState, OkWorkspaceState, WorkspaceCommon, WorkspaceDocumentsCommon } from "./workspace-state-model";

/**
 * What both document addresses share on their one screen: the counts of its tabs, the document the address opens
 * (`?document=`, when it belongs to the tab), and the names of the people who made the first page's documents.
 * `alsoNamed`: further people the page names (a template's last editor), read in the same one statement.
 */
const documentsCommon = async (
  common: WorkspaceCommon,
  items: Array<{ createdBy: string | null }>,
  belongs: (document: { baseId: string; templateId: string | null }) => boolean,
  alsoNamed: readonly (string | null)[] = [],
): Promise<WorkspaceDocumentsCommon> => {
  const named = common.chrome.url.searchParams.get("document");
  const [documentCounts, opened] = await Promise.all([
    gridsService.document.countByTemplate(common.base.id),
    named ? gridsService.document.getDocumentByShortId(named) : Promise.resolve(null),
  ]);
  const initialDocument = opened && belongs(opened) ? gridsService.document.summarizeDocument(opened) : null;
  const people = await gridsService.document.peopleNames([
    ...[...items, ...(initialDocument ? [initialDocument] : [])].map((each) => each.createdBy),
    ...alsoNamed,
  ]);
  return { documentCounts, initialDocument, people };
};

export const loadDocumentTemplateState = async (
  common: WorkspaceCommon,
  table: Table,
  template: DocumentTemplate,
): Promise<OkWorkspaceState | Extract<GridsWorkspaceState, { kind: "accessDenied" }>> => {
  const t = resolveWorkspaceMessages(common.params.locale);
  const level = await resolveBaseLevel(common.params.user, common.base.id);
  if (!gridsService.permission.hasAtLeast(level, "read")) {
    return { kind: "accessDenied", title: t.accessDenied, message: t.noDocumentTemplateAccess };
  }
  const canWriteTemplate = gridsService.permission.hasAtLeast(level, "write");
  const canManageTemplate = gridsService.permission.hasAtLeast(level, "admin");
  // The address names the search and the month the documents were issued in (`path=2026/11`, as the year and month
  // folders before named it); the screen always lists.
  const address = parseTemplateDocumentsState(common.chrome.url.searchParams);
  const timeZone = common.params.dateConfig?.timeZone;
  const updater = template.updatedBy ?? template.createdBy;
  const [initialBrowserPage, months, numberSeries] = await Promise.all([
    gridsService.document.browseDocumentsForTemplate({
      templateId: template.id,
      q: address.q,
      tags: [],
      path: address.path,
      limit: PUBLIC_DOCUMENT_PAGE_LIMIT,
      cursor: null,
      timeZone,
      mode: "list",
    }),
    gridsService.document.monthsForTemplate(template.id, timeZone),
    gridsService.document.numberSeriesForTemplates([template.id]),
  ]);
  // who changed the template last is named in the page's one people statement
  const shared = await documentsCommon(common, initialBrowserPage.items, (document) => document.templateId === template.id, [updater]);
  return okState(
    common,
    {
      kind: "documentTemplate",
      table,
      template: gridsService.document.summarizeTemplate(template),
      editableTemplate: canManageTemplate ? template : null,
      canWriteTemplate,
      canManageTemplate,
      initialRecordId: common.chrome.url.searchParams.get("record"),
      initialSearch: address.q,
      initialPath: address.path,
      initialBrowserPage,
      months,
      numberPreview: numberSeries.get(template.id)?.preview ?? null,
      updatedByName: (updater && shared.people[updater]) || null,
      ...shared,
    },
    [...common.chrome.titleBase, { title: t.documents }, { title: template.name }],
  );
};

export const loadDocumentsState = async (common: WorkspaceCommon): Promise<GridsWorkspaceState> => {
  const t = resolveWorkspaceMessages(common.params.locale);
  const level = await resolveBaseLevel(common.params.user, common.base.id);
  if (!gridsService.permission.hasAtLeast(level, "read")) {
    return { kind: "accessDenied", title: t.accessDenied, message: t.noDocumentTemplateAccess };
  }
  const catalog = parseDocumentCatalogUrlState(common.chrome.url.searchParams);
  // A folder link from before the one screen: a template's folder (and its year) is that template's tab, a workflow's
  // folder the list filtered by that workflow.
  const [folder, year] = catalog.path;
  if (folder?.startsWith("workflow:")) {
    const params = new URLSearchParams({ workflow: folder.slice("workflow:".length) });
    return { kind: "redirect", href: `${common.chrome.url.pathname}?${params}` };
  }
  if (folder) {
    const template = Object.values(common.catalog.documentTemplatesByTable)
      .flat()
      .find((each) => each.shortId === folder);
    const tableShortId = template && common.catalog.tableShortIds[template.tableId];
    if (template && tableShortId)
      return {
        kind: "redirect",
        href: `/app/grids/${common.base.shortId}/document/${tableShortId}/${template.shortId}${year ? `?path=${year}` : ""}`,
      };
  }
  const [initialBrowserPage, facets] = await Promise.all([
    gridsService.document.browseDocumentsForBase({
      baseId: common.base.id,
      q: catalog.q,
      mode: "list",
      path: [],
      filters: { workflowId: catalog.workflow, templateId: catalog.template, tableId: catalog.table, mediaType: catalog.mediaType },
      sort: catalog.sort,
      limit: PUBLIC_DOCUMENT_PAGE_LIMIT,
      timeZone: common.params.dateConfig?.timeZone,
    }),
    gridsService.document.catalogFacets(common.base.id),
  ]);
  const shared = await documentsCommon(common, initialBrowserPage.items, (document) => document.baseId === common.base.id);
  return okState(
    common,
    {
      kind: "documents",
      canWriteDocuments: gridsService.permission.hasAtLeast(level, "write"),
      initialCatalog: { ...catalog, view: "list", path: [] },
      facets,
      initialBrowserPage,
      ...shared,
    },
    [...common.chrome.titleBase, { title: t.documents }],
  );
};
