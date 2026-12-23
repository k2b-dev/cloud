import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { type Action, Nav, type NavGroup, type NavItem, type NavTitleProps, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal } from "solid-js";
import { apiClient } from "../../api/client";
import type { BaseSummary, QuickPlace } from "../../contracts";
import { baseLabel } from "../base-label";
import { useStartMessages } from "../start/start-messages";
import { activityUrl, filesUrl } from "../urls";
import { personalBase, storageIcon } from "./files-places";

/** The places of the sidebar that are pages of their own; a folder is named by its storage and path. */
export type FilesPlace = "recent" | "favorites" | "shares" | "activity" | "trash" | { baseId: string; path: string };

/** "Neu": the person's own storage, where the folder view creates; on the phone the same action floats. */
export const createAction = (bases: readonly BaseSummary[], label: string, onNavigate?: Action["onNavigate"]): Action | undefined => {
  const own = personalBase(bases);
  return own ? { label, icon: "plus", href: filesUrl(own.id), onNavigate } : undefined;
};

export type FilesNavProps = {
  bases: readonly BaseSummary[];
  shareCount: number | null;
  /** The folders the person marked as favorites. */
  quick: readonly QuickPlace[];
  current: FilesPlace | null;
  /** Opens a place without loading the page again, where the page can. */
  onNavigate?: Action["onNavigate"];
};

const quickKey = (place: QuickPlace) => `${place.baseId}\u0000${place.path}`;

function createFilesNav(props: FilesNavProps) {
  const t = useStartMessages();
  const locale = useLocale();
  const toast = useToast();
  const folder = () => (typeof props.current === "object" ? props.current : null);
  // ── quick access: a marked folder leaves at once and comes back when the server refuses ──
  const [removed, setRemoved] = createSignal<ReadonlySet<string>>(new Set());
  const unmark = mutation.create<unknown, QuickPlace>({
    mutation: async (place, { abortSignal }) => {
      const response = await apiClient.bases[":baseId"].favorite.$post(
        { param: { baseId: place.baseId }, json: { path: place.path, favorite: false } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(t().favoriteFailed);
      return response.json();
    },
  });
  const remove = async (place: QuickPlace) => {
    const key = quickKey(place);
    setRemoved((current) => new Set([...current, key]));
    if ((await unmark.mutate(place)) === "success") return toast(t().favoriteRemoved);
    setRemoved((current) => new Set([...current].filter((value) => value !== key)));
    toast(t().favoriteFailed);
  };
  // only folders of a storage that stands in the list above: a storage that cannot be read takes its folders along
  const quick = () => {
    const reached = new Set(props.bases.flatMap((base) => (base.status === "existing" ? [base.id] : [])));
    return props.quick.filter((place) => reached.has(place.baseId) && !removed().has(quickKey(place)));
  };
  const opened = (place: { baseId: string; path: string }) => folder()?.baseId === place.baseId && folder()?.path === place.path;
  const groups = createMemo<NavGroup[]>(() => {
    const places = quick();
    const marked = places.some(opened);
    return [
      {
        items: [
          { label: t().recent, icon: "clock", href: "/app/filesv2", current: props.current === "recent" },
          { label: t().favorites, icon: "star", href: "/app/filesv2?favorites=all", current: props.current === "favorites" },
          {
            label: t().shares,
            icon: "share",
            href: "/app/filesv2?view=shares",
            count: props.shareCount || undefined,
            current: props.current === "shares",
          },
          {
            label: t().activity,
            icon: "history",
            href: activityUrl({ actor: "me" }),
            onNavigate: props.onNavigate,
            current: props.current === "activity",
          },
        ],
      },
      {
        label: t().storage,
        items: props.bases.map((base) => ({
          label: baseLabel(base, { personal: t().personal }, locale()),
          icon: storageIcon(base),
          href: filesUrl(base.id),
          onNavigate: props.onNavigate,
          dot: base.status === "existing" ? undefined : ("warn" as const),
          // a folder that is marked is the open place itself; any other belongs to its storage
          current: folder()?.baseId === base.id && !marked,
          // everyone's changes in this storage; "Aktivität" above shows one's own
          menu:
            base.area === "cloud"
              ? [
                  {
                    label: t().activityOfStorage,
                    icon: "history",
                    href: activityUrl({ baseId: base.id }),
                    onNavigate: props.onNavigate,
                  },
                ]
              : undefined,
        })),
      },
      ...(places.length
        ? [
            {
              label: t().quickAccess,
              items: places.map((place) => ({
                label: place.name,
                icon: "folder",
                href: filesUrl(place.baseId, place.path),
                onNavigate: props.onNavigate,
                current: opened(place),
                menu: [{ label: t().removeQuickAccess, icon: "star-off", onClick: () => void remove(place) }],
              })),
            },
          ]
        : []),
    ];
  });
  const heading = (): NavTitleProps => ({
    title: t().files,
    icon: "folders",
    primary: folder() ? undefined : createAction(props.bases, t().create, props.onNavigate),
    actions: [
      {
        label: t().searchFiles,
        icon: "search",
        onClick: () => openGlobalSearch({ query: "", scope: { appId: "filesv2", tag: "file", label: t().files, icon: "ti ti-folders" } }),
      },
    ],
  });
  // from inside a storage, its own trash
  const foot = (): NavItem[] => [
    {
      label: t().trash,
      icon: "trash",
      href: folder() ? `${filesUrl(folder()!.baseId)}&view=trash` : "/app/filesv2?view=trash",
      current: props.current === "trash",
    },
  ];
  return { label: () => t().files, heading, groups, foot };
}

/**
 * The one sidebar of Files (files-leicht v3): the places across every storage, the storages, the marked folders as
 * quick access, and the trash at the foot. Folders are opened in the list and climbed by the path above it, so the
 * sidebar holds no second tree. A folder view brings its own "Neu" in its head; the other pages have it here.
 */
export function FilesNav(props: FilesNavProps) {
  const nav = createFilesNav(props);
  return (
    <>
      <V2WorkspaceNavigation label={nav.label()} groups={nav.groups()} foot={nav.foot()} />
      <Nav {...nav.heading()} foot={nav.foot()} groups={nav.groups()} />
    </>
  );
}

/** The same places in the phone's menu alone, for a page that takes the whole width: an open document. */
export function FilesPhoneNav(props: FilesNavProps) {
  const nav = createFilesNav(props);
  return <V2WorkspaceNavigation label={nav.label()} groups={nav.groups()} foot={nav.foot()} />;
}
