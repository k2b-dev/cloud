import { refreshCurrentPath } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui";
import { type MenuEntry, type MenuItem, type NavGroup, type NavItem, useToast } from "@k2b/ui/v2";
import { type Accessor, createMemo, createSignal } from "solid-js";
import { navigationReferenceKey } from "../../../navigation-contracts";
import { recordCountLabel } from "../../../record-count-cap";
import { openDocumentTemplateEditorDialog } from "../dialogs/DocumentTemplateEditorDialog";
import { createForm, openFormEditorDialog } from "../forms/FormsManager";
import { openFormModal } from "../records/FormSubmitModal";
import { createBaseSettings } from "../sidebar/base-settings";
import { createCustomAppAction } from "../sidebar/create-custom-app";
import { createTableAction } from "../sidebar/create-table";
import { createWorkflowAction } from "../sidebar/create-workflow";
import { type NavigationResource, type NavigationState, navigationResources } from "../workspace/navigation-catalog";
import { workspaceLiveStatus } from "../workspace/workspace-live-state";
import { analysisOf, placeGroups } from "./base-places";
import { frameMessages } from "./messages";

/** v2 names Tabler icons without the `ti ti-` classes v1 stores. */
export const v2Icon = (value: string | null | undefined, fallback: string) => (value ? value.replace(/^ti ti-/, "") : fallback);

/**
 * How many places a group of the sidebar shows before its "N weitere": what one desktop sidebar shows without
 * scrolling at 900 px height. There its places have 826 px (from the base's heading to the sidebar's end), and each
 * row or heading takes 36 (32 and a gap of 4): 23 rows. A base with one long group, one short one (a heading and a
 * place) and "Auswertung" (a heading, the queries, the documents and two workflows) needs 11 of them for the
 * overview, the headings, the other places and "N weitere"; 12 remain for the long group.
 */
export const NAV_GROUP_LIMIT = 12;
/**
 * How many more places one "N weitere" shows: the list stays bounded after a press too. Showing the whole rest of a
 * base with a thousand tables at once blocked WebKit for more than 10 s (#4772); a page of 100 is the paging of the
 * base home (#4775) and of every v2 list.
 */
export const NAV_GROUP_PAGE = 100;

export type GridsNav = {
  /** The sidebar's places: the base with its overview, its groups and "Auswertung". */
  groups: Accessor<NavGroup[]>;
  /** The same places for the phone's menu, where the base's group also holds `baseWays`. */
  menuGroups: Accessor<NavGroup[]>;
  /** Edit mode and the settings: the base's ways beyond its places, for a "…". */
  ways: Accessor<MenuItem[]>;
  /** What the base switcher holds after the bases: what can be created here, every place by kind, and `ways`. */
  baseWays: Accessor<MenuEntry[]>;
  /** What can be created here, for a "New" menu beside the sidebar; empty outside edit mode. */
  create: Accessor<MenuItem[]>;
  /** Opens a form of the sidebar to fill it out. */
  fillOut: (formId: string) => void;
  /** Opens a form's editor; `undefined` when this person may not edit it here. */
  editForm: (formId: string) => (() => void) | undefined;
};

/**
 * The places of a base for a v2 sidebar and the phone's menu, as short as the mockup (`cloud-dev/w4-grids-home` v3,
 * `p-home`): the base with its overview, the places in the base's own groups (or by kind) with their counts, and
 * "Auswertung" with the queries, the documents and each workflow. The base switcher at the top of the sidebar
 * (`GridsFrame`) switches bases and holds `baseWays`: what can be created (in edit mode), every place by kind, edit mode
 * and the settings; links keep `?edit=true` in edit mode.
 */
