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
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { BlankFile, FolderItem, FolderView, Storage } from "../contracts";
import { MAX_REQUEST_BYTES } from "../contracts";
import { FilesLiveEventSchema } from "../live-events";
import { createCalm } from "./calm";
import { EntryList, type EntryListHandle } from "./EntryList";
import { FilesNav } from "./FilesNav";
import { focusMemory } from "./focus-memory";
import { createFolderList, type Shown } from "./folder-list";
import { listPlace } from "./list-place";
import { useFilesMessages } from "./messages";
import { NameDialog, type NameTask } from "./NameDialog";
import { blankFiles, newMenu } from "./new-menu";
import { chooseSort, contentHref, listKey, type Place, placeHref } from "./place";
import { createBlankFile, createFolder, freeName, isGone, loadStorages, type Problem, readEntry, renameEntry } from "./requests";
import { fileSize } from "./sizes";
import { createUploads } from "./uploads";

export type FilesScreenProps = {
  /** What the address names; null for My files of an account that has none. */
  place: Place | null;
  /** The first page of its folder; null when there is nothing here for this person. */
  view: FolderView | null;
  /** The first page could not be read. */
  failed: boolean;
  /** Every storage the person can read; null when they could not be read. */
  storages: Storage[] | null;
  /** The live updates that the first page already holds. */
  cursor: string | null;
  /** The server's moment, so the server and the first browser render write the same words. */
  now: string;
  timeZone: string;
};

/** A place that no request can find, for an account without files of its own. */
const NOWHERE = "none";

