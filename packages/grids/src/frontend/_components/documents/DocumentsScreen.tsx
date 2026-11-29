import { type LinkNavigateEvent, refreshCurrentPath } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { query as queries } from "@k2b/stdlib/solid";
import { Bar, Button, Canvas, Empty, Failed, FilterBar, ListOrder, Menu, type MenuEntry, Notice, Pane, Tabs, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import { PUBLIC_DOCUMENT_PAGE_LIMIT, type PublicDocumentCatalogFacets } from "../../../api/document-public-contracts";
import type { PublicTable } from "../../../api/public-dto";
import { recordCountLabel } from "../../../record-count-cap";
import type { WorkspaceRevision } from "../../../service/workspace-revision";
import { openDocumentTemplateEditorDialog } from "../dialogs/TableAdminDialogs";
import GridsFrame, { LiveNotice } from "../frame/GridsFrame";
import { errorMessage } from "../utils/api-helpers";
import type { NavigationState } from "../workspace/navigation-catalog";
import DocumentDetail from "./DocumentDetail";
import { openDocumentGenerateDialog } from "./DocumentGenerateDialog";
import { DEFAULT_DOCUMENT_CATALOG_STATE, type DocumentCatalogState } from "./document-catalog-url-state";
import { downloadPdfResponse } from "./document-download";
import { DocumentCount, DocumentRow, SearchStatement, TemplateLine, ToolLine } from "./document-drawing";
import { documentAmount, documentStateOf, documentTypeColor, documentWhen } from "./document-row";
import { requestDocumentDownload } from "./document-transfer-client";
import { documentFileIcon } from "./document-workspace-utils";
import { catalogOf, type DocumentsListState, documentsQuery, listStateOf } from "./documents-query";
import { documentMessages } from "./messages";
import type {
  PublicDocument,
  PublicDocumentBrowseResponse,
  PublicDocumentTemplate,
  PublicDocumentTemplateSummary,
} from "./public-document-types";
import {
  type DocumentMonth,
  type TemplateDocumentsListState,
  templateDocumentsQuery,
  templateListStateOf,
  templateStateOf,
} from "./template-documents-query";
import { parseTemplateDocumentsState, type TemplateDocumentsState, templateDocumentsHref } from "./template-documents-state";

type PermissionLevel = "none" | "read" | "write" | "admin";

/** A template of the base as a tab: its public ids and name. */
export type DocumentsTemplateTab = { id: string; tableId: string; name: string };

/** "Alle": every document of the base, filtered, searched and sorted in the address. */
export type AllDocumentsScope = {
  kind: "all";
  canWriteDocuments: boolean;
  initialCatalog: DocumentCatalogState;
  facets: PublicDocumentCatalogFacets;
};

/** One template's tab: its documents, newest first, by the month they were issued in; generating is its one deed. */
export type TemplateDocumentsScope = {
  kind: "template";
  table: PublicTable;
  template: PublicDocumentTemplateSummary;
  editableTemplate: PublicDocumentTemplate | null;
  canWriteTemplate: boolean;
  /** A record the address names (`?record=`): generating starts with it. */
  initialRecordId: string | null;
  initialState: TemplateDocumentsState;
  months: DocumentMonth[];
  numberPreview: string | null;
  updatedByName: string | null;
};

export type DocumentsScreenProps = {
  frame: NavigationState;
  revision?: WorkspaceRevision;
  baseId: string;
  /** The base's templates this person may open, in the sidebar's order: one tab each. */
  templates: DocumentsTemplateTab[];
  /** Documents of the base in all and per template, for the tabs' counts. */
  counts: { total: number; templates: Record<string, number> };
  documentTemplateLevels: Record<string, PermissionLevel>;
  /** Workflows whose runs this viewer can open; other workflow origins are shown without a link. */
  linkableWorkflowIds: string[];
  initialBrowserPage: PublicDocumentBrowseResponse;
  /** The document the address opens (`?document=`). */
  initialDocument: PublicDocument | null;
  scope: AllDocumentsScope | TemplateDocumentsScope;
  dateConfig?: DateContext;
  /** "Now" as the server rendered the page (ISO): due dates read the same on both sides. */
  now: string;
};

/** About as many signs as a head's main button holds beside the tabs at 1024 px. */
const DEED_NAME_ROOM = 24;

/** A row names the file without its extension: the sign before it (or the tab) already says the type. */
const titleOf = (document: Pick<PublicDocument, "filename">) => document.filename.replace(/\.[a-z0-9]{2,5}$/i, "");

type ListSource = { kind: "all"; catalog: DocumentCatalogState } | { kind: "template"; q: string; path: string[] };

/**
 * The documents of a base on v2, one screen (mockup `cloud-dev/w4-grids-rest` v3, section `p-docs`): "Alle" and one
 * tab per template in the head, under it the template's line, the filter and the count, then the list beside the
 * open document with its tinted head, four facts and its first page. `/documents` is "Alle",
 * `/document/<table>/<template>` the template's tab, `?document=` the open one. The body is the mockup's markup and
 * CSS (`styles/documents.port.css`) in three Canvases; v2 gives the frame, the head, the columns and the controls.
 * The folders of before are gone into the tabs (a template's folder), the workflow filter (a workflow's) and the
 * issued filter (a year and month); their old links still open the same documents.
 */
export default function DocumentsScreen(props: DocumentsScreenProps) {
  const locale = useLocale();
  const t = () => documentMessages.resolve([locale()]).t;
  const root = `/app/grids/${encodeURIComponent(props.baseId)}`;
  // a screen shows one tab; another tab is another address
  const all = props.scope.kind === "all" ? props.scope : null;
  const tpl = props.scope.kind === "template" ? props.scope : null;
  const templateHref = (tab: DocumentsTemplateTab) => `${root}/document/${encodeURIComponent(tab.tableId)}/${encodeURIComponent(tab.id)}`;
  const pathname = tpl ? templateHref({ ...tpl.template, tableId: tpl.table.id }) : `${root}/documents`;

  // ── the address: the list's state and the open document ──
  const [catalog, setCatalog] = createSignal<DocumentCatalogState>(all?.initialCatalog ?? DEFAULT_DOCUMENT_CATALOG_STATE);
  const [templateState, setTemplateState] = createSignal<TemplateDocumentsState>(tpl?.initialState ?? { q: "", path: [], document: null });
  const [open, setOpen] = createSignal<PublicDocument | null>(props.initialDocument);
  // a document opened from this list in this page: closing it goes back in history, to the same place in the list
  let pushedOpen = false;

  const allQuery = createMemo(() =>
    documentsQuery(locale(), all?.facets ?? { workflows: [], templates: [], tables: [], mediaTypes: [] }, catalog()),
  );
  const tplQuery = createMemo(() => templateDocumentsQuery(locale(), tpl?.months ?? [], templateState().path, props.dateConfig));
  const href = (documentId: string | null, next?: { catalog?: DocumentCatalogState; template?: TemplateDocumentsState }) => {
    if (tpl) return templateDocumentsHref(pathname, { ...(next?.template ?? templateState()), document: documentId });
    const params = allQuery().serialize(listStateOf(allQuery(), next?.catalog ?? catalog()));
    if (documentId) params.set("document", documentId);
    const text = params.toString();
    return text ? `${pathname}?${text}` : pathname;
  };
  const source = (): ListSource =>
    tpl ? { kind: "template", q: templateState().q, path: templateState().path } : { kind: "all", catalog: catalog() };

  onMount(() => {
    const step = () => {
      const params = new URL(location.href).searchParams;
      pushedOpen = false;
      if (tpl) setTemplateState(parseTemplateDocumentsState(params));
      else setCatalog({ ...listCatalog(params), view: "list", path: [] });
      const id = params.get("document");
      setOpen(id ? (documents().find((each) => each.id === id) ?? (open()?.id === id ? open() : null)) : null);
      if (id && !open()) void fetchOpen(id);
    };
    addEventListener("popstate", step);
    onCleanup(() => removeEventListener("popstate", step));
  });
  const listCatalog = (params: URLSearchParams): DocumentCatalogState => catalogOf(allQuery().parse(params).state, catalog());
  /** A document the address names that is not in the loaded pages (Forward to it): its own request. */
  const fetchOpen = async (id: string) => {
    const response = await apiClient.documents[":documentId"].$get({ param: { documentId: id } });
    if (response.ok && new URL(location.href).searchParams.get("document") === id) setOpen((await response.json()) as PublicDocument);
  };

  /** A new state of the list replaces the address (the bar already wrote its step); the open document stays open. */
  const changeAll = (next: DocumentsListState) => {
    const state = { ...catalogOf(next, catalog()), view: "list" as const, path: [] };
    history.replaceState(history.state, "", href(open()?.id ?? null, { catalog: state }));
    setCatalog(state);
  };
  const changeTemplate = (next: TemplateDocumentsListState) => {
    const state = templateStateOf(next, templateState());
    history.replaceState(history.state, "", href(open()?.id ?? null, { template: state }));
    setTemplateState(state);
  };
  /** A search the address names (from the global search or an old link) is removed as its own step: Back brings it back. */
  const clearSearch = () => {
    history.pushState(history.state, "", location.href);
    const q = "";
    if (tpl)
      changeTemplate(
        tplQuery().set(templateListStateOf(tplQuery(), templateState()), "q", q) ?? templateListStateOf(tplQuery(), templateState()),
      );
    else changeAll(allQuery().set(listStateOf(allQuery(), catalog()), "q", q) ?? listStateOf(allQuery(), catalog()));
  };

  /** A row opens its document beside the list (on the phone as the page): one step in history. */
  const openDocument = (document: PublicDocument, event: LinkNavigateEvent) => {
    event.push(href(document.id), { scroll: "preserve" });
    pushedOpen = true;
    setOpen(document);
  };
  const closeDocument = (event: LinkNavigateEvent) => {
    if (pushedOpen) {
      // the step that opened it: Back brings the list back where it was scrolled
      event.event.preventDefault();
      history.back();
      return;
    }
    event.replaceWith(href(null), { scroll: "preserve" });
    setOpen(null);
  };

  // ── the pages of the list: 100 a page, "Weitere laden" under them ──
  const pages = queries.createInfinite<ListSource, PublicDocumentBrowseResponse, string>({
    source,
    isSameSource: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    initial: { source: source(), pages: [props.initialBrowserPage] },
    loadPage: async (each, { cursor, abortSignal }) => {
      const limit = String(PUBLIC_DOCUMENT_PAGE_LIMIT);
      const response =
        each.kind === "template"
          ? await apiClient.documents["by-template"][":templateId"].browse.$get(
              {
                param: { templateId: tpl!.template.id },
                query: { q: each.q, limit, cursor: cursor ?? "", mode: "list", path: each.path.join("/") },
              },
              { init: { signal: abortSignal } },
            )
          : await apiClient.documents["by-base"][":baseId"].browse.$get(
              {
                param: { baseId: props.baseId },
                query: {
                  limit,
                  cursor: cursor ?? "",
                  q: each.catalog.q,
                  mode: "list",
                  path: "",
                  sort: each.catalog.sort,
                  ...(each.catalog.workflow ? { workflow: each.catalog.workflow } : {}),
                  ...(each.catalog.template ? { template: each.catalog.template } : {}),
                  ...(each.catalog.table ? { table: each.catalog.table } : {}),
                  ...(each.catalog.mediaType ? { mediaType: each.catalog.mediaType } : {}),
                },
              },
              { init: { signal: abortSignal } },
            );
      if (!response.ok) throw new Error(await errorMessage(response, t().couldNotLoadDocuments));
      return response.json();
    },
    getNextCursor: (page) => (page.hasMore ? (page.cursor ?? undefined) : undefined),
  });
  const documents = () => pages.pages().flatMap((page) => page.items);
  const people = createMemo(() => Object.assign({}, ...pages.pages().map((page) => page.people ?? {})) as Record<string, string>);
  const personOf = (document: PublicDocument) => (document.createdBy ? people()[document.createdBy] : undefined);

  // ── what a document is and where it came from ──
  const templateNames = () => new Map(props.templates.map((tab) => [tab.id, tab.name]));
  const workflowNames = () => new Map((all?.facets.workflows ?? []).map((workflow) => [workflow.id, workflow.name]));
  const workflowOrigin = (document: PublicDocument) => {
    if (!document.workflowId || !document.workflowRunId) return undefined;
    return {
      name: workflowNames().get(document.workflowId) ?? document.workflowId,
      href: props.linkableWorkflowIds.includes(document.workflowId)
        ? `${root}/workflows/${encodeURIComponent(document.workflowId)}?run=${encodeURIComponent(document.workflowRunId)}`
        : null,
    };
  };
  const originName = (document: PublicDocument) =>
    (document.templateId
      ? (templateNames().get(document.templateId) ?? all?.facets.templates.find((each) => each.id === document.templateId)?.name)
      : undefined) ?? workflowOrigin(document)?.name;
  const canWrite = (document: PublicDocument) => {
    if (document.templateId === null) return all?.canWriteDocuments ?? false;
    const level = props.documentTemplateLevels[document.templateId] ?? (tpl?.canWriteTemplate ? "write" : "none");
    return level === "write" || level === "admin";
  };
  const dateConfig = () => ({ ...props.dateConfig, locale: locale() });

  // ── deeds ──
  const download = async (document: PublicDocument) => {
    const response = await requestDocumentDownload(document.id);
    await downloadPdfResponse(response, document.filename, locale());
  };
  const generate = (recordId: string | null = tpl?.initialRecordId ?? null, mode: "generate" | "generate-again" = "generate") => {
    if (!tpl) return;
    void openDocumentGenerateDialog({
      table: tpl.table,
      template: tpl.template,
      initialRecordId: recordId,
      mode,
      onGenerated: () => pages.refresh(),
    });
  };
  const editTemplate = (template: PublicDocumentTemplate) =>
    // k2b-ui gap: the template editor (Liquid source, preview, fields) stays its v1 dialog until it is rebuilt on v2.
    openDocumentTemplateEditorDialog({
      baseId: props.baseId,
      tableId: tpl!.table.id,
      tableName: tpl!.table.name,
      template,
      onSaved: () => refreshCurrentPath(),
    });

  // ── the head: the tabs, the search, "+ Filter" while no filter is set, "…", the one deed ──
  const count = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const tabs = () => [
    { label: t().allTab, count: props.counts.total, href: `${root}/documents`, current: !tpl },
    ...props.templates.map((tab) => ({
      label: tab.name,
      icon: "file-type-pdf",
      count: props.counts.templates[tab.id] ?? 0,
      href: templateHref(tab),
      current: tpl?.template.id === tab.id,
    })),
  ];
  const activeFilters = () =>
    tpl ? templateState().path.length > 0 : Boolean(catalog().workflow || catalog().template || catalog().table || catalog().mediaType);
  const searched = () => Boolean(tpl ? templateState().q : catalog().q);
  const writable = () => Boolean(tpl?.canWriteTemplate);
  /** The deed says what it makes ("+ Rechnung"); a template name too long for a button says "Dokument erzeugen". */
  const deedName = () => (tpl && tpl.template.name.length <= DEED_NAME_ROOM ? tpl.template.name : t().generateDocument);

  /**
   * "+ Filter" in the head while no filter is set: each field opens its values, and choosing one sets the filter in
   * the address (one step); its statement then stands in the line under the head, where it is changed or removed.
   * (k2b-ui gap: FilterBar's head mode, #4671, is not on this base; this menu stands in for its "+ Filter".)
   */
  const addFilter = (key: string, value: string) => {
    if (tpl) {
      const next = tplQuery().set(templateListStateOf(tplQuery(), templateState()), "path", value);
      if (!next) return;
      const state = templateStateOf(next, templateState());
      history.pushState(history.state, "", href(open()?.id ?? null, { template: state }));
      setTemplateState(state);
      return;
    }
    const field = key as "workflow" | "template" | "table" | "type";
    const next = allQuery().set(listStateOf(allQuery(), catalog()), field, value);
    if (!next) return;
    const state = { ...catalogOf(next, catalog()), view: "list" as const, path: [] };
    history.pushState(history.state, "", href(open()?.id ?? null, { catalog: state }));
    setCatalog(state);
  };
  const FILTER_ICONS: Record<string, string> = {
    workflow: "route",
    template: "template",
    table: "table",
    type: "file",
    path: "calendar-month",
  };
  const filterEntries = (): MenuEntry[] => {
    const fields: [string, { label: string; options?: readonly { value: string; label: string }[] }][] = Object.entries(
      tpl ? tplQuery().fields : allQuery().fields,
    ).map(([key, definition]) => [key, definition as { label: string; options?: readonly { value: string; label: string }[] }]);
    return fields
      .filter(([, definition]) => (definition.options?.length ?? 0) > 0)
      .map(([key, definition]) => ({
        label: definition.label,
        icon: FILTER_ICONS[key],
        items: [
          {
            title: "",
            items: (definition.options ?? []).map((option) => ({ label: option.label, value: option.value })),
            choice: "",
            onChoose: (value: string) => addFilter(key, value),
          },
        ],
      }));
  };

  // The head carries the list's tabs with their counts, "+ Filter" and "…": no search and no main action (head rule,
  // 29.11.): searching is the global search with the Grids scope, the main action is the frame's `primary` (the top
  // of the sidebar; on the phone the floating button).
  const head = () => (
    <Bar
      start={<Tabs label={t().documentTabs} items={tabs()} />}
      end={
        <>
          <Show when={!activeFilters() && filterEntries().length > 0}>
            <Menu icon="plus" items={filterEntries()}>
              {t().filter}
            </Menu>
          </Show>
          {/* the template's edit deed stands in this menu, not beside the template's line as the mockup draws it: the
              phone keeps the way to it, and the line under the head stays one row at 480 px */}
          <Menu
            label={t().moreActions}
            items={[
              ...(tpl?.editableTemplate
                ? [{ label: t().editTemplate, icon: "pencil", onClick: () => editTemplate(tpl.editableTemplate!) }]
                : []),
              { label: t().refresh, icon: "refresh", onClick: () => void pages.refresh() },
            ]}
          />
        </>
      }
    />
  );

  // ── the line under the head: where the template comes from, the filter's statements, the count, the order ──
  // The count line says real numbers, never the size of a page: the tab's count (read once for all tabs), and with a
  // search or filter how many match, as the first page states it (counted up to 10.000+ on the server).
  const total = () => (tpl ? (props.counts.templates[tpl.template.id] ?? 0) : props.counts.total);
  const narrowed = () => activeFilters() || searched();
  const matches = () => pages.pages()[0]?.matchCount ?? (pages.hasMore() ? undefined : documents().length);
  const label = (value: number) => {
    const shown = recordCountLabel(value, locale());
    return typeof shown === "number" ? count(shown) : shown;
  };
  const countLine = () => {
    const found = narrowed() ? matches() : undefined;
    if (found === undefined) return { shown: label(total()), words: t().documentsNoun({ count: total() }) };
    return { shown: label(found), words: t().ofTotal({ total: label(total()) }) };
  };
  /** What the phone's filter sheet shows: "48 Dokumente zeigen". */
  const results = () => {
    const found = matches() ?? total();
    return `${label(found)} ${t().documentsNoun({ count: found })}`;
  };
  const emptyText = () => {
    if (searched()) return t().noMatchingDocuments;
    if (activeFilters()) return t().noMatchingFilteredDocuments;
    return tpl ? t().noDocumentsOfTemplate({ name: tpl.template.name }) : t().noGeneratedDocuments;
  };
  const listLabel = () => tpl?.template.name ?? t().allDocuments;

  return (
    <GridsFrame
      state={props.frame}
      activeKeys={tpl ? [`table:${tpl.table.id}`, `document:${tpl.template.id}`] : []}
      revision={props.revision}
      // the open document needs room for its page; that room stays while none is open, so opening one moves nothing
      detail={440}
      detailEmpty={{ icon: "file-type-pdf", text: t().noDocumentOpen }}
      head={head()}
      // the place's main action, the same with a document open: New at the top of the sidebar, on the phone the
      // floating button; the open document's download stands in its own head
      primary={() => (writable() ? { label: deedName(), icon: "plus", onClick: () => generate() } : undefined)}
    >
      {/* the line under the head stands over both columns, as the mockup's; the list and the document split under it */}
      <Pane
        label={listLabel()}
        status={
          <Canvas label={t().documentsLine}>
            <ToolLine
              open={Boolean(open())}
              filtered={activeFilters()}
              fixedOrder={Boolean(tpl)}
              template={
                tpl ? (
                  <TemplateLine
                    title={[
                      t().fromTable({ table: tpl.table.name }),
                      ...(tpl.numberPreview ? [t().nextNumber({ number: tpl.numberPreview })] : []),
                      ...(tpl.updatedByName ? [t().changedBy({ name: tpl.updatedByName })] : []),
                    ].join(" · ")}
                    from={t().from}
                    table={tpl.table.name}
                    next={t().nextNumberShort}
                    number={tpl.numberPreview}
                    changed={tpl.updatedByName ? t().changedBy({ name: tpl.updatedByName }) : undefined}
                  />
                ) : undefined
              }
              search={
                searched() ? (
                  <SearchStatement
                    label={t().searchStatement}
                    q={tpl ? templateState().q : catalog().q}
                    remove={t().removeSearch}
                    onRemove={clearSearch}
                  />
                ) : undefined
              }
              filters={
                activeFilters() ? (
                  tpl ? (
                    <FilterBar
                      query={tplQuery()}
                      state={templateListStateOf(tplQuery(), templateState())}
                      onChange={changeTemplate}
                      icons={{ path: "calendar-month" }}
                      results={results()}
                    />
                  ) : (
                    <FilterBar
                      query={allQuery()}
                      state={listStateOf(allQuery(), catalog())}
                      onChange={changeAll}
                      icons={{ workflow: "route", template: "template", table: "table", type: "file" }}
                      results={results()}
                    />
                  )
                ) : undefined
              }
              count={<DocumentCount shown={countLine().shown} words={countLine().words} />}
              order={
                tpl ? (
                  <ListOrder query={tplQuery()} state={templateListStateOf(tplQuery(), templateState())} onChange={changeTemplate} />
                ) : (
                  <ListOrder query={allQuery()} state={listStateOf(allQuery(), catalog())} onChange={changeAll} />
                )
              }
            />
          </Canvas>
        }
      >
        <Pane.Split>
          {/* beside an open document the list keeps its column; with none open it takes the whole width (no half-empty
              page) and its rows keep their measure in the middle (`.gd-list`) */}
          <Pane
            label={listLabel()}
            width={open() ? { min: 320, default: 560 } : undefined}
            scrollKey={`grids-documents-${tpl?.template.id ?? "all"}`}
          >
            <Canvas label={t().documentList}>
              <div class="gd-docs gd-list">
                <LiveNotice />
                {/* a page that failed again while rows stand: the rows stay, the notice says it and offers the retry */}
                <Show when={pages.error() && documents().length > 0}>
                  <Notice
                    tone="bad"
                    title={t().couldNotLoadDocuments}
                    primary={{ label: t().retry, icon: "refresh", onClick: () => void pages.refresh() }}
                  >
                    {pages.error()?.message}
                  </Notice>
                </Show>
                <Show
                  when={!(pages.error() && documents().length === 0)}
                  fallback={<Failed text={pages.error()?.message ?? t().couldNotLoadDocuments} onRetry={() => void pages.refresh()} />}
                >
                  <Show
                    when={documents().length > 0}
                    fallback={
                      <Empty
                        icon="file-type-pdf"
                        text={emptyText()}
                        action={
                          writable() && !activeFilters() && !searched()
                            ? {
                                label: deedName() === tpl!.template.name ? t().createNamed({ name: deedName() }) : deedName(),
                                icon: "plus",
                                onClick: () => generate(),
                              }
                            : undefined
                        }
                      />
                    }
                  >
                    <ol class="gd-rows" aria-label={listLabel()}>
                      <For each={documents()}>
                        {(document) => (
                          <DocumentRow
                            number={document.number}
                            // an e-invoice names its recipient, as the mockup does; other documents their file
                            title={document.invoice?.buyer ?? titleOf(document)}
                            // "Alle" says where each came from; a template's tab already does
                            meta={[
                              ...(tpl ? [] : [originName(document)]),
                              personOf(document),
                              documentWhen(document.createdAt, dateConfig()),
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                            when={documentWhen(document.createdAt, dateConfig())}
                            icon={documentFileIcon(document)}
                            color={documentTypeColor(document)}
                            current={open()?.id === document.id}
                            href={href(document.id)}
                            onNavigate={(event) => openDocument(document, event)}
                            state={documentStateOf(document, locale(), { now: props.now, timeZone: props.dateConfig?.timeZone })}
                            amount={documentAmount(document.invoice, locale())}
                          />
                        )}
                      </For>
                    </ol>
                  </Show>
                  <Show when={pages.hasMore()}>
                    <div class="gd-more">
                      <Button icon="chevrons-down" busy={pages.loadingMore()} onClick={() => void pages.loadMore()}>
                        {t().moreDocuments}
                      </Button>
                    </div>
                  </Show>
                </Show>
              </div>
            </Canvas>
          </Pane>
          <Show when={open()} keyed>
            {(document) => (
              <DocumentDetail
                document={document}
                originName={originName(document)}
                workflowOrigin={workflowOrigin(document)}
                person={personOf(document)}
                canWrite={canWrite(document)}
                dateConfig={props.dateConfig}
                now={props.now}
                back={{
                  label: tpl ? (deedName() === tpl.template.name ? deedName() : t().documentTabs) : t().allTab,
                  href: href(null),
                  onNavigate: closeDocument,
                }}
                onDownload={download}
                onGenerateAgain={tpl ? (each) => generate(each.recordId, "generate-again") : undefined}
              />
            )}
          </Show>
        </Pane.Split>
      </Pane>
    </GridsFrame>
  );
}
