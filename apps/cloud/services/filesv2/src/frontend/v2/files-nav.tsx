import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { useLocale } from "@k2b/ui";
import { type Action, Nav, type NavGroup, type NavItem, type NavTitleProps } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import type { BaseSummary } from "../../contracts";
import { baseLabel } from "../base-label";
import { useStartMessages } from "../start/start-messages";
import { activityUrl, filesUrl } from "../urls";
import { personalBase, storageIcon } from "./files-places";
import type { QuickAccess } from "./quick-access";

/** The places of the sidebar that are pages of their own; a folder is named by its storage and path. */
export type FilesPlace = "recent" | "favorites" | "shares" | "activity" | "trash" | { baseId: string; path: string };

/** "Neu": the person's own storage, where the folder view creates; on the phone the same action floats. */
export const createAction = (bases: readonly BaseSummary[], label: string, onNavigate?: Action["onNavigate"]): Action | undefined => {
  const own = personalBase(bases);
  return own ? { label, icon: "plus", href: filesUrl(own.id), onNavigate } : undefined;
};

/** The quick access stays a glance; every favorite stands on the page of its own. */
export const QUICK_ACCESS_LIMIT = 12;

export type FilesNavProps = {
  bases: readonly BaseSummary[];
  shareCount: number | null;
  /** The folders the person marked as favorites (`createQuickAccess`); the page that draws the sidebar owns them. */
  quick: QuickAccess;
  current: FilesPlace | null;
  /** Opens a place without loading the page again, where the page can. */
  onNavigate?: Action["onNavigate"];
};

function createFilesNav(props: FilesNavProps) {
  const t = useStartMessages();
  const locale = useLocale();
  const folder = () => (typeof props.current === "object" ? props.current : null);
  // Only folders of a storage that stands in the list above: a storage that cannot be read takes its folders along, and
  // the first by name among the rest show, on the server's page and after every change in the browser alike.
  const quick = () => {
    const reached = new Set(props.bases.flatMap((base) => (base.status === "existing" ? [base.id] : [])));
    const byName = new Intl.Collator(locale());
    return props.quick
      .places()
      .filter((place) => reached.has(place.baseId))
      .sort((a, b) => byName.compare(a.name, b.name) || byName.compare(a.path, b.path))
      .slice(0, QUICK_ACCESS_LIMIT);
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
                menu: [
                  {
                    label: t().removeQuickAccess,
                    icon: "star-off",
                    danger: false, // the folder stays, and one press on its star brings the shortcut back
                    onClick: () => void props.quick.remove(place),
                  },
                ],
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
