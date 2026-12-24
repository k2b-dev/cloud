import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { codeNavAttentionLabel } from "@k2b/cloud/ssr/code-nav-status";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import {
  type Action,
  Button,
  Canvas,
  Icon,
  Menu,
  type MenuEntry,
  Nav,
  type NavGroup,
  type NavItem,
  Notice,
  useLocale,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, type JSX, Show } from "solid-js";
import { templateSummaries } from "../../../v2/templates/summaries";
import type { BaseLink } from "../bases/api";
import CreateBaseDialog, { type NewBaseAsked } from "../bases/CreateBaseDialog";
import { baseColor } from "../bases/identity";
import { basesMessages } from "../bases/messages";
import { codeMessages } from "../code/messages";
import { v2Messages } from "../messages";
import type { Base } from "../model";
import { v2Paths } from "../paths";
import { createImportFlow, type ImportAsked } from "../transfer/ImportFlow";
import { trashMessages } from "../trash/messages";
import { type BaseLive, followBase } from "./base-live";

/** The `current` of the base's home and its settings: its sidebar entry "Übersicht". */
export const OVERVIEW = "__overview";
export const TRASH = "__trash";
export const SQL = "__sql";
/** The `current` of the base's Code page: its sidebar entry "Automationen". */
export const AUTOMATIONS = "__automations";
/** The mark of Code in the sidebar, its pages and "Automationen" (mockup cloud-dev/code-ueberall v4, `.mark.cd`). */
const CODE_COLOR = "#7c3aed";

export type GridsV2FrameProps = {
  base: Base;
  /**
   * The bases the person may open, for the switcher: every page of a base reads them (`switcherOf`). The open base is
   * always one of them, so an empty list is one that could not be read: the switcher then offers to read it again.
   */
  bases: readonly BaseLink[];
  /** The table or page open now, by id, or `OVERVIEW` on the base's home; its sidebar entry is the current one. */
  current?: string;
  /** The page's main action; on the phone it floats. */
  primary?: Action;
  /** The head across the main column, for a page whose head is a `Bar` of its own. */
  head?: JSX.Element;
  /**
   * The page's "…" in the phone bar, beside its search, for what its head lets go on the phone. A page whose head has
   * a `Menu hosted` gives its label and entries: the bar's "…" opens that very menu, and the head lets it go. A page
   * without one gives what the head keeps only on a wide screen (such as the kind of a view); the bar's "…" lists it.
   */
  menu?: { label: string; items: readonly MenuEntry[] };
  live?: BaseLive;
  /**
   * The address asks for the dialog "Neue Base" (`?new=base`, the switcher's "Neue Base" leads to the base's home with
   * it): it opens with the page, with its template.
   */
  newBase?: NewBaseAsked;
  /** The address names an import (`?import=<id>`, from "Aus einer Datei" in "Neue Base"): its dialog opens with the page. */
  importing?: ImportAsked;
  children: JSX.Element;
};

/**
 * The frame of every Grids v2 page of a base, ported from cloud-dev/grids-v2-neu v19 (part 1, the sidebar of
 * `w4-grids-rest` v3): the app's name with the search and "Neu" as two symbols, the base switcher under it, the
 * base's tables in its groups, and the base's Code pages under "Seiten". On the phone the same
 * places are the platform's menu and the page's main action floats.
 */
