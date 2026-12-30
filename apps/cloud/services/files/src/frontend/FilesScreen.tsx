import { AccessSummary } from "@k2b/cloud/access/v2";
import { chooseFiles } from "@k2b/cloud/browser/files";
import { live } from "@k2b/cloud/browser/live";
import { layout } from "@k2b/cloud/ssr/layout-runtime";
import { protectUnsavedInput } from "@k2b/ssr/nav";
import { query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  announce,
  Bar,
  Button,
  Dialog,
  Empty,
  Failed,
  FileDropTarget,
  Illustration,
  Inline,
  Menu,
  Notice,
  navRail,
  Pane,
  Path,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import type { BlankFile, FolderItem, FolderView, Storage } from "../contracts";
import { MAX_REQUEST_BYTES } from "../contracts";
import { FilesLiveEventSchema } from "../live-events";
import { createCalm } from "./calm";
import { EntryList, type EntryListHandle } from "./EntryList";
import { FilesNav } from "./FilesNav";
import { createFolderList, type Shown, type Visit } from "./folder-list";
import { focusNowhere, LIST, letGo } from "./list-place";
import { useFilesMessages } from "./messages";
import { NameDialog, type NameTask } from "./NameDialog";
import { blankFiles, newMenu } from "./new-menu";
import { chooseSort, contentHref, NOWHERE, type Place, placeHref } from "./place";
import { placeMemory } from "./place-memory";
import {
  createBlankFile,
  createFolder,
  freeName,
  isGone,
  loadStorages,
  type Problem,
  readEntry,
  renameEntry,
  reasonOf as requestReason,
} from "./requests";
import { NewStorageDialog, StorageLooksDialog, type Viewer } from "./StorageDialog";
import { fileSize } from "./sizes";
import { createStorageTasks } from "./storage-tasks";
import { createUploads } from "./uploads";

export type FilesScreenProps = {
  /** What the address names; null for My files of an account that has none. */
  place: Place | null;
  /** The first page of its folder; null when there is nothing here for this person. */
  view: FolderView | null;
  /** The storage the address names, when it is deleted and this person can bring it back. */
  deleted: Storage | null;
  /** The first page could not be read. */
  failed: boolean;
  /** Every storage the person can read; null when they could not be read. */
  storages: Storage[] | null;
  /** The live updates that the first page already holds. */
  cursor: string | null;
  /** The server's moment, so the server and the first browser render write the same words. */
  now: string;
  timeZone: string;
  viewer: Viewer;
};

/** Storages, folders and files: the navigation, one folder with its path, and what can be done with what it holds. */
export const FilesScreen = (props: FilesScreenProps) => {
  const locale = useLocale();
  const t = useFilesMessages();
  const toast = useToast();
  const start: Place = props.place ?? { id: NOWHERE, sort: "name", direction: "asc", tiles: false };

  // ── The storages ──
  const storages = query.create<string, Storage[]>({
    source: () => "all",
    initial: props.storages ? { source: "all", data: props.storages } : undefined,
    load: (_source, { abortSignal }) => loadStorages(abortSignal),
  });
  const home = createMemo(() => storages.data()?.find((storage) => storage.personal)?.id ?? null);
  const readStorages = () => void storages.refresh().catch(() => {});
  live.create({
    url: "/api/files/live",
    channel: "all",
    scope: () => ({}),
    cursor: props.cursor,
    parse: (data) => FilesLiveEventSchema.parse(data),
    async apply(events) {
      if (events.some(({ data }) => data.type === "storage.changed")) await storages.invalidate();
    },
    async resync() {
      await storages.invalidate();
    },
  });

  // ── The folder ──
  const calm = createCalm();
  const [rows, setRows] = createSignal<EntryListHandle>();
  /** The entry that stands out: a file the address names, or one the person has just made. */
  const [marked, setMarked] = createSignal<string | null>(props.view?.fileId ?? null);
  const markedNow = calm.hold(marked);
  /**
   * What shall get the focus as soon as it is there. The list moves for it only while the person has done nothing since
   * they asked (`untouched`): what comes late is there and waits to be looked at.
   */
  let wish: { ids: readonly string[]; reveal: boolean; untouched: () => boolean; late?: true } | null = null;
  const remember = ({ visit }: Visit) => {
    const spot = rows()?.spot();
    if (spot) placeMemory.set(visit, spot);
  };
  const list = createFolderList({
    place: start,
    view: props.view,
    failed: props.failed,
    home,
    cursor: props.cursor,
    calm,
    onLeave: (before, next) => {
      remember(before);
      // Another folder or an earlier place gets its own focus below.
      const { id, visit, tiles } = next.place;
      if (id !== before.id || placeMemory.get(visit)) letGo(tiles === before.tiles && next.items.length > 0);
    },
  });
  const shown = list.shown;
  const folder = () => shown()?.folder ?? null;
  const here = () => folder()?.path.at(-1);
  const above = () => folder()?.path.at(-2);
  const writable = () => (folder()?.storage.permission ?? "read") !== "read";
  const nameOf = (level: { id: string; name: string | null } | undefined) =>
    level === undefined ? t().app : (level.name ?? (folder()?.storage.personal ? t().myFiles : (folder()?.storage.name ?? t().app)));
  const tasks = createStorageTasks({
    storages: storages.data,
    current: () => folder()?.storage ?? null,
    missing: () => {
      const now = shown();
      return now && !now.folder ? now.place.id : null;
    },
    deleted: props.deleted,
    timeZone: props.timeZone,
    reread: async () => {
      await Promise.all([list.refresh(), storages.refresh().catch(() => {})]);
    },
    open: (id) => go(id),
    openHome: () => go(home() ?? NOWHERE),
  });
  const title = () => (folder() ? nameOf(here()) : shown() ? (tasks.deleted()?.name ?? t().gone) : t().app);
  const at = (id: string): Place => ({ ...list.place(), id });
  const href = (id: string) => placeHref(at(id), home());
  const go = (id: string) => list.go(at(id));
  const count = () => {
    const found = folder()?.count ?? 0;
    return t().entries({ count: found, shown: new Intl.NumberFormat(locale()).format(found) });
  };

  // The sign of what opens turns only when it takes long enough to be noticed.
  const [slow, setSlow] = createSignal(false);
  createEffect(() => {
    setSlow(false);
    if (!list.opening()) return;
    const timer = setTimeout(() => setSlow(true), 200);
    onCleanup(() => clearTimeout(timer));
  });
  const opening = () => (slow() && list.opening()?.id !== shown()?.place.id ? (list.opening()?.id ?? null) : null);

  const grant = () => {
    const now = shown();
    // What is shown may be older than the answer that made the wish, while a pointer is down or a menu is open.
    if (!wish || !now || list.behind()) return;
    const asked = wish;
    const id = asked.ids.find((each) => now.items.some((item) => item.id === each));
    if (!id || (id !== asked.ids[0] && !now.complete)) {
      if (now.complete) wish = null;
      return;
    }
    wish = null;
    queueMicrotask(() => {
      if (document.querySelector("dialog[open]")) return;
      if (asked.untouched()) return rows()?.focus(id, asked.reveal);
      // The person has gone on. A focus that stands nowhere goes into the list they opened, and the list stays put.
      if (!asked.late && focusNowhere()) rows()?.focus(id, false);
    });
  };
  createEffect(
    on([shown, list.behind], ([now], previous) => {
      const before = previous?.[0];
      if (!now || !before || now === before) return grant();
      if (now.place.visit !== before.place.visit) {
        const other = now.place.id !== before.place.id;
        const spot = placeMemory.get(now.place.visit);
        if (other) setMarked(now.folder?.fileId ?? null);
        if (spot) wish = spot.focus.length ? { ids: spot.focus, reveal: false, untouched: list.untouched() } : null;
        else if (other) {
          // Out of a folder the focus stands on it, elsewhere on the first row.
          const left = before.folder?.path.at(-1)?.id;
          const id = now.folder?.fileId ?? now.items.find((item) => item.id === left)?.id ?? now.items[0]?.id;
          wish = id ? { ids: [id], reveal: true, untouched: list.untouched() } : null;
        }
        if (other && now.folder) announce(`${title()}, ${count()}`);
        layout.update({ title: title(), breadcrumbs: [{ title: title() }] });
      } else if (title() !== document.title) layout.update({ title: title(), breadcrumbs: [{ title: title() }] });
      grant();
    }),
  );
  onMount(() => {
    const spot = placeMemory.get(list.place().visit);
    const id = marked();
    if (spot?.focus.length) wish = { ids: spot.focus, reveal: false, untouched: list.untouched() };
    else if (id && !spot) wish = { ids: [id], reveal: true, untouched: list.untouched() };
    grant();
    const leave = () => {
      const now = shown();
      if (now) remember(now.place);
    };
    window.addEventListener("pagehide", leave);
    onCleanup(() => window.removeEventListener("pagehide", leave));
  });
  // My files opens as soon as it is known which storage that is.
  createEffect(() => {
    const id = home();
    if (id && list.place().id === NOWHERE) untrack(() => list.go(at(id), { replace: true }));
  });

  // ── What can be done ──
  const reasonOf = (problem: Problem) => requestReason(t(), problem);
  const failedToast = (message: string, retry?: () => unknown) =>
    toast(message, { status: "bad", keep: true, ...(retry ? { retry } : {}) });
  const refreshed = (problem: Problem) => {
    if (isGone(problem.status)) void list.refresh();
  };
  const [task, setTask] = createSignal<NameTask | null>(null);
  /** Shows what a deed has made, unless the person has gone on to another folder meanwhile. */
  const showEntry = async (folderId: string, id: string, untouched: () => boolean, late?: true) => {
    if (here()?.id !== folderId) return;
    setMarked(id);
    await list.refresh();
    if (here()?.id !== folderId) return;
    wish = { ids: [id], reveal: true, untouched, late };
    grant();
  };

  /** Leads to a file from wherever the person is now: to its row here, or to the folder it is in. */
  const leadTo = async (id: string) => {
    const untouched = calm.since();
    const found = await readEntry(id);
    if (!found.ok) return void failedToast(reasonOf(found.problem), isGone(found.problem.status) ? undefined : () => void leadTo(id));
    const folderId = found.data.folderId ?? found.data.storageId;
    if (here()?.id === folderId) void showEntry(folderId, id, untouched);
    else go(id);
  };

  /** Files whose download was asked for and has not begun: a second press adds none. */
  const saving = new Set<string>();
  const download = async (item: Pick<FolderItem, "id" | "name">) => {
    if (saving.has(item.id)) return;
    saving.add(item.id);
    const found = await readEntry(item.id);
    saving.delete(item.id);
    if (!found.ok) {
      refreshed(found.problem);
      return void failedToast(reasonOf(found.problem), isGone(found.problem.status) ? undefined : () => void download(item));
    }
    // The link names no page: the browser saves what comes, and an answer without a file never replaces this page.
    const link = document.createElement("a");
    link.href = contentHref(item.id);
    link.download = found.data.name ?? item.name;
    link.click();
  };

  const rename = (item: Pick<FolderItem, "id" | "name">) => {
    const folderId = here()?.id;
    if (!folderId || !writable()) return;
    setTask({
      title: t().rename,
      name: item.name,
      action: t().rename,
      place: nameOf(here()),
      async run(name) {
        if (name === item.name) return { ok: true, data: null };
        const untouched = calm.since();
        const result = await renameEntry(item.id, name);
        if (result.ok) {
          toast(t().renamed({ name: result.data.name ?? name }), { status: "ok" });
          void showEntry(folderId, item.id, untouched);
        } else refreshed(result.problem);
        return result;
      },
    });
  };

  const uploads = createUploads(calm, ({ target, untouched, stored, failed }) => {
    const last = stored.at(-1);
    if (last) {
      const said = stored.length === 1 ? t().uploaded({ name: last.name ?? "" }) : t().uploadedMany({ count: stored.length });
      // The list stays where somebody has gone meanwhile, so the notice leads to the file.
      const show = { label: t().show, onClick: () => void leadTo(last.id) };
      toast(said, { status: "ok", ...(untouched() && here()?.id === target.id ? {} : { action: show }) });
      void showEntry(target.id, last.id, untouched, true);
    }
    for (const { job, problem } of failed) {
      if (problem !== "too large" && problem.code === "NAME_TAKEN") {
        void askForName(job.target, job.file, job.name);
        continue;
      }
      const tooLarge = problem === "too large";
      const reason = tooLarge ? t().tooLarge({ size: fileSize(MAX_REQUEST_BYTES, locale()) }) : reasonOf(problem);
      const again = !tooLarge && !isGone(problem.status) && problem.status !== 413;
      if (!tooLarge) refreshed(problem);
      failedToast(
        t().uploadFailed({ name: job.name, reason }),
        again ? () => uploads.add(job.target, [{ file: job.file, name: job.name }]) : undefined,
      );
    }
  });
  // Leaving would break the upload off. Going to another folder does not: this page stays and goes on with it.
  protectUnsavedInput({
    dirty: () => uploads.current() !== null,
    confirm: () => Dialog.confirm({ title: t().leaveUpload, description: t().leaveUploadText, confirm: t().leave, cancel: t().stay }),
  });
  // A browser opens a file that nobody takes in place of the page, for example one dropped where a person only reads.
  onMount(() => {
    const refuse = (event: DragEvent) => {
      if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", refuse);
    window.addEventListener("drop", refuse);
    onCleanup(() => {
      window.removeEventListener("dragover", refuse);
      window.removeEventListener("drop", refuse);
    });
  });
  /** Files whose name is taken wait here until the person has answered for the one before. */
  const [taken, setTaken] = createSignal<readonly NameTask[]>([]);
  const askForName = async (target: { id: string; name: string }, file: File, name: string) => {
    const free = await freeName(target.id, name);
    const suggestion = free.ok ? free.data : name;
    setTaken((tasks) => [
      ...tasks,
      {
        title: t().uploadTaken,
        meta: t().nameTaken({ name: target.name }),
        name: suggestion,
        action: t().upload,
        place: target.name,
        async run(chosen) {
          // Asked first, so a name that is taken shows at the field; the upload itself decides again.
          const check = await freeName(target.id, chosen);
          if (!check.ok) return check;
          if (check.data !== chosen.trim().normalize("NFC"))
            return { ok: false, problem: { status: 409, code: "NAME_TAKEN", message: null } };
          uploads.add(target, [{ file, name: chosen }]);
          return { ok: true, data: null };
        },
      },
    ]);
  };
  const target = () => {
    const level = here();
    return level && writable() ? { id: level.id, name: nameOf(level) } : null;
  };
  let choosing = false;
  const upload = async () => {
    const into = target();
    if (!into || choosing) return;
    choosing = true;
    const files = await chooseFiles({ multiple: true, maxBytes: MAX_REQUEST_BYTES }).finally(() => {
      choosing = false;
    });
    if (files.length)
      uploads.add(
        into,
        files.map((file) => ({ file })),
      );
  };

  const create = async (kind: "folder" | BlankFile["type"]) => {
    const into = target();
    if (!into) return;
    const blank = kind === "folder" ? null : blankFiles[kind];
    const usual = blank ? `${t()[blank.name]}.${blank.extension}` : t().newFolder;
    const free = await freeName(into.id, usual);
    if (!free.ok && isGone(free.problem.status)) {
      refreshed(free.problem);
      return void failedToast(reasonOf(free.problem));
    }
    if (here()?.id !== into.id) return;
    setTask({
      title: kind === "folder" ? t().newFolder : t().newTitle({ kind: t()[kind] }),
      meta: t().inPlace({ name: into.name }),
      name: free.ok ? free.data : usual,
      action: t().create,
      place: into.name,
      async run(name) {
        const untouched = calm.since();
        const result = kind === "folder" ? await createFolder(into.id, name) : await createBlankFile(into.id, { name, type: kind });
        if (!result.ok) {
          refreshed(result.problem);
          return result;
        }
        toast(t().created({ name: result.data.name ?? name }), { status: "ok" });
        if (kind === "folder") go(result.data.id);
        else void showEntry(into.id, result.data.id, untouched);
        return result;
      },
    });
  };
  const newItems = () =>
    newMenu(t(), { upload: () => void upload(), folder: () => void create("folder"), blank: (type) => void create(type) });

  // Whoever loses the storage loses what stands over it too: a name that is being typed, and files on their way there.
  // Going to another place takes nothing away: an upload goes on, and its own folder answers for it.
  createEffect(
    on(shown, (now, before: Shown | null | undefined) => {
      if (!now || !before?.folder || before.key !== now.key) return now;
      const wrote = before.folder.storage.permission !== "read";
      if (now.folder && (!wrote || now.folder.storage.permission !== "read")) return now;
      setTask(null);
      setTaken([]);
      uploads.stop();
      return now;
    }),
  );

  /** What a manager can do with the storage on the screen, from every folder and, for its name, from the top one. */
  const storageMenu = () => {
    const storage = folder()?.storage;
    return storage ? tasks.menu(storage, above() ? "folder" : "page") : [];
  };
  /** Everyone who has access, as the answer that brought this folder says it: only managers get it. */
  const access = () => folder()?.storage.access ?? null;
  const openAccess = () => {
    const storage = folder()?.storage;
    if (storage) void tasks.access(storage);
  };

  const sortMenu = () => [
    {
      title: t().sortBy,
      choice: list.place().sort,
      onChoose: (value: string) => list.go(chooseSort(list.place(), value as Place["sort"])),
      items: (["name", "changed", "size"] as const).map((value) => ({ value, label: t()[value] })),
    },
  ];
  const switchView = () => {
    remember(list.place());
    list.go({ ...list.place(), tiles: !list.place().tiles }, { replace: true });
  };
  const openUp = () => {
    const parent = above();
    if (parent) go(parent.id);
  };
  const keys = (event: KeyboardEvent) => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    if (event.target.closest("input, textarea, [contenteditable], dialog, [role=dialog], [role=menu]")) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.key === "Backspace" && above()) {
      event.preventDefault();
      openUp();
    }
    if (event.key === "Escape" && list.cancel()) event.preventDefault();
  };
  onMount(() => {
    document.addEventListener("keydown", keys);
    onCleanup(() => document.removeEventListener("keydown", keys));
  });

  const head = () => (
    <Bar
      start={
        // On the phone the path gives way to the shell's title; what stands beside it stays.
        <Inline>
          <Show when={above()}>
            {(parent) => (
              <Button
                variant="ghost"
                icon="arrow-up"
                label={t().up({ name: nameOf(parent()) })}
                busy={opening() === parent().id}
                href={href(parent().id)}
                onNavigate={openUp}
              />
            )}
          </Show>
          <Menu phoneOnly variant="ghost" icon="arrows-sort" items={sortMenu()} label={`${t().sortBy}: ${t()[list.place().sort]}`}>
            {t()[list.place().sort]}
          </Menu>
          <Path
            label={t().path}
            items={(folder()?.path ?? []).map((level, index, path) =>
              index === path.length - 1
                ? { label: nameOf(level) }
                : { label: nameOf(level), href: href(level.id), onNavigate: () => go(level.id) },
            )}
          />
        </Inline>
      }
      end={
        <>
          <Show when={(folder()?.count ?? 0) > 0}>
            <Text wideOnly muted type="row">
              {count()}
            </Text>
          </Show>
          <Show when={folder()?.storage.personal}>
            <Text wideOnly muted type="row" icon="lock" title={t().onlyYouHint}>
              {t().onlyYou}
            </Text>
          </Show>
          <Show
            when={access()}
            fallback={
              <Show when={writable() && !folder()?.storage.personal}>
                <Text wideOnly muted type="row" icon="pencil" title={t().canEditHint}>
                  {t().canEdit}
                </Text>
              </Show>
            }
          >
            {(entries) => (
              <Button wideOnly variant="ghost" tip={`${t().access}. ${t().accessScope}`} onClick={openAccess}>
                <AccessSummary entries={entries()} allowAuthenticated={false} />
              </Button>
            )}
          </Show>
          <Button
            variant="ghost"
            icon={list.place().tiles ? "list" : "layout-grid"}
            label={list.place().tiles ? t().asList : t().asTiles}
            onClick={() => switchView()}
          />
          <Menu variant="ghost" icon="dots" label={t().more} items={[...storageMenu(), ...sortMenu()]} />
          <Show
            when={writable()}
            fallback={
              // In the top folder the phone says it in the row under the head.
              <Text wideOnly={!above()} muted type="row" icon="eye" title={t().viewOnlyHint}>
                {t().viewOnly}
              </Text>
            }
          >
            <Menu variant="primary" icon="plus" items={newItems()}>
              {t().new}
            </Menu>
          </Show>
        </>
      }
    />
  );

  /** On the phone, under the head of a shared storage: who has access, or what this person may do here. */
  const phoneRow = () => (
    <Bar
      phoneOnly
      start={
        <Show
          when={access()}
          fallback={
            <Text muted type="row" icon={writable() ? "pencil" : "eye"} title={writable() ? t().canEditHint : t().viewOnlyHint}>
              {writable() ? t().canEdit : t().viewOnly}
            </Text>
          }
        >
          {(entries) => (
            <Button variant="ghost" flush forward onClick={openAccess}>
              <AccessSummary entries={entries()} allowAuthenticated={false} />
            </Button>
          )}
        </Show>
      }
    />
  );

  const empty = () => {
    const mine = () => folder()?.storage.personal === true && !above();
    return (
      <Show
        when={writable()}
        fallback={
          <Empty fill illustration={<Illustration name="folder" />} text={above() ? t().emptyFolderReader : t().emptyStorageReader} />
        }
      >
        <Empty
          fill
          illustration={<Illustration name="folder" />}
          text={mine() ? t().emptyMine : above() ? t().emptyFolder : t().emptyStorage}
          action={{ label: t().upload, icon: "upload", onClick: () => void upload() }}
          secondary={mine() ? { label: t().newStorage, icon: "plus", onClick: tasks.create } : undefined}
        />
      </Show>
    );
  };

  /** What could not be read, in its own words, and the way to read exactly that again. */
  const failure = createMemo(() => {
    const failed = list.failed();
    if (failed) return { text: failed.target.id === shown()?.place.id ? t().sortFailed : t().openFailed, retry: failed.retry };
    if (!shown()) return null;
    if (list.stale()) return { text: t().stale, retry: () => void list.refresh() };
    return list.cut() ? { text: t().cut, retry: list.loadRest } : null;
  });
  // Both come and go by themselves and change the height of the list, so they wait for the hand too.
  const notice = calm.hold(failure);
  const uploading = calm.hold(uploads.current);
  const notes = calm.hold(tasks.notes);
  /** My files is not known: the storages are unread, or the account has none of its own. */
  const nowhere = () => list.place().id === NOWHERE;
  const retryStart = () => (nowhere() ? readStorages() : void list.refresh());
  const toHome = () => {
    const id = home();
    return id ? { label: t().toMyFiles, icon: "home", href: href(id), onNavigate: () => go(id) } : undefined;
  };
  const task1 = createMemo(() => task() ?? taken()[0] ?? null);
  const closeTask = () => (task() ? setTask(null) : setTaken((tasks) => tasks.slice(1)));

  return (
    <>
      <Workspace
        collapsible={navRail}
        sidebar={
          <FilesNav
            storages={storages.data() ?? []}
            retry={storages.error() ? readStorages : null}
            timeZone={props.timeZone}
            title={title()}
            current={folder()?.storage.id ?? null}
            opening={opening()}
            href={href}
            go={go}
            onNew={tasks.create}
            menu={(storage) => tasks.menu(storage, "navigation")}
          />
        }
      >
        <Pane
          label={title()}
          scrollKey={LIST}
          head={<Show when={folder()}>{head()}</Show>}
          status={<Show when={folder() && !folder()?.storage.personal && !above()}>{phoneRow()}</Show>}
          below={
            <>
              <Show when={notice()}>
                {(found) => (
                  <Notice tone="warn" announce actions={[{ label: t().retry, onClick: found().retry }]}>
                    {found().text}
                  </Notice>
                )}
              </Show>
              <For each={notes()}>
                {(note) => (
                  <Notice
                    tone="warn"
                    announce
                    actions={
                      note.storage
                        ? [
                            { label: t().checkAccess, onClick: () => tasks.check(note) },
                            { label: t().understood, onClick: () => tasks.settle(note) },
                          ]
                        : [{ label: t().understood, onClick: () => tasks.settle(note) }]
                    }
                  >
                    {note.text}
                  </Notice>
                )}
              </For>
              <Show when={uploading()}>
                {(now) => (
                  <Bar
                    start={
                      <Text type="row" icon="upload">
                        {now().count > 1 ? t().uploadingOf(now()) : t().uploading(now())}
                      </Text>
                    }
                    end={
                      <Button variant="text" onClick={uploads.stop}>
                        {t().stopUpload}
                      </Button>
                    }
                  />
                )}
              </Show>
            </>
          }
        >
          <Show
            when={shown()}
            fallback={
              <Show when={nowhere() ? storages.error() : list.unread()}>
                <Failed fill illustration={<Illustration name="offline" />} text={t().loadFailed} onRetry={retryStart} />
              </Show>
            }
          >
            {(now) => (
              <Show
                when={now().folder}
                fallback={
                  <Show
                    when={tasks.deleted()}
                    fallback={
                      <Empty
                        fill
                        illustration={<Illustration name="search" />}
                        text={now().place.id === NOWHERE ? t().noHome : t().goneText}
                        action={toHome()}
                      />
                    }
                  >
                    {(storage) => (
                      <Empty
                        fill
                        illustration={<Illustration name="folder" />}
                        text={tasks.deletedText(storage())}
                        action={{ label: t().restore, icon: "restore", onClick: () => void tasks.restore(storage()) }}
                        secondary={toHome()}
                      />
                    )}
                  </Show>
                }
              >
                <Show when={now().items.length > 0} fallback={empty()}>
                  <EntryList
                    ref={setRows}
                    shown={now()}
                    tiles={list.place().tiles}
                    sort={list.place()}
                    marked={markedNow()}
                    calm={calm}
                    top={placeMemory.get(now().place.visit)?.top ?? null}
                    opening={opening()}
                    now={props.now}
                    timeZone={props.timeZone}
                    writable={writable()}
                    paging={list.paging}
                    href={href}
                    sortHref={(sort) => placeHref(chooseSort(list.place(), sort), home())}
                    onSort={(sort) => list.go(chooseSort(list.place(), sort))}
                    onOpen={(item) => go(item.id)}
                    onDownload={(item) => void download(item)}
                    onRename={rename}
                  />
                </Show>
              </Show>
            )}
          </Show>
          <Show when={target()}>
            {(into) => (
              <FileDropTarget
                label={t().dropHere({ name: into().name })}
                folders={{ maxEntries: 1000, onTooMany: () => void failedToast(t().noFolders) }}
                onFiles={(files, dropped) => {
                  // A folder has no upload of its own here: its files stay out instead of losing their place.
                  if (dropped?.folders.length) failedToast(t().noFolders);
                  const single = files.filter((file) => !file.webkitRelativePath.includes("/"));
                  const folderNow = target();
                  if (single.length && folderNow)
                    uploads.add(
                      folderNow,
                      single.map((file) => ({ file })),
                    );
                }}
              />
            )}
          </Show>
        </Pane>
      </Workspace>
      <Show when={tasks.dialog() === "new"}>
        <NewStorageDialog
          viewer={props.viewer}
          isTaken={tasks.isTaken}
          onClose={tasks.close}
          onCreated={(storage, shared) => void tasks.created(storage, shared)}
          onLeftUnsure={tasks.leftUnsure}
          onFound={(sent, id, reason) => void tasks.found(sent, id, reason)}
        />
      </Show>
      <Show when={tasks.looks()} keyed>
        {(open) => (
          <StorageLooksDialog
            storage={open.storage}
            isTaken={(name) => tasks.isTaken(name, open.storage.id)}
            save={(wanted) => tasks.change(open, wanted)}
            onClose={tasks.close}
          />
        )}
      </Show>
      <For each={task1() ? [task1()!] : []}>{(open) => <NameDialog task={open} onClose={closeTask} />}</For>
    </>
  );
};
