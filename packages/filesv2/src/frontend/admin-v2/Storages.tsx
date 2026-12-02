import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { navigateTo } from "@k2b/ssr/nav";
import { personColor } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  confirm,
  Dialog,
  Facts,
  HeadSearch,
  Icon,
  Input,
  Menu,
  type MenuEntry,
  type NavProps,
  Pane,
  Tabs,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, For, Match, Show, Switch } from "solid-js";
import type { AdminBrowseResult, AdminResult, ArchiveEntry, ArchivePage, FileEntry, InventoryEntry, InventoryState } from "../../contracts";
import AdminIssue from "../AdminIssue";
import { type AdminLocation, adminHref } from "../admin-location";
import { useAdminMessages } from "../admin-messages";
import { downloadEntry, fullPath, storageActions } from "./actions";
import { State } from "./drawing";
import { type AdminClock, initials, useAdminFormat } from "./format";
import { createMachines, type MachinesData } from "./Machines";
import { filesAdminMessages } from "./messages";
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

/** A file's sign by its extension, as the mockup colours them. */
const fileKind = (entry: FileEntry) => {
  if (entry.directory) return { kind: "folder", icon: "folder" };
  const ext = entry.name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf") return { kind: "pdf", icon: "file-type-pdf" };
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return { kind: "xls", icon: "file-spreadsheet" };
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic"].includes(ext)) return { kind: "img", icon: "photo" };
  return { kind: "doc", icon: "file-text" };
};

/**
 * Ablagen: the root's free space as the one figure, the exceptions as one line, the directories of people and groups,
 * the machine storages and the archive under tabs, a directory open beside the list, and the content of one
 * directory in place of the list. Ported from cloud-dev/files-admin-v2 v2 (screens 01–11).
 */
