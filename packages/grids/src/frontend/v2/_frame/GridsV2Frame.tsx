import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { type Action, Canvas, Icon, Menu, type MenuEntry, Nav, type NavGroup, useLocale, Workspace } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import { v2Messages } from "../messages";
import type { Base } from "../model";
import { GRIDS_ACCENT, v2Paths } from "../paths";

export type GridsV2FrameProps = {
  base: Base;
  /** The table or page open now, by id; its sidebar entry is the current one. */
  current?: string;
  /** The page's main action; on the phone it floats. */
  primary?: Action;
  /** The head across the main column, for a page whose head is a `Bar` of its own. */
  head?: JSX.Element;
  children: JSX.Element;
};

/**
 * The frame of every Grids v2 page of a base, ported from cloud-dev/grids-v2-neu v19 (part 1, the sidebar of
 * `w4-grids-rest` v3): the app's name with the search and "Neu" as two symbols, the base switcher under it, the
 * base's tables in its groups with their counts, and the base's Code pages under "Seiten". On the phone the same
 * places are the platform's menu and the page's main action floats.
 */
export default function GridsV2Frame(props: GridsV2FrameProps) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const groups = (): NavGroup[] => [
    // the base's own heading keeps the room the switcher stands over (k2b-ui gap, see the sidebar below)
    { label: props.base.name, items: [] },
    ...props.base.groups.map((group) => ({
      label: group.label,
      items: group.places.map((place) => ({
        label: place.name,
        icon: place.icon,
        color: GRIDS_ACCENT,
        count: place.count,
        href: v2Paths.table(props.base.id, place.id),
        current: props.current === place.id,
      })),
    })),
    {
      label: t().pages,
      items: props.base.pages.map((page) => ({
        label: page.name,
        icon: page.icon,
        color: page.color,
        href: v2Paths.page(props.base.id, page.id),
        current: props.current === page.id,
      })),
    },
  ];
  // what can be made in the base: a table, a Code page (slices 4 and 10 wire them)
  const create = (): MenuEntry[] => [
    { label: t().table, icon: "table", href: `${v2Paths.base(props.base.id)}?new=table` },
    { label: t().pages, icon: "code", href: `${v2Paths.base(props.base.id)}?new=page` },
  ];
  const search = () => openGlobalSearch({ query: "", scope: { appId: "grids", label: t().app, icon: "ti ti-table" } });
  return (
    <>
      {/* the phone menu has no switcher drawn over it: the room-keeping heading stays out */}
      <V2WorkspaceNavigation label={props.base.name} groups={groups().slice(1)} />
      <Workspace
        sidebar={
          <>
            {/* the base switcher stands under the app's name, over the first group (k2b-ui gap: Nav has no place between
                its title and its groups); a drawing of no height of its own, first in the markup (styles/grids-v2-frame.port.css) */}
            <Canvas label={t().switchBase({ name: props.base.name })}>
              <div class="gv-switch">
                {/* the bases come from the base directory of slice 4; until then the one base of the fixtures */}
                <Menu
                  items={[
                    {
                      title: t().bases,
                      choice: props.base.id,
                      onChoose: (id: string) => location.assign(v2Paths.base(id)),
                      items: [{ label: props.base.name, value: props.base.id, icon: props.base.icon }],
                    },
                  ]}
                >
                  <span class="gv-sw">
                    <span class="gv-mark gv-m24" style={{ "--c": props.base.color }}>
                      <Icon name={props.base.icon} />
                    </span>
                    <span class="gv-sr">{t().switchBase({ name: props.base.name })}</span>
                    <span class="gv-sw-nm" aria-hidden="true">
                      {props.base.name}
                    </span>
                  </span>
                </Menu>
              </div>
            </Canvas>
            <Nav
              title={t().app}
              icon="table"
              actions={[{ label: t().searchGrids, icon: "search", onClick: search }]}
              primary={{ label: t().newIn({ name: props.base.name }), icon: "plus", items: create() }}
              groups={groups()}
            />
          </>
        }
        sidebarLabel={t().sidebarWidth}
        head={props.head}
        primary={props.primary}
      >
        {props.children}
      </Workspace>
    </>
  );
}