export function createGridsNav(state: NavigationState): GridsNav {
  const locale = useLocale();
  const t = () => frameMessages.resolve([locale()]).t;
  const toast = useToast();
  const base = state.base.id;
  const edit = state.adminModeRequested;
  const href = (path = "") => `/app/grids/${base}${path}${edit ? "?edit=true" : ""}`;
  const resources = navigationResources(base, state.catalog, edit);
  const active = state.route.activeKey;
  const failed = (message: string) => (error: unknown) =>
    toast(error instanceof Error && error.message ? error.message : message, { status: "bad" });

  const createTable = createTableAction({ baseId: base });
  const createApp = createCustomAppAction({ baseId: base });
  const createWorkflow = createWorkflowAction({ baseId: base, tables: state.catalog.tables, fieldsByTable: state.catalog.fieldsByTable });
  const settings = createBaseSettings({ base: state.base, navigationResources: navigationResources(base, state.catalog) });

  const formOf = (id: string) => state.catalog.sidebarForms.find((entry) => entry.form.id === id);
  const fillOut = (id: string) => {
    const entry = formOf(id);
    if (!entry) return;
    void openFormModal(entry.form, state.catalog.fieldsByTable[entry.table.id] ?? [], {
      onSubmitted: refreshCurrentPath,
      dateConfig: state.dateConfig,
    }).catch(failed(t().openFormFailed));
  };
  const editForm = (id: string) => {
    const entry = formOf(id);
    if (!entry) return;
    void openFormEditorDialog({
      form: entry.form,
      tableFields: state.catalog.fieldsByTable[entry.table.id] ?? [],
      onSaved: refreshCurrentPath,
      onDelete: () => void refreshCurrentPath(),
    }).catch(failed(t().openFormFailed));
  };

  const place = (resource: NavigationResource, nested = false): NavItem => {
    const status = resource.status === "disabled" ? t().off : resource.status === "draft" ? t().draft : undefined;
    const common = {
      label: resource.name,
      icon: v2Icon(resource.icon, "table"),
      current: active === navigationReferenceKey(resource),
      nested,
    };
    if (resource.type === "form") {
      const editable = edit && state.catalog.tableLevels[formOf(resource.id)?.table.id ?? ""] === "admin";
      return {
        ...common,
        onClick: () => fillOut(resource.id),
        ...(editable ? { menu: [{ label: t().editForm, icon: "pencil", onClick: () => editForm(resource.id) }] } : {}),
      };
    }
    return {
      ...common,
      href: resource.href,
      ...(status ? { count: status } : {}),
      // a table counts its records, as the base home does
      ...(resource.type === "table" && state.catalog.recordCounts?.[resource.id] !== undefined
        ? { count: recordCountLabel(state.catalog.recordCounts[resource.id] ?? 0, locale()) }
        : {}),
      ...(resource.type === "customApp" && common.current
        ? {
            menu: [
              {
                label: t().settingsFor({ name: resource.name }),
                icon: "settings",
                href: `/app/grids/${base}/apps/${resource.id}?edit=true&settings=app`,
              },
            ],
          }
        : {}),
    };
  };

  const eligible = (kind: "view" | "form" | "documentTemplate") =>
    state.catalog.tables.filter((table) => state.catalog.tableLevels[table.id] === "admin" && (kind !== "form" || table.kind === "stored"));
  const tableChoice = (kind: "view" | "form" | "documentTemplate", run: (tableId: string) => Promise<unknown>): MenuItem[] =>
    eligible(kind).map((table) => ({
      label: table.name,
      icon: v2Icon(table.icon, "table"),
      onClick: () => void run(table.id).catch(failed(t().createFailed)),
    }));
  const createView = async (tableId: string) =>
    window.location.assign(`/app/grids/${base}/table/${tableId}/query?q=${encodeURIComponent(`from table {${tableId}}`)}&edit=true`);
  const createFormIn = async (tableId: string) => {
    const fields = state.catalog.fieldsByTable[tableId] ?? [];
    const form = await createForm({ tableId, fields }, locale());
    if (!form) return;
    await openFormEditorDialog({ form, tableFields: fields, justCreated: true });
    window.location.reload();
  };
  const createTemplateIn = async (tableId: string) => {
    const table = state.catalog.tables.find((each) => each.id === tableId);
    if (!table) return;
    await openDocumentTemplateEditorDialog({
      baseId: base,
      tableId,
      tableName: table.name,
      onSaved: (template) => window.location.assign(`/app/grids/${base}/document/${tableId}/${template.id}?edit=true`),
    });
  };

  const create = createMemo((): MenuItem[] => {
    // without access nothing can be created, so "Neu" leaves with the places it would add to
    if (workspaceLiveStatus().revoked || !edit || (!state.canCreateTables && !state.canManageBase)) return [];
    const entries: MenuItem[] = [];
    if (state.canCreateTables)
      entries.push({ label: t().newTable, icon: "table", onClick: () => void createTable().catch(failed(t().createFailed)) });
    if (eligible("view").length) entries.push({ label: t().newView, icon: "table-spark", items: tableChoice("view", createView) });
    if (eligible("form").length) entries.push({ label: t().newForm, icon: "forms", items: tableChoice("form", createFormIn) });
    if (eligible("documentTemplate").length)
      entries.push({ label: t().newDocumentTemplate, icon: "file-type-pdf", items: tableChoice("documentTemplate", createTemplateIn) });
    if (state.canManageBase) {
      entries.push({ label: t().newWorkflow, icon: "route", onClick: () => void createWorkflow().catch(failed(t().createFailed)) });
      entries.push({ label: t().newApp, icon: "app-window", onClick: () => void createApp().catch(failed(t().createFailed)) });
    }
    return entries;
  });

  /**
   * The base's ways beyond its places: edit mode and the settings. They stand in the base switcher of the sidebar
   * (and the base's group of the phone's menu) and in the home's "…", not at the sidebar's foot (mockup `p-home`).
   */
  const ways = createMemo((): MenuItem[] => [
    ...(state.canUseEditMode
      ? [{ label: edit ? t().doneEditing : t().editMode, icon: edit ? "check" : "pencil", href: state.editModeToggleHref }]
      : []),
    ...(state.canManageBase ? [{ label: t().settings, icon: "settings", onClick: () => void settings.showSettings() }] : []),
  ]);

  const baseWays = createMemo((): MenuEntry[] => [
    ...(create().length ? [{ label: t().newIn({ name: state.base.name }), icon: "plus", items: create() }] : []),
    { label: t().allResources, icon: "category", href: `/app/grids/${base}?tab=resources${edit ? "&edit=true" : ""}` },
    ...ways(),
  ]);

  // how many pages of places each long group shows beyond its first; the server and the first render show none
  const [opened, setOpened] = createSignal<ReadonlyMap<string, number>>(new Map());
  /** Shows the next page of a group and moves the focus from its "N weitere" to the first place that came into view. */
  const open = (key: string, first: NavItem) => {
    const from = document.activeElement;
    const nav = (from instanceof Element ? from.closest("[data-k2-part=Nav]") : null) ?? document.querySelector("[data-k2-part=Nav]");
    setOpened((pages) => new Map(pages).set(key, (pages.get(key) ?? 0) + 1));
    // the row of "N weitere" made way for the places: the first of them takes the focus it had
    const isFirst = (entry: Element) =>
      first.href !== undefined ? entry.getAttribute("href") === first.href : !!entry.textContent?.startsWith(first.label);
    queueMicrotask(() => [...(nav?.querySelectorAll<HTMLElement>("[data-k2-part='Nav.Item']") ?? [])].find(isFirst)?.focus());
  };
  /**
   * A group's places up to `NAV_GROUP_LIMIT`, the open one wherever it stands, and a quiet "N weitere" that shows the
   * rest in place: the sidebar of a base with a thousand tables stays as long as one screen of it, and "Alle
   * Ressourcen" in the base switcher still lists everything. A place is its row with the rows of its views.
   */
  const bounded = (key: string, units: { items: NavItem[]; current: boolean }[]): NavItem[] => {
    const limit = NAV_GROUP_LIMIT + (opened().get(key) ?? 0) * NAV_GROUP_PAGE;
    const shown = units.filter((unit, index) => index < limit || unit.current);
    const first = units.find((unit, index) => index >= limit && !unit.current)?.items[0];
    // one hidden place takes the row its "1 weitere" would take
    if (!first || units.length - shown.length < 2) return units.flatMap((unit) => unit.items);
    const more: NavItem = {
      label: t().morePlaces({ formatted: (units.length - shown.length).toLocaleString(locale()) }),
      icon: "dots",
      onClick: () => open(key, first),
    };
    return [...shown.flatMap((unit) => unit.items), more];
  };

  const groups = createMemo((): NavGroup[] => {
    if (workspaceLiveStatus().revoked) return [];
    // the base at the top, with its overview. The switcher (GridsFrame) names the base and holds its other ways; it
    // stands over this group's heading, an empty line that keeps its room whatever the base is called
    const head: NavGroup = {
      label: " ",
      items: [{ label: t().overview, icon: "layout-dashboard", href: href(), current: state.route.kind === "overview" }],
    };
    // the places in the base's own groups (or by kind), each once; queries, documents and workflows under "Auswertung"
    const kindLabel = { table: t().tables, form: t().forms, customApp: t().apps };
    // a table's views are its tabs: they stand one level in only while the table or one of them is open
    const viewsOf = (table: NavigationResource) =>
      table.type === "table" && state.route.activeTableId === table.id
        ? resources.filter((each) => each.type === "view" && state.catalog.viewsByTable[table.id]?.some((view) => view.id === each.id))
        : [];
    const places: NavGroup[] = placeGroups(state, resources).map((group) => ({
      label: group.name ?? (group.kind ? kindLabel[group.kind] : ""),
      items: bounded(
        `group:${group.key}`,
        group.places.map((resource) => ({
          items: [place(resource), ...viewsOf(resource).map((view) => place(view, true))],
          // a table holds the open place while one of its views is open
          current: active === navigationReferenceKey(resource) || (resource.type === "table" && state.route.activeTableId === resource.id),
        })),
      ),
    }));
    const analysis = analysisOf(state, resources);
    const evaluation: NavItem[] = [
      ...(analysis.queries
        ? [
            {
              label: t().queries,
              icon: "code",
              href: `/app/grids/${base}/query`,
              current: state.route.kind === "query",
              ...(analysis.queries.count ? { count: analysis.queries.count } : {}),
            },
          ]
        : []),
      ...(analysis.documents
        ? [
            {
              label: t().documents,
              icon: "file-type-pdf",
              href: href("/documents"),
              current: active === "documentTemplate:all",
              ...(state.catalog.documentCount !== undefined ? { count: recordCountLabel(state.catalog.documentCount, locale()) } : {}),
            },
          ]
        : []),
      ...analysis.workflows.map((resource) => place(resource)),
    ];
    const analysisItems = bounded(
      "analysis",
      evaluation.map((item) => ({ items: [item], current: !!item.current })),
    );
    return [head, ...places, ...(analysisItems.length ? [{ label: t().analysis, items: analysisItems }] : [])];
  });

  // the phone's menu names the base's section and lists its deeds after its entries (a submenu stays out; New floats
  // there)
  const menuGroups = createMemo((): NavGroup[] => {
    const [head, ...rest] = groups();
    return head ? [{ ...head, label: state.base.name, action: { label: t().switchBasePurpose, items: baseWays() } }, ...rest] : [];
  });

  const editableForm = (id: string) => edit && state.catalog.tableLevels[formOf(id)?.table.id ?? ""] === "admin";
  return {
    groups,
    menuGroups,
    ways,
    baseWays,
    create,
    fillOut,
    editForm: (id) => (editableForm(id) ? () => editForm(id) : undefined),
  };
}
