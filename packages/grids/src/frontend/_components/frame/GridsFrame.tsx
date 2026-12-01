import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { dialogCore, useLocale } from "@k2b/ui";
import { type Action, Button, Canvas, Dialog, Icon, Menu, Nav, Notice, useToast, Workspace } from "@k2b/ui/v2";
import { type Accessor, createContext, createSignal, type JSX, onCleanup, onMount, Show, useContext } from "solid-js";
import type { WorkspaceRevision } from "../../../service/workspace-revision";
import type { NavigationState } from "../workspace/navigation-catalog";
import { workspaceLiveStatus } from "../workspace/workspace-live-state";
import { startWorkspaceMetadataRefresh } from "../workspace/workspace-metadata-refresh";
import { baseSign } from "./base-sign";
import { createBaseSwitch } from "./base-switch";
import { createGridsNav, type GridsNav } from "./grids-nav";
import { frameMessages } from "./messages";

/** What the base page knows about its live state, for the screens inside the frame. */
type GridsLive = {
  /** The structure or access the page shows changed since it loaded. */
  changed: Accessor<boolean>;
  revoked: () => boolean;
  reload: () => Promise<void>;
  nav: GridsNav;
};

const GridsLiveContext = createContext<GridsLive>();

export const useGridsFrame = (): GridsLive => {
  const live = useContext(GridsLiveContext);
  if (!live) throw new Error("useGridsFrame needs a GridsFrame around it");
  return live;
};

export type GridsFrameProps = {
  state: NavigationState;
  /** The keys of what the page shows, for the revision check (`table:<id>`, `view:<id>`, …). */
  activeKeys: string[];
  revision?: WorkspaceRevision;
  /** The head across the main column; a page that draws its own head in its body leaves it out. */
  head?: JSX.Element;
  /**
   * The page's main action ("New" with what can be created, a new record): an icon button at the top of the sidebar
   * beside the search, named by `name` (what it creates, such as "New in Werkstatt") or else its `label`; on the
   * phone it floats.
   */
  primary?: (nav: GridsNav) => (Action & { name?: string }) | undefined;
  detail?: true | number;
  detailEmpty?: { icon: string; text: string };
  children: JSX.Element;
};

/**
 * The frame of every v2 page of a base: the base's places in the sidebar and the phone's menu, the head and the
 * columns of the page, and the live state of the base's structure (`LiveNotice` shows it in the page's column).
 */