export default function Storages(props: StoragesData & { nav: NavProps; clock: AdminClock }) {
  const locale = useLocale();
  const t = () => filesAdminMessages.resolve([locale()]).t;
  const am = useAdminMessages();
  const f = useAdminFormat(() => props.clock);
  const toast = useToast();
  const actions = storageActions("");
  const location = () => props.location;
  const result = () => props.result;
  const href = (patch: Partial<AdminLocation>) => adminHref(location(), patch);
  const view = () => location().view;
  const rows = () => result().items;
  const open = () => (location().open ? rows().find((row) => row.name === location().open) : undefined);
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
  const deleteEntry = (browse: AdminBrowseResult, entry: FileEntry) =>
    startDelete({
      title: t().deleteEntry,
      text: t().deleteEntryText({ name: entry.name }),
      path: fullPath(browse, entry),
      deed: () => actions.deleteEntry(browse, entry),
    });
  const [versionsOf, setVersionsOf] = createSignal<FileEntry>();
  const [creatingMachine, setCreatingMachine] = createSignal(false);

  const directoryMenu = (row: InventoryEntry): MenuEntry[] => [
    { label: t().details, icon: "info-circle", href: href({ open: row.name, pane: undefined }) },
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
        navigateTo(href({ status: (value || undefined) as InventoryState | undefined, after: undefined, open: undefined })),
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
                    navigateTo(href({ area: value as "cloud" | "freeipa", after: undefined, open: undefined, pane: undefined })),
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
                onSearch: (text) => navigateTo(href({ q: text.trim() || undefined, after: undefined, open: undefined })),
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

  // ── the list of directories ──

  // ── the archive ──

  // ── the content of one directory, in place of the list ──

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
  const ownerOf = (browse: AdminBrowseResult) => rows().find((row) => row.name === browse.name);
  const contentTitle = (browse: AdminBrowseResult) => {
    const owner = ownerOf(browse);
    return owner ? displayName(owner) : browse.name;
  };

  // ── Ablagen › Maschinen ──
  const machineStorages = () => props.machines?.storages ?? { items: [], next: null };
  const machineGrants = () => props.machines?.grants;
  const machines = createMachines({
    location,
    storages: machineStorages,
    creating: creatingMachine,
    onCreating: setCreatingMachine,
  });
  const MachineDialogs = machines.Dialogs;

  const issue = () => result().issue;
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
  return (
    <AdminWorkspace nav={props.nav} head={props.browse ? undefined : head()}>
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
                      when={browse().items.length > 0}
                      fallback={
                        <div class="fa-empty">
                          <span class="fa-ic">
                            <Icon name="folder" />
                          </span>
                          <div class="fa-t2">{t().emptyFolder}</div>
                        </div>
                      }
                    >
                      <table class="fa-t" data-rows="">
                        <thead>
                          <tr>
                            <th>{t().name}</th>
                            <th data-num="">{t().size}</th>
                            <th>{t().modified}</th>
                            <th>
                              <span class="fa-sr">{t().actions}</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          <For each={browse().items}>
                            {(entry) => (
                              <tr>
                                <td data-fit="">
                                  <div class="fa-cell">
                                    <span class="fa-sign" data-kind={fileKind(entry).kind} aria-hidden="true">
                                      <Icon name={fileKind(entry).icon} />
                                    </span>
                                    <Show when={entry.directory} fallback={<span class="fa-trunc">{entry.name}</span>}>
                                      <a class="fa-open fa-ttl fa-trunc" href={href({ path: entry.path, after: undefined })}>
                                        {entry.name}
                                      </a>
                                    </Show>
                                  </div>
                                </td>
                                <td data-num="" class="fa-muted">
                                  {entry.directory ? "—" : f.bytes(entry.size)}
                                </td>
                                <td class="fa-muted fa-tab">{f.short(entry.modified)}</td>
                                <td data-end="">
                                  <Show when={!entry.directory}>
                                    <span class="fa-ra">
                                      <Show when={browse().versioningEnabled}>
                                        <Button
                                          variant="ghost"
                                          icon="history"
                                          label={t().versionsOf({ name: entry.name })}
                                          onClick={() => setVersionsOf(entry)}
                                        />
                                      </Show>
                                      <Button
                                        variant="ghost"
                                        icon="download"
                                        label={t().downloadName({ name: entry.name })}
                                        onClick={() =>
                                          void downloadEntry(browse(), entry, t().failed).catch((error) =>
                                            toast(error.message, { status: "bad" }),
                                          )
                                        }
                                      />
                                    </span>
                                  </Show>{" "}
                                  <span class="fa-dots">
                                    <Menu
                                      label={t().actionsFor({ name: entry.name })}
                                      items={[
                                        { label: t().delete, icon: "trash", danger: true, onClick: () => deleteEntry(browse(), entry) },
                                      ]}
                                    />
                                  </span>
                                </td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                      </table>
                      <For each={browse().items}>
                        {(entry) => (
                          <a class="fa-prow" href={entry.directory ? href({ path: entry.path, after: undefined }) : undefined}>
                            <span class="fa-sign" data-kind={fileKind(entry).kind} aria-hidden="true">
                              <Icon name={fileKind(entry).icon} />
                            </span>
                            <div class="fa-pb">
                              <div class="fa-l1">{entry.name}</div>
                              <div class="fa-l2">
                                {entry.directory ? "" : `${f.bytes(entry.size)} · `}
                                {f.when(entry.modified)}
                              </div>
                            </div>
                          </a>
                        )}
                      </For>
                      <Show when={browse().next}>
                        {(next) => (
                          <div class="fa-lfoot">
                            <Button href={href({ after: next() })}>{t().more}</Button>
                          </div>
                        )}
                      </Show>
                    </Show>
                  </>
                )}
              </Match>
              <Match when={issue()}>
                <div class="fa-empty">
                  <span class="fa-ic" data-tone={areaOff() ? undefined : "bad"}>
                    <Icon name={areaOff() ? "plug-off" : "plug-connected-x"} />
                  </span>
                  <div class="fa-t1">{areaOff() ? t().areaOff : t().unreachable}</div>
                  <div class="fa-t2">
                    <AdminIssue code={issue()} /> {areaOff() ? "" : t().unreachableText}
                  </div>
                  <div class="fa-acts">
                    <Button
                      variant="primary"
                      href={adminHref({ ...location(), view: "settings" }, { open: undefined, q: undefined, status: undefined })}
                    >
                      {t().openSettings}
                    </Button>
                    <Show when={!areaOff()}>
                      <Button icon="refresh" href={href({})}>
                        {t().tryAgain}
                      </Button>
                    </Show>
                  </div>
                </div>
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
                        when={machineStorages().items.length > 0}
                        fallback={
                          <div class="fa-empty">
                            <span class="fa-ic">
                              <Icon name="robot" />
                            </span>
                            <div class="fa-t1">{t().machinesEmpty}</div>
                            <div class="fa-t2">{t().machinesEmptyText}</div>
                          </div>
                        }
                      >
                        <div class="fa-split" data-single={machines.open() ? undefined : ""}>
                          <div class="fa-lst">
                            <table class="fa-t" data-rows="">
                              <thead>
                                <tr>
                                  <th>{t().machineStorage}</th>
                                  <th>{t().machineState}</th>
                                </tr>
                              </thead>
                              <tbody>
                                <For each={machineStorages().items}>
                                  {(storage) => (
                                    <tr data-sel={storage.id === location().open ? "" : undefined}>
                                      <td data-fit="">
                                        <div class="fa-cell">
                                          <span class="fa-sign" data-kind="bot" aria-hidden="true">
                                            <Icon name="robot" />
                                          </span>
                                          <a
                                            class="fa-open fa-ttl fa-trunc"
                                            href={href({ open: storage.id })}
                                            aria-current={storage.id === location().open ? "true" : undefined}
                                          >
                                            {t().storageOf({ owner: storage.owner.name })}
                                          </a>
                                        </div>
                                      </td>
                                      <td>
                                        <span class="fa-state" data-tone={storage.state === "active" ? "quiet" : "run"}>
                                          {machines.stateWord(storage.state)}
                                        </span>
                                      </td>
                                    </tr>
                                  )}
                                </For>
                              </tbody>
                            </table>
                            <For each={machineStorages().items}>
                              {(storage) => (
                                <a class="fa-prow" href={href({ open: storage.id })}>
                                  <span class="fa-sign" data-kind="bot" aria-hidden="true">
                                    <Icon name="robot" />
                                  </span>
                                  <div class="fa-pb">
                                    <div class="fa-l1">{t().storageOf({ owner: storage.owner.name })}</div>
                                    <div class="fa-l2">{machines.stateWord(storage.state)}</div>
                                  </div>
                                </a>
                              )}
                            </For>
                            <Show when={location().after || machineStorages().next}>
                              <div class="fa-lfoot">
                                <Show when={location().after}>
                                  <Button href={href({ after: undefined, open: undefined })}>{t().first}</Button>
                                </Show>
                                <Show when={machineStorages().next}>
                                  {(next) => <Button href={href({ after: next(), open: undefined })}>{t().more}</Button>}
                                </Show>
                              </div>
                            </Show>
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
                                  <h2>
                                    {t().folderGrants} <span class="fa-c">{machineGrants()?.items.length ?? 0}</span>
                                    <span class="fa-end">
                                      <Button variant="text" icon="plus" disabled={machines.busy()} onClick={machines.startGrant}>
                                        {t().grantAccess}
                                      </Button>
                                    </span>
                                  </h2>
                                  <Show when={(machineGrants()?.items.length ?? 0) > 0} fallback={<p class="fa-hint">{t().noGrants}</p>}>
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
                        when={(props.archives?.items.length ?? 0) > 0}
                        fallback={
                          <div class="fa-empty">
                            <span class="fa-ic">
                              <Icon name="archive" />
                            </span>
                            <div class="fa-t1">{t().archiveEmpty}</div>
                            <div class="fa-t2">{t().archiveEmptyText}</div>
                          </div>
                        }
                      >
                        <table class="fa-t" data-rows="">
                          <thead>
                            <tr>
                              <th>{t().directories}</th>
                              <th>{t().originalPath}</th>
                              <th>{t().archived}</th>
                              <th>{t().state}</th>
                              <th>
                                <span class="fa-sr">{t().actions}</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            <For each={props.archives?.items ?? []}>
                              {(row) => (
                                <tr>
                                  <td data-fit="">
                                    <div class="fa-cell">
                                      <span class="fa-sign" aria-hidden="true">
                                        <Icon name={row.kind === "groups" ? "users" : "user"} />
                                      </span>
                                      <Show when={row.state === "archived"} fallback={<span class="fa-ttl fa-trunc">{row.name}</span>}>
                                        <a class="fa-open fa-ttl fa-trunc" href={href({ archiveId: row.id, path: "", after: undefined })}>
                                          {row.name}
                                        </a>
                                      </Show>
                                    </div>
                                  </td>
                                  <td data-fit="">
                                    <code class="fa-muted">{row.originalPath}</code>
                                  </td>
                                  <td class="fa-muted fa-tab">{f.short(row.createdAt)}</td>
                                  <td>
                                    <Show when={row.state === "pending"}>
                                      <State tone="run">{t().archiving}</State>
                                    </Show>
                                  </td>
                                  <td data-end="">
                                    <Show
                                      when={row.canRetry && row.operationId}
                                      fallback={
                                        <Show when={row.canRestore}>
                                          <span class="fa-ra">
                                            <Button variant="ghost" disabled={busy()} onClick={() => void restore(row)}>
                                              {t().restore}
                                            </Button>
                                          </span>
                                        </Show>
                                      }
                                    >
                                      <Button disabled={busy()} onClick={() => void retry(row.operationId!)}>
                                        {t().retry}
                                      </Button>
                                    </Show>{" "}
                                    <Show when={row.canRestore || row.canDelete}>
                                      <span class="fa-dots">
                                        <Menu
                                          label={t().actionsFor({ name: row.name })}
                                          items={[
                                            ...(row.state === "archived"
                                              ? [
                                                  {
                                                    label: t().viewContent,
                                                    icon: "folder-open",
                                                    href: href({ archiveId: row.id, path: "", after: undefined }),
                                                  },
                                                ]
                                              : []),
                                            ...(row.canRestore
                                              ? [{ label: t().restore, icon: "restore", onClick: () => void restore(row) }]
                                              : []),
                                            ...(row.canDelete
                                              ? [
                                                  {
                                                    label: t().deleteForever,
                                                    icon: "trash",
                                                    danger: true,
                                                    onClick: () => deleteArchive(row),
                                                  },
                                                ]
                                              : []),
                                          ]}
                                        />
                                      </span>
                                    </Show>
                                  </td>
                                </tr>
                              )}
                            </For>
                          </tbody>
                        </table>
                        <For each={props.archives?.items ?? []}>
                          {(row) => (
                            <a
                              class="fa-prow"
                              href={row.state === "archived" ? href({ archiveId: row.id, path: "", after: undefined }) : undefined}
                            >
                              <span class="fa-sign" aria-hidden="true">
                                <Icon name={row.kind === "groups" ? "users" : "user"} />
                              </span>
                              <div class="fa-pb">
                                <div class="fa-l1">{row.name}</div>
                                <div class="fa-l2">
                                  {row.state === "pending" ? <State tone="run">{t().archiving}</State> : f.when(row.createdAt)} ·{" "}
                                  <span class="fa-mono">{row.originalPath}</span>
                                </div>
                              </div>
                            </a>
                          )}
                        </For>
                        <div class="fa-lfoot">
                          <span>{t().archiveFoot}</span>
                          <span class="fa-sp" />
                          <Show when={props.archives?.next}>{(next) => <Button href={href({ after: next() })}>{t().more}</Button>}</Show>
                        </div>
                      </Show>
                    </>
                  </Match>
                  <Match when={true}>
                    <div class="fa-split" data-single={detailOpen() ? undefined : ""}>
                      <div class="fa-lst">
                        <Show
                          when={rows().length > 0}
                          fallback={
                            <div class="fa-empty">
                              <span class="fa-ic">
                                <Icon name="folders" />
                              </span>
                              <div class="fa-t2">{location().q ? t().noEntriesSearch({ search: location().q! }) : t().noEntries}</div>
                            </div>
                          }
                        >
                          <table class="fa-t" data-rows="">
                            <thead>
                              <tr>
                                <th>{location().kind === "groups" ? t().group : t().person}</th>
                                <th>{t().state}</th>
                                <th>{t().path}</th>
                                <th>
                                  <span class="fa-sr">{t().actions}</span>
                                </th>
                              </tr>
                            </thead>
                            <tbody>
                              <For each={rows()}>
                                {(row) => (
                                  <tr
                                    data-sel={row.name === location().open ? "" : undefined}
                                    data-dim={row.status === "retired" || row.status === "legacy" ? "" : undefined}
                                  >
                                    <td data-fit="">
                                      <div class="fa-cell">
                                        <Switch
                                          fallback={
                                            <span class="fa-sign" aria-hidden="true">
                                              <Icon name="users" />
                                            </span>
                                          }
                                        >
                                          <Match when={row.displayName === null}>
                                            <span class="fa-sign" data-kind="unknown" aria-hidden="true">
                                              <Icon name="question-mark" />
                                            </span>
                                          </Match>
                                          <Match when={row.kind !== "groups" && row.displayName}>
                                            {(name) => <Avatar name={name()} decorative />}
                                          </Match>
                                        </Switch>
                                        <a
                                          class="fa-open fa-ttl fa-trunc"
                                          href={href({ open: row.name, pane: undefined })}
                                          aria-current={row.name === location().open ? "true" : undefined}
                                        >
                                          {displayName(row)}
                                        </a>
                                      </div>
                                    </td>
                                    <td>
                                      <State tone={STATE_TONE[row.status]}>{stateWord(row.status)}</State>
                                    </td>
                                    <td data-fit="">
                                      <code class="fa-muted">{row.path}</code>
                                    </td>
                                    <td data-end="">
                                      {rowDeed(row)}{" "}
                                      <span class="fa-dots">
                                        <Menu label={t().actionsFor({ name: displayName(row) })} items={directoryMenu(row)} />
                                      </span>
                                    </td>
                                  </tr>
                                )}
                              </For>
                            </tbody>
                          </table>
                          <For each={rows()}>
                            {(row) => (
                              <a
                                class="fa-prow"
                                href={href({ open: row.name, pane: undefined })}
                                data-dim={row.status === "retired" || row.status === "legacy" ? "" : undefined}
                              >
                                <Switch
                                  fallback={
                                    <span class="fa-sign" aria-hidden="true">
                                      <Icon name="users" />
                                    </span>
                                  }
                                >
                                  <Match when={row.displayName === null}>
                                    <span class="fa-sign" data-kind="unknown" aria-hidden="true">
                                      <Icon name="question-mark" />
                                    </span>
                                  </Match>
                                  <Match when={row.kind !== "groups" && row.displayName}>
                                    {(name) => <Avatar name={name()} decorative />}
                                  </Match>
                                </Switch>
                                <div class="fa-pb">
                                  <div class="fa-l1">{displayName(row)}</div>
                                  <div class="fa-l2">
                                    <span class="fa-mono">{row.path}</span>
                                    <Show when={row.status !== "existing"}>
                                      {" · "}
                                      <State tone={STATE_TONE[row.status]}>{stateWord(row.status)}</State>
                                    </Show>
                                  </div>
                                </div>
                              </a>
                            )}
                          </For>
                          <Show when={location().after || result().next}>
                            <div class="fa-lfoot">
                              <Show when={location().after}>
                                <Button href={href({ after: undefined, open: undefined })}>{t().first}</Button>
                              </Show>
                              <Show when={result().next}>
                                {(next) => <Button href={href({ after: next(), open: undefined })}>{t().more}</Button>}
                              </Show>
                            </div>
                          </Show>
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
                                  <Show when={pendingHomes().length > 0} fallback={<p class="fa-hint">{t().homesNone}</p>}>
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
                                      { label: t().root, value: result().configuration[row().area].root, mono: true },
                                      { label: t().path, value: row().path, mono: true, copy: row().path },
                                      ...(row().area === "freeipa"
                                        ? [
                                            { label: "UID", value: row().uid === null ? t().unknown : String(row().uid), mono: true },
                                            { label: "GID", value: row().gid === null ? t().unknown : String(row().gid), mono: true },
                                          ]
                                        : [{ label: t().owner, value: t().cloudOwnership }]),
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
        <Canvas label={deleting()?.title ?? ""}>
          <div class="fa fa-dlg">
            <p>{deleting()?.text}</p>
            <div class="fa-pathbox">{deleting()?.path}</div>
          </div>
        </Canvas>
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
}
