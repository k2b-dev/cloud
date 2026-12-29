import { openAccessDialog } from "@k2b/cloud/access/v2";
import type { Principal } from "@k2b/cloud/contracts";
import { useLocale } from "@k2b/ui";
import { Dialog, type MenuEntry, useToast } from "@k2b/ui/v2";
import { type Accessor, createEffect, createMemo, createSignal, on } from "solid-js";
import { type ChangeStorage, type FolderView, KEPT_DAYS, type Storage, type StoragePrincipal } from "../contracts";
import { useFilesMessages } from "./messages";
import { NOWHERE } from "./place";
import {
  type Answer,
  changeAccess,
  changeStorage,
  deleteStorage,
  grantAccess,
  isGone,
  type Problem,
  previewDeletion,
  readAccess,
  readStorage,
  removeAccess,
  restoreStorage,
} from "./requests";
import { nameStorages } from "./storage-names";

type Known = Pick<Storage, "id" | "name" | "icon">;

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
  const reasonOf = (problem: Problem) => problem.message ?? t().noConnection;
  const failed = (problem: Problem, retry: () => unknown) => {
    if (isGone(problem.status) || problem.status === 409) void options.reread();
    toast(reasonOf(problem), { status: "bad", keep: true, ...(isGone(problem.status) ? {} : { retry }) });
  };

  // ── One dialog at a time ──
  type Open = { kind: "new" } | { kind: "looks"; storage: Known } | { kind: "access"; storage: Known; abort: AbortController };
  const [dialog, setDialog] = createSignal<Open | null>(null);
  const close = () => setDialog(null);
  const manages = (id: string) => {
    const current = options.current();
    return (current?.id === id ? current : options.storages()?.find((storage) => storage.id === id))?.permission === "admin";
  };
  createEffect(() => {
    const open = dialog();
    if (!open || open.kind === "new" || manages(open.storage.id)) return;
    if (open.kind === "access") open.abort.abort();
    close();
    toast(t().lostManage({ name: open.storage.name ?? "" }));
  });

  const created = async (storage: Storage, shared: boolean) => {
    close();
    const name = storage.name ?? "";
    toast(shared ? t().storageShared({ name }) : t().storageCreated({ name }), { status: "ok" });
    options.open(storage.id);
    await options.reread();
  };

  const change = async (storage: Known, wanted: ChangeStorage): Promise<Answer<unknown>> => {
    const result = await changeStorage(storage.id, wanted);
    if (!result.ok) {
      if (isGone(result.problem.status)) void options.reread();
      return result;
    }
    const before: ChangeStorage = {
      ...(wanted.name !== undefined && storage.name !== null ? { name: storage.name } : {}),
      ...(wanted.icon ? { icon: storage.icon } : {}),
    };
    const undo = async () => {
      const back = await changeStorage(storage.id, before);
      if (!back.ok) return failed(back.problem, undo);
      await options.reread();
    };
    toast(t().saved, { status: "ok", undo });
    void options.reread();
    return result;
  };

  /** For the shared dialog, which shows the message of what it could not store. */
  const must = async <T>(sent: Promise<Answer<T>>): Promise<T> => {
    const result = await sent;
    if (!result.ok) throw new Error(reasonOf(result.problem));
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
    const entries = current?.id === id ? current.access : null;
    let wrote = false;
    const write = async <T>(sent: Promise<Answer<T>>): Promise<T> => {
      const data = await must(sent);
      wrote = true;
      return data;
    };
    const level = (permission: string): Storage["permission"] => (permission === "admin" || permission === "write" ? permission : "read");
    const saved = await openAccessDialog({
      resourceName: nameOf(storage),
      subtitle: t().accessScope,
      // The folder on the screen has brought the list along. Only another storage's list is read, as its dialog opens.
      ...(entries ? { initialEntries: entries } : { loadEntries: () => must(readAccess(id)) }),
      allowedLevels: ["read", "write", "admin"],
      allowPublic: false,
      allowAuthenticated: false,
      signal: abort.signal,
      grantAccess: (principal, permission) => write(grantAccess(id, shareable(principal), level(permission))),
      updateAccess: async (accessId, permission) => void (await write(changeAccess(id, accessId, level(permission)))),
      revokeAccess: async (accessId) => void (await write(removeAccess(id, accessId))),
    });
    const open = dialog();
    if (open?.kind === "access" && open.abort === abort) close();
    if (saved) toast(t().accessSaved, { status: "ok" });
    if (wrote) await options.reread();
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
    try {
      const files = await previewDeletion(storage.id);
      if (!files.ok) return failed(files.problem, () => remove(storage));
      const sure = await Dialog.confirm({
        title: t().deleteTitle({ name: nameOf(storage) }),
        description: t().deleteText({ count: files.data, shown: new Intl.NumberFormat(locale()).format(files.data), days: KEPT_DAYS }),
        confirm: t().deleteStorage,
        danger: true,
      });
      if (!sure) return;
      const result = await deleteStorage(storage.id);
      if (!result.ok) return failed(result.problem, () => remove(storage));
      if (options.current()?.id === storage.id || options.missing() === storage.id) options.openHome();
      toast(t().storageDeleted({ name: storage.name ?? "" }), { status: "ok", keep: true, undo: () => restore(storage) });
      await options.reread();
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
        : [{ label: t().nameAndIcon, icon: "pencil", onClick: () => void setDialog({ kind: "looks", storage }) }]),
      "separator" as const,
      ...(place === "navigation" ? [{ label: t().deleteStorage, icon: "trash", danger: true, onClick: () => void remove(storage) }] : []),
    ];
  };

  return {
    /** Which dialog this screen draws; the access dialog draws itself. */
    dialog: () => dialog()?.kind ?? null,
    looks: () => {
      const open = dialog();
      return open?.kind === "looks" ? open.storage : null;
    },
    close,
    create: () => void setDialog({ kind: "new" }),
    created,
    change,
    access,
    menu,
    deleted,
    deletedText,
    restore,
    /** Whether a storage in the navigation has this name already. */
    isTaken: (name: string) =>
      (options.storages() ?? []).some((storage) => storage.name?.toLocaleLowerCase(locale()) === name.trim().toLocaleLowerCase(locale())),
  };
};
