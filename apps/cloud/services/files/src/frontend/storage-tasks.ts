import { openAccessDialog } from "@k2b/cloud/access/v2";
import type { AccessEntry, Principal } from "@k2b/cloud/contracts";
import { useLocale } from "@k2b/ui";
import { Dialog, type MenuEntry, useToast } from "@k2b/ui/v2";
import { type Accessor, createEffect, createMemo, createSignal, on } from "solid-js";
import { type FolderView, KEPT_DAYS, type Storage, type StorageIcon, type StoragePrincipal } from "../contracts";
import { useFilesMessages } from "./messages";
import { NOWHERE } from "./place";
import {
  type Answer,
  canRetry,
  changeAccess,
  changeStorage,
  deleteStorage,
  grantAccess,
  isGone,
  isUnsure,
  type Problem,
  previewDeletion,
  readAccess,
  readStorage,
  reasonOf,
  removeAccess,
  restoreStorage,
} from "./requests";
import { nameStorages } from "./storage-names";

type Known = Pick<Storage, "id" | "name" | "icon">;
type Changed = Partial<Wanted>;
type Wanted = { name: string; icon: StorageIcon };
/** The open dialog for the name and the icon, with what was sent in each attempt whose answer got lost. */
type Looks = { kind: "looks"; storage: Known; lost: Changed[] };

export type StorageTasksOptions = {
  storages: Accessor<readonly Storage[] | null | undefined>;
  /** The storage on the screen, as its folder's answer describes it. */
  current: Accessor<FolderView["storage"] | null>;
  /** The place on the screen when there is nothing there for this person. */
  missing: Accessor<string | null>;
  /** What the server knew about it when it drew the page. */
  deleted: Storage | null;
  timeZone: string;
  /** Reads the folder and the storages again. */
  reread: () => Promise<void>;
  open: (id: string) => void;
  openHome: () => void;
};

/**
 * What can be done with a whole storage: create it, change its name and icon, share it, delete it and bring it back.
 * The server decides each time. A dialog of a manager closes as soon as the person is none any more.
 */
