import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import { Nav, type NavGroup, type NavItem } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, on, onMount } from "solid-js";
import type { Storage } from "../contracts";
import { useFilesMessages } from "./messages";
import { nameStorages } from "./storage-names";

/** From this many shared storages on, looking for one by its name is quicker than reading the list. */
const SEARCH_FROM = 12;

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
  /** The name of the page, which names the menu on the phone. */
  title: string;
};

/** The navigation of Files: the sidebar, and the same places in the title's menu on the phone. */
export const FilesNav = (props: FilesNavProps) => {
  const locale = useLocale();
  const t = useFilesMessages();
  const [wanted, setWanted] = createSignal("");
  const item = (storage: Storage, label: string, icon: string): NavItem => ({
    label,
    icon: props.opening === storage.id ? "loader-2" : icon,
    href: props.href(storage.id),
    onNavigate: () => props.go(storage.id),
    current: props.current === storage.id,
  });
  const shared = createMemo(() =>
    nameStorages(
      props.storages.filter((storage) => !storage.personal),
      { locale: locale(), timeZone: props.timeZone },
    ),
  );
  const searchable = () => shared().length >= SEARCH_FROM;
  const text = () => (searchable() ? wanted().trim().toLocaleLowerCase(locale()) : "");
  const groups = createMemo((): NavGroup[] => {
    const found = shared().filter(({ label }) => label.toLocaleLowerCase(locale()).includes(text()));
    const mine = props.storages.filter((storage) => storage.personal);
    const none: NavItem[] =
      text() && found.length === 0 ? [{ label: t().noStorage, icon: "search-off", onClick: () => void setWanted("") }] : [];
    return [
      // Above the storages from before, so it stands in sight however many there are.
      ...(props.retry ? [{ label: t().storagesFailed, items: [{ label: t().retry, icon: "refresh", onClick: props.retry }] }] : []),
      ...(mine.length ? [{ items: mine.map((storage) => item(storage, t().myFiles, "home")) }] : []),
      ...(shared().length
        ? [{ label: t().storages, items: [...found.map(({ storage, label }) => item(storage, label, "folders")), ...none] }]
        : []),
    ];
  });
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
      <V2WorkspaceNavigation label={props.title} groups={groups()} filter={search()} />
    </>
  );
};
