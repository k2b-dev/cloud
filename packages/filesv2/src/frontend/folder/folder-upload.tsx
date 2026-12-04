import { text } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { confirm, type DroppedFolders, FileDropTarget, type MenuEntry, ProgressTray, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createRoot, createSignal, getOwner, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../../api/client";
import { useBrowserMessages } from "../browser-messages";
import { MAX_ENTRIES, uploadRelativePath } from "../dropped-files";
import { apiFailure } from "../file-preview";
import { type AskReplace, createFilesUploads, type FilesUploads, type ReplacePolicy } from "../files-uploads";
import { useFilesMessages } from "../messages";
import { systemEntry, systemEntryLabel } from "../system-files";
import type { UploadAnnouncement } from "../upload-batch";
import { useUploadMessages } from "../upload-messages";
import { entrySign } from "../v2/entry-sign";
import { useFolderMessages } from "./folder-messages";
import { uploadTray } from "./upload-tray";

/** Where an upload goes: the open folder of a storage. */
export type UploadPlace = {
  baseId: string;
  /** The folder's path in its storage; "" at the top. */
  path: string;
  /** The folder's name, for the drop's words and the tray's title. */
  name: string;
  /** The names of the files the folder's list holds, so names that exist are asked about once, before the upload. */
  known: () => readonly string[];
};

/**
 * The remaining time shows only for a long upload: once the estimate first says this many seconds or more, and then
 * until the upload stops running, so it never flickers (as in the old workspace's panel).
 */
const LONG_UPLOAD_SECONDS = 10;
/** A finished upload without failures leaves the tray after this long, as a toast would; failures stay. */
const DONE_MS = 8000;
/** Failures that land this close together are announced as one sentence. */
const FAILURE_GATHER_MS = 1500;

const parentPath = (path: string) => path.split("/").slice(0, -1).join("/");

let shared: FilesUploads | undefined;
/**
 * The uploads of the whole document. A page swap to another folder disposes the folder's island, so the queue lives
 * in a root of its own and keeps running; the next folder's tray shows it again. A document load ends it, so the
 * browser asks first while it runs. The first folder's owner gives the queue its locale (a swap keeps the locale).
 */
function documentUploads(ask: AskReplace): FilesUploads {
  shared ??= createRoot(() => {
    const queue = createFilesUploads(ask);
    window.addEventListener("beforeunload", (event) => {
      if (queue.batch.phase === "running") event.preventDefault();
    });
    return queue;
  }, getOwner() ?? undefined);
  return shared;
}

/**
 * Uploading into a folder (cloud-dev/files-v2-mockup v4, images 05 and 06): "Dateien hochladen" and "Ordner hochladen"
 * in "Neu", files and whole folders dropped on the page, and the tray that shows how far it is, with "Erneut" for a
 * failed file and "Alle abbrechen". Before the files join the queue, hidden system files inside a folder and names
 * the folder already holds are each asked about once. The folder's list refreshes once the upload is through.
 */
export function createFolderUpload(place: () => UploadPlace, onSettled: () => void) {
  const b = useBrowserMessages();
  const f = useFolderMessages();
  const t = useFilesMessages();
  const u = useUploadMessages();
  const toast = useToast();
  const locale = useLocale();
  const bytes = (value: number) => text.pprintBytes(value, { mode: "si", locale: locale() });

  // Escape answers "no": the files that exist stay, the others still come.
  const replace = async (name: string, count: number, total: number): Promise<"overwrite" | "skip"> =>
    (await confirm({
      title: count > 1 ? b().replaceManyTitle : b().replaceTitle,
      description: count > 1 ? b().replaceManyQuestion({ count, total }) : b().replaceQuestion(name),
      confirm: b().replaceAll,
      cancel: total > count ? b().onlyNew(total - count) : b().skip,
      danger: true,
    }))
      ? "overwrite"
      : "skip";
  const queue = isServer ? createFilesUploads(replace) : documentUploads(replace);
  // what lands in this folder shows in its list; an upload into a folder left earlier lands there unseen
  onMount(() =>
    onCleanup(
      queue.onSettled((group) => {
        if (group.baseId === place().baseId && group.root === place().path) onSettled();
      }),
    ),
  );

  /** Only empty folders: nothing to transfer, so they are created as a new folder is. */
  const createFolders = async (folders: readonly string[]) => {
    const { baseId, path } = place();
    try {
      for (const folder of [...folders].sort()) {
        const response = await apiClient.bases[":baseId"].directories.$post({
          param: { baseId },
          json: { path: path ? `${path}/${folder}` : folder },
        });
        if (!response.ok && (response.status as number) !== 409) await apiFailure(response, t().unavailable);
      }
    } catch {
      toast(f().foldersFailed, { status: "bad", retry: () => createFolders(folders) });
    }
    onSettled();
  };

  const start = async (picked: readonly File[], dropped?: DroppedFolders) => {
    let files = [...picked];
    let directories = dropped?.folders ?? [];
    const unreadable = dropped?.unreadable.length ?? 0;
    if (!files.length && !directories.length) {
      if (unreadable) toast(f().hiddenSkipped(unreadable));
      return;
    }
    const target = place();
    const system = new Set<string>();
    for (const path of [...files.map(uploadRelativePath), ...directories]) {
      const entry = systemEntry(path);
      if (entry) system.add(entry);
    }
    // Escape answers "no": the upload comes without them, which is what a person who did not mean them expects.
    if (
      system.size &&
      !(await confirm({
        title: b().systemFilesTitle,
        description: `${b().systemFilesQuestion({
          count: system.size,
          examples: [...new Set([...system].map(systemEntryLabel))].slice(0, 2).join(", "),
        })} ${b().systemFilesHint}`,
        confirm: b().uploadAll,
        cancel: b().uploadWithoutSystemFiles,
      }))
    ) {
      files = files.filter((file) => !systemEntry(uploadRelativePath(file)));
      // a skipped entry never creates a folder, but the folder it sat in is still part of the upload
      directories = [...directories.filter((path) => !systemEntry(path)), ...[...system].map(parentPath)];
    }
    // names in the folder's list; a name in a dropped folder, or beyond the list's first pages, is asked about as it comes
    const known = new Set(target.known());
    let policy: ReplacePolicy = "ask";
    const conflicts = files.filter((file) => !uploadRelativePath(file).includes("/") && known.has(file.name));
    if (conflicts.length) policy = await replace(conflicts[0]!.name, conflicts.length, files.length);
    const folders = new Set(directories.filter(Boolean));
    for (const file of files) {
      const parts = uploadRelativePath(file).split("/").slice(0, -1);
      for (let index = 1; index <= parts.length; index++) folders.add(parts.slice(0, index).join("/"));
    }
    if (unreadable) toast(f().hiddenSkipped(unreadable));
    if (!files.length) {
      if (folders.size) await createFolders([...folders]);
      return;
    }
    setOpen(true);
    queue.add(
      { baseId: target.baseId, root: target.path, folders: [...folders].sort(), policy, total: files.length },
      { key: JSON.stringify([target.baseId, target.path]), label: target.name },
      files.map((file) => ({ file, path: uploadRelativePath(file) })),
    );
  };

  let filePicker: HTMLInputElement | undefined;
  let folderPicker: HTMLInputElement | undefined;
  const pickFiles = () => filePicker?.click();
  const items = (): MenuEntry[] => [
    { label: f().uploadFiles, icon: "upload", keys: "U", onClick: pickFiles },
    { label: b().uploadFolder, icon: "folder-up", onClick: () => folderPicker?.click() },
  ];

  // ── the tray: open while it runs, and again when files join or it ends with failures; the person may fold it ──
  const [open, setOpen] = createSignal(true);
  const [long, setLong] = createSignal(false);
  createEffect(() => {
    const seconds = queue.remainingSeconds();
    if (queue.batch.phase === "running" && seconds !== null && seconds >= LONG_UPLOAD_SECONDS) setLong(true);
  });
  const remaining = () => {
    const seconds = queue.remainingSeconds();
    const active = queue.batch.active === null ? null : queue.batch.rows[queue.batch.active];
    if (!long() || !seconds || queue.batch.phase !== "running" || active?.wait || active?.phase) return null;
    return u().remainingTime(seconds);
  };
  const view = createMemo(() => uploadTray(queue.batch, u(), bytes, remaining()));
  createEffect(
    on(
      () => queue.batch.phase,
      (phase) => {
        // a new run measures its own remaining time
        setLong(false);
        if (phase === "errors") setOpen(true);
        if (phase !== "done") return;
        const timer = setTimeout(() => queue.close(), DONE_MS);
        onCleanup(() => clearTimeout(timer));
      },
    ),
  );
  // One polite sentence at a time: the start, a failure (several close together as one), going offline and back, the
  // end; never the progress of each percent.
  const [said, setSaid] = createSignal("");
  let failures: Extract<UploadAnnouncement, { kind: "failed" }>[] = [];
  let failureTimer: ReturnType<typeof setTimeout> | undefined;
  onMount(() => {
    const stop = queue.listen((announced) => {
      if (announced.kind === "progress") return;
      if (announced.kind === "failed") {
        failures.push(announced);
        clearTimeout(failureTimer);
        failureTimer = setTimeout(() => {
          const gathered = failures;
          failures = [];
          setSaid(gathered.length === 1 ? u().announce(gathered[0]!) : u().announce({ kind: "failures", count: gathered.length }));
        }, FAILURE_GATHER_MS);
        return;
      }
      if (announced.kind === "finished" || announced.kind === "cancelled") {
        // the summary names the failures too
        clearTimeout(failureTimer);
        failures = [];
      }
      setSaid(u().announce(announced));
    });
    onCleanup(() => {
      stop();
      clearTimeout(failureTimer);
    });
  });

  const tray = (): JSX.Element => (
    <Show when={queue.batch.rows.length > 0}>
      <ProgressTray
        title={view().title}
        icon="upload"
        summary={view().summary}
        progress={view().progress}
        rows={view().files.map((file) => {
          const sign = entrySign({ name: file.label, directory: false });
          return {
            key: file.key,
            label: file.label,
            mark: { icon: sign.icon, color: sign.color, kind: sign.kind },
            state: file.state,
            detail: file.detail,
            error: file.error,
            ...(file.state === "failed" ? { onRetry: () => queue.retry([file.id]) } : {}),
          };
        })}
        foot={
          [view().failed ? u().errors(view().failed) : "", view().waiting ? f().waiting(view().waiting) : ""].filter(Boolean).join(" · ") ||
          undefined
        }
        action={
          queue.batch.phase === "running"
            ? { label: u().cancelAll, onClick: queue.cancel }
            : queue.batch.failed
              ? { label: u().retryAll(queue.batch.failed), onClick: () => queue.retry() }
              : undefined
        }
        onClose={queue.batch.phase === "running" ? undefined : queue.close}
        open={open()}
        onOpenChange={setOpen}
        announce={said()}
      />
    </Show>
  );

  /** The device's pickers (hidden) and the place a drop lands; a folder may not take one while `off`. */
  const targets = (off: () => boolean): JSX.Element => (
    <>
      <input
        ref={filePicker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          void start(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      <input
        ref={folderPicker}
        type="file"
        multiple
        hidden
        {...{ webkitdirectory: "" }}
        onChange={(event) => {
          void start(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }}
      />
      <FileDropTarget
        label={b().dropInto({ name: place().name })}
        disabled={off()}
        folders={{ maxEntries: MAX_ENTRIES, onTooMany: () => toast(b().dropTooLarge, { status: "bad" }) }}
        onFiles={(files, dropped) => void start(files, dropped)}
      />
    </>
  );

  return { items, pickFiles, tray, targets };
}