export const createStorageTasks = (options: StorageTasksOptions) => {
  const locale = useLocale();
  const t = useFilesMessages();
  const toast = useToast();
  const labels = createMemo(
    () =>
      new Map(
        nameStorages(
          (options.storages() ?? []).filter((storage) => !storage.personal),
          { locale: locale(), timeZone: options.timeZone },
        ).map(({ storage, label }) => [storage.id, label]),
      ),
  );
  /** The name of a storage in words that tell it from every other. */
  const nameOf = (storage: Pick<Storage, "id" | "name">) => labels().get(storage.id) ?? storage.name ?? "";
  const failed = (problem: Problem, retry: () => unknown) => {
    if (isGone(problem.status) || problem.status === 409) void options.reread();
    toast(reasonOf(t(), problem), { status: "bad", keep: true, ...(canRetry(problem) ? { retry } : {}) });
  };

  /** Also while the storages could not be read: that says nothing about this one, and the server decides anyway. */
  const manages = (id: string) => {
    const current = options.current();
    if (current?.id === id) return current.permission === "admin";
    const storages = options.storages();
    return !storages || storages.find((storage) => storage.id === id)?.permission === "admin";
  };

  // ── What a person has to look at ──
  /** What stays on the screen until the person has seen to it. A message that goes by itself could be missed. */
  type Note = { text: string; storage: Known | null };
  const [unsettled, setUnsettled] = createSignal<readonly Note[]>([]);
  /** One note for each storage, and one for the same words: the newest says all there is to look at. */
  const note = (text: string, storage: Known | null) => {
    const others = unsettled().filter((each) => (storage ? each.storage?.id !== storage.id : each.text !== text));
    setUnsettled([...others, { text, storage }]);
  };
  const settle = (seen: Note) => setUnsettled(unsettled().filter((each) => each !== seen));
  /** A note goes with its storage and comes back with it: the access list of a restored storage is the one from before. */
  const notes = createMemo(() => unsettled().filter(({ storage }) => !storage || manages(storage.id)));
  const noteAbout = (id: string) => unsettled().find(({ storage }) => storage?.id === id);
  /** Opens the access of the storage that a note is about. */
  const check = (seen: Note) => seen.storage && void access(seen.storage);

  // ── One dialog at a time ──
  type Open = { kind: "new" } | Looks | { kind: "access"; storage: Known; abort: AbortController };
  const [dialog, setDialog] = createSignal<Open | null>(null);
  const close = () => setDialog(null);
  createEffect(() => {
    const open = dialog();
    if (!open || open.kind === "new" || manages(open.storage.id)) return;
    if (open.kind === "access") open.abort.abort();
    close();
    const name = open.storage.name ?? "";
    void readStorage(open.storage.id).then((found) =>
      toast(found.ok && found.data.deletedAt ? t().storageDeleted({ name }) : t().lostManage({ name })),
    );
  });

  const created = async (storage: Storage, shared: boolean) => {
    close();
    const name = storage.name ?? "";
    toast(shared ? t().storageShared({ name }) : t().storageCreated({ name }), { status: "ok" });
    options.open(storage.id);
    await options.reread();
  };

  const leftUnsure = (name: string) => {
    close();
    toast(t().maybeCreated({ name }), { status: "bad" });
    note(t().maybeCreatedCheck({ name }), null);
    void options.reread();
  };
  const found = async (sent: Pick<Storage, "name" | "icon">, id: string, reason: string) => {
    close();
    toast(t().createdBefore, { status: "bad" });
    note(reason, { ...sent, id });
    options.open(id);
    await options.reread();
  };

  /**
   * Stores what this person changed. What they left alone is not sent, because somebody else may have changed it since
   * the dialog was opened. What an attempt without an answer has sent may be stored, so it is sent again, also when it
   * is back at what the dialog began with.
   */
  const change = async ({ storage, lost }: Looks, wanted: Wanted): Promise<Answer<unknown>> => {
    const { id } = storage;
    const sends = (key: keyof Wanted) => wanted[key] !== storage[key] || lost.some((sent) => sent[key] !== undefined);
    const sent: Changed = { ...(sends("name") ? { name: wanted.name } : {}), ...(sends("icon") ? { icon: wanted.icon } : {}) };
    if (sent.name === undefined && sent.icon === undefined) return { ok: true, data: null };
    const result = await changeStorage(id, sent);
    if (!result.ok) {
      if (isUnsure(result.problem.status)) lost.push(sent);
      if (isGone(result.problem.status) || isUnsure(result.problem.status)) void options.reread();
      return result;
    }
    const replaced = result.data;
    const back: Changed = {
      ...(sent.name !== undefined && replaced.name !== null && replaced.name !== sent.name ? { name: replaced.name } : {}),
      ...(sent.icon !== undefined && replaced.icon !== sent.icon ? { icon: replaced.icon } : {}),
    };
    // What an attempt without an answer had put there hides what stood there before it. Nobody can bring that back.
    const hidden = lost.some((each) => each.name === replaced.name || each.icon === replaced.icon);
    /** Brings back what the server replaced, but nothing that was changed again since. */
    const undo = async (): Promise<void> => {
      const undone = await changeStorage(id, { ...back, replaces: sent });
      if (!undone.ok) return failed(undone.problem, undo);
      const newer = (key: keyof Wanted) => back[key] !== undefined && undone.data[key] !== sent[key] && undone.data[key] !== back[key];
      if (newer("name") || newer("icon")) toast(t().newerStays);
      await options.reread();
    };
    toast(t().saved, { status: "ok", ...(hidden || (!back.name && !back.icon) ? {} : { undo }) });
    void options.reread();
    return result;
  };

  /** For the shared dialog, which shows the message of what it could not store. */
  const must = async <T>(sent: Promise<Answer<T>>): Promise<T> => {
    const result = await sent;
    if (!result.ok) throw new Error(reasonOf(t(), result.problem));
    return result.data;
  };
  const shareable = (principal: Principal): StoragePrincipal => {
    if (principal.type === "authenticated" || principal.type === "public") throw new Error("A storage is shared with accounts and groups");
    return principal;
  };
  const access = async (storage: Known) => {
    if (dialog()) return;
    const { id } = storage;
    const abort = new AbortController();
    setDialog({ kind: "access", storage, abort });
    const current = options.current();
    const entries = !noteAbout(id) && current?.id === id ? current.access : null;
    let wrote = false;
    /** What was sent and never answered, by the account or entry it was about, and is still not known to be stored. */
    const unanswered = new Set<string>();
    /**
     * One change of the list. When its answer got lost, the list itself says whether it is stored: whoever then takes
     * the person out of the dialog again must not leave them with access unseen. The same look answers a second attempt
     * that finds the deed of the first one.
     */
    const write = async <T>(about: string, sent: Promise<Answer<T>>, stored: (entries: readonly AccessEntry[]) => T | undefined) => {
      const result = await sent;
      if (!result.ok && (isUnsure(result.problem.status) || unanswered.has(about))) {
        unanswered.add(about);
        const list = await readAccess(id);
        const found = list.ok ? stored(list.data) : undefined;
        if (found === undefined) return must(sent);
        unanswered.delete(about);
        wrote = true;
        return found;
      }
      const data = await must(sent);
      unanswered.delete(about);
      wrote = true;
      return data;
    };
    const level = (permission: string): Storage["permission"] => (permission === "admin" || permission === "write" ? permission : "read");
    const saved = await openAccessDialog({
      resourceName: nameOf(storage),
      subtitle: t().accessScope,
      // The folder on the screen has brought the list along. The list is read as the dialog opens for another storage,
      // and for one with a note: that is settled once the open dialog shows what the server has.
      ...(entries
        ? { initialEntries: entries }
        : {
            loadEntries: async (closed) => {
              const list = await must(readAccess(id));
              const seen = noteAbout(id);
              if (seen && !closed.aborted) settle(seen);
              return list;
            },
          }),
      allowedLevels: ["read", "write", "admin"],
      allowPublic: false,
      allowAuthenticated: false,
      signal: abort.signal,
      grantAccess: (principal, permission) => {
        const who = Object.values(shareable(principal)).join(" ");
        return write(who, grantAccess(id, shareable(principal), level(permission)), (entries) =>
          entries.find((entry) => Object.values(entry.principal).join(" ") === who && entry.permission === permission),
        );
      },
      updateAccess: async (accessId, permission) =>
        void (await write(accessId, changeAccess(id, accessId, level(permission)), (entries) =>
          entries.some((entry) => entry.id === accessId && entry.permission === permission) ? null : undefined,
        )),
      revokeAccess: async (accessId) =>
        void (await write(accessId, removeAccess(id, accessId), (entries) =>
          entries.some((entry) => entry.id === accessId) ? undefined : null,
        )),
    });
    const open = dialog();
    if (open?.kind === "access" && open.abort === abort) close();
    if (saved) toast(t().accessSaved, { status: "ok" });
    if (unanswered.size > 0) {
      toast(t().accessNotSure, { status: "bad" });
      note(t().accessNotSureCheck({ name: nameOf(storage) }), storage);
    }
    if (wrote || unanswered.size > 0) await options.reread();
  };

  // ── Delete and bring back ──
  /** What the address names when it is a deleted storage that this person manages. */
  const [deleted, setDeleted] = createSignal<Storage | null>(options.deleted);
  createEffect(
    on(options.missing, async (id) => {
      if (id === deleted()?.id) return;
      setDeleted(null);
      if (!id || id === NOWHERE) return;
      const found = await readStorage(id);
      if (options.missing() === id && found.ok && found.data.deletedAt) setDeleted(found.data);
    }),
  );
  const deletedText = (storage: Storage) =>
    t().deletedText({
      name: storage.name ?? "",
      until: new Intl.DateTimeFormat(locale(), { dateStyle: "long", timeZone: options.timeZone }).format(
        new Date(storage.removedAt ?? storage.createdAt),
      ),
    });
  const restore = async (storage: Pick<Storage, "id" | "name">): Promise<void> => {
    const result = await restoreStorage(storage.id);
    if (!result.ok && result.problem.code === "NOT_DELETED") {
      // Somebody else was faster, or the answer to the first press got lost. Either way it is what the person wanted.
      toast(reasonOf(t(), result.problem), { status: "ok" });
      return options.reread();
    }
    if (!result.ok) return failed(result.problem, () => restore(storage));
    const here = options.missing() === storage.id;
    await options.reread();
    toast(t().storageRestored({ name: storage.name ?? "" }), {
      status: "ok",
      ...(here ? {} : { action: { label: t().show, onClick: () => options.open(storage.id) } }),
    });
  };
  let removing = false;
  const remove = async (storage: Known): Promise<void> => {
    if (removing) return;
    removing = true;
    const gone = async () => {
      if (options.current()?.id === storage.id || options.missing() === storage.id) options.openHome();
      toast(t().storageDeleted({ name: storage.name ?? "" }), { status: "ok", keep: true, undo: () => restore(storage) });
      await options.reread();
    };
    // Deleted already means: by somebody else, or by an attempt whose answer got lost.
    const wasDeleted = ({ code }: Problem) => code === "STORAGE_DELETED";
    try {
      const files = await previewDeletion(storage.id);
      if (!files.ok) return wasDeleted(files.problem) ? await gone() : failed(files.problem, () => remove(storage));
      const sure = await Dialog.confirm({
        title: t().deleteTitle({ name: nameOf(storage) }),
        description: t().deleteText({ count: files.data, shown: new Intl.NumberFormat(locale()).format(files.data), days: KEPT_DAYS }),
        confirm: t().deleteStorage,
        danger: true,
      });
      if (!sure) return;
      const result = await deleteStorage(storage.id);
      if (!result.ok && !wasDeleted(result.problem)) return failed(result.problem, () => remove(storage));
      await gone();
    } finally {
      removing = false;
    }
  };

  /** The deeds of a manager. The navigation has all of them, a folder's own menu those that concern what it shows. */
  const menu = (storage: Known & Pick<Storage, "personal" | "permission">, place: "navigation" | "page" | "folder"): MenuEntry[] => {
    if (storage.personal || storage.permission !== "admin") return [];
    return [
      { label: t().access, icon: "users", onClick: () => void access(storage) },
      ...(place === "folder"
        ? []
        : [{ label: t().nameAndIcon, icon: "pencil", onClick: () => void setDialog({ kind: "looks", storage, lost: [] }) }]),
      "separator" as const,
      ...(place === "navigation" ? [{ label: t().deleteStorage, icon: "trash", danger: true, onClick: () => void remove(storage) }] : []),
    ];
  };

  return {
    /** Which dialog this screen draws; the access dialog draws itself. */
    dialog: () => dialog()?.kind ?? null,
    looks: () => {
      const open = dialog();
      return open?.kind === "looks" ? open : null;
    },
    close,
    create: () => void setDialog({ kind: "new" }),
    created,
    leftUnsure,
    found,
    notes,
    check,
    settle,
    change,
    access,
    menu,
    deleted,
    deletedText,
    restore,
    /** Whether another storage in the navigation has this name already. The one that is being renamed does not count. */
    isTaken: (name: string, own?: string) =>
      (options.storages() ?? []).some(
        (storage) => storage.id !== own && storage.name?.toLocaleLowerCase(locale()) === name.trim().toLocaleLowerCase(locale()),
      ),
  };
};
