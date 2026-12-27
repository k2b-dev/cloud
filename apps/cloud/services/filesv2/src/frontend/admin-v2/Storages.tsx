import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { personColor } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  confirm,
  Dialog,
  Empty,
  Facts,
  Failed,
  HeadSearch,
  Icon,
  Illustration,
  Input,
  Menu,
  type MenuEntry,
  type NavProps,
  Pane,
  Table,
  Tabs,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import type {
  AdminBrowseResult,
  AdminEntry,
  AdminResult,
  ArchiveEntry,
  ArchivePage,
  FileEntry,
  InventoryEntry,
  InventoryState,
} from "../../contracts";
import AdminIssue from "../AdminIssue";
import { type AdminLocation, adminHref } from "../admin-location";
import { useAdminMessages } from "../admin-messages";
import { useFilesMessages } from "../messages";
import { useStateMessages } from "../state-messages";
import { downloadEntry, fullPath, storageActions } from "./actions";
import { fileMark, State } from "./drawing";
import { type AdminClock, initials, useAdminFormat } from "./format";
import { createMachines, type MachinesData } from "./Machines";
import { filesAdminMessages } from "./messages";
import { createStoragePages } from "./storage-pages";
import Versions from "./Versions";

export type StoragesData = {
  location: AdminLocation;
  result: AdminResult;
  archives: ArchivePage | null;
  browse: AdminBrowseResult | null;
  /** The machine storages, on their tab only. */
  machines?: MachinesData;
};

const STATE_TONE: Record<InventoryState, "quiet" | "warn" | "bad"> = {
  existing: "quiet",
  missing: "warn",
  unassigned: "warn",
  conflict: "bad",
  unknown: "warn",
  orphaned: "warn",
  retired: "quiet",
  legacy: "quiet",
};
const STATES = Object.keys(STATE_TONE) as InventoryState[];
const WAITING = ["not_configured", "auto_create_off", "posix_incomplete"] as const;

/**
 * Ablagen: the root's free space as the one figure, the exceptions as one line, the directories of people and groups,
 * the machine storages and the archive under tabs, a directory open beside the list, and the content of one
 * directory in place of the list. Ported from cloud-dev/files-admin-v2 v2 (screens 01–11).
 */
