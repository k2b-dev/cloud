import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Avatar, Bar, Button, Canvas, Dialog, Empty, Menu, type MenuEntry, Notice, Pane, Tabs } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import type { PublicDslQueryPreviewResponse } from "../../../api/gql-public";
import type { PublicField as Field, PublicTable as Table, PublicView as View } from "../../../api/public-dto";
import type { DslQueryPreviewDiagnostic } from "../../../contracts";
import { formatIdentifierRef } from "../../../ref-syntax";
import type { WorkspaceRevision } from "../../../service/workspace-revision";
import { openViewSettingsDialog } from "../dialogs/ViewSettingsDialogs";
import GridsFrame, { LiveNotice } from "../frame/GridsFrame";
import { kindMark } from "../frame/kind-marks";
import { errorMessage } from "../utils/api-helpers";
import type { NavigationState } from "../workspace/navigation-catalog";
import { GqlSourceEditor } from "./GqlSourceEditor";
import { queryMessages } from "./messages";
import QueryEditorBox, { QueryFindings } from "./QueryEditorBox";
import QueryResults from "./QueryResults";
import QuerySaveDialog from "./QuerySaveDialog";
import { launchQueryAssistant } from "./query-assistant";
import { isWhole, type QueryResult } from "./query-result-model";
import { currentSourceForApi, type QueryWorkspaceCurrentSource, visibleFields, visibleViews } from "./query-workspace-model";

/** A saved query of the base: a view whose source groups or aggregates. */
export type SavedQuery = { id: string; tableId: string; name: string };

export type QueryScreenProps = {
  frame: NavigationState;
  revision?: WorkspaceRevision;
  baseId: string;
  baseName?: string;
  /** The base's saved queries, the tabs of the head. */
  savedQueries: SavedQuery[];
  /** The saved query open now, with whether this person may change it; without one the tab of a new query is open. */
  saved?: { table: Table; view: View; canEdit: boolean };
  /** The editor's text: the address's `q`, else the saved query's source. */
  initialQuery: string;
  initialCursor?: string | null;
  /** The result the server rendered: of the saved query, or of the address's `q`. */
  initialPreview?: PublicDslQueryPreviewResponse | null;
  /** The address of this tab without its search: the saved query's view, or the query of the base. */
  queryPath: string;
  currentSource?: QueryWorkspaceCurrentSource;
  tables: Table[];
  fieldsByTable: Record<string, Field[]>;
  viewsByTable: Record<string, View[]>;
};

type Source = { id: string; name: string; parent?: string; fields: Field[]; fromLine: string };
/** What the shown result ran: the saved view itself (its pages come from the view), or a text. */
type Run = { kind: "view" } | { kind: "text"; text: string };
type Shown = { result: QueryResult; source: string; run: Run; cursor: string | null; history: Array<string | null>; at: number | null };

/** A longer address is not kept: reload then starts with an empty query (the page says so). */
const MAX_SYNCED_QUERY_HREF_LENGTH = 16_384;
const REFERENCE_HREF = "/app/grids/help/grids-gql";

type QueryEditorSelection = Pick<HTMLTextAreaElement, "selectionEnd" | "selectionStart">;

export const insertTextAtEditorSelection = (
  source: string,
  text: string,
  editor: QueryEditorSelection | null,
): { caret: number; value: string } => {
  const start = editor?.selectionStart ?? source.length;
  const end = editor?.selectionEnd ?? start;
  return { caret: start + text.length, value: `${source.slice(0, start)}${text}${source.slice(end)}` };
};

export const replaceOrPrependSourceClause = (source: string, fromLine: string) => {
  if (!source.trim()) return fromLine;
  const lines = source.split(/\r\n|\r|\n/);
  const index = lines.findIndex((line) => /^\s*from\s+(?:table|view)\b/i.test(line));
  if (index < 0) return `${fromLine}\n${source}`;
  lines[index] = fromLine;
  return lines.join("\n");
};