/** Storages, folders and files: the navigation, one folder with its path, and what can be done with what it holds. */
export const FilesScreen = (props: FilesScreenProps) => {
  const locale = useLocale();
  const t = useFilesMessages();
  const toast = useToast();
  const start: Place = props.place ?? { id: NOWHERE, sort: "name", direction: "asc", tiles: false };
  const home = props.storages?.find((storage) => storage.personal)?.id ?? null;

  // ── The storages ──
  const storages = query.create<string, Storage[]>({
    source: () => "all",
    initial: props.storages ? { source: "all", data: props.storages } : undefined,
    load: (_source, { abortSignal }) => loadStorages(abortSignal),
  });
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
  const calm = createCalm(listPlace);
  const [rows, setRows] = createSignal<EntryListHandle>();
  /** The entry that stands out: a file the address names, or one the person has just made. */
  const [marked, setMarked] = createSignal<string | null>(props.view?.fileId ?? null);
  /** The row to bring into view and give the focus, as soon as it is loaded. */
  let wantedRow: { id: string; made?: true; late?: boolean } | null = null;
  const remember = (place: Place) => focusMemory.set(listKey(place), rows()?.focused() ?? null);
  const list = createFolderList({
    place: start,
    view: props.view,
    failed: props.failed,
    home,
    cursor: props.cursor,
    calm,
    onLeave: remember,
  });
  const shown = list.shown;
  const folder = () => shown()?.folder ?? null;
  const here = () => folder()?.path.at(-1);
  const above = () => folder()?.path.at(-2);
  const writable = () => (folder()?.storage.permission ?? "read") !== "read";
  const nameOf = (level: { id: string; name: string | null } | undefined) =>
    level === undefined ? t().app : (level.name ?? (folder()?.storage.personal ? t().myFiles : (folder()?.storage.name ?? t().app)));
  const title = () => (folder() ? nameOf(here()) : shown() ? t().gone : t().app);
  const at = (id: string): Place => ({ ...list.place(), id });
  const href = (id: string) => placeHref(at(id), home);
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

  const settleRow = () => {
    const wanted = wantedRow;
    const now = shown();
    if (!wanted || !now) return;
    if (now.items.some((item) => item.id === wanted.id)) {
      wantedRow = null;
      queueMicrotask(() => {
        // What ends after a while takes no focus from where the person is by then, such as a field they type in.
        if (wanted.late && document.activeElement && document.activeElement !== document.body) return;
        rows()?.reveal(wanted.id);
      });
    } else if (now.complete && !wanted.made) wantedRow = null;
  };
  createEffect(
    on(shown, (now, before: Shown | null | undefined) => {
      if (!now || !before) return now;
      if (now.key !== before.key) {
        const other = now.place.id !== before.place.id;
        if (other) {
          const left = before.folder?.path.at(-1)?.id;
          setMarked(now.folder?.fileId ?? null);
          const inside = now.folder?.path.some(({ id }) => id === left);
          // Out of a folder the focus stands on it; elsewhere where it stood last, else on the first row.
          const id =
            now.folder?.fileId ??
            (inside ? focusMemory.get(now.key) : now.items.some((item) => item.id === left) ? left : focusMemory.get(now.key)) ??
            now.items[0]?.id;
          wantedRow = id && !document.querySelector("dialog[open]") ? { id } : null;
          if (now.folder) announce(`${title()}, ${count()}`);
        }
        layout.update({ title: title(), breadcrumbs: [{ title: title() }] });
      } else {
        const focused = rows()?.focused();
        // The focused row is gone: the focus goes to the one that stands in its place now.
        if (focused && !now.items.some((item) => item.id === focused)) {
          const from = before.items.findIndex((item) => item.id === focused);
          const kept = new Set(now.items.map((item) => item.id));
          const next =
            before.items.slice(from + 1).find((item) => kept.has(item.id)) ??
            before.items.slice(0, Math.max(from, 0)).findLast((item) => kept.has(item.id));
          if (next) wantedRow = { id: next.id };
        }
        if (title() !== document.title) layout.update({ title: title(), breadcrumbs: [{ title: title() }] });
      }
      settleRow();
      return now;
    }),
  );
  onMount(() => {
    const navigated = performance.getEntriesByType("navigation")[0];
    const again = navigated instanceof PerformanceNavigationTiming && navigated.type !== "navigate";
    const id = marked() ?? (again && document.activeElement === document.body ? focusMemory.get(listKey(start)) : null);
    if (id) wantedRow = { id };
    settleRow();
    const leave = () => {
      const now = shown();
      if (now) remember(now.place);
    };
    window.addEventListener("pagehide", leave);
    onCleanup(() => window.removeEventListener("pagehide", leave));
  });

  // ── What can be done ──
  const reasonOf = (problem: Problem) => problem.message ?? t().noConnection;
  const failedToast = (message: string, retry?: () => unknown) =>
    toast(message, { status: "bad", keep: true, ...(retry ? { retry } : {}) });
  const refreshed = (problem: Problem) => {
    if (isGone(problem.status)) void list.refresh();
  };
  const [task, setTask] = createSignal<NameTask | null>(null);
  /** Runs what an answer to a deed changes on the screen, unless the person has gone on to another folder meanwhile. */
  const showEntry = async (folderId: string, id: string, late = false) => {
    if (here()?.id !== folderId) return;
    setMarked(id);
    const wanted = { id, made: true, late } as const;
    wantedRow = wanted;
    await list.refresh();
    settleRow();
    // The list may still be held under the hand and show the new row a moment later. Otherwise the row is gone again.
    if (wantedRow === wanted && !calm.busy()) wantedRow = null;
  };

  const download = async (item: Pick<FolderItem, "id" | "name">) => {
    const found = await readEntry(item.id);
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
        const result = await renameEntry(item.id, name);
        if (result.ok) {
          toast(t().renamed({ name: result.data.name ?? name }), { status: "ok" });
          void showEntry(folderId, item.id);
        } else refreshed(result.problem);
        return result;
      },
    });
  };

  const uploads = createUploads(({ target, stored, failed }) => {
    const last = stored.at(-1);
    if (last) {
      toast(stored.length === 1 ? t().uploaded({ name: last.name ?? "" }) : t().uploadedMany({ count: stored.length }), { status: "ok" });
      void showEntry(target.id, last.id, true);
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
  const upload = async () => {
    const into = target();
    if (!into) return;
    const files = await chooseFiles({ multiple: true, maxBytes: MAX_REQUEST_BYTES });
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
        const result = kind === "folder" ? await createFolder(into.id, name) : await createBlankFile(into.id, { name, type: kind });
        if (!result.ok) {
          refreshed(result.problem);
          return result;
        }
        toast(t().created({ name: result.data.name ?? name }), { status: "ok" });
        if (kind === "folder") go(result.data.id);
        else void showEntry(into.id, result.data.id);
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

  const sortMenu = () => [
    {
      title: t().sortBy,
      choice: list.place().sort,
      onChoose: (value: string) => list.go(chooseSort(list.place(), value as Place["sort"])),
      items: (["name", "changed", "size"] as const).map((value) => ({ value, label: t()[value] })),
    },
  ];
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
          <Button
            variant="ghost"
            icon={list.place().tiles ? "list" : "layout-grid"}
            label={list.place().tiles ? t().asList : t().asTiles}
            onClick={() => list.go({ ...list.place(), tiles: !list.place().tiles }, { replace: true })}
          />
          <Menu variant="ghost" icon="dots" label={t().more} items={sortMenu()} />
          <Show
            when={writable()}
            fallback={
              <Text muted type="row" icon="eye" title={t().viewOnlyHint}>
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
        />
      </Show>
    );
  };

  const notice = () => {
    const failed = list.failed();
    if (failed) return { text: t().openFailed, retry: failed.retry };
    return list.stale() && shown() ? { text: t().stale, retry: () => void list.refresh() } : null;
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
            timeZone={props.timeZone}
            title={title()}
            current={folder()?.storage.id ?? null}
            opening={opening()}
            href={href}
            go={go}
          />
        }
      >
        <Pane
          label={title()}
          scrollKey="files"
          head={<Show when={folder()}>{head()}</Show>}
          status={
            <>
              <Show when={notice()}>
                {(found) => (
                  <Notice tone="warn" announce actions={[{ label: t().retry, onClick: found().retry }]}>
                    {found().text}
                  </Notice>
                )}
              </Show>
              <Show when={uploads.current()}>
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
              <Show when={list.unread()}>
                <Failed fill illustration={<Illustration name="offline" />} text={t().loadFailed} onRetry={() => void list.refresh()} />
              </Show>
            }
          >
            {(now) => (
              <Show
                when={now().folder}
                fallback={
                  <Empty
                    fill
                    illustration={<Illustration name="search" />}
                    text={props.place ? t().goneText : t().noHome}
                    action={home ? { label: t().toMyFiles, icon: "home", href: href(home), onNavigate: () => go(home) } : undefined}
                  />
                }
              >
                <Show when={now().items.length > 0} fallback={empty()}>
                  <EntryList
                    ref={setRows}
                    shown={now()}
                    tiles={list.place().tiles}
                    sort={list.place()}
                    marked={marked()}
                    opening={opening()}
                    now={props.now}
                    timeZone={props.timeZone}
                    writable={writable()}
                    paging={list.paging}
                    href={href}
                    sortHref={(sort) => placeHref(chooseSort(list.place(), sort), home)}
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
      <For each={task1() ? [task1()!] : []}>{(open) => <NameDialog task={open} onClose={closeTask} />}</For>
    </>
  );
};
