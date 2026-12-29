import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import { type MenuEntry, Nav, type NavGroup, type NavItem } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onMount } from "solid-js";
import type { Storage } from "../contracts";
import { useFilesMessages } from "./messages";
import { nameStorages } from "./storage-names";

/** From this many shared storages on, looking for one by its name is quicker than reading the list. */
const SEARCH_FROM = 12;
/** Below this many, a new storage is a row of its own; from here on it is a plus beside the heading. */
const PLUS_FROM = 3;

export type FilesNavProps = {
  storages: readonly Storage[];
  /** Reads the storages again; `null` unless they could not be read. */
  retry: (() => void) | null;
  timeZone: string;
  /** The storage on the screen, and the place that is on its way there. */
  current: string | null;
  opening: string | null;
  href: (id: string) => string;
  go: (id: string) => void;
  /** Opens the dialog for a new storage. */
  onNew: () => void;
  /** What this person can do with a storage; nothing for those who only use it. */
  menu: (storage: Storage) => MenuEntry[];
  /** The name of the page, which names the menu on the phone. */
  title: string;
};

/** The navigation of Files: the sidebar, and the same places in the title's menu on the phone. */
export const FilesNav = (props: FilesNavProps) => {
  const locale = useLocale();
  const t = useFilesMessages();
  const [wanted, setWanted] = createSignal("");
  const item = (storage: Storage, label: string, icon: string): NavItem => {
    const menu = props.menu(storage);
    return {
      label,
      icon: props.opening === storage.id ? "loader-2" : icon,
      href: props.href(storage.id),
      onNavigate: () => props.go(storage.id),
      current: props.current === storage.id,
      ...(menu.length ? { menu } : {}),
    };
  };
  const shared = createMemo(() =>
    nameStorages(
      props.storages.filter((storage) => !storage.personal),
      { locale: locale(), timeZone: props.timeZone },
    ),
  );
  const searchable = () => shared().length >= SEARCH_FROM;
  const text = () => (searchable() ? wanted().trim().toLocaleLowerCase(locale()) : "");
  /** The menu on the phone has no place for a plus beside a heading, so the row for a new storage stays there. */
  const groupsOf = (plus: boolean): NavGroup[] => {
    const found = shared().filter(({ label }) => label.toLocaleLowerCase(locale()).includes(text()));
    const mine = props.storages.filter((storage) => storage.personal);
    const none: NavItem[] =
      text() && found.length === 0 ? [{ label: t().noStorage, icon: "search-off", onClick: () => void setWanted("") }] : [];
    const create = { label: t().newStorage, icon: "plus", onClick: () => props.onNew() };
    return [
      // Above the storages from before, so it stands in sight however many there are.
      ...(props.retry ? [{ label: t().storagesFailed, items: [{ label: t().retry, icon: "refresh", onClick: props.retry }] }] : []),
      ...(mine.length ? [{ items: mine.map((storage) => item(storage, t().myFiles, "home")) }] : []),
      {
        label: t().storages,
        ...(plus ? { action: create } : {}),
        items: [...found.map(({ storage, label }) => item(storage, label, storage.icon)), ...none, ...(plus ? [] : [create])],
      },
    ];
  };
  const groups = createMemo(() => groupsOf(shared().length >= PLUS_FROM));
  const phoneGroups = createMemo(() => groupsOf(false));
  const search = () => (searchable() ? { label: t().findStorage, value: wanted(), onInput: setWanted } : undefined);
  // Among many storages the open one stands in sight, also after Back, a link or a reload.
  const reveal = () => document.querySelector('[data-k2-part="Nav"] [aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  onMount(reveal);
  createEffect(
    on(
      () => props.current,
      () => queueMicrotask(reveal),
      { defer: true },
    ),
  );
  return (
    <>
      <Nav title={t().app} icon="folders" groups={groups()} search={search()} />
      <V2WorkspaceNavigation label={props.title} groups={phoneGroups()} filter={search()} />
    </>
  );
};
