import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { useLocale } from "@k2b/ui";
import { type Action, Nav, type NavTreeNode, navTree } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary } from "../../contracts";
import { baseLabel } from "../base-label";
import { TREE_RESTART, type TreeFolder } from "../folder/folder-model";
import { useStartMessages } from "../start/start-messages";
import { activityUrl, filesUrl } from "../urls";
import { personalBase, storageIcon } from "./files-places";

/** The places of the v2 sidebar that are pages of their own. */
export type FilesPlace = "recent" | "shares" | "trash";

/** "Neu": the person's own storage, where the folder view creates; on the phone the same action floats. */
export const createAction = (bases: readonly BaseSummary[], label: string): Action | undefined => {
  const own = personalBase(bases);
  return own ? { label, icon: "plus", href: filesUrl(own.id) } : undefined;
};

const treeKey = (baseId: string, path: string) => `${baseId}\u0000${path}`;
const splitKey = (key: string) => {
  const at = key.indexOf("\u0000");
  return { baseId: key.slice(0, at), path: key.slice(at + 1) };
};

/**
 * The sidebar of Files on v2 (cloud-dev/files-v2-mockup v4): "+", Zuletzt, Aktivität, Freigaben with the count of the
 * person's active links, the storages as a tree that loads a storage's folders when it opens, and the trash at the foot.
 */
export function FilesNav(props: {
  bases: readonly BaseSummary[];
  shareCount: number | null;
  /** "+" of the sidebar: what a folder offers to create in itself; the person's own storage elsewhere. */
  create?: Action;
  /** A page of its own, or the open folder: the tree then shows its way down, already loaded, with it current. */
  current:
    | FilesPlace
    | { baseId: string; path: string; pages: readonly (readonly [string, { items: TreeFolder[]; next: string | null }])[] };
}) {
  const t = useStartMessages();
  const locale = useLocale();
  const label = (base: BaseSummary) => baseLabel(base, { personal: t().personal }, locale());
  // loaded folders by tree key; a Map, so no name of a folder can reach an inherited property
  const folder = typeof props.current === "object" ? props.current : null;
  const [children, setChildren] = createSignal<ReadonlyMap<string, { items: TreeFolder[]; next: string | null }>>(
    new Map(folder?.pages ?? []),
  );
  // A page joins the folders a level holds, each once: the way down to the open folder stands there before its page
  // comes (`TREE_RESTART` loads a level's folders from their start beside it).
  const loadFolders = async (key: string, after?: string) => {
    const { baseId, path } = splitKey(key);
    const from = after === TREE_RESTART ? undefined : after;
    const response = await apiClient.bases[":baseId"].entries.$get({
      param: { baseId },
      query: { path, after: from, type: "directories" },
    });
    if (!response.ok) throw new Error(String(response.status));
    const page = await response.json();
    setChildren((current) => {
      const held = after ? (current.get(key)?.items ?? []) : [];
      const known = new Set(held.map((item) => item.path));
      const added = page.items.filter((entry) => entry.directory && !known.has(entry.path)).map(({ name, path }) => ({ name, path }));
      return new Map(current).set(key, { items: [...held, ...added], next: page.next });
    });
  };
  const node = (baseId: string, entry: TreeFolder): NavTreeNode => {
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
  return (
    <Nav
      title={t().files}
      icon="folders"
      // the search of Files (the Cloud search scoped to files) beside "Neu" at the top (head rule, 29.11.)
      actions={[
        {
          label: t().searchFiles,
          icon: "search",
          onClick: () => openGlobalSearch({ query: "", scope: { appId: "filesv2", tag: "file", label: t().files, icon: "ti ti-folders" } }),
        },
      ]}
      primary={props.create ?? createAction(props.bases, t().create)}
      // the trash of every storage the person reaches, one storage at a time
      foot={[{ label: t().trash, icon: "trash", href: "/app/filesv2?view=trash", current: props.current === "trash" }]}
      groups={[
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
            // the tree keeps its open branches itself, starting with the way down to the open folder
            ...(folder ? { current: treeKey(folder.baseId, folder.path) } : {}),
            load: (key) => loadFolders(key),
            loadMore: (key) => {
              const next = key ? children().get(key)?.next : null;
              return key && next ? loadFolders(key, next) : Promise.resolve();
            },
          }),
        },
      ]}
    />
  );
}
