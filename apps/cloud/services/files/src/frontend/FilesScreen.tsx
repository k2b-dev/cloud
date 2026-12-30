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
import { createComputed, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import type { BlankFile, FolderItem, FolderView, Storage } from "../contracts";
import { MAX_REQUEST_BYTES } from "../contracts";
import { FilesLiveEventSchema } from "../live-events";
import { createCalm } from "./calm";
import { EntryList, type EntryListHandle } from "./EntryList";
import { FilesNav } from "./FilesNav";
import { createFolderList, type Visit } from "./folder-list";
import { focusNowhere, LIST, letGo, listColumn } from "./list-place";
import { useFilesMessages } from "./messages";
import { NameDialog, type NameTask, type Undone } from "./NameDialog";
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
  persistent,
  readEntry,
  renameEntry,
} from "./requests";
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

/** So long the message about a lost right waits for the answer to the file that is on its way. */
const LAST_ANSWER_MS = 1_000;

/** Storages, folders and files: the navigation, one folder with its path, and what can be done with what it holds. */
export const FilesScreen = (props: FilesScreenProps) => {
  const locale = useLocale();
  const t = useFilesMessages();
  const toast = useToast();
  const start: Place = props.place ?? { id: NOWHERE, sort: "name", direction: "asc", tiles: false };

  const calm = createCalm();

  // ── The storages ──
  const storages = query.create<string, Storage[]>({
    source: () => "all",
    initial: props.storages ? { source: "all", data: props.storages } : undefined,
    load: (_source, { abortSignal }) => loadStorages(abortSignal),
  });
  const home = createMemo(() => storages.data()?.find((storage) => storage.personal)?.id ?? null);
  /** What the sidebar shows. One the person may no longer see goes at once, and everything else waits until it is `due`. */
  const [inNav, setInNav] = createSignal<readonly Storage[]>(props.storages ?? []);
  const [due, setDue] = createSignal(false);
  createComputed(() => {
    const [read, take] = [storages.data(), due() && !calm.still()];
    if (!read) return;
    untrack(() => {
      if (take) setDue(false);
      const next = take ? read : inNav().filter(({ id }) => read.some((storage) => storage.id === id));
      if (JSON.stringify(next) === JSON.stringify(inNav())) return;
      calm.changed("nav");
      setInNav(next);
    });
  });
  createEffect(on(storages.error, () => calm.changed("nav"), { defer: true }));
  const readStorages = () =>
    void storages.refresh().then(
      () => setDue(true),
      () => {},
    );
  /** Somebody has changed a storage, or who may use it. */
  const heard = persistent(() =>
    storages.invalidate().then(
      () => true,
      () => false,
    ),
  );
  live.create({
    url: "/api/files/live",
    channel: "all",
    scope: () => ({}),
    cursor: props.cursor,
    parse: (data) => FilesLiveEventSchema.parse(data),
    async apply(events) {
      if (events.some(({ data }) => data.type === "storage.changed")) void heard();
    },
    async resync() {
      void heard();
    },
  });

  // ── The folder ──
  const [rows, setRows] = createSignal<EntryListHandle>();
  /** The entry that stands out: a file the address names, or one the person has just made. */
  const [marked, setMarked] = createSignal<string | null>(props.view?.fileId ?? null);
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
  // A hidden page hears of no change, and neither does one without a connection.
  onMount(() => {
    const back = ({ type }: Event) => {
      if (document.visibilityState !== "visible") return;
      const missed = type !== "focus";
      list.back(missed);
      if (missed) readStorages();
      else setDue(true);
    };
    document.addEventListener("visibilitychange", back);
    for (const type of ["focus", "online"]) window.addEventListener(type, back);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", back);
      for (const type of ["focus", "online"]) window.removeEventListener(type, back);
    });
  });
  const folder = () => shown()?.folder ?? null;
  const here = () => folder()?.path.at(-1);
  const above = () => folder()?.path.at(-2);
  /** The rows may be older than what is known of the right: a right that is lost goes at once, a new one comes with them. */
  const writable = createMemo(() => {
    const [before, now] = [folder()?.storage, list.storage()];
    if (!before || !now) return false;
    const listed = storages.data()?.find(({ id }) => id === now.id)?.permission;
    return ![before.permission, now.permission ?? listed ?? "read", listed].includes("read");
  });
  const nameOf = (level: { id: string; name: string | null } | undefined) =>
    level === undefined ? t().app : (level.name ?? (folder()?.storage.personal ? t().myFiles : (folder()?.storage.name ?? t().app)));
  const title = () => (folder() ? nameOf(here()) : shown() ? t().gone : t().app);
  const at = (id: string): Place => ({ ...list.place(), id });
  const href = (id: string) => placeHref(at(id), home());
  const go = (id: string) => {
    // What is open already opens without a new place, which the sidebar would hear of.
    if (id === list.place().id) setDue(true);
    list.go(at(id));
  };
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
      if (!previous || !now || now === before) return grant();
      if (now.place.visit !== before?.place.visit) {
        setDue(true);
        const other = now.place.id !== before?.place.id;
        const spot = placeMemory.get(now.place.visit);
        if (other) setMarked(now.folder?.fileId ?? null);
        if (spot) wish = spot.focus.length ? { ids: spot.focus, reveal: false, untouched: list.untouched() } : null;
        else if (other) {
          // Out of a folder the focus stands on it, elsewhere on the first row.
          const left = before?.folder?.path.at(-1)?.id;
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
  const reasonOf = (problem: Problem) => problem.message ?? t().noConnection;
  const failedToast = (message: string, retry?: () => unknown) =>
    toast(message, { status: "bad", ...(retry ? { retry, keep: true } : {}) });
  /** Something of the person's own did not get into Cloud. Only this message names it, so it stays until it is closed. */
  const lostToast = (message: string, retry?: () => unknown) => toast(message, { status: "bad", keep: true, ...(retry ? { retry } : {}) });
  const notUploaded = (files: readonly string[], reason: string) =>
    files.length === 1
      ? t().uploadFailed({ name: files[0]!, reason })
      : `${t().notUploaded({ names: files.slice(0, 3), count: files.length })} ${reason}`;
  /** What Cloud refuses, such as a name that is taken, has its reason in what others have changed. */
  const refreshed = (problem: Problem) => {
    if (problem.status) void list.refresh();
  };
  /** Says what did not happen and why, all of it in one message. */
  const sayUndone = (undone: readonly Undone[], reason: string) => {
    const files = undone.flatMap((each) => ("files" in each ? each.files : []));
    const said = [...undone.flatMap((each) => ("deed" in each ? each.deed : [])), reason].join(" ");
    if (files.length) lostToast(notUploaded(files, said));
    else if (undone.length) lostToast(said);
  };
  /** Questions for a free name that are on their way. Whoever loses the right for the folder meanwhile hears it with the rest. */
  const asking = new Set<{ folder: string; undone: Undone }>();
  /** The answer, or null when the right is lost by then and the person has been told. */
  const whileAllowed = async <T,>(folder: string, undone: Undone, answer: Promise<T>): Promise<T | null> => {
    const own = { folder, undone };
    asking.add(own);
    const found = await answer;
    return asking.delete(own) ? found : null;
  };
  const [task, setTask] = createSignal<NameTask | null>(null);
  /** A dialog for a name in one folder. If that closes while the request is on its way, a refusal is still told. */
  const nameTask = (undone: Undone, asked: Omit<NameTask, "undone">): NameTask => {
    let sent = false;
    const own: NameTask = {
      ...asked,
      undone: () => (sent ? null : undone),
      async run(name) {
        sent = true;
        const result = await asked.run(name);
        sent = false;
        if (!result.ok && task1() !== own) {
          const reason = result.problem.code === "NAME_TAKEN" ? t().nameTaken({ name: asked.place }) : reasonOf(result.problem);
          sayUndone([undone], reason);
        }
        return result;
      },
    };
    return own;
  };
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
    const { visit } = list.place();
    const found = await readEntry(id);
    if (!found.ok) return void failedToast(reasonOf(found.problem), isGone(found.problem.status) ? undefined : () => void leadTo(id));
    // The person has opened something else meanwhile.
    if (list.place().visit !== visit) return;
    const folderId = found.data.folderId ?? found.data.storageId;
    if (here()?.id === folderId) void showEntry(folderId, id, untouched);
    else go(id);
  };

  /** Files whose download was asked for just now: a second press adds none. */
  const saving = new Set<string>();
  const download = async (item: Pick<FolderItem, "id" | "name">) => {
    if (saving.has(item.id)) return;
    saving.add(item.id);
    const found = await readEntry(item.id);
    // The second press of a double click adds none either, also when the answer was quick.
    setTimeout(() => saving.delete(item.id), found.ok ? 500 : 0);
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
    setTask(
      nameTask(
        { deed: t().notRenamed },
        {
          title: t().rename,
          name: item.name,
          action: t().rename,
          place: nameOf(here()),
          folder: folderId,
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
        },
      ),
    );
  };

  const uploads = createUploads(calm, ({ target, untouched, stored, failed }) => {
    const last = stored.at(-1);
    if (last) {
      const said = stored.length === 1 ? t().uploaded({ name: last.name ?? "" }) : t().uploadedMany({ count: stored.length });
      // The list stays where somebody has gone meanwhile, so the notice leads to the file.
      const show = { label: t().show, onClick: () => void leadTo(last.id) };
      const [waited, after] = [untouched() && here()?.id === target.id, calm.since()];
      toast(said, { status: "ok", ...(waited ? {} : { action: show }) });
      void showEntry(target.id, last.id, () => waited && after(), true);
    }
    const named: { file: File; name: string }[] = [];
    // Files that failed for the same reason are told in one message, however many they are.
    const reasons = new Map<string, { files: { file: File; name: string }[]; again: boolean }>();
    for (const { job, problem } of failed) {
      if (problem !== "too large" && problem.code === "NAME_TAKEN") {
        named.push(job);
        continue;
      }
      const tooLarge = problem === "too large";
      const reason = tooLarge ? t().tooLarge({ size: fileSize(MAX_REQUEST_BYTES, locale()) }) : reasonOf(problem);
      const same = reasons.get(reason) ?? { files: [], again: !tooLarge && !isGone(problem.status) && problem.status !== 413 };
      same.files.push(job);
      reasons.set(reason, same);
    }
    const refused = failed.flatMap(({ problem }) => (problem !== "too large" && problem.status ? problem : []))[0];
    if (refused) refreshed(refused);
    for (const [reason, { files, again }] of reasons)
      lostToast(
        notUploaded(
          files.map(({ name }) => name),
          reason,
        ),
        again ? () => uploads.add(target, files) : undefined,
      );
    if (named.length) void askForNames(target, named);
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
  const askForNames = async (target: { id: string; name: string }, files: readonly { file: File; name: string }[]) => {
    const undone = { files: files.map(({ name }) => name) };
    const found = await whileAllowed(target.id, undone, Promise.all(files.map(({ name }) => freeName(target.id, name))));
    if (!found) return;
    const refused = found.flatMap((free) => (!free.ok && isGone(free.problem.status) ? free.problem : []))[0];
    if (refused) return sayUndone([undone], reasonOf(refused));
    const tasks = files.map(({ file, name }, index) => {
      const free = found[index];
      return nameTask(
        { files: [name] },
        {
          title: t().uploadTaken,
          meta: t().nameTaken({ name: target.name }),
          name: free?.ok ? free.data : name,
          action: t().upload,
          place: target.name,
          folder: target.id,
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
      );
    });
    setTaken((before) => [...before, ...tasks]);
  };
  const target = () => {
    const level = here();
    return level && writable() ? { id: level.id, name: nameOf(level) } : null;
  };
  let choosing: { folder: string; ends: AbortController } | null = null;
  const upload = async () => {
    const into = target();
    if (!into || choosing) return;
    choosing = { folder: into.id, ends: new AbortController() };
    const files = await chooseFiles({ multiple: true, maxBytes: MAX_REQUEST_BYTES, signal: choosing.ends.signal }).finally(() => {
      choosing = null;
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
    const undone = { deed: t().notCreated };
    const free = await whileAllowed(into.id, undone, freeName(into.id, usual));
    if (!free) return;
    if (!free.ok && isGone(free.problem.status)) {
      refreshed(free.problem);
      return sayUndone([undone], reasonOf(free.problem));
    }
    if (here()?.id !== into.id) return;
    setTask(
      nameTask(undone, {
        title: kind === "folder" ? t().newFolder : t().newTitle({ kind: t()[kind] }),
        meta: t().inPlace({ name: into.name }),
        name: free.ok ? free.data : usual,
        action: t().create,
        place: into.name,
        folder: into.id,
        async run(name) {
          const untouched = calm.since();
          const result = kind === "folder" ? await createFolder(into.id, name) : await createBlankFile(into.id, { name, type: kind });
          if (!result.ok) {
            refreshed(result.problem);
            return result;
          }
          toast(t().created({ name: result.data.name ?? name }), { status: "ok" });
          if (kind !== "folder") void showEntry(into.id, result.data.id, untouched);
          // The dialog may have closed long before this answer. Whoever has opened something else meanwhile stays there.
          else if (here()?.id === into.id && !list.opening()) go(result.data.id);
          return result;
        },
      }),
    );
  };
  const newItems = () =>
    newMenu(t(), { upload: () => void upload(), folder: () => void create("folder"), blank: (type) => void create(type) });

  /** The file on its way mostly has its answer at once, and then stands in the same message. A long one gets its own. */
  const sayWithLast = async (last: Promise<string | null>, say: (missing: readonly string[]) => void, reason: string) => {
    const soon = await Promise.race([last, new Promise<undefined>((resolve) => setTimeout(resolve, LAST_ANSWER_MS))]);
    say(soon ? [soon] : []);
    if (soon !== undefined) return;
    const late = await last;
    if (late) sayUndone([{ files: [late] }], reason);
  };
  // Whoever loses the open folder, or the right to change it, loses what belongs to it too: a name that is being typed,
  // files that are being chosen, and files that wait for their way there. One message says what did not happen.
  // What belongs to another folder goes on, and that folder answers for it.
  createEffect(
    on([shown, writable], ([now, writes], before) => {
      const [was, wrote] = before ?? [];
      if (!now || !was?.folder || was.key !== now.key || (now.folder && (writes || !wrote))) return;
      const left = was.folder.path.at(-1)?.id;
      if (!left) return;
      const [open, asked] = [task(), taken()];
      const ended = [...(open ? [open] : []), ...asked].filter(({ folder }) => folder === left);
      const undone = ended.flatMap((each) => each.undone() ?? []);
      for (const each of asking)
        if (each.folder === left) {
          asking.delete(each);
          undone.push(each.undone);
        }
      if (choosing?.folder === left) {
        choosing.ends.abort();
        undone.push({ deed: t().choiceClosed });
      }
      if (open?.folder === left) setTask(null);
      setTaken(asked.filter(({ folder }) => folder !== left));
      const reason = now.folder ? t().nowViewOnly({ name: nameOf(here()) }) : t().nowGone;
      const { names, last } = uploads.leave(left);
      const say = (missing: readonly string[]) => {
        const files = [...missing, ...names];
        sayUndone([...(files.length ? [{ files }] : []), ...undone], reason);
      };
      if (last) void sayWithLast(last, say, reason);
      else say([]);
      // New goes, and with it the focus in its open menu. The menu beside it stays.
      queueMicrotask(() => {
        const head = listColumn()?.closest('[data-k2-part="Pane"]');
        if (focusNowhere()) head?.querySelector<HTMLElement>(`button[aria-label="${t().more}"]`)?.focus();
      });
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
  const switchView = () => {
    remember(list.place());
    setDue(true);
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
          <Button
            variant="ghost"
            icon={list.place().tiles ? "list" : "layout-grid"}
            label={list.place().tiles ? t().asList : t().asTiles}
            onClick={() => switchView()}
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

  /** What could not be read, in its own words, and the way to read exactly that again. */
  const failure = createMemo(() => {
    const failed = list.failed();
    if (failed) return { text: failed.target.id === shown()?.place.id ? t().sortFailed : t().openFailed, retry: failed.retry };
    if (!shown()) return null;
    if (list.stale()) return { text: t().stale, retry: () => void list.refresh() };
    return list.cut() ? { text: t().cut, retry: list.loadRest } : null;
  });
  // Where one of them stood under the list, there may be an entry when it goes.
  const below = createMemo(() => [failure(), uploads.current()].map(Boolean).join());
  createEffect(on(below, () => calm.changed("list"), { defer: true }));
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
            storages={inNav()}
            retry={storages.error() ? readStorages : null}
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
          scrollKey={LIST}
          head={<Show when={folder()}>{head()}</Show>}
          below={
            <>
              <Show when={failure()}>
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
                      <Button variant="text" onClick={() => void uploads.stop()}>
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
                  <Empty
                    fill
                    illustration={<Illustration name="search" />}
                    text={now().place.id === NOWHERE ? t().noHome : t().goneText}
                    action={toHome()}
                  />
                }
              >
                <Show when={now().items.length > 0} fallback={empty()}>
                  <EntryList
                    ref={setRows}
                    shown={now()}
                    tiles={now().place.tiles}
                    sort={list.place()}
                    marked={marked()}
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
      <For each={task1() ? [task1()!] : []}>{(open) => <NameDialog task={open} onClose={closeTask} />}</For>
    </>
  );
};