const queryHref = (path: string, query: string, cursor?: string | null) => {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query);
  if (cursor) params.set("cursor", cursor);
  const search = params.toString();
  return `${path}${search ? `?${search}` : ""}`;
};
const safeQueryHref = (path: string, query: string, cursor?: string | null) => {
  const href = queryHref(path, query, cursor);
  return href.length <= MAX_SYNCED_QUERY_HREF_LENGTH ? href : path;
};

const isAbortError = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

/**
 * The query of a base on v2 (mockup `cloud-dev/w4-grids-rest` v3, section `p-query`), one screen for a new query and
 * the saved ones: the saved queries are the tabs of the head (a dot says "not saved"), "Neue Abfrage" the last. A
 * saved query opens to read: its source in one calm line, what came and how fresh, then the result with one data
 * figure. "Bearbeiten" opens the editor over the result (on the phone in a sheet); "Ausführen" or ⌘↵ runs it, and the
 * last result stays, faded, until the run is done. What is open, the changed text and the page stay in the address,
 * so reload and back show the same. The body is the mockup's markup and CSS (`styles/query.port.css`) in one `Canvas`;
 * the editor inside it stays the app's own.
 */
export default function QueryScreen(props: QueryScreenProps) {
  const locale = useLocale();
  const t = () => queryMessages.resolve([locale()]).t;
  const base = encodeURIComponent(props.baseId);
  const savedSource = () => props.saved?.view.source ?? "";
  const [draft, setDraft] = createSignal(props.initialQuery);
  const dirty = () => (props.saved ? draft() !== savedSource() : draft().trim() !== "");
  const [editing, setEditing] = createSignal(!props.saved || props.initialQuery !== savedSource());
  const [sheet, setSheet] = createSignal(false);
  const initialShown = (): Shown | null => {
    const preview = props.initialPreview;
    if (!preview?.ok) return null;
    return {
      result: preview,
      // a saved query renders its own result first, also when the address keeps a changed text
      source: props.saved ? savedSource() : props.initialQuery,
      run: props.saved ? { kind: "view" } : { kind: "text", text: props.initialQuery },
      cursor: props.initialCursor ?? null,
      history: [],
      at: null,
    };
  };
  const [shown, setShown] = createSignal<Shown | null>(initialShown());
  // what the saved query shows as saved: Verwerfen returns to it
  let savedShown = props.saved ? initialShown() : null;
  const [diagnostics, setDiagnostics] = createSignal<DslQueryPreviewDiagnostic[]>(
    props.initialPreview && !props.initialPreview.ok ? props.initialPreview.diagnostics : [],
  );
  const [loading, setLoading] = createSignal(false);
  const [savingAsView, setSavingAsView] = createSignal(false);
  const apiSource = createMemo(() =>
    props.saved ? ({ kind: "table", tableId: props.saved.table.id } as const) : currentSourceForApi(props.currentSource),
  );
  let editor: HTMLTextAreaElement | undefined;

  const syncAddress = (cursor: string | null) =>
    window.history.replaceState(window.history.state, "", safeQueryHref(props.queryPath, dirty() ? draft() : "", cursor));
  const onInput = (next: string) => {
    if (next === draft()) return;
    setDraft(next);
    syncAddress(null);
  };

  const assistant = mutations.create({
    mutation: async () =>
      launchQueryAssistant({
        baseId: props.baseId,
        baseName: props.baseName,
        query: draft(),
        currentSource: props.currentSource,
        title: t().queryWithAi,
        prompt: t().queryAiPrompt,
      }),
    onSuccess: (result) => {
      if (result) window.location.assign(result.href);
    },
  });

  let runToken = 0;
  let runAbort: AbortController | undefined;
  onCleanup(() => {
    runToken++;
    runAbort?.abort();
  });
  /** Runs a text (or the saved view) from a cursor on; the shown result stays until the answer is there. */
  const load = async (run: Run, cursor: string | null, history: Array<string | null>): Promise<boolean> => {
    const token = ++runToken;
    runAbort?.abort();
    const abort = new AbortController();
    runAbort = abort;
    setLoading(true);
    try {
      const response =
        run.kind === "view" && props.saved
          ? await apiClient.gql["by-base"][":baseId"].views[":viewId"].execute.$post(
              {
                param: { baseId: props.baseId, viewId: props.saved.view.id },
                json: { pageSize: 100, ...(cursor ? { cursor } : {}), surface: "records-view" },
              },
              { init: { signal: abort.signal } },
            )
          : await apiClient.gql["by-base"][":baseId"].execute.$post(
              {
                param: { baseId: props.baseId },
                json: {
                  query: run.kind === "text" ? run.text : savedSource(),
                  pageSize: 100,
                  ...(cursor ? { cursor } : {}),
                  ...(apiSource() ? { currentSource: apiSource() } : {}),
                },
              },
              { init: { signal: abort.signal } },
            );
      if (!response.ok) throw new Error(await errorMessage(response, t().executeFailed));
      const data = (await response.json()) as PublicDslQueryPreviewResponse;
      if (token !== runToken) return false;
      if (!data.ok) {
        setDiagnostics(data.diagnostics);
        return false;
      }
      setDiagnostics([]);
      const next: Shown = { result: data, source: run.kind === "text" ? run.text : savedSource(), run, cursor, history, at: Date.now() };
      setShown(next);
      if (run.kind === "view") savedShown = next;
      syncAddress(cursor);
      return true;
    } catch (error) {
      if (isAbortError(error)) return false;
      if (token === runToken) setDiagnostics([{ message: error instanceof Error ? error.message : t().previewFailed }]);
      return false;
    } finally {
      if (token === runToken) {
        runAbort = undefined;
        setLoading(false);
      }
    }
  };

  /** Ausführen: the editor's text; the saved query unchanged runs as its view, with its pages. */
  const run = async () => {
    const text = draft();
    if (!text.trim()) return;
    const ok = await load(props.saved && !dirty() ? { kind: "view" } : { kind: "text", text }, null, []);
    if (ok) setSheet(false);
  };
  const nextPage = (cursor: string) => {
    const current = shown();
    if (current) void load(current.run, cursor, [...current.history, current.cursor]);
  };
  const previousPage = () => {
    const current = shown();
    if (!current || (current.history.length === 0 && !current.cursor)) return;
    void load(current.run, current.history.length > 0 ? (current.history.at(-1) ?? null) : null, current.history.slice(0, -1));
  };

  /** Verwerfen: a new query empties; a saved one returns to its source and its saved result. */
  const discard = () => {
    runToken++;
    runAbort?.abort();
    setLoading(false);
    setDiagnostics([]);
    setSheet(false);
    if (props.saved) {
      setDraft(savedSource());
      setShown(savedShown);
      setEditing(false);
    } else {
      setDraft("");
      setShown(null);
    }
    syncAddress(shown()?.cursor ?? null);
  };

  /** The view's source from the editor's text: the server compiles it, and its findings say why it cannot be one. */
  const draftView = async () => {
    const response = await apiClient.gql["by-base"][":baseId"]["compile-view"].$post({
      param: { baseId: props.baseId },
      json: {
        query: draft(),
        ...(props.saved ? { currentTableId: props.saved.table.id } : {}),
        ...(apiSource() ? { currentSource: apiSource() } : {}),
      },
    });
    if (!response.ok) throw new Error(await errorMessage(response, t().compileFailed));
    const compiled = await response.json();
    if (!compiled.ok)
      throw new Error(compiled.diagnostics.map((item: DslQueryPreviewDiagnostic) => item.message).join("\n") || t().saveViewFailed);
    return { tableId: compiled.tableId, source: compiled.source };
  };

  /** Speichern of a saved query: its source becomes the edited text, then the tab opens fresh. */
  const save = mutations.create<void, void>({
    mutation: async () => {
      const saved = props.saved;
      if (!saved) return;
      const compiled = await draftView();
      const response = await apiClient.views[":viewId"].$patch({ param: { viewId: saved.view.id }, json: { source: compiled.source } });
      if (!response.ok) throw new Error(await errorMessage(response, t().saveQueryFailed));
    },
    onSuccess: () => window.location.assign(props.queryPath),
  });

  const sources = createMemo<Source[]>(() =>
    props.tables
      .filter((table) => !table.deletedAt)
      .flatMap((table) => {
        const fields = visibleFields(props.fieldsByTable[table.id]);
        return [
          { id: `table:${table.id}`, name: table.name, fields, fromLine: `from table ${formatIdentifierRef(table.name)}` },
          ...visibleViews(props.viewsByTable[table.id]).map((view) => ({
            id: `view:${view.id}`,
            name: view.name,
            parent: table.name,
            fields,
            fromLine: `from view ${formatIdentifierRef(view.name)}`,
          })),
        ];
      }),
  );
  const insertAtCaret = (text: string) => {
    const field = editor;
    const insertion = insertTextAtEditorSelection(draft(), text, field ?? null);
    onInput(insertion.value);
    if (!field) return;
    requestAnimationFrame(() => {
      field.focus();
      field.setSelectionRange(insertion.caret, insertion.caret);
    });
  };

  /** Two starts for this base: rows of its first table, and a sum by month where it has an amount and a date. */
  const examples = (): Array<{ label: string; code: string }> => {
    const table = props.tables.find((each) => !each.deletedAt);
    if (!table) return [];
    const fields = props.fieldsByTable[table.id] ?? [];
    const amount = fields.find((field) => ["number", "percent", "decimal"].includes(field.type));
    const date = fields.find((field) => field.type === "date");
    const from = `from table ${formatIdentifierRef(table.name)}`;
    return [
      { label: t().rows, code: `${from}\nselect ${formatIdentifierRef(fields[0]?.name ?? "field")}\nlimit 20` },
      ...(amount && date
        ? [
            {
              label: t().grouped,
              code: `${from}\ngroup by ${formatIdentifierRef(date.name)} by month\naggregate sum(${formatIdentifierRef(amount.name)}) as total\nsort total desc`,
            },
          ]
        : []),
    ];
  };

  const resultMark = () => {
    const tableId = shown()?.result.columns.find((column) => column.tableId)?.tableId ?? props.saved?.table.id;
    return kindMark("table", props.tables.find((each) => each.id === tableId)?.icon);
  };
  const resultCount = () => {
    const current = shown()?.result;
    return current && isWhole(current) ? (current.page?.returned ?? current.rows.length) : undefined;
  };

  const viewHref = (query: SavedQuery) =>
    `/app/grids/${base}/table/${encodeURIComponent(query.tableId)}/view/${encodeURIComponent(query.id)}`;
  const tabs = () => [
    ...props.savedQueries.map((query) => {
      const current = props.saved?.view.id === query.id;
      return {
        label: query.name,
        href: viewHref(query),
        current,
        // k2b-ui gap: a tab has no "not saved" dot; the dot stands in its count
        count: current ? (dirty() ? t().unsavedMark : resultCount()) : undefined,
      };
    }),
    {
      label: t().newQuery,
      icon: "plus",
      href: `/app/grids/${base}/query`,
      current: !props.saved,
      count: !props.saved && dirty() ? t().unsavedMark : undefined,
    },
  ];

  const sourceMenu = (): MenuEntry[] => [
    {
      title: t().sources,
      items: sources().map((source) => ({
        label: source.name,
        meta: source.parent ? t().viewOf({ table: source.parent }) : t().tableKind,
        items: [
          { label: t().useAsSource, icon: "database", onClick: () => onInput(replaceOrPrependSourceClause(draft(), source.fromLine)) },
          ...(source.fields.length
            ? [
                {
                  title: t().insertField,
                  items: source.fields.map((field) => ({
                    label: field.name,
                    meta: field.type,
                    onClick: () => insertAtCaret(formatIdentifierRef(field.name)),
                  })),
                },
              ]
            : []),
        ],
      })),
    },
    ...(examples().length
      ? [{ title: t().examples, items: examples().map((example) => ({ label: example.label, onClick: () => onInput(example.code) })) }]
      : []),
  ];
  const more = (): MenuEntry[] => [
    { label: t().queryWithAi, icon: "sparkles", onClick: () => assistant.mutate(undefined) },
    ...(props.saved && editing() ? [{ label: t().saveAsNewView, icon: "bookmark-plus", onClick: () => setSavingAsView(true) }] : []),
    ...(props.saved?.canEdit
      ? [
          {
            label: t().viewSettings,
            icon: "settings",
            onClick: () => {
              const saved = props.saved!;
              openViewSettingsDialog({
                baseId: props.baseId,
                tableId: saved.table.id,
                viewId: saved.view.id,
                tableName: saved.table.name,
                initialView: saved.view,
                fields: props.fieldsByTable[saved.table.id] ?? [],
                onSaved: () => window.location.reload(),
              });
            },
          },
        ]
      : []),
    { label: t().referenceLabel, icon: "help", href: REFERENCE_HREF },
  ];

  // the editor in its box with line numbers, what the run found at its line and how to run it; it stands over the
  // result, or in the phone's sheet
  const editorBox = () => (
    <QueryEditorBox
      editor={
        <GqlSourceEditor
          baseId={props.baseId}
          currentSource={apiSource()}
          value={draft}
          onValueChange={onInput}
          onSubmit={() => void run()}
          textareaRef={(element) => (editor = element)}
          restoreExpansionOnBackspace={false}
          variant="embedded"
          lineNumbers
          lines={Math.min(12, Math.max(3, draft().split("\n").length))}
          markedLine={diagnostics()[0]?.line}
          aria-label={t().gqlQueryLabel}
        />
      }
      sources={<Menu icon="database" label={t().sources} items={sourceMenu()} />}
      diagnostics={diagnostics()}
      helpHref={REFERENCE_HREF}
    />
  );
  const inline = () => editing() && !sheet();
  /** Bearbeiten: the editor opens over the result (on the phone in its sheet) and takes the focus, so typing goes on. */
  const openEditor = () => {
    if (window.matchMedia("(max-width: 600px)").matches) setSheet(true);
    else setEditing(true);
    requestAnimationFrame(() => editor?.focus());
  };

  return (
    <GridsFrame
      state={props.frame}
      activeKeys={props.saved ? [`table:${props.saved.table.id}`, `view:${props.saved.view.id}`] : []}
      revision={props.revision}
      head={
        <Bar
          start={<Tabs label={t().savedQueries} items={tabs()} />}
          end={
            <Show
              when={editing()}
              fallback={
                <>
                  <Menu items={more()} />
                  <Button icon="pencil" onClick={openEditor}>
                    {t().edit}
                  </Button>
                </>
              }
            >
              <Menu items={more()} />
              <Button disabled={!dirty() && !props.saved} onClick={discard}>
                {t().discard}
              </Button>
              <Show
                when={props.saved}
                fallback={
                  <Button icon="bookmark-plus" disabled={!draft().trim()} onClick={() => setSavingAsView(true)}>
                    {t().saveAsView}
                  </Button>
                }
              >
                <Show when={props.saved?.canEdit}>
                  <Button icon="device-floppy" disabled={!dirty()} busy={save.loading()} onClick={() => void save.mutate(undefined)}>
                    {t().save}
                  </Button>
                </Show>
              </Show>
              {/* one primary per page: the frame's new query is it (head rule 29.11.), so running is the head's plain button */}
              <Button icon="player-play" disabled={!draft().trim()} busy={loading()} onClick={() => void run()}>
                {t().run}
              </Button>
            </Show>
          }
        />
      }
      // The head keeps what is its own (head rule 29.11.): the saved queries as tabs and the controls of the open query.
      // The place's main action, a new query, is no head button: it is the frame's primary, at the top of the sidebar
      // and floating on the phone.
      primary={() => ({ label: t().newQuery, icon: "plus", href: `/app/grids/${base}/query` })}
    >
      <Pane label={t().query} scrollKey={`grids-query-${props.saved?.view.id ?? "new"}`}>
        <LiveNotice />
        <Show when={queryHref(props.queryPath, draft()).length > MAX_SYNCED_QUERY_HREF_LENGTH}>
          <Notice tone="warn">{t().queryTooLong}</Notice>
        </Show>
        <Show when={assistant.error()}>{(error) => <Notice tone="bad">{error().message}</Notice>}</Show>
        <Show when={save.error()}>{(error) => <Notice tone="bad">{error().message}</Notice>}</Show>
        {/* The body is the approved mockup's markup and CSS ported nearly 1:1 (cloud-dev/w4-grids-rest v3, p-query;
            styles in styles/query.port.css). @k2b/ui gives the frame, the head, the controls and the tokens. */}
        <Canvas label={t().query} height="fill">
          <div class="gq-query" data-editing={inline() ? "" : undefined}>
            <Show when={inline()}>{editorBox()}</Show>
            {/* a run that failed while the editor is closed says why, with the way back into the editor */}
            <Show when={!inline() && !sheet() && diagnostics().length > 0}>
              <div class="gq-qfail">
                <QueryFindings diagnostics={diagnostics()} />
                <Button variant="text" icon="pencil" onClick={openEditor}>
                  {t().edit}
                </Button>
              </div>
            </Show>
            <Show
              when={shown()}
              fallback={
                <Show when={diagnostics().length === 0}>
                  {/* one sentence and one way forward: the base's first example, written into the editor */}
                  <Empty
                    icon="code"
                    text={loading() ? t().runningQuery : t().writeQuery}
                    action={(() => {
                      const example = examples()[0];
                      return !loading() && example
                        ? { label: t().examples, icon: "wand", onClick: () => onInput(example.code) }
                        : undefined;
                    })()}
                  />
                </Show>
              }
            >
              {(current) => (
                <QueryResults
                  result={current().result}
                  source={current().source}
                  mark={resultMark()}
                  baseId={props.baseId}
                  fieldsByTable={props.fieldsByTable}
                  loading={loading()}
                  stale={inline() && current().source !== draft()}
                  ranAt={current().at}
                  face={(name) => <Avatar name={name} decorative />}
                  empty={<Empty icon="table-off" text={t().noMatchingRows} />}
                  pages={(next) => {
                    const back = current().history.length > 0 || current().cursor !== null;
                    return (
                      <Show when={back || next}>
                        <div class="gq-pages">
                          <Button icon="chevron-left" disabled={!back} busy={loading()} onClick={previousPage}>
                            {current().history.length === 0 ? t().firstPage : t().previous}
                          </Button>
                          <Button icon="chevron-right" disabled={!next} busy={loading()} onClick={() => next && nextPage(next)}>
                            {t().next}
                          </Button>
                        </div>
                      </Show>
                    );
                  }}
                />
              )}
            </Show>
          </div>
        </Canvas>
      </Pane>
      <Dialog
        title={t().editQuery}
        open={sheet()}
        onOpenChange={setSheet}
        foot={
          <>
            <Button onClick={discard}>{t().discard}</Button>
            <Button variant="primary" icon="player-play" disabled={!draft().trim()} busy={loading()} onClick={() => void run()}>
              {t().run}
            </Button>
          </>
        }
      >
        <Show when={sheet()}>
          <Canvas label={t().gqlQueryLabel}>
            <div class="gq-query gq-insheet">{editorBox()}</div>
          </Canvas>
        </Show>
      </Dialog>
      <QuerySaveDialog
        open={savingAsView()}
        onOpenChange={setSavingAsView}
        draft={draftView}
        onSaved={(view) => window.location.assign(`/app/grids/${props.baseId}/table/${view.tableId}/view/${view.id}`)}
      />
    </GridsFrame>
  );
}
