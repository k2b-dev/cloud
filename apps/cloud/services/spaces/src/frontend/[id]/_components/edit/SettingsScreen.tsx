import { ServiceAccounts } from "@k2b/cloud/access/v2";
import { liveConnection } from "@k2b/cloud/browser/live";
import { reloadOnce } from "@k2b/cloud/browser/reload";
import { listenPopState, navigate, protectUnsavedInput } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import { Bar, confirm, createSettings, describeChanges, Mark, Notice, Pane, SettingsBar, Tabs, useToast, Workspace } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, type JSX, onCleanup, onMount, Show, untrack } from "solid-js";
import { apiClient } from "@/api/client";
import { SpaceLiveEventSchema } from "@/live-events";
import type { SpaceSettingsContext } from "@/settings-context";
import { SPACE_MARK_ICON } from "../../../_components/space-mark";
import SpacesNav, { useSpacesNav } from "../../../_components/spaces-nav";
import { useSpaceMessages } from "../../messages";
import type { SpacesSidebarData } from "../sidebar/spaces-navigation";
import { createSpaceAccess } from "./AccessSection";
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
 * The settings of a Space on v2, a page of its own: four tabs beside the Space's mark in its one head row (the address
 * keeps the open one), with one draft for identity and access across tabs. Leaving an unfinished item editor
 * asks first, also by Back and forward. A change of the Space elsewhere refreshes the settings in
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
  /** The service accounts read themselves again when the access of the Space changed. */
  const [accountsRevision, setAccountsRevision] = createSignal(0);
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
  const form = createSettings();
  const dirty = () => drafts().size > 0 || form.dirty();
  const identity = createIdentityForm(() => current().space);
  const draft = identity.draft;
  form.add({
    changes: () => describeChanges(draft, { name: m.name, description: m.description, color: m.color }),
    invalid: () => !draft.value().name.trim() || current().permission === "read",
    discard: draft.discard,
    save: async () => {
      const sent = draft.value();
      draft.saved(await identity.save(sent), sent);
    },
  });
  const dropDrafts = () => setDrafts(new Set<SettingsSection>());
  const toast = useToast();
  /** The Space changed elsewhere while the person had unsaved changes; saving or discarding them clears it. */
  const [changedElsewhere, setChangedElsewhere] = createSignal(false);
  createEffect(() => {
    if (!dirty()) setChangedElsewhere(false);
  });
  const permission = () => current().permission;
  const tabs = () => visibleTabs(permission());
  const tabHref = (id: SettingsTab) => `${spaceHref}/settings${id === tabs()[0] ? "" : `?tab=${id}`}`;
  const label = (id: SettingsTab) =>
    ({ general: m.settingsGeneral, workflow: m.settingsWorkflow, integrations: m.settingsIntegrations, access: m.access })[id];
  /** The tab an address names, and the section an address from before the four tabs named (`?tab=tags`). */
  const placeOf = (url: URL) => settingsPlaceOf(url.searchParams.get("tab")) ?? { tab: tabs()[0] ?? "workflow" };
  /** Only a separate item editor closes with its tab; the draft of the page stays across tabs. */
  const editorOpen = () => drafts().size > 0 || form.locked();
  /** One question at a time: a tab or a way out chosen while it is open changes nothing. */
  let asking = false;
  const leaveEditor = async (): Promise<boolean> => {
    if (!editorOpen()) return true;
    if (asking) return false;
    asking = true;
    try {
      return await confirm({ title: m.discardChanges, description: m.discardChangesConfirm, confirm: m.discard, danger: true });
    } finally {
      asking = false;
    }
  };
  const open = async (id: SettingsTab) => {
    if (id === tab() || form.busy() || !(await leaveEditor())) return;
    dropDrafts();
    setTab(id);
    navigate(tabHref(id), { scroll: "preserve" });
  };
  protectUnsavedInput({
    dirty: () => editorOpen() || form.busy(),
    leaves: (url) => placeOf(url).tab !== tab(),
    // A save in progress keeps its tab; when leaving the page, the bar asks about what it saves.
    confirm: (url) => (form.busy() ? url.pathname !== window.location.pathname : leaveEditor()),
  });
  onMount(() =>
    onCleanup(
      listenPopState(({ url }) => {
        const next = placeOf(url);
        if (next.tab !== tab()) dropDrafts();
        setTab(next.tab);
        // An address from before the four tabs takes the new one and shows its section.
        if (next.section) {
          navigate(`${tabHref(next.tab)}#${next.section}`, { replace: true, scroll: "preserve" });
          document.getElementById(next.section)?.scrollIntoView({ block: "start" });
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
      else void refresh();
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
          if (events.some((event) => event.data.type === "access.changed")) setAccountsRevision((revision) => revision + 1);
        },
        resync: async () => {
          changed();
          setAccountsRevision((revision) => revision + 1);
        },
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
  // The section list reads its renderer once per tab. Make the editor available during that first render.
  const accessVisited = createMemo((visited: boolean) => visited || tab() === "access", false);
  const accessAvailable = createMemo(() => permission() === "admin" && accessVisited());
  const accessEditor = createMemo(() => {
    if (!accessAvailable()) return;
    return untrack(() =>
      createSpaceAccess({
        spaceId: space().id,
        spaceName: space().name,
        get accessEntries() {
          return current().accessEntries;
        },
        settings: form,
      }),
    );
  });
  /** Each area as the section it is, in the order its tab lists them. */
  const sections: Record<SettingsSection, () => JSX.Element> = {
    identity: () => <GeneralSection form={identity} onSave={() => void form.save()} />,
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
    wormholes: () => (
      <WormholesSection
        spaceId={space().id}
        initialWormholes={current().wormholes}
        initialDestinations={current().wormholeDestinations}
        onDirtyChange={draftIn("wormholes")}
      />
    ),
    github: () => <GitHubSection spaceId={space().id} configured={current().githubTokenConfigured} onSettingsChange={refresh} />,
    "service-accounts": () => (
      <div id="service-accounts">
        <ServiceAccounts type="spaces.space" id={space().id} revision={accountsRevision()} />
      </div>
    ),
    access: () => accessEditor()?.(),
    danger: () => <DangerSection spaceId={space().id} spaceName={space().name} deletion={current().deletion} />,
  };

  return (
    <Workspace
      sidebar={<SpacesNav nav={nav} />}
      head={
        <Bar
          start={
            <>
              <Mark icon={SPACE_MARK_ICON} color={space().color} />
              <Tabs
                label={m.spaceSettings}
                items={tabs().map((id) => ({
                  label: label(id),
                  href: tabHref(id),
                  current: id === tab(),
                  onNavigate: () => void open(id),
                }))}
              />
            </>
          }
        />
      }
    >
      <Pane label={label(tab())} scrollKey={`spaces-settings-${space().id}`}>
        <Show when={settings.error() && !changedElsewhere()}>
          <Notice tone="bad" primary={{ label: m.retry, icon: "refresh", onClick: () => void refresh() }}>
            {m.loadSpaceSettingsFailed}
          </Notice>
        </Show>
        <Show when={changedElsewhere()}>
          <Notice tone="warn" primary={{ label: m.reload, icon: "refresh", onClick: () => window.location.reload() }}>
            {m.settingsChangedElsewhere}
          </Notice>
        </Show>

        <For each={visibleSections(tab(), permission())}>{(section) => sections[section]()}</For>

        {/* last in the pane, so it floats at its bottom and covers no last row */}
        <SettingsBar settings={form} />
      </Pane>
    </Workspace>
  );
}
