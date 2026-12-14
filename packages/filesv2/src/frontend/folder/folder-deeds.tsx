import { cloudIdMessages, useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { downloadArchive } from "@k2b/filegate/utils";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, confirm, Dialog, Field, Input, type MenuEntry, useToast } from "@k2b/ui/v2";
import { createSignal, type JSX, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { FileEntry } from "../../contracts";
import { ENTRY_TYPE, entryRefId } from "../../resource-ref";
import { useBrowserMessages } from "../browser-messages";
import { apiFailure, contentLease, FilesApiError } from "../file-preview";
import { useFilesMessages } from "../messages";
import { activityUrl } from "../urls";
import { useFolderActionMessages } from "./folder-action-messages";
import type { FolderActions } from "./folder-actions";
import { useFolderMessages } from "./folder-messages";

/** The storage whose things the deeds act on. */
export type DeedsPlace = { baseId: string };

const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");

/**
 * The deeds of a thing in a folder (cloud-dev/files-v2-mockup v4, image 05 right), the row's menu: open it, download
 * it, mark it as a favorite or no longer, rename it (F2), duplicate it, its history, copy its Cloud ID, and move it to the
 * trash (Delete). What changes the folder reloads its list, or the open level it lies in (`onChanged`); a failure says
 * so in a toast.
 */
export function createFolderDeeds(
  place: () => DeedsPlace,
  onChanged: (entry: FileEntry) => void,
  /** The deeds the selection's bar shares with the row: share, move, copy, an upload inbox. */
  actions?: Pick<FolderActions, "share" | "moveTo" | "copyTo" | "inbox">,
) {
  const b = useBrowserMessages();
  const f = useFolderMessages();
  const t = useFilesMessages();
  const toast = useToast();
  const a = useFolderActionMessages();
  const [renaming, setRenaming] = createSignal<FileEntry | null>(null);

  /** One file through its lease, a folder as a signed archive. */
  const download = async (entry: FileEntry) => {
    const { baseId } = place();
    const signal = new AbortController().signal;
    try {
      if (!entry.directory) {
        const lease = await contentLease(baseId, entry.path, signal, t().downloadFailed, "download");
        const link = document.createElement("a");
        link.href = lease.url;
        link.download = entry.name;
        link.rel = "noreferrer";
        document.body.append(link);
        link.click();
        link.remove();
        return;
      }
      const response = await apiClient.bases[":baseId"].archive.$post({ param: { baseId }, json: { paths: [entry.path] } });
      if (!response.ok) await apiFailure(response, t().downloadFailed);
      downloadArchive(await response.json());
    } catch {
      toast(f().downloadNotStarted, { status: "bad", retry: () => download(entry) });
    }
  };

  const duplicate = async (entry: FileEntry) => {
    const { baseId } = place();
    try {
      const response = await apiClient.bases[":baseId"].copy.$post({
        param: { baseId },
        json: { paths: [entry.path], targetBaseId: baseId, folder: parentOf(entry.path) },
      });
      if (!response.ok) await apiFailure(response, t().unavailable);
      const result = await response.json();
      if (result.results.some((item) => !item.ok)) throw new Error(t().unavailable);
      toast(f().duplicated(entry.name), { status: "ok" });
      onChanged(entry);
    } catch {
      toast(f().duplicateFailed(entry.name), { status: "bad", retry: () => duplicate(entry) });
    }
  };

  const trash = async (entry: FileEntry) => {
    // Escape answers "no": the thing stays
    const sure = await confirm({
      title: b().moveTrashTitle,
      description: b().moveTrashQuestion({ n: 1, name: entry.name }),
      confirm: b().trashSelection,
      cancel: b().cancel,
      danger: true,
    });
    if (!sure) return;
    const { baseId } = place();
    try {
      const response = await apiClient.bases[":baseId"].delete.$post({ param: { baseId }, json: { paths: [entry.path] } });
      if (!response.ok) await apiFailure(response, t().unavailable);
      const result = await response.json();
      if (result.results.some((item) => !item.ok)) throw new Error(t().unavailable);
      toast(f().trashedOne(entry.name), { status: "ok" });
      onChanged(entry);
    } catch {
      toast(f().trashFailed(entry.name), { status: "bad", retry: () => trash(entry) });
    }
  };

  /** Marks the thing as a favorite, or no longer; the list then shows it so (its listing facts). */
  const mark = async (entry: FileEntry, favorite: boolean) => {
    const { baseId } = place();
    try {
      const response = await apiClient.bases[":baseId"].favorite.$post({ param: { baseId }, json: { path: entry.path, favorite } });
      if (!response.ok) await apiFailure(response, t().unavailable);
      toast(favorite ? f().favorited(entry.name) : f().unfavorited(entry.name), { status: "ok" });
      onChanged(entry);
    } catch (error) {
      // the API says why it refused, such as a full list of favorites
      const why = error instanceof FilesApiError ? error.message : f().favoriteFailed(entry.name);
      toast(why, { status: "bad", retry: () => mark(entry, favorite) });
    }
  };

  const cloudId = useCloudIdCopy();
  const locale = useLocale();
  /** The Cloud ID of the thing: its stable one where the storage has it, else one of its place. */
  const ref = (entry: FileEntry) => {
    const id = entry.resourceId ?? entryRefId(place().baseId, entry.path);
    return id ? { type: ENTRY_TYPE, id } : null;
  };

  /** The row's menu, in the mockup's order; what the person may not do with the thing is left out. */
  const menu = (entry: FileEntry, open: string): MenuEntry[] => {
    const movable = entry.actions?.move !== false;
    const favorite = entry.facts?.favorite === true;
    const id = cloudId.available() ? ref(entry) : null;
    const shareable = actions && entry.actions?.share !== false;
    return [
      { label: b().open, icon: entry.directory ? "folder-open" : "eye", href: open },
      { label: t().download, icon: "download", onClick: () => download(entry) },
      ...(shareable ? [{ label: a().shareIt, icon: "share", onClick: () => actions.share([entry]) }] : []),
      favorite
        ? { label: f().unfavorite, icon: "star-off", onClick: () => mark(entry, false) }
        : { label: f().favorite, icon: "star", onClick: () => mark(entry, true) },
      "separator",
      ...(movable ? [{ label: b().rename, icon: "pencil", keys: "F2", key: "F2", onClick: () => setRenaming(entry) }] : []),
      { label: b().duplicate, icon: "copy", onClick: () => duplicate(entry) },
      ...(actions && movable ? [{ label: a().moveTo, icon: "folder-symlink", onClick: () => actions.moveTo([entry]) }] : []),
      ...(actions ? [{ label: a().copyTo, icon: "copy-plus", onClick: () => actions.copyTo([entry]) }] : []),
      ...(shareable && entry.directory && entry.actions?.write !== false
        ? [{ label: a().inboxIt, icon: "inbox", onClick: () => actions.inbox(entry) }]
        : []),
      {
        label: f().history,
        icon: "history",
        href: activityUrl({ baseId: place().baseId, path: entry.path, scope: entry.directory ? "folder" : "item" }),
      },
      ...(id ? [{ label: cloudIdMessages.resolve([locale()]).t.copy, icon: "id", onClick: () => cloudId.copy(id) }] : []),
      ...(movable
        ? [
            "separator" as const,
            { label: b().trashSelection, icon: "trash", danger: true, keys: f().deleteKey, key: "Delete", onClick: () => trash(entry) },
          ]
        : []),
    ];
  };

  const dialogs = (): JSX.Element => (
    <Show when={renaming()}>
      {(entry) => (
        <RenameDialog
          place={place()}
          entry={entry()}
          onClose={() => setRenaming(null)}
          onDone={() => {
            // read before the dialog leaves: its entry is gone with it
            const renamed = entry();
            setRenaming(null);
            toast(b().renamed, { status: "ok" });
            onChanged(renamed);
          }}
        />
      )}
    </Show>
  );

  return { menu, dialogs };
}

/** "Umbenennen": the new name in a dialog; a failure, such as a name that is there, stays in the dialog. */
function RenameDialog(props: { place: DeedsPlace; entry: FileEntry; onClose: () => void; onDone: () => void }) {
  const b = useBrowserMessages();
  const f = useFolderMessages();
  const t = useFilesMessages();
  const [name, setName] = createSignal(props.entry.name);
  const renaming = mutation.create({
    mutation: async (chosen: string) => {
      const response = await apiClient.bases[":baseId"].rename.$post({
        param: { baseId: props.place.baseId },
        json: { path: props.entry.path, name: chosen },
      });
      if (!response.ok) await apiFailure(response, t().unavailable);
    },
  });
  onCleanup(renaming.abort);
  const busy = renaming.loading;
  const submit = async () => {
    const chosen = name().trim();
    if (!chosen || busy()) return;
    if (chosen === props.entry.name) return props.onClose();
    if ((await renaming.mutate(chosen)) === "success") props.onDone();
  };
  return (
    <Dialog
      title={b().rename}
      mark={{ icon: "pencil" }}
      meta={props.entry.name}
      open
      onOpenChange={(open) => !open && !busy() && props.onClose()}
      dismissible={!busy()}
      foot={
        <>
          <Button disabled={busy()} onClick={props.onClose}>
            {b().cancel}
          </Button>
          <Button variant="primary" mutation={renaming} failed={false} disabled={!name().trim()} action={() => void submit()}>
            {f().renameIt}
          </Button>
        </>
      }
    >
      <Field name="name" label={b().newName} error={renaming.error()?.message || undefined}>
        <Input
          value={name()}
          onInput={setName}
          autofocus
          autocomplete="off"
          onKeyDown={(event) => {
            if (event.key === "Enter") void submit();
          }}
        />
      </Field>
    </Dialog>
  );
}