export default function Storages(props: StoragesData & { nav: NavProps; clock: AdminClock }) {
  const locale = useLocale();
  const t = () => filesAdminMessages.resolve([locale()]).t;
  const am = useAdminMessages();
  const fm = useFilesMessages();
  const s = useStateMessages();
  const f = useAdminFormat(() => props.clock);
  const toast = useToast();
  const actions = storageActions("");
  const location = () => props.location;
  const result = () => props.result;
  const href = (patch: Partial<AdminLocation>) => adminHref(location(), patch);
  const view = () => location().view;
  const { denied, directories, archivePages, entryPages, machinePages } = createStoragePages(props, () => t().failed);
  const rows = () => directories()?.rows() ?? [];
  const rowKey = (row: InventoryEntry) => (row.backend ? `${row.name}/${row.backend}` : row.name);
  const shownPath = (row: Pick<InventoryEntry, "backend" | "path">) => (row.backend === "s3" ? `S3 · ${row.path}` : row.path);
  const storageInfo = (row: Pick<InventoryEntry, "backend" | "area">) => {
    if (row.backend === "s3") return { root: "S3", owner: t().s3Ownership };
    if (row.backend === "filegate") return { root: result().configuration[row.area].root, owner: t().cloudOwnership };
    return { root: t().unknown, owner: t().unknown };
  };
  const open = createMemo(() => {
    const key = location().open;
    if (!key) return;
    // A name alone is an old link. Never choose between two storage backends by list order.
    const matches = rows().filter((row) => (key.includes("/") ? rowKey(row) : row.name) === key);
    return matches.length === 1 ? matches[0] : undefined;
  });
  const openKey = () => {
    const row = open();
    return row ? rowKey(row) : location().open;
  };
  const stateWord = (state: InventoryState) =>
    ({
      existing: t().stateExisting,
      missing: t().stateMissing,
      unassigned: t().stateUnassigned,
      conflict: t().stateConflict,
      unknown: t().stateUnknown,
      orphaned: t().stateOrphaned,
      retired: t().stateRetired,
      legacy: t().stateLegacy,
    })[state];
  const displayName = (row: InventoryEntry) => row.displayName ?? (row.kind === "users" ? t().unknownAccount : t().unknownGroup);

  // ── deeds: one at a time; each says its outcome in a toast and reads the page again ──
  const [busy, setBusy] = createSignal(false);
  const run = async (deed: () => Promise<"done" | "pending">) => {
    if (busy()) return;
    setBusy(true);
    try {
      const outcome = await deed();
      toast(outcome === "pending" ? t().started : t().done, { status: "ok" });
    } catch (error) {
      toast(error instanceof Error && error.message ? error.message : t().failed, { status: "bad" });
    } finally {
      setBusy(false);
    }
  };
  const ask = async (title: string, description: string, yes: string, deed: () => Promise<"done" | "pending">) => {
    if (busy()) return;
    if (await confirm({ title, description, confirm: yes, cancel: t().cancel })) await run(deed);
  };
  const create = (row: InventoryEntry) =>
    ask(t().createQuestion({ name: displayName(row) }), row.path, t().create, () => actions.create(row));
  const adopt = (row: InventoryEntry) => ask(t().adoptQuestion({ name: displayName(row) }), row.path, t().adopt, () => actions.adopt(row));
  const retry = (operationId: string) => ask(t().retryQuestion, t().retryText, t().retry, () => actions.retry(operationId));
  const retire = (row: InventoryEntry) =>
    ask(t().retireQuestion({ name: displayName(row) }), t().retireText, t().retire, () => actions.retire(row));
  const restore = (row: ArchiveEntry) =>
    ask(t().restoreQuestion({ name: row.name }), `${t().restoreText} ${row.originalPath}`, t().restore, () => actions.restore(row));
  const rebuild = () => ask(t().rebuildQuestion, t().rebuildText, t().rebuildIndex, () => actions.root("rebuild", location().area));

  // the archive path, asked in a dialog of its own
  const [archiving, setArchiving] = createSignal<InventoryEntry>();
  const [archivePath, setArchivePath] = createSignal("");
  const startArchive = (row: InventoryEntry) => {
    setArchivePath(result().configuration[row.area].archive);
    setArchiving(row);
  };
  // a deletion for good: the full path is typed before the button takes it
  const [deleting, setDeleting] = createSignal<{
    title: string;
    text: string;
    path: string;
    deed: () => Promise<"done" | "pending">;
    archive?: InventoryEntry;
  }>();
  const [typed, setTyped] = createSignal("");
  const startDelete = (next: NonNullable<ReturnType<typeof deleting>>) => {
    setTyped("");
    setDeleting(next);
  };
  const deleteDirectory = (row: InventoryEntry) =>
    startDelete({
      title: t().deleteDirectory,
      text: t().deleteDirectoryText({ name: displayName(row) }),
      path: row.path,
      deed: () => actions.deleteDirectory(row),
      archive: row.actions.archive ? row : undefined,
    });
  const deleteArchive = (row: ArchiveEntry) =>
    startDelete({
      title: t().deleteDirectory,
      text: t().deleteDirectoryText({ name: row.name }),
      path: row.path,
      deed: () => actions.deleteArchive(row),
    });
  const deleteEntry = (browse: AdminBrowseResult, entry: AdminEntry) =>
    startDelete({
      title: t().deleteEntry,
      text: t().deleteEntryText({ name: entry.name }),
      path: fullPath(browse, entry),
      deed: () => actions.deleteEntry(browse, entry),
    });
  const [versionsOf, setVersionsOf] = createSignal<FileEntry>();
  const [creatingMachine, setCreatingMachine] = createSignal(false);

  const directoryMenu = (row: InventoryEntry): MenuEntry[] => [
    { label: t().details, icon: "info-circle", href: href({ open: rowKey(row), pane: undefined }) },
    ...(row.actions.browse
      ? [{ label: t().viewContent, icon: "folder-open", href: href({ name: row.name, path: "", after: undefined, open: undefined }) }]
      : []),
    ...(row.actions.create && row.status !== "missing"
      ? [{ label: t().create, icon: "folder-plus", onClick: () => void create(row) }]
      : []),
    ...(row.actions.adopt && row.status !== "unassigned" ? [{ label: t().adopt, icon: "link", onClick: () => void adopt(row) }] : []),
    ...(row.actions.archive ? [{ label: t().archiveAction, icon: "archive", onClick: () => startArchive(row) }] : []),
    ...(row.actions.retire ? [{ label: t().retire, icon: "player-pause", onClick: () => void retire(row) }] : []),
    ...(row.actions.delete ? [{ label: t().deleteForever, icon: "trash", danger: true, onClick: () => deleteDirectory(row) }] : []),
  ];
  /** The deed a row offers at once: create, assign or try again. */
  const rowDeed = (row: InventoryEntry) =>
    row.status === "missing" && row.actions.create ? (
      <Button disabled={busy()} onClick={() => void create(row)}>
        {t().create}
      </Button>
    ) : row.status === "unassigned" && row.actions.adopt ? (
      <Button disabled={busy()} onClick={() => void adopt(row)}>
        {t().adopt}
      </Button>
    ) : row.operationId ? (
      <Button disabled={busy()} onClick={() => void retry(row.operationId!)}>
        {t().retry}
      </Button>
    ) : null;

  // ── head: the tabs of the storages, the area, the search, the filter ──
  const freeipa = () => result().availability.freeipaEnabled;
  const filterMenu = (): MenuEntry[] => [
    {
      title: t().filterState,
      choice: location().status ?? "",
      onChoose: (value) =>
        void swapPage(href({ status: (value || undefined) as InventoryState | undefined, after: undefined, open: undefined }), {
          replace: true,
        }),
      items: [{ label: t().allStates, value: "" }, ...STATES.map((state) => ({ label: stateWord(state), value: state }))],
    },
  ];
  const head = () => (
    <Bar
      start={
        <Tabs
          label={t().tabs}
          items={[
            {
              label: t().people,
              href: adminHref(
                { ...location(), view: "directories", kind: "users" },
                // a typed search stays between people and groups: both are lists of directories
                { status: undefined, after: undefined, open: undefined, pane: undefined },
              ),
              current: view() === "directories" && location().kind === "users",
            },
            {
              label: t().groups,
              href: adminHref(
                { ...location(), view: "directories", kind: "groups" },
                // a typed search stays between people and groups: both are lists of directories
                { status: undefined, after: undefined, open: undefined, pane: undefined },
              ),
              current: view() === "directories" && location().kind === "groups",
            },
            {
              label: t().machines,
              href: adminHref(
                { ...location(), view: "machines" },
                { status: undefined, q: undefined, after: undefined, open: undefined, pane: undefined },
              ),
              current: view() === "machines",
            },
            {
              label: t().archive,
              href: adminHref(
                { ...location(), view: "archive" },
                { status: undefined, q: undefined, after: undefined, open: undefined, pane: undefined },
              ),
              current: view() === "archive",
            },
          ]}
        />
      }
      end={
        <>
          <Show when={freeipa() && view() !== "machines"}>
            {/* k2b-ui gap: v2 has no segmented control for a value choice in a head; the area is a menu with its tick */}
            <Menu
              label={t().area}
              items={[
                {
                  title: t().area,
                  choice: location().area,
                  onChoose: (value) =>
                    void swapPage(href({ area: value as "cloud" | "freeipa", after: undefined, open: undefined, pane: undefined })),
                  items: [
                    { label: t().cloud, value: "cloud" },
                    { label: t().freeipa, value: "freeipa" },
                  ],
                },
              ]}
            >
              {location().area === "freeipa" ? t().freeipa : t().cloud}
            </Menu>
          </Show>
          <Show when={view() !== "machines"}>
            <HeadSearch
              name="q"
              label={t().searchStorages}
              value={location().q ?? ""}
              send={{
                action: "/admin/filesv2",
                params: [...new URLSearchParams(href({ q: undefined, after: undefined, open: undefined }).split("?")[1] ?? "")],
                onSearch: (text) =>
                  void swapPage(href({ q: text.trim() || undefined, after: undefined, open: undefined }), { replace: true }),
              }}
            />
          </Show>
          <Show when={view() === "directories"}>
            <Menu variant="ghost" icon="filter" items={filterMenu()}>
              {t().filter}
            </Menu>
          </Show>
          <Show when={view() === "machines"}>
            <Button variant="primary" icon="plus" floats onClick={() => setCreatingMachine(true)}>
              {t().newMachineStorage}
            </Button>
          </Show>
        </>
      }
    />
  );

  // ── hero: the free space of the root, its numbers, the exceptions ──
  const provisioning = () => result().provisioning;
  const failedHomes = () => provisioning()?.counts.failed ?? 0;
  const waitingHomes = () => WAITING.reduce((sum, state) => sum + (provisioning()?.counts[state] ?? 0), 0);
  const reconcileLine = () => {
    const reconcile = provisioning()?.reconcile;
    if (!reconcile) return undefined;
    if (reconcile.running) return t().reconcileRunning;
    return reconcile.lastRunAt
      ? t().lastReconcile({ when: f.when(reconcile.lastRunAt), count: f.count(reconcile.lastResult?.processed ?? 0) })
      : undefined;
  };

  // ── the open directory beside the list ──

  // ── the personal directories still to be made ──

  const archived = () => archivePages()?.rows() ?? [];
  const archiveHref = (row: ArchiveEntry) => href({ archiveId: row.id, path: "", after: undefined });
  const archiveName = (row: ArchiveEntry) => (row.state === "archived" ? <a href={archiveHref(row)}>{row.name}</a> : row.name);
  const archiveMark = (row: ArchiveEntry) => ({ icon: row.kind === "groups" ? "users" : "user" });
  const archiveMenu = (row: ArchiveEntry): MenuEntry[] => [
    ...(row.state === "archived" ? [{ label: t().viewContent, icon: "folder-open", href: archiveHref(row) }] : []),
    ...(row.canRetry && row.operationId ? [{ label: t().retry, icon: "refresh", onClick: () => void retry(row.operationId!) }] : []),
    ...(row.canRestore ? [{ label: t().restore, icon: "restore", onClick: () => void restore(row) }] : []),
    ...(row.canDelete ? [{ label: t().deleteForever, icon: "trash", danger: true, onClick: () => deleteArchive(row) }] : []),
  ];

  const entries = () => entryPages()?.rows() ?? [];
  const entryName = (entry: FileEntry) =>
    entry.directory ? <a href={href({ path: entry.path, after: undefined })}>{entry.name}</a> : entry.name;
  const download = (browse: AdminBrowseResult, entry: FileEntry) =>
    void downloadEntry(browse, entry, t().failed).catch((error) => toast(error.message, { status: "bad" }));
  const historyAction = (browse: AdminBrowseResult, entry: FileEntry) =>
    browse.versioningEnabled && !entry.directory
      ? {
          icon: "history",
          label: t().versionsOf({ name: entry.name }),
          onClick: () => setVersionsOf(entry),
        }
      : undefined;
  const entryMenu = (browse: AdminBrowseResult, entry: AdminEntry): MenuEntry[] => {
    const history = historyAction(browse, entry);
    return [
      ...(history ? [history] : []),
      ...(!entry.directory
        ? [{ label: t().downloadName({ name: entry.name }), icon: "download", onClick: () => download(browse, entry) }]
        : []),
      { label: t().delete, icon: "trash", danger: true, onClick: () => deleteEntry(browse, entry) },
    ];
  };

  /** A person's face for a record head: their name when the row is a known person. */
  const faceOf = (row: InventoryEntry | undefined) => (row?.kind === "users" && row.displayName !== null ? row.displayName : undefined);
  /** Whether an open directory shows a problem beside its name. */
  const problem = (row: InventoryEntry) =>
    row.status === "conflict" || row.status === "missing" || row.status === "orphaned" || row.status === "unknown";
  const homesWord = (state: string) =>
    ({
      not_configured: t().homesStateNotConfigured,
      auto_create_off: t().homesStateAutoCreateOff,
      posix_incomplete: t().homesStatePosix,
      failed: t().homesStateFailed,
      inactive: t().homesStateInactive,
    })[state] ?? state;
  const pendingHomes = () => (provisioning()?.items ?? []).filter((item) => item.state !== "done");
  const crumbs = (browse: AdminBrowseResult) => {
    const parts = browse.path.split("/").filter(Boolean);
    return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join("/") }));
  };
  const ownerOf = (browse: AdminBrowseResult) => result().items.find((row) => row.name === browse.name);
  const contentTitle = (browse: AdminBrowseResult) => {
    const owner = ownerOf(browse);
    return owner ? displayName(owner) : browse.name;
  };

  // ── Ablagen › Maschinen ──
  const machineRows = () => machinePages()?.rows() ?? [];
  const machineGrants = () => props.machines?.grants;
  const machines = createMachines({
    location,
    storages: () => props.machines?.storages ?? { items: [], next: null },
    creating: creatingMachine,
    onCreating: setCreatingMachine,
  });
  const MachineDialogs = machines.Dialogs;

  const issue = () => result().issue;
  /**
   * One storage backend answered: its rows stay, and the end of the list says that the rest failed and tries again. The
   * archive list comes from the database and is whole without either.
   */
  const partial = () =>
    issue() === "unavailable" && (view() === "archive" ? !!props.archives : view() === "directories" && rows().length > 0);
  /** The area is switched off in the settings: nothing is broken, it only has to be turned on. */
  const areaOff = () => ["area_disabled", "local_linux_disabled", "freeipa_disabled"].includes(issue() ?? "");
  /** How far the figures of the root can be trusted: no scan, an incomplete one, one the index did not confirm. */
  const observationNote = (root: NonNullable<AdminResult["root"]>) =>
    !root.observation
      ? am().statisticsUnavailable
      : !root.observation.complete
        ? am().statisticsPartial
        : root.observation.freshness !== "observed"
          ? am().statisticsUnverified
          : null;
  const detailOpen = () => view() === "directories" && (!!open() || location().pane === "homes");
  // an open thing on the phone is a page of its own: the root's head gives way (CSS by data-det)
  const somethingOpen = () => detailOpen() || (view() === "machines" && !!location().open);
  const hasStorages = () => rows().length > 0 || !!directories()?.paging.hasMore();
  const settingsHref = () => adminHref({ ...location(), view: "settings" }, { open: undefined, q: undefined, status: undefined });
  /** The area answers nothing: it is off, it has no connection yet, or Filegate is away. */
  const Unavailable = () => (
    <Switch fallback={<Failed text={t().unreachable} onRetry={refreshCurrentPath} />}>
      <Match when={issue() === "area_disabled"}>
        <Empty
          illustration={<Illustration name="offline" />}
          text={t().areaOffText}
          inlineAction={{ label: t().areaOffAction, href: settingsHref() }}
        />
      </Match>
      <Match when={areaOff()}>
        <Empty
          illustration={<Illustration name="offline" />}
          text={issue() === "freeipa_disabled" ? fm().freeipaDisabled : fm().linuxDisabled}
        />
      </Match>
      <Match when={issue() === "not_configured" || issue() === "configuration_unreadable"}>
        <Empty
          illustration={<Illustration name="offline" />}
          text={issue() === "not_configured" ? t().noConnection : t().configUnreadable}
          inlineAction={{ label: t().noConnectionAction, href: settingsHref() }}
        />
      </Match>
    </Switch>
  );
  /** No directory: the state filter goes first, the search stays; without either there is none yet. */
  const NoStorage = () => (
    <Switch fallback={<Empty illustration={<Illustration name="welcome" />} text={t().storagesEmpty} />}>
      <Match when={location().status}>
        <Empty
          illustration={<Illustration name="filter" />}
          text={t().noEntries}
          inlineAction={{ label: s().resetFilters, href: href({ status: undefined, after: undefined, open: undefined }) }}
        />
      </Match>
      <Match when={location().q}>
        {(q) => (
          <Empty
            illustration={<Illustration name="search" />}
            text={t().noEntriesSearch({ search: q() })}
            inlineAction={{ label: s().clearSearch, href: href({ q: undefined, after: undefined, open: undefined }) }}
          />
        )}
      </Match>
    </Switch>
  );
  const workspace = () => (
    <AdminWorkspace
      nav={props.nav}
      head={props.browse ? undefined : head()}
      primary={
        // the phone's round button; a storage open there is a page of its own and has its own deeds
        !props.browse && view() === "machines" && !somethingOpen()
          ? { label: t().newMachineStorage, icon: "plus", onClick: () => setCreatingMachine(true) }
          : undefined
      }
    >
      <Pane label={t().storages} scrollKey={`files-admin-${view()}`}>
        <Canvas label={t().storages} height="fill">
          <div class="fa" data-det={somethingOpen() ? "" : undefined}>
            <Switch>
              <Match when={props.browse}>
                {(browse) => (
                  <>
                    <div class="fa-ohead">
                      <div class="fa-nm">
                        <Show
                          when={faceOf(browse().archiveId ? undefined : ownerOf(browse()))}
                          fallback={
                            <span class="fa-mk" aria-hidden="true">
                              <Icon name={browse().archiveId ? "archive" : browse().kind === "groups" ? "users" : "user"} />
                            </span>
                          }
                        >
                          {(name) => (
                            <span class="fa-mk" data-kind="person" style={{ "--fa-c": personColor(name()) }} aria-hidden="true">
                              {initials(name())}
                            </span>
                          )}
                        </Show>
                        <div class="fa-trunc">
                          <h1>{contentTitle(browse())}</h1>
                          <div class="fa-meta">
                            <code>{browse().basePath}</code> · {t()[browse().area]}
                          </div>
                        </div>
                        <div class="fa-x">
                          <Show when={!browse().archiveId && browse().path !== "trash"}>
                            <Button icon="trash" href={href({ path: "trash", after: undefined })}>
                              {t().trash}
                            </Button>
                          </Show>
                          <Button
                            variant="ghost"
                            icon="x"
                            label={t().close}
                            href={href({ name: undefined, archiveId: undefined, path: "", after: undefined })}
                          />
                        </div>
                      </div>
                      <nav class="fa-crumbs" aria-label={t().breadcrumbs}>
                        <Show when={crumbs(browse()).length > 0} fallback={<b>{contentTitle(browse())}</b>}>
                          <a href={href({ path: "", after: undefined })}>{contentTitle(browse())}</a>
                          <For each={crumbs(browse())}>
                            {(crumb, index) => (
                              <>
                                <Icon name="chevron-right" />
                                <Show when={index() < crumbs(browse()).length - 1} fallback={<b>{crumb.name}</b>}>
                                  <a href={href({ path: crumb.path, after: undefined })}>{crumb.name}</a>
                                </Show>
                              </>
                            )}
                          </For>
                        </Show>
                      </nav>
                    </div>
                    <Show
                      when={entries().length > 0 || entryPages()?.paging.hasMore()}
                      fallback={<Empty illustration={<Illustration name="folder" />} text={t().emptyFolder} />}
                    >
                      <div>
                        <Table
                          label={contentTitle(browse())}
                          rows={entries()}
                          rowKey={(entry) => entry.path}
                          paging={entryPages()?.paging}
                          virtual={{ lines: 1, restoreKey: href({}) }}
                          rowAction={(entry) => historyAction(browse(), entry)}
                          menu={(entry) => entryMenu(browse(), entry)}
                          phone={(entry) => ({
                            mark: fileMark(entry.name, entry.directory),
                            lines: [
                              entryName(entry),
                              [entry.directory ? undefined : f.bytes(entry.size), f.when(entry.modified)].filter(Boolean).join(" · "),
                            ],
                          })}
                          columns={[
                            { title: t().name, rest: true, mark: (entry) => fileMark(entry.name, entry.directory), cell: entryName },
                            {
                              title: t().size,
                              width: { fixed: 110 },
                              align: "end",
                              cell: (entry) => (entry.directory ? "—" : f.bytes(entry.size)),
                            },
                            { title: t().modified, width: { fixed: 128 }, cell: (entry) => f.short(entry.modified) },
                            {
                              title: t().actions,
                              width: { fixed: 92 },
                              align: "end",
                              cell: (entry) => (
                                <Show when={!entry.directory}>
                                  <Button
                                    variant="ghost"
                                    icon="download"
                                    label={t().downloadName({ name: entry.name })}
                                    onClick={() => download(browse(), entry)}
                                  />
                                </Show>
                              ),
                            },
                          ]}
                        />
                      </div>
                    </Show>
                  </>
                )}
              </Match>
              <Match when={issue() && !partial()}>
                <Unavailable />
              </Match>
              <Match when={true}>
                <>
                  <Show when={result().root}>
                    {(root) => {
                      const used = () =>
                        root().capacity > 0 ? Math.round(((root().capacity - root().available) / root().capacity) * 100) : 0;
                      const flag = (label: string, value: boolean | undefined) =>
                        `${label} ${value === undefined ? t().unknown : value ? t().on : t().off}`;
                      return (
                        <div class="fa-hero">
                          <div class="fa-fig">
                            <div class="fa-big">
                              {f.bytes(root().available)}
                              <small>{t().free({ of: f.bytes(root().capacity) })}</small>
                            </div>
                            <div
                              class="fa-meter"
                              role="meter"
                              aria-label={t().used}
                              aria-valuenow={used()}
                              aria-valuemin={0}
                              aria-valuemax={100}
                            >
                              <b style={{ width: `${used()}%` }} />
                            </div>
                          </div>
                          <dl class="fa-strip">
                            <div>
                              <dt>{t().files}</dt>
                              <dd>{root().files === null ? t().unknown : f.count(root().files!)}</dd>
                            </div>
                            <div>
                              <dt>{t().directories}</dt>
                              <dd>{root().directories === null ? t().unknown : f.count(root().directories!)}</dd>
                            </div>
                            <div>
                              <dt>{t().versions}</dt>
                              <dd>
                                {f.count(root().versions)} <span>· {f.bytes(root().versionBytes)}</span>
                              </dd>
                            </div>
                          </dl>
                          <div class="fa-acts">
                            {/* the words on a desk, the symbol alone on the phone */}
                            <span class="fa-hide-phone">
                              <Button
                                icon="refresh"
                                disabled={busy()}
                                onClick={() => void run(() => actions.root("refresh", location().area))}
                              >
                                {t().checkAgain}
                              </Button>
                            </span>
                            <span class="fa-only-phone">
                              <Button
                                icon="refresh"
                                label={t().checkAgain}
                                disabled={busy()}
                                onClick={() => void run(() => actions.root("refresh", location().area))}
                              />
                            </span>
                            <Menu
                              label={t().moreActions}
                              items={[
                                {
                                  label: t().rebuildIndex,
                                  icon: "database-cog",
                                  disabled: !root().indexEnabled || busy(),
                                  onClick: () => void rebuild(),
                                },
                              ]}
                            />
                          </div>
                          <div class="fa-hnote">
                            {t().root} <code>{root().name}</code>
                            <span>·</span>
                            {flag(t().indexWord, root().indexEnabled)}
                            <span>·</span>
                            {flag(t().versionsWord, root().versioningEnabled)}
                            <span>·</span>
                            {flag(t().conflictCheck, root().managed)}
                            <span>·</span>
                            {flag(t().stableIds, root().stableIds)}
                            <span>·</span>
                            {flag(t().unixExecution, root().executionEnabled)}
                            <Show
                              when={
                                root().observation?.complete &&
                                root().observation?.freshness === "observed" &&
                                root().observation?.completed
                              }
                            >
                              {(completed) => (
                                <>
                                  <span>·</span>
                                  {t().checked({ when: f.when(completed()) })}
                                </>
                              )}
                            </Show>
                          </div>
                          <Show when={observationNote(root())}>{(note) => <p class="fa-hobs">{note()}</p>}</Show>
                        </div>
                      );
                    }}
                  </Show>
                </>
                <>
                  <Show when={view() === "directories" && location().kind === "users" && (failedHomes() > 0 || waitingHomes() > 0)}>
                    <div class="fa-exc">
                      <Show when={failedHomes() > 0} fallback={<State tone="warn">{t().waitingHomes({ count: waitingHomes() })}</State>}>
                        <State tone="bad">{t().failedHomes({ count: failedHomes() })}</State>
                      </Show>
                      <a class="fa-lnk" href={href({ pane: "homes", open: undefined })}>
                        {t().view}
                      </a>
                      <span class="fa-sp" />
                      <Show when={reconcileLine()}>{(line) => <span class="fa-muted fa-small fa-hide-phone">{line()}</span>}</Show>
                    </div>
                  </Show>
                </>
                <Switch>
                  <Match when={view() === "machines"}>
                    <>
                      <Show
                        when={machineRows().length > 0 || machinePages()?.paging.hasMore()}
                        fallback={
                          <Empty
                            illustration={<Illustration name="welcome" />}
                            text={t().machinesEmptyText}
                            inlineAction={{ label: t().machinesEmptyAction, onClick: () => setCreatingMachine(true) }}
                          />
                        }
                      >
                        <div class="fa-split" data-single={machines.open() ? undefined : ""}>
                          <div class="fa-lst">
                            <Show when={location().after}>
                              <div class="fa-lfoot">
                                <Button href={href({ after: undefined, open: undefined })}>{t().first}</Button>
                              </div>
                            </Show>
                            <Table
                              label={t().machines}
                              rows={machineRows()}
                              rowKey={(storage) => storage.id}
                              paging={machinePages()?.paging}
                              virtual={{ lines: 1, initialKey: location().open, restoreKey: href({ open: undefined }) }}
                              current={location().open}
                              open={(storage) => ({ href: href({ after: storage.after, open: storage.id }) })}
                              phone={(storage) => ({
                                mark: { icon: "robot", color: "#6d28d9" },
                                lines: [
                                  t().storageOf({ owner: storage.owner.name }),
                                  <>
                                    <span class="fa-mono">{shownPath(storage)}</span>
                                    <Show when={storage.state !== "active"}>
                                      {" "}
                                      · <State tone="run">{machines.stateWord(storage.state)}</State>
                                    </Show>
                                  </>,
                                ],
                              })}
                              columns={[
                                {
                                  title: t().machineStorage,
                                  rest: true,
                                  mark: () => ({ icon: "robot", color: "#6d28d9" }),
                                  cell: (storage) => t().storageOf({ owner: storage.owner.name }),
                                },
                                {
                                  title: t().path,
                                  width: { min: 120, default: 178 },
                                  cell: (storage) => <code class="fa-muted">{shownPath(storage)}</code>,
                                },
                                {
                                  title: t().machineState,
                                  width: { fixed: 180 },
                                  cell: (storage) => (
                                    <State tone={storage.state === "active" ? "quiet" : "run"}>{machines.stateWord(storage.state)}</State>
                                  ),
                                },
                              ]}
                            />
                          </div>
                          <Show when={machines.open()}>
                            {(storage) => (
                              <aside class="fa-det" aria-label={t().storageOf({ owner: storage().owner.name })}>
                                <div class="fa-rhead">
                                  <a class="fa-pback" href={href({ open: undefined })}>
                                    <Icon name="chevron-left" />
                                    {t().machines}
                                  </a>
                                  <div class="fa-nm">
                                    <span class="fa-mk" data-kind="bot" aria-hidden="true">
                                      <Icon name="robot" />
                                    </span>
                                    <div class="fa-trunc">
                                      <h1>{t().storageOf({ owner: storage().owner.name })}</h1>
                                      <div class="fa-meta">{t().ownerLine({ owner: storage().owner.name })}</div>
                                    </div>
                                    <div class="fa-x">
                                      <Button variant="ghost" icon="x" label={t().close} href={href({ open: undefined })} />
                                    </div>
                                  </div>
                                  <p class="fa-hint fa-small">{t().ownershipNoAccess}</p>
                                </div>
                                <div class="fa-dsec">
                                  <Facts
                                    fixedLabels
                                    items={[
                                      { label: t().root, value: storageInfo(storage()).root, mono: true },
                                      { label: t().path, value: storage().path, mono: true, copy: storage().path },
                                    ]}
                                  />
                                </div>
                                <div class="fa-dsec">
                                  <h2>
                                    {t().folderGrants} <span class="fa-c">{machineGrants()?.items.length ?? 0}</span>
                                    <span class="fa-end">
                                      <Button variant="text" icon="plus" onClick={machines.startGrant}>
                                        {t().grantAccess}
                                      </Button>
                                    </span>
                                  </h2>
                                  <Show when={(machineGrants()?.items.length ?? 0) > 0} fallback={<Empty quiet text={t().noGrants} />}>
                                    <For each={machineGrants()?.items ?? []}>
                                      {(entry) => (
                                        <div class="fa-grow">
                                          <span
                                            class="fa-sign"
                                            data-kind={entry.principal.type === "service_account" ? "bot" : undefined}
                                            aria-hidden="true"
                                          >
                                            <Icon
                                              name={
                                                entry.principal.type === "service_account"
                                                  ? "robot"
                                                  : entry.principal.type === "group"
                                                    ? "users"
                                                    : "user"
                                              }
                                            />
                                          </span>
                                          <span class="fa-trunc">{entry.displayName ?? t().unknownAccount}</span>
                                          <code class="fa-muted">{entry.path ? `/${entry.path}` : "/"}</code>
                                          <span class="fa-lv">{machines.levelWord(entry.permission)}</span>
                                          <span class="fa-dots">
                                            <Menu
                                              label={t().actionsFor({ name: entry.displayName ?? t().unknownAccount })}
                                              items={[
                                                {
                                                  label: t().revokeGrant,
                                                  icon: "x",
                                                  danger: true,
                                                  disabled: machines.revoking(storage().id, entry.id),
                                                  onClick: () => void machines.revoke(storage(), entry),
                                                },
                                              ]}
                                            />
                                          </span>
                                        </div>
                                      )}
                                    </For>
                                  </Show>
                                </div>
                                <div class="fa-dsec">
                                  <p class="fa-hint fa-small">{t().grantHint}</p>
                                </div>
                              </aside>
                            )}
                          </Show>
                        </div>
                      </Show>
                    </>
                  </Match>
                  <Match when={view() === "archive"}>
                    <>
                      <Show
                        when={archived().length > 0 || archivePages()?.paging.hasMore()}
                        fallback={
                          <Show
                            when={location().q}
                            fallback={<Empty illustration={<Illustration name="folder" />} text={t().archiveEmpty} />}
                          >
                            {(q) => (
                              <Empty
                                illustration={<Illustration name="search" />}
                                text={t().noArchiveSearch({ search: q() })}
                                inlineAction={{
                                  label: s().clearSearch,
                                  href: href({ q: undefined, after: undefined, open: undefined }),
                                }}
                              />
                            )}
                          </Show>
                        }
                      >
                        <div>
                          <Table
                            label={t().archive}
                            rows={archived()}
                            rowKey={(row) => row.id}
                            paging={archivePages()?.paging}
                            virtual={{ lines: 1, restoreKey: href({}) }}
                            menu={archiveMenu}
                            phone={(row) => ({
                              mark: archiveMark(row),
                              lines: [
                                archiveName(row),
                                <>
                                  {row.state === "pending" ? <State tone="run">{t().archiving}</State> : f.when(row.createdAt)} ·{" "}
                                  <span class="fa-mono">{row.originalPath}</span>
                                </>,
                              ],
                            })}
                            columns={[
                              { title: t().directories, rest: true, mark: archiveMark, cell: archiveName },
                              {
                                title: t().originalPath,
                                width: { min: 130, default: 234 },
                                cell: (row) => <code class="fa-muted">{row.originalPath}</code>,
                              },
                              { title: t().archived, width: { fixed: 118 }, cell: (row) => f.short(row.createdAt) },
                              {
                                title: t().state,
                                width: { fixed: 142 },
                                cell: (row) => (
                                  <Show when={row.state === "pending"}>
                                    <State tone="run">{t().archiving}</State>
                                  </Show>
                                ),
                              },
                              {
                                title: t().actions,
                                width: { fixed: 162 },
                                align: "end",
                                cell: (row) =>
                                  row.canRetry && row.operationId ? (
                                    <Button disabled={busy()} onClick={() => void retry(row.operationId!)}>
                                      {t().retry}
                                    </Button>
                                  ) : (
                                    <Show when={row.canRestore}>
                                      <Button variant="ghost" disabled={busy()} onClick={() => void restore(row)}>
                                        {t().restore}
                                      </Button>
                                    </Show>
                                  ),
                              },
                            ]}
                          />
                        </div>
                        <Bar
                          start={
                            <Text type="meta" muted>
                              {t().archiveFoot}
                            </Text>
                          }
                        />
                      </Show>
                    </>
                  </Match>
                  {/* alone the empty list has the whole place; beside open details it has its column */}
                  <Match when={!detailOpen() && !hasStorages()}>
                    <NoStorage />
                  </Match>
                  <Match when={true}>
                    <div class="fa-split" data-single={detailOpen() ? undefined : ""}>
                      <div class="fa-lst" data-empty={hasStorages() ? undefined : ""}>
                        <Show when={hasStorages()} fallback={<NoStorage />}>
                          <Show when={location().after}>
                            <div class="fa-lfoot">
                              <Button href={href({ after: undefined, open: undefined })}>{t().first}</Button>
                            </div>
                          </Show>
                          <Table
                            label={t().directories}
                            rows={rows()}
                            rowKey={rowKey}
                            paging={directories()?.paging}
                            virtual={{ lines: 1, initialKey: openKey(), restoreKey: href({ open: undefined, pane: undefined }) }}
                            current={openKey()}
                            open={(row) => ({ href: href({ after: row.after, open: rowKey(row), pane: undefined }) })}
                            menu={directoryMenu}
                            phone={(row) => ({
                              avatar: faceOf(row) ? { name: displayName(row) } : undefined,
                              mark: faceOf(row) ? undefined : { icon: row.displayName === null ? "question-mark" : "users" },
                              lines: [
                                displayName(row),
                                <>
                                  <span class="fa-mono">{shownPath(row)}</span>
                                  <Show when={row.status !== "existing"}>
                                    {" "}
                                    · <State tone={STATE_TONE[row.status]}>{stateWord(row.status)}</State>
                                  </Show>
                                </>,
                              ],
                            })}
                            columns={[
                              {
                                title: location().kind === "groups" ? t().group : t().person,
                                rest: true,
                                avatar: (row) => (faceOf(row) ? { name: displayName(row) } : undefined),
                                cell: (row) => (
                                  <span class="fa-cell">
                                    <Show when={!faceOf(row)}>
                                      <Icon name={row.displayName === null ? "question-mark" : "users"} />
                                    </Show>
                                    <span class="fa-trunc">{displayName(row)}</span>
                                  </span>
                                ),
                              },
                              {
                                title: t().state,
                                width: { min: 126, default: 160 },
                                cell: (row) => <State tone={STATE_TONE[row.status]}>{stateWord(row.status)}</State>,
                              },
                              {
                                title: t().path,
                                width: { min: 120, default: 178 },
                                cell: (row) => <code class="fa-muted">{shownPath(row)}</code>,
                              },
                              { title: t().actions, width: { fixed: 166 }, align: "end", cell: rowDeed },
                            ]}
                          />
                        </Show>
                      </div>
                      <Show when={detailOpen()}>
                        <aside class="fa-det" aria-label={location().pane === "homes" ? t().homes : t().details}>
                          <Show
                            when={open()}
                            fallback={
                              <>
                                <div class="fa-rhead">
                                  <a class="fa-pback" href={href({ open: undefined, pane: undefined })}>
                                    <Icon name="chevron-left" />
                                    {t().storages}
                                  </a>
                                  <div class="fa-nm">
                                    <span class="fa-mk" aria-hidden="true">
                                      <Icon name="home" />
                                    </span>
                                    <div>
                                      <h1>{t().homes}</h1>
                                      <div class="fa-meta">{t().homesLead}</div>
                                    </div>
                                    <div class="fa-x">
                                      <Button variant="ghost" icon="x" label={t().close} href={href({ pane: undefined })} />
                                    </div>
                                  </div>
                                  <dl class="fa-strip">
                                    <div>
                                      <dt>{t().homesDone}</dt>
                                      <dd>{f.count(provisioning()?.counts.done ?? 0)}</dd>
                                    </div>
                                    <div>
                                      <dt>{t().homesWaiting}</dt>
                                      <dd>{f.count(waitingHomes())}</dd>
                                    </div>
                                    <div>
                                      <dt>{t().homesFailed}</dt>
                                      <dd>
                                        <Text tone={failedHomes() > 0 ? "bad" : undefined}>{f.count(failedHomes())}</Text>
                                      </dd>
                                    </div>
                                  </dl>
                                </div>
                                <div class="fa-dsec">
                                  <h2>
                                    {t().homesStillMissing} <span class="fa-c">{f.count(pendingHomes().length)}</span>
                                  </h2>
                                  <Show when={pendingHomes().length > 0} fallback={<Empty quiet text={t().homesNone} />}>
                                    <For each={pendingHomes()}>
                                      {(item) => (
                                        <div class="fa-pv">
                                          <div class="fa-cell">
                                            <Avatar name={item.username ?? t().homesUnknownAccount} decorative />
                                            <span class="fa-ttl fa-trunc">{item.username ?? t().homesUnknownAccount}</span>
                                            <span class="fa-sp" />
                                            <State tone={item.state === "failed" ? "bad" : item.state === "inactive" ? "quiet" : "warn"}>
                                              {homesWord(item.state)}
                                            </State>
                                          </div>
                                          <div class="fa-hint fa-small">
                                            <Show when={item.state === "failed" && item.errorCode}>
                                              <AdminIssue code={item.errorCode} />
                                              {" · "}
                                            </Show>
                                            {f.when(item.updatedAt)}
                                          </div>
                                        </div>
                                      )}
                                    </For>
                                    <p class="fa-hint fa-small">{t().homesNextRun}</p>
                                  </Show>
                                  <Show
                                    when={
                                      (provisioning()?.counts.auto_create_off ?? 0) > 0 || (provisioning()?.counts.not_configured ?? 0) > 0
                                    }
                                  >
                                    <p>
                                      <a
                                        class="fa-lnk"
                                        href={adminHref(
                                          { ...location(), view: "settings" },
                                          { open: undefined, pane: undefined, q: undefined, status: undefined },
                                        )}
                                      >
                                        {t().homesOpenSettings}
                                      </a>
                                    </p>
                                  </Show>
                                </div>
                                <Show when={reconcileLine()}>
                                  {(line) => (
                                    <div class="fa-dsec">
                                      <p class="fa-hint fa-small">{line()}</p>
                                    </div>
                                  )}
                                </Show>
                              </>
                            }
                          >
                            {(row) => (
                              <>
                                <div class="fa-rhead">
                                  <a class="fa-pback" href={href({ open: undefined, pane: undefined })}>
                                    <Icon name="chevron-left" />
                                    {t().storages}
                                  </a>
                                  <div class="fa-nm">
                                    <Show
                                      when={faceOf(row())}
                                      fallback={
                                        <span class="fa-mk" aria-hidden="true">
                                          <Icon name={row().kind === "groups" ? "users" : "question-mark"} />
                                        </span>
                                      }
                                    >
                                      {(name) => (
                                        <span class="fa-mk" data-kind="person" style={{ "--fa-c": personColor(name()) }} aria-hidden="true">
                                          {initials(name())}
                                        </span>
                                      )}
                                    </Show>
                                    <div class="fa-trunc">
                                      <h1>{displayName(row())}</h1>
                                      <div class="fa-meta">
                                        <code>{row().name}</code> · {row().kind === "users" ? t().personalDirectory : t().groupDirectory} ·{" "}
                                        {t()[row().area]}
                                      </div>
                                    </div>
                                    <div class="fa-x">
                                      <Button variant="ghost" icon="x" label={t().close} href={href({ open: undefined })} />
                                    </div>
                                  </div>
                                  <Show when={problem(row()) && row().reason}>
                                    <div class="fa-problem" data-tone={row().status === "conflict" ? undefined : "warn"}>
                                      <Icon name="alert-triangle" />
                                      <div>
                                        <b>{stateWord(row().status)}.</b> <AdminIssue code={row().reason} />
                                      </div>
                                    </div>
                                  </Show>
                                  <div class="fa-acts">
                                    <Show when={row().actions.browse}>
                                      <Button
                                        icon="folder-open"
                                        href={href({ name: row().name, path: "", after: undefined, open: undefined })}
                                      >
                                        {t().viewContent}
                                      </Button>
                                    </Show>
                                    {rowDeed(row())}
                                  </div>
                                </div>
                                <div class="fa-dsec">
                                  <Facts
                                    fixedLabels
                                    items={[
                                      { label: t().root, value: storageInfo(row()).root, mono: true },
                                      { label: t().path, value: row().path, mono: true, copy: row().path },
                                      ...(row().area === "freeipa"
                                        ? [
                                            { label: "UID", value: row().uid === null ? t().unknown : String(row().uid), mono: true },
                                            { label: "GID", value: row().gid === null ? t().unknown : String(row().gid), mono: true },
                                          ]
                                        : [{ label: t().owner, value: storageInfo(row()).owner }]),
                                    ]}
                                  />
                                </div>
                                <Show when={row().actions.archive || row().actions.retire || row().actions.delete}>
                                  <div class="fa-dsec">
                                    <h2>{t().actions}</h2>
                                    <Show when={row().actions.archive}>
                                      <div class="fa-grow">
                                        <Icon name="archive" />
                                        <button type="button" class="fa-open" disabled={busy()} onClick={() => startArchive(row())}>
                                          {t().archiveAction}
                                        </button>
                                        <span class="fa-lv">{t().archiveConsequence}</span>
                                      </div>
                                    </Show>
                                    <Show when={row().actions.retire}>
                                      <div class="fa-grow">
                                        <Icon name="player-pause" />
                                        <button type="button" class="fa-open" disabled={busy()} onClick={() => void retire(row())}>
                                          {t().retire}
                                        </button>
                                        <span class="fa-lv">{t().retireConsequence}</span>
                                      </div>
                                    </Show>
                                    <Show when={row().actions.delete}>
                                      <div class="fa-grow" data-tone="bad">
                                        <Icon name="trash" />
                                        <button type="button" class="fa-open" disabled={busy()} onClick={() => deleteDirectory(row())}>
                                          {t().deleteForever}
                                        </button>
                                        <span class="fa-lv">{t().deleteConsequence}</span>
                                      </div>
                                    </Show>
                                  </div>
                                </Show>
                              </>
                            )}
                          </Show>
                        </aside>
                      </Show>
                    </div>
                  </Match>
                </Switch>
              </Match>
            </Switch>
          </div>
        </Canvas>
      </Pane>
      <Dialog
        title={archiving() ? t().archiveQuestion({ name: displayName(archiving()!) }) : ""}
        open={!!archiving()}
        onOpenChange={(next) => !next && setArchiving(undefined)}
        foot={
          <>
            <Button onClick={() => setArchiving(undefined)}>{t().cancel}</Button>
            <Button
              variant="primary"
              disabled={!archivePath().trim() || busy()}
              onClick={() => {
                const row = archiving();
                setArchiving(undefined);
                if (row) void run(() => actions.archive(row, archivePath().trim()));
              }}
            >
              {t().archiveAction}
            </Button>
          </>
        }
      >
        <Text>{t().archiveText}</Text>
        <Input label={t().archivePath} value={archivePath()} onInput={setArchivePath} spellcheck={false} />
      </Dialog>
      <Dialog
        title={deleting()?.title ?? ""}
        open={!!deleting()}
        onOpenChange={(next) => !next && setDeleting(undefined)}
        foot={
          <>
            <Button onClick={() => setDeleting(undefined)}>{t().cancel}</Button>
            <Button
              variant="primary"
              danger
              disabled={typed() !== deleting()?.path || busy()}
              onClick={() => {
                const next = deleting();
                setDeleting(undefined);
                if (next) void run(next.deed);
              }}
            >
              {t().deleteForever}
            </Button>
          </>
        }
      >
        <Text>{deleting()?.text}</Text>
        <Facts items={[{ label: t().path, value: deleting()?.path ?? "", mono: true }]} />
        <Input label={t().typePath} value={typed()} onInput={setTyped} spellcheck={false} autocomplete="off" />
        <Show when={typed() && typed() !== deleting()?.path}>
          <Text tone="bad">{t().pathMismatch}</Text>
        </Show>
        <Show when={deleting()?.archive}>
          {(row) => (
            <Text muted>
              {t().keepInstead}{" "}
              <Button
                variant="text"
                onClick={() => {
                  setDeleting(undefined);
                  startArchive(row());
                }}
              >
                {t().archiveAction}
              </Button>{" "}
              {t().archiveInstead}
            </Text>
          )}
        </Show>
      </Dialog>
      <MachineDialogs />
      <Show when={props.browse}>
        {(browse) => <Versions browse={browse()} entry={versionsOf()} onClose={() => setVersionsOf(undefined)} clock={props.clock} />}
      </Show>
    </AdminWorkspace>
  );
  return (
    <Show
      when={!denied()}
      fallback={
        <AdminWorkspace nav={props.nav}>
          <Pane label={t().storages}>
            <Failed illustration={<Illustration name="lock" />} text={t().storageAccessDenied} onRetry={refreshCurrentPath} />
          </Pane>
        </AdminWorkspace>
      }
    >
      {workspace()}
    </Show>
  );
}