export default function GridsV2Frame(props: GridsV2FrameProps) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const code = () => codeMessages.resolve([locale()]).t;
  const updates = followBase(
    () => props.base.id,
    () => props.live,
  );
  const groups = (): NavGroup[] => [
    // the base's own heading names the group on the phone; in the sidebar the switcher above it names the base, so the
    // group stands there without it (see the sidebar below); under it the base's home, "Übersicht" (mockup
    // w4-grids-home v3)
    {
      label: props.base.name,
      items: [
        {
          label: basesMessages.resolve([locale()]).t.overview,
          icon: "layout-dashboard",
          href: v2Paths.base(props.base.id),
          current: props.current === OVERVIEW,
        },
      ],
    },
    ...props.base.groups.map((group) => ({
      label: group.label,
      items: group.places.map((place) => ({
        label: place.name,
        icon: place.icon,
        color: place.color,
        href: v2Paths.table(props.base.id, place.id),
        current: props.current === place.id,
      })),
    })),
    // "Seiten": the Code's pages, then "Automationen", its Code page, with a dot while the Code needs someone (mockup
    // cloud-dev/code-ueberall v4, Grids); without a Code the group holds "Automationen" alone, which offers to create one
    ...(props.base.code
      ? [
          {
            label: t().pages,
            items: [
              ...props.base.code.pages.map((page) => ({
                label: page.title,
                icon: "code",
                color: CODE_COLOR,
                href: v2Paths.codePage(props.base.id, page.href),
                current: props.current === page.href,
              })),
              {
                label: code().automations,
                ...(props.base.code.attention
                  ? { dot: "bad" as const, spokenLabel: `${code().automations}, ${codeNavAttentionLabel(locale())}` }
                  : {}),
                icon: "bolt",
                color: CODE_COLOR,
                href: v2Paths.automations(props.base.id),
                current: props.current === AUTOMATIONS,
              },
            ],
          },
        ]
      : []),
  ];
  // at the foot of the navigation: the base's SQL console above its trash (mockup cloud-dev/grids-v2-gesamt v3)
  const foot = (): NavItem[] => [
    { label: t().sqlConsole, icon: "terminal-2", href: v2Paths.sql(props.base.id), current: props.current === SQL },
    {
      label: trashMessages.resolve([locale()]).t.trash,
      icon: "trash",
      href: v2Paths.trash(props.base.id),
      current: props.current === TRASH,
    },
  ];
  // what can be made in the base: a table, a Code page (slices 4 and 10 wire them)
  const create = (): MenuEntry[] => [
    { label: t().table, icon: "table", href: `${v2Paths.base(props.base.id)}?new=table` },
    { label: t().pages, icon: "code", href: `${v2Paths.base(props.base.id)}?new=page` },
  ];
  const [creating, setCreating] = createSignal(props.newBase !== undefined);
  const imports = createImportFlow(props.importing);
  const unread = () => props.bases.length === 0;
  const others = (): readonly BaseLink[] => (unread() ? [{ id: props.base.id, name: props.base.name }] : props.bases);
  const search = () => openGlobalSearch({ query: "", scope: { appId: "grids", label: t().app, icon: "ti ti-table" } });
  return (
    <>
      {/* on the phone the base's heading names the group of its home */}
      {/* the phone menu shows the base switcher above the entries, as the sidebar does */}
      <V2WorkspaceNavigation
        label={props.base.name}
        groups={groups()}
        foot={foot()}
        menu={props.menu}
        switcher={() => ({
          currentId: props.base.id,
          label: props.base.name,
          icon: `ti-${props.base.icon}`,
          color: props.base.color,
          switchLabel: t().switchBase({ name: props.base.name }),
          options: others().map((base) => ({
            id: base.id,
            label: base.name,
            href: v2Paths.base(base.id),
            icon: `ti-${base.icon ?? props.base.icon}`,
            color: base.color ? baseColor(base.color) : props.base.color,
          })),
        })}
      />
      <Workspace
        sidebar={
          <>
            <Nav
              title={t().app}
              icon="table"
              switcher={
                <Canvas label={t().switchBase({ name: props.base.name })}>
                  <div class="gv-switch">
                    <Menu
                      switches
                      items={[
                        {
                          title: t().bases,
                          choice: props.base.id,
                          onChoose: (id: string) => void swapPage(v2Paths.base(id)),
                          items: others().map((base) => ({
                            label: base.name,
                            value: base.id,
                            icon: base.icon ?? props.base.icon,
                            color: base.color ? baseColor(base.color) : props.base.color,
                          })),
                        },
                        ...(unread()
                          ? [
                              {
                                label: t().basesAgain,
                                description: t().basesFailed,
                                icon: "refresh",
                                onClick: () => void swapPage(`${location.pathname}${location.search}`),
                              },
                            ]
                          : []),
                        "separator",
                        {
                          label: trashMessages.resolve([locale()]).t.bases,
                          icon: "trash",
                          href: v2Paths.trashBases(undefined, props.base.id),
                        },
                        {
                          label: basesMessages.resolve([locale()]).t.newBase,
                          icon: "plus",
                          href: `${v2Paths.base(props.base.id)}?new=base`,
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
              }
              actions={[{ label: t().searchGrids, icon: "search", onClick: search }]}
              primary={{ label: t().newIn({ name: props.base.name }), icon: "plus", items: create() }}
              groups={groups().map((group, index) => (index === 0 ? { ...group, label: undefined } : group))}
              foot={foot()}
            />
          </>
        }
        sidebarLabel={t().sidebarWidth}
        head={props.head}
        primary={props.primary}
      >
        <Show when={updates.failed()}>
          <Notice tone="bad" title={t().liveFailed}>
            <Button onClick={updates.retry}>{t().retryLive}</Button>
          </Notice>
        </Show>
        {props.children}
      </Workspace>
      <CreateBaseDialog
        open={creating()}
        onOpenChange={setCreating}
        templates={templateSummaries(locale())}
        template={props.newBase?.template}
        onFromFile={() => void imports.choose()}
      />
      {imports.view()}
    </>
  );
}
