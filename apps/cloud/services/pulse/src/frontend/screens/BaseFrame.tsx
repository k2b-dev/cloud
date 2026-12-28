import V2WorkspaceNavigation from "@k2b/cloud/ssr/V2WorkspaceNavigation";
import { type Action, Bar, Button, Menu, type MenuEntry, Nav, Tabs, Workspace } from "@k2b/ui/v2";
import { createMemo, type JSX } from "solid-js";
import type { PulseNav } from "../../contracts";
import { usePulseMessages } from "../use-messages";
import { baseHref, createBaseNav } from "./base-nav";
import { useScreenMessages } from "./messages";
import { iconName } from "./store-state";

export { baseHref, iconName };

export type BaseView = "sources" | "sql";

type Props = {
  /** The sidebar's bases, as the page read them. */
  nav: PulseNav;
  baseId: string;
  /** The open base's name, for its settings entry. */
  baseName: string;
  view: BaseView;
  sourceCount: number;
  /** What the head shows before the "…": a search, or the main action of the view. */
  end?: JSX.Element;
  /** More deeds on the base behind the head's "…", after Settings. */
  more?: MenuEntry[];
  primary?: Action;
  /** A detail opens beside the columns (the open source). */
  detail?: true | number;
  children: JSX.Element;
};

/**
 * The base stays in the sidebar. Its views share the same tabs and settings destination.
 */
export default function BaseFrame(props: Props) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const nav = createBaseNav(props.nav, () => props.baseId);
  // The count is read where the tab shows it: a new count changes the number and leaves the tab under the pointer.
  const views = createMemo(() => [
    {
      label: words().sources,
      icon: "database",
      get count() {
        return props.sourceCount;
      },
      href: baseHref(props.baseId),
      current: props.view === "sources",
    },
    { label: words().sql, icon: "code", href: baseHref(props.baseId, "sql"), current: props.view === "sql" },
  ]);
  return (
    <>
      <V2WorkspaceNavigation label={t().appName} groups={nav.groups()} />
      {nav.dialog()}
      <Workspace
        sidebar={<Nav title={t().appName} icon="activity-heartbeat" groups={nav.groups()} />}
        sidebarLabel={words().bases}
        detail={props.detail}
        primary={props.primary}
        head={
          <Bar
            start={<Tabs label={words().views} items={views()} />}
            end={
              <>
                {props.end}
                {props.view === "sql" ? (
                  <Button
                    icon="settings"
                    label={t().settingsFor({ title: props.baseName })}
                    href={baseHref(props.baseId, "settings")}
                    keep
                  />
                ) : (
                  <Menu
                    label={words().moreBaseActions}
                    items={[
                      { label: t().settingsFor({ title: props.baseName }), icon: "settings", href: baseHref(props.baseId, "settings") },
                      ...(props.more ?? []),
                    ]}
                  />
                )}
              </>
            }
          />
        }
      >
        {props.children}
      </Workspace>
    </>
  );
}
