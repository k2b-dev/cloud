import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import { type Action, Nav, type NavGroup, type NavItem, NavTitle, type NavTitleProps, type NavTreeNode, navTree } from "@k2b/ui/v2";
import { createMemo, createSignal } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary, FileEntry } from "../../contracts";
import { baseLabel } from "../base-label";
import { type StartMessages, useStartMessages } from "../start/start-messages";
import { activityUrl, filesUrl } from "../urls";
import { personalBase, storageIcon } from "./files-places";

/** The places of the v2 sidebar that are pages of their own. */
export type FilesPlace = "recent" | "shares" | "trash";

/** "Neu": the person's own storage, where the folder view creates; on the phone the same action floats. */
export const createAction = (bases: readonly BaseSummary[], label: string, onNavigate?: Action["onNavigate"]): Action | undefined => {
  const own = personalBase(bases);
  return own ? { label, icon: "plus", href: filesUrl(own.id), onNavigate } : undefined;
};

const filesHeading = (bases: readonly BaseSummary[], t: StartMessages, onNavigate?: Action["onNavigate"]): NavTitleProps => ({
  title: t.files,
  icon: "folders",
  primary: createAction(bases, t.create, onNavigate),
  actions: [
    {
      label: t.searchFiles,
      icon: "search",
      onClick: () => openGlobalSearch({ query: "", scope: { appId: "filesv2", tag: "file", label: t.files, icon: "ti ti-folders" } }),
    },
  ],
});

/** The folder workspace keeps its own storage tree but shares the start page's title and commands. */
export function FilesNavTitle(props: { bases: readonly BaseSummary[]; onNavigate: Action["onNavigate"] }) {
  const t = useStartMessages();
  return <NavTitle {...filesHeading(props.bases, t(), props.onNavigate)} />;
}

const treeKey = (baseId: string, path: string) => `${baseId}\u0000${path}`;
const splitKey = (key: string) => {
  const at = key.indexOf("\u0000");
  return { baseId: key.slice(0, at), path: key.slice(at + 1) };
};

/**
 * The sidebar of Files on v2 (cloud-dev/files-v2-mockup v4): "+", Zuletzt, Aktivität, Freigaben with the count of the
 * person's active links, the storages as a tree that loads a storage's folders when it opens, and the trash at the foot.
 */
export function FilesNav(props: { bases: readonly BaseSummary[]; shareCount: number | null; current: FilesPlace }) {
  const t = useStartMessages();
  const locale = useLocale();
  const label = (base: BaseSummary) => baseLabel(base, { personal: t().personal }, locale());
  // loaded folders by tree key; a Map, so no name of a folder can reach an inherited property
  const [children, setChildren] = createSignal<ReadonlyMap<string, { items: FileEntry[]; next: string | null }>>(new Map());
  const loadFolders = async (key: string, after?: string) => {
    const { baseId, path } = splitKey(key);
    const response = await apiClient.bases[":baseId"].entries.$get({ param: { baseId }, query: { path, after, type: "directories" } });
    if (!response.ok) throw new Error(String(response.status));
    const page = await response.json();
    setChildren((current) =>
      new Map(current).set(key, {
        items: [...(after ? (current.get(key)?.items ?? []) : []), ...page.items.filter((entry) => entry.directory)],
        next: page.next,
      }),
    );
  };
  const node = (baseId: string, entry: FileEntry): NavTreeNode => {
    const key = treeKey(baseId, entry.path);
    const loaded = children().get(key);
    return {
      key,
      label: entry.name,
      icon: "folder",
      href: filesUrl(baseId, entry.path),
      ...(loaded ? { children: loaded.items.map((child) => node(baseId, child)), more: loaded.next ? true : undefined } : { branch: true }),
    };
  };
  const tree = () =>
    props.bases.map((base): NavTreeNode => {
      const key = treeKey(base.id, "");
      const loaded = children().get(key);
      return {
        key,
        label: label(base),
        icon: storageIcon(base),
        href: filesUrl(base.id),
        dot: base.status === "existing" ? undefined : "warn",
        ...(base.status !== "existing"
          ? {}
          : loaded
            ? { children: loaded.items.map((entry) => node(base.id, entry)), more: loaded.next ? true : undefined }
            : { branch: true }),
      };
    });
  const groups = createMemo<NavGroup[]>(() => [
    {
      items: [
        { label: t().recent, icon: "clock", href: "/app/filesv2", current: props.current === "recent" },
        { label: t().activity, icon: "history", href: activityUrl({ actor: "me" }) },
        {
          label: t().shares,
          icon: "world-share",
          href: "/app/filesv2?view=shares",
          count: props.shareCount || undefined,
          current: props.current === "shares",
        },
      ],
    },
    {
      label: t().storage,
      tree: navTree({
        label: t().folders,
        items: tree(),
        load: (key) => loadFolders(key),
        loadMore: (key) => {
          const next = key ? children().get(key)?.next : null;
          return key && next ? loadFolders(key, next) : Promise.resolve();
        },
      }),
    },
  ]);
  const foot = (): NavItem[] => [{ label: t().trash, icon: "trash", href: "/app/filesv2?view=trash", current: props.current === "trash" }];
  return (
    <>
      <V2WorkspaceNavigation label={t().files} groups={groups()} foot={foot()} />
      <Nav {...filesHeading(props.bases, t())} foot={foot()} groups={groups()} />
    </>
  );
}