export default function GridsFrame(props: GridsFrameProps) {
  const locale = useLocale();
  const t = () => frameMessages.resolve([locale()]).t;
  const toast = useToast();
  const nav = createGridsNav(props.state);
  const switcher = createBaseSwitch(props.state.base);
  const sign = baseSign(props.state.base);
  const [changed, setChanged] = createSignal(false);
  const reload = async () => {
    if (await Dialog.confirm({ title: t().reloadTitle, description: t().reloadDescription, confirm: t().reload, cancel: t().cancel }))
      window.location.reload();
  };
  onMount(() => {
    const stop = startWorkspaceMetadataRefresh(
      {
        baseId: props.state.base.id,
        initialCursor: props.state.liveCursor,
        revision: props.state.workspaceRevision,
        activeKeys: props.activeKeys,
        canWrite: props.state.canCreateTables,
        canAdmin: props.state.canManageBase,
        text: { accessRevoked: t().accessRevoked, liveMetadataFailed: t().liveMetadataFailed },
      },
      {
        changed: setChanged,
        // k2b-ui gap: a toast cannot stay until dismissed; v1 kept "live updates stopped" open with its reload.
        showFailure: () => toast(t().liveUpdatesStopped, { status: "bad", retry: () => window.location.reload() }),
        clearFailure: () => {},
        // as in v1: a form or dialog that was open closes with the access it needed
        revoked: () => dialogCore.close(),
      },
    );
    onCleanup(stop);
  });
  const live: GridsLive = { changed, revoked: () => workspaceLiveStatus().revoked, reload, nav };
  const primary = () => props.primary?.(nav);
  // the search of Grids is the global search with Grids as its scope (head rule, 29.11.)
  const search = () => openGlobalSearch({ query: "", scope: { appId: "grids", label: t().sidebar, icon: "ti ti-table" } });
  return (
    <GridsLiveContext.Provider value={live}>
      <V2WorkspaceNavigation label={props.state.base.name} groups={nav.menuGroups()} switcher={switcher.phone} />
      <Workspace
        sidebar={
          // Search and New as two icon buttons at the top of the sidebar, in the row of the app's name: a drawing of its
          // own with no height (styles/grids-frame.css), first in the markup, so the keyboard reaches them first; under
          // the name the base switcher (mockup p-home, "Werkstatt ⇅"), the Nav's `switcher`
          <>
            <Canvas label={t().navActions}>
              <div class="gp-navtop">
                <Button variant="ghost" icon="search" label={t().searchGrids} onClick={search} />
                <Show when={primary()}>
                  {(action) => (
                    <Show
                      when={action().items}
                      fallback={
                        <Button
                          variant="ghost"
                          icon={action().icon ?? "plus"}
                          label={action().name ?? action().label}
                          href={action().href}
                          onClick={() => action().onClick?.()}
                          disabled={action().disabled}
                        />
                      }
                    >
                      {(items) => (
                        <Menu
                          variant="ghost"
                          icon={action().icon ?? "plus"}
                          label={action().name ?? action().label}
                          items={items()}
                          disabled={action().disabled}
                        />
                      )}
                    </Show>
                  )}
                </Show>
              </div>
            </Canvas>
            <Nav
              title={t().sidebar}
              icon="table"
              switcher={
                <Canvas label={t().switchBase({ name: props.state.base.name })}>
                  {/* the others are read when a pointer or the focus reaches the switcher, not with the page; the focus
                      walking its open menu asks for nothing (a failed read would start again under the pointer) */}
                  <div
                    class="gp-switch"
                    onPointerEnter={() => void switcher.load()}
                    onFocusIn={(event) => {
                      if (!(event.target instanceof Element && event.target.closest("[role=menu]"))) void switcher.load();
                    }}
                  >
                    <Menu items={switcher.entries(nav.baseWays())}>
                      <span class="gp-sw">
                        <span class="gp-mark gp-m24" style={sign.color ? { "--c": sign.color } : undefined}>
                          <Icon name={sign.icon} />
                        </span>
                        {/* k2b-ui gap: a Menu with words takes no other name (`label`), so the name is written out here */}
                        <span class="gp-sr">{t().switchBase({ name: props.state.base.name })}</span>
                        <span class="gp-sw-nm" aria-hidden="true">
                          {props.state.base.name}
                        </span>
                      </span>
                    </Menu>
                  </div>
                </Canvas>
              }
              groups={nav.groups()}
            />
          </>
        }
        sidebarLabel={t().sidebarWidth}
        head={props.head}
        primary={primary()}
        detail={props.detail}
        detailEmpty={props.detailEmpty}
      >
        {props.children}
      </Workspace>
    </GridsLiveContext.Provider>
  );
}

/** The base's changed structure or revoked access, at the top of a page's column. */
export function LiveNotice() {
  const locale = useLocale();
  const t = () => frameMessages.resolve([locale()]).t;
  const live = useGridsFrame();
  return (
    <Show when={live.changed() || live.revoked()}>
      <Show
        when={live.revoked()}
        fallback={
          <Notice
            tone="warn"
            title={t().workspaceChanged}
            actions={[{ label: t().reload, icon: "refresh", onClick: () => void live.reload() }]}
          >
            {t().structureChanged}
          </Notice>
        }
      >
        <Notice tone="bad" title={t().accessDenied}>
          {t().accessRevoked}
        </Notice>
      </Show>
    </Show>
  );
}
