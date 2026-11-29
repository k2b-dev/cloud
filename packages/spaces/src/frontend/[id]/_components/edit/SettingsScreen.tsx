import { liveConnection } from "@k2b/cloud/browser/live";
import { reloadOnce } from "@k2b/cloud/browser/reload";
import { listenPopState, navigate } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import { Bar, confirm, Notice, Pane, Tabs, UnsavedBar, useToast, Workspace } from "@k2b/ui/v2";
import { createEffect, createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { SpaceLiveEventSchema } from "@/live-events";
import type { SpaceSettingsContext } from "@/settings-context";
import SpacesNav, { useSpacesNav } from "../../../_components/spaces-nav";
import { useSpaceMessages } from "../../messages";
import type { SpacesSidebarData } from "../sidebar/spaces-navigation";
import { ApiKeysSection, PermissionsSection } from "./AccessSection";
import { CalendarSection, createIdentityForm, DangerSection, DefaultsSection, GeneralSection } from "./BasicSections";
import { GitHubSection } from "./GitHubSection";
import { StatusesSection } from "./StatusesSection";
import { type SettingsSection, type SettingsTab, settingsPlaceOf, visibleSections, visibleTabs } from "./settings-tabs";
import { TagsSection } from "./TagsSection";
import { TemplatesSection } from "./TemplatesSection";
import { readErrorMessage } from "./utils";
import { WormholesSection } from "./WormholesSection";

export type SettingsScreenProps = {
  sidebar: SpacesSidebarData;
  settings: SpaceSettingsContext;
  tab: SettingsTab;
  /** The address calendar apps use, such as "https://cloud.example.org". */
  baseUrl: string;
  dateConfig?: DateContext;
};

/**
 * The settings of a Space on v2, a page of its own: four tabs beside the page's name in its one head row (the address
 * keeps the open one), each with its areas as sections that save on their own. Leaving a tab with unsaved changes in
 * any of its sections asks first, also by Back and forward. A change of the Space elsewhere refreshes the settings in
 * place; while the person has unsaved changes, it says so and offers the reload instead, so nothing replaces what they
 * are typing.
 */
export default function SettingsScreen(props: SettingsScreenProps) {
  const m = useSpaceMessages();
  const spaceHref = `/app/spaces/${props.settings.space.id}`;
  const nav = useSpacesNav({ ...props.sidebar, current: { kind: "space", id: props.settings.space.id }, canCreate: true });
  const settings = query.create<string, SpaceSettingsContext>({
    source: () => props.settings.space.id,
    initial: { source: props.settings.space.id, data: props.settings },
    load: async (spaceId, context) => {
      const response = await apiClient[":id"]["settings-context"].$get(
        { param: { id: spaceId } },
        { init: { signal: context.abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, m.loadSpaceSettingsFailed));
      return response.json();
    },
  });
  const current = () => settings.data() ?? props.settings;
  const refresh = async () => {
    await settings.refresh();
  };
  const [tab, setTab] = createSignal<SettingsTab>(props.tab);
  // Each section says whether it holds unsaved changes; a tab holds some while any of its sections does, so one
  // section that ends its draft never clears another's.
  const [drafts, setDrafts] = createSignal<ReadonlySet<SettingsSection>>(new Set());
  const draftIn = (section: SettingsSection) => (unsaved: boolean) =>
    setDrafts((before) => {
      if (before.has(section) === unsaved) return before;
      const next = new Set(before);
      if (unsaved) next.add(section);
      else next.delete(section);
      return next;
    });
  const dirty = () => drafts().size > 0;
  // General's name, description and colour: one draft for the page, saved or discarded in its UnsavedBar (#4654).
  const identity = createIdentityForm(() => current().space);
  createEffect(() => draftIn("identity")(identity.draft.dirty()));
  /** The person agreed to let every unsaved change go: General's draft back to what is stored, the others ended. */
  const dropDrafts = () => {
    identity.draft.discard();
    setDrafts(new Set<SettingsSection>());
  };
  const toast = useToast();
  /** The Space changed elsewhere while the person had unsaved changes; saving or discarding them clears it. */
  const [changedElsewhere, setChangedElsewhere] = createSignal(false);
  createEffect(() => {
    if (!dirty()) setChangedElsewhere(false);
  });
  const discardQuestion = () => confirm({ title: m.discardChanges, description: m.discardChangesConfirm, confirm: m.discard });
  const permission = () => current().permission;
  const tabs = () => visibleTabs(permission());
  const tabHref = (id: SettingsTab) => `${spaceHref}/settings${id === tabs()[0] ? "" : `?tab=${id}`}`;
  const label = (id: SettingsTab) =>
    ({ general: m.settingsGeneral, workflow: m.settingsWorkflow, integrations: m.settingsIntegrations, access: m.access })[id];
  /** The tab an address names, and the section an address from before the four tabs named (`?tab=tags`). */
  const placeOf = (url: URL) => settingsPlaceOf(url.searchParams.get("tab")) ?? { tab: tabs()[0] ?? "workflow" };
  /** One question at a time: a second Back or tab click while it is open asks nothing more (null). */
  let asking = false;
  const askDiscard = async (): Promise<boolean | null> => {
    if (asking) return null;
    asking = true;
    try {
      return await discardQuestion();
    } finally {
      asking = false;
    }
  };
  /** Another tab opens in place; unsaved changes are discarded only after the person agrees. */
  const open = async (id: SettingsTab) => {
    if (id === tab()) return;
    if (dirty() && (await askDiscard()) !== true) return;
    dropDrafts();
    setTab(id);
    navigate(tabHref(id), { scroll: "preserve" });
  };
  onMount(() =>
    onCleanup(
      listenPopState(async ({ url }) => {
        const next = placeOf(url);
        if (next.tab === tab() && !next.section) return;
        // Back and forward leave a tab as a tab click does: unsaved changes go only after the person agrees, and
        // otherwise the address returns to the tab that stays open.
        if (next.tab !== tab() && dirty()) {
          const agreed = await askDiscard();
          if (agreed === null) return;
          if (!agreed) {
            navigate(tabHref(tab()), { scroll: "preserve" });
            return;
          }
        }
        if (next.tab !== tab()) dropDrafts();
        // A further Back while the question was open moved the address on: the tab it names now opens.
        const now = placeOf(new URL(window.location.href));
        setTab(now.tab);
        // An address from before the four tabs takes the new one and shows its section.
        if (now.section) {
          navigate(`${tabHref(now.tab)}#${now.section}`, { replace: true, scroll: "preserve" });
          document.getElementById(now.section)?.scrollIntoView({ block: "start" });
        }
      }),
    ),
  );

  // The Space's name, colour, statuses, tags, templates, wormholes and access change on other pages and devices too.
  onMount(() => {
    let stopped = false;
    const changed = () => {
      if (stopped) return;
      if (dirty()) setChangedElsewhere(true);
      else void refresh().catch(() => setChangedElsewhere(true));
    };
    const subscription = liveConnection("/api/spaces/live").subscribe(
      "space",
      { space: props.settings.space.id },
      {
        cursor: null,
        parse: (data) => SpaceLiveEventSchema.parse(data),
        apply: async (events) => {
          // Items are not settings; everything else of the Space is.
          if (events.some((event) => !event.data.type.startsWith("item."))) changed();
        },
        resync: async () => changed(),
        // Access to the Space changed for this person: the page as it is may no longer be theirs to see.
        revoked: () => {
          if (dirty()) setChangedElsewhere(true);
          else if (!reloadOnce(`spaces:settings:${props.settings.space.id}`)) setChangedElsewhere(true);
        },
        // k2b-ui gap: a v2 toast cannot stay until it is answered; it offers the reload for its five seconds.
        unavailable: () => toast(m.liveUpdatesUnavailable, { status: "bad", retry: () => window.location.reload() }),
      },
    );
    onCleanup(() => {
      stopped = true;
      subscription.close();
    });
  });
  const space = () => current().space;
  /** Each area as the section it is, in the order its tab lists them. */
  const sections: Record<SettingsSection, () => JSX.Element> = {
    identity: () => <GeneralSection form={identity} />,
    statuses: () => (
      <StatusesSection
        spaceId={space().id}
        columns={space().columns}
        virtualColumns={space().virtualColumns}
        onSettingsChange={refresh}
        onDirtyChange={draftIn("statuses")}
      />
    ),
    tags: () => <TagsSection spaceId={space().id} tags={space().tags} onSettingsChange={refresh} onDirtyChange={draftIn("tags")} />,
    templates: () => (
      <TemplatesSection
        spaceId={space().id}
        templates={space().templates}
        tags={space().tags}
        dateConfig={props.dateConfig}
        onSettingsChange={refresh}
        onDirtyChange={draftIn("templates")}
      />
    ),
    defaults: () => <DefaultsSection spaceId={space().id} initialSettings={current().settings} />,
    calendar: () => (
      <CalendarSection spaceId={space().id} icalToken={space().icalToken} baseUrl={props.baseUrl} isAdmin={permission() === "admin"} />
    ),
    wormholes: () => <WormholesSection spaceId={space().id} initialWormholes={current().wormholes} onDirtyChange={draftIn("wormholes")} />,
    github: () => <GitHubSection spaceId={space().id} configured={current().githubTokenConfigured} onSettingsChange={refresh} />,
    "api-keys": () => <ApiKeysSection spaceId={space().id} apiKeys={current().apiKeys} />,
    access: () => <PermissionsSection spaceId={space().id} spaceName={space().name} accessEntries={current().accessEntries} />,
    danger: () => <DangerSection spaceId={space().id} spaceName={space().name} deletion={current().deletion} />,
  };

  return (
    <Workspace
      sidebar={<SpacesNav nav={nav} />}
      // One head row: the four tabs, as a Space's views stand in its head; the sidebar shows the Space and the shell's
      // phone bar names the page.
      // k2b-ui gap (UP): title + tabs in one head row. Today the page's name cannot stand beside the tabs on both widths: a Path takes
      // the start's whole room (v2.css `.k2-bar-start > .k2-path`), so the tabs stand at the head's far end, and the
      // phone hides a start that holds a Path, tabs included (`[data-slot="head"] > .k2-bar > .k2-bar-start:has(> .k2-path)`);
      // a lead title keeps its words on the phone and folds three tabs into "More"; tabs in the end miss the bar's line.
      head={
        <Bar
          start={
            <Tabs
              label={m.spaceSettings}
              items={tabs().map((id) => ({
                label: label(id),
                href: tabHref(id),
                current: id === tab(),
                onNavigate: () => void open(id),
              }))}
            />
          }
        />
      }
    >
      <Pane label={label(tab())} scrollKey={`spaces-settings-${space().id}`}>
        <Show when={changedElsewhere()}>
          <Notice tone="warn" primary={{ label: m.reload, icon: "refresh", onClick: () => window.location.reload() }}>
            {m.settingsChangedElsewhere}
          </Notice>
        </Show>
        <For each={visibleSections(tab(), permission())}>{(section) => sections[section]()}</For>
        {/* last in the pane, so it floats at its bottom and covers no last row */}
        <Show when={visibleSections(tab(), permission()).includes("identity")}>
          <UnsavedBar draft={identity.draft} onSave={identity.save} />
        </Show>
      </Pane>
    </Workspace>
  );
}
