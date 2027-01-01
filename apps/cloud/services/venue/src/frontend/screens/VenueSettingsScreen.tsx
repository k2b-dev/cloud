import { principalLabel, type ResourceApiKey } from "@k2b/cloud/access/ui";
import { openAccessDialog, ResourceApiKeys } from "@k2b/cloud/access/v2";
import type { AccessEntry, PermissionLevel, Principal } from "@k2b/cloud/contracts";
import V2WorkspaceNavigation from "@k2b/cloud/ssr/V2WorkspaceNavigation";
import { swapPage } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { DEFAULT_ICON_OPTIONS, useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Canvas,
  Check,
  ColorInput,
  Dialog,
  Empty,
  Field,
  Illustration,
  ImageInput,
  Input,
  List,
  Menu,
  Nav,
  Notice,
  Pane,
  Row,
  Section,
  Select,
  Setting,
  SettingsCategory,
  Text,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { apiClient } from "../../api/client";
import { openStateAt } from "../../availability";
import type { DateOverride, OpeningRule, ShiftTemplate, Venue, VenueDashboard } from "../../contracts";
import { formatDateKey } from "../../time-format";
import { ExceptionDialog, OpeningRuleDialog, ShiftTemplateDialog, slotTarget } from "../_components/venue-workspace/schedule";
import { bannerTransform, readError, sortOpeningRules, sortOverrides, sortShiftTemplates } from "../_components/venue-workspace/utils";
import { venueSlugError } from "../venue-slug";
import { PublicLinkDialog } from "./LinkDialogs";
import { useVenueWords } from "./messages";
import { iconName, openStateWords } from "./VenueOverviewScreen";
import type { VenueSettingsTab } from "./venue-nav";
import { VENUE_APP_ICON, venueNav, venueSearchAction, venueSettingsHref } from "./venue-nav";
import {
  ExceptionsPort,
  type PortException,
  type PortShift,
  type PortWeekRow,
  SchedulePort,
  SectionPort,
  SettingsHeadPort,
  ShiftsPort,
  WeekPort,
} from "./venue-settings.port";

export type VenueSettingsContext = Pick<VenueDashboard, "venue" | "openingRules" | "overrides" | "templates"> & {
  accessEntries: AccessEntry[];
  apiKeys: ResourceApiKey[];
};

export type VenueSettingsProps = {
  /** The venue's settings as the server read them; the page reads them again after every change. */
  initial: VenueSettingsContext;
  dashboard: Pick<VenueDashboard, "venue" | "myShiftCount" | "feedback">;
  tab: VenueSettingsTab;
  /** The page's clock: the server's now, so the first picture and the island say the same about now. */
  now: string;
};

/** A schedule dialog: what it shows (closed with `true` after a confirmed save) and the toast after that save. */
type SavingDialog = {
  render: (close: (saved: boolean) => void, open: () => boolean) => JSX.Element;
  success: () => string;
};

/** What the typed API client answers: enough to tell success and read the error. */
type Answer = { ok: boolean; status: number; json: () => Promise<unknown> };

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const TABS: readonly VenueSettingsTab[] = ["general", "access", "schedule", "danger"];

/** Every IANA time zone this runtime knows, plus the venue's own when the list lacks it. */
const timeZones = (current: string) => {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch {
    zones = [];
  }
  return [...new Set([current, ...zones])].sort().map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") }));
};

/**
 * The settings of one venue as a page of its own, for admins: what the venue is and shows (general), who works with
 * it (access, API keys), when it opens and which shifts it plans (schedule), and deleting it. Each area is a tab in
 * the address; every change reads the settings again, and a failed read blocks the next change until it worked.
 */
export default function VenueSettingsScreen(props: VenueSettingsProps) {
  const words = useVenueWords();
  const { t } = words;
  const locale = useLocale();
  const toast = useToast();
  const settingsQuery = query.create({
    source: () => props.initial.venue.id,
    initial: { source: props.initial.venue.id, data: props.initial },
    load: async (id, { abortSignal }) => {
      const response = await apiClient.venues[":id"]["settings-context"].$get({ param: { id } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readError(response, t().refreshSettingsFailed));
      return response.json();
    },
  });
  const settings = () => settingsQuery.data() ?? props.initial;
  // the strip of a failed read stays until a read works, also while its retry runs: nothing moves
  const readFailed = createMemo<boolean>((failed) => Boolean(settingsQuery.error()) || (settingsQuery.refreshing() && failed), false);
  const [linking, setLinking] = createSignal(false);
  const venue = () => settings().venue;
  const blocked = () => settingsQuery.loading() || settingsQuery.refreshing() || Boolean(settingsQuery.error()) || change.loading();

  /** A confirming read keeps the current settings and focus mounted. A read failure blocks another write. */
  const reread = async (success?: string) => {
    await settingsQuery.refresh();
    if (!settingsQuery.error() && success) toast(success, { status: "ok" });
  };
  const change = mutation.create({
    mutation: async (intent: { run: (signal: AbortSignal) => Promise<void>; success: string }, { abortSignal }) => {
      await intent.run(abortSignal);
      await reread(intent.success);
    },
    // These deeds start in a menu, which has no bound Button to report them.
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const write = async (run: (signal: AbortSignal) => Promise<void>, success: string) => {
    if (blocked()) {
      toast(t().waitForSettings, { status: "bad" });
      return;
    }
    await change.mutate({ run, success });
  };
  // The one schedule dialog at a time: it stays mounted after it closed, so it closes as a dialog does (focus back to
  // what opened it), and the next one opens fresh.
  const [dialog, setDialog] = createSignal<SavingDialog | null>(null);
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const openSaving = (render: SavingDialog["render"], success: () => string) => {
    if (blocked()) {
      toast(t().waitForSettings, { status: "bad" });
      return;
    }
    setDialog({ render, success });
    setDialogOpen(true);
  };
  const closeSaving = async (saved: boolean) => {
    const current = dialog();
    setDialogOpen(false);
    if (saved && current) await reread(current.success());
  };
  const submitter =
    <V,>(request: (value: V) => Promise<Answer>, failure: string) =>
    async (value: V): Promise<string | null> => {
      const response = await request(value);
      return response.ok ? null : await readError(response, failure);
    };

  const tabs = () =>
    TABS.map((id) => ({
      label: { general: t().general, access: t().access, schedule: words.words().hoursAndShifts, danger: t().dangerZone }[id],
      icon: { general: "id", access: "shield", schedule: "calendar-time", danger: "alert-triangle" }[id],
      href: venueSettingsHref(venue().id, id),
      current: props.tab === id,
    }));
  const nav = () => venueNav(words, { ...props.dashboard, venue: venue() }, "settings", () => setLinking(true));
  // the head's facts (mockup): how the venue stands now, its open hours a week, its recurring shifts
  const facts = () => {
    const current = settings();
    const state = openStateAt({
      venue: current.venue,
      openingRules: current.openingRules,
      overrides: current.overrides,
      now: new Date(props.now),
    });
    const minutesOf = (time: string) => {
      const [hours = 0, mins = 0] = time.split(":").map(Number);
      return hours * 60 + mins;
    };
    const weekMinutes = current.openingRules.reduce((sum, rule) => {
      const start = minutesOf(rule.startTime);
      const end = minutesOf(rule.endTime);
      return sum + (end > start ? end - start : 24 * 60 - start + end);
    }, 0);
    const recurring = current.templates.filter((template) => template.date === null).length;
    const hours = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(weekMinutes / 60);
    return [
      {
        label: words.words().nowFact,
        value: openStateWords(state, current.venue.timezone, props.now, locale(), words.words()),
        dot: state.kind === "open" ? ("open" as const) : ("closed" as const),
      },
      { label: words.words().perWeekFact, value: words.words().hoursPerWeek({ hours }) },
      { label: words.words().shiftsFact, value: words.words().recurring({ count: recurring }) },
    ];
  };
  const meta = () =>
    [venue().description?.split("\n")[0]?.trim(), venue().publicEnabled ? words.words().publiclyVisible : ""].filter(Boolean).join(" · ");

  return (
    <>
      <V2WorkspaceNavigation label={venue().name} groups={nav().groups} foot={nav().foot} />
      <Workspace
        sidebar={
          <Nav title={t().appName} icon={VENUE_APP_ICON} actions={[venueSearchAction(words)]} groups={nav().groups} foot={nav().foot} />
        }
      >
        <Pane label={`${t().venueSettings} · ${venue().name}`} scrollKey={`venue-settings-${props.tab}`}>
          {/* the head as the mockup draws it: the venue with its facts, the areas of the settings as tabs under them */}
          <Canvas label={venue().name}>
            <SettingsHeadPort
              sign={{ icon: iconName(venue().icon), color: venue().accentColor }}
              name={venue().name}
              meta={meta() || undefined}
              facts={facts()}
              tabsLabel={words.words().settingsTabs}
              tabs={tabs()}
            />
          </Canvas>
          <Show when={readFailed()}>
            <Notice
              tone="bad"
              icon="alert-circle"
              title={t().settingsRefreshTitle}
              actions={[{ label: t().retry, icon: "refresh", onClick: () => void reread() }]}
            >
              {t().savedSettingsRefreshFailed}
            </Notice>
          </Show>
          <Show when={props.tab === "general"}>
            <GeneralForm venue={venue()} blocked={blocked()} onSaved={(success) => reread(success)} />
          </Show>
          <Show when={props.tab === "access"}>
            <AccessArea settings={settings()} blocked={blocked()} reread={reread} />
          </Show>
          <Show when={props.tab === "schedule"}>
            <Canvas label={words.words().hoursAndShifts}>
              <ScheduleArea
                settings={settings()}
                busy={change.loading()}
                openSaving={openSaving}
                submitter={submitter}
                write={write}
                locale={locale()}
              />
            </Canvas>
          </Show>
          <Show when={props.tab === "danger"}>
            <DangerArea venue={venue()} />
          </Show>
        </Pane>
      </Workspace>
      <PublicLinkDialog open={linking()} venueId={venue().id} publicEnabled={venue().publicEnabled} close={() => setLinking(false)} />
      <Show when={dialog()} keyed>
        {(current) => current.render((saved) => void closeSaving(saved), dialogOpen)}
      </Show>
    </>
  );
}

/** What the venue is and shows; one Save at the end, a taken address shows at its field. */
function GeneralForm(props: { venue: Venue; blocked: boolean; onSaved: (success: string) => Promise<void> }) {
  const { t, words } = useVenueWords();
  const initial = () => ({
    name: props.venue.name,
    icon: props.venue.icon || "ti ti-building-carousel",
    slug: props.venue.slug,
    description: props.venue.description ?? "",
    openMode: props.venue.openMode,
    signupMode: props.venue.signupMode,
    timezone: props.venue.timezone,
    publicEnabled: props.venue.publicEnabled,
    feedbackEnabled: props.venue.feedbackEnabled,
    accentColor: props.venue.accentColor,
    logoBase64: props.venue.logoBase64,
    bannerBase64: props.venue.bannerBase64,
  });
  type Draft = ReturnType<typeof initial>;
  const [saved, setSaved] = createSignal(initial());
  const [draft, setDraft] = createSignal(initial());
  const [slugTaken, setSlugTaken] = createSignal(false);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    if (key === "slug") setSlugTaken(false);
    setDraft({ ...draft(), [key]: value });
  };
  const changed = createMemo(() => (Object.keys(draft()) as (keyof Draft)[]).some((key) => draft()[key] !== saved()[key]));
  const nameError = () => (draft().name.trim() ? undefined : t().nameRequired);
  const slugError = () => venueSlugError(draft().slug, t()) ?? (slugTaken() ? t().slugTaken : undefined);
  const zones = createMemo(() => timeZones(props.venue.timezone));
  // What a setting was before an unsaved change, so the page shows what saving changes.
  const was = <K extends keyof Draft>(key: K, show: (value: Draft[K]) => string) =>
    draft()[key] === saved()[key] ? undefined : show(saved()[key]) || "—";
  const onOff = (value: boolean) => (value ? words().on : words().off);
  const iconLabel = (value: string) => DEFAULT_ICON_OPTIONS.find((option) => option.value === value)?.label ?? value;
  const openModes = () => [
    { value: "regular", label: t().regular },
    { value: "staffed", label: t().staffedMode },
    { value: "combined", label: words().openBoth },
  ];
  const signupModes = () => [
    { value: "templates", label: t().signupModeShifts },
    { value: "free", label: t().freeTime },
    { value: "both", label: words().signupBoth },
  ];
  const saveMutation = mutation.create({
    // the save is about this form: it sends the fields as they are, so a Retry never overwrites a newer edit
    mutation: async (_: void, { abortSignal }) => {
      const invalid = nameError() ?? slugError();
      if (invalid) throw new Error(invalid);
      const value = draft();
      const response = await apiClient.venues[":id"].$patch(
        { param: { id: props.venue.id }, json: { ...value, name: value.name.trim(), description: value.description.trim() || null } },
        { init: { signal: abortSignal } },
      );
      if (response.status === 409) {
        setSlugTaken(true);
        throw new Error(t().slugTaken);
      }
      if (!response.ok) throw new Error(await readError(response, t().saveVenueFailed));
      setSaved(value);
      await props.onSaved(t().venueSaved);
    },
  });
  const save = () => {
    if (props.blocked || nameError() || slugError()) return;
    return saveMutation.mutate();
  };
  return (
    <>
      <SettingsCategory title={t().identity}>
        <Setting name="name" label={t().name} hint={t().nameDescription} error={nameError()} was={was("name", (value) => value)}>
          <Input value={draft().name} onInput={(value) => set("name", value)} />
        </Setting>
        <Setting name="slug" label={t().slug} hint={t().slugDescription} error={slugError()} was={was("slug", (value) => value)}>
          <Input value={draft().slug} onInput={(value) => set("slug", value.trim().toLowerCase())} />
        </Setting>
        <Setting
          name="description"
          label={t().description}
          hint={t().publicDescriptionDescription}
          was={was("description", (value) => value)}
        >
          <Input multiline value={draft().description} onInput={(value) => set("description", value)} />
        </Setting>
      </SettingsCategory>
      <SettingsCategory title={t().scheduleRules}>
        <Setting
          name="openMode"
          label={t().publicOpeningLogic}
          hint={t().publicOpeningLogicDescription}
          was={was("openMode", (value) => openModes().find((mode) => mode.value === value)?.label ?? value)}
        >
          <Select
            options={openModes()}
            value={draft().openMode}
            onChange={(value) => set("openMode", value === "regular" || value === "staffed" ? value : "combined")}
          />
        </Setting>
        <Setting
          name="signupMode"
          label={t().signupMode}
          hint={t().signupModeDescription}
          was={was("signupMode", (value) => signupModes().find((mode) => mode.value === value)?.label ?? value)}
        >
          <Select
            options={signupModes()}
            value={draft().signupMode}
            onChange={(value) => set("signupMode", value === "templates" || value === "free" ? value : "both")}
          />
        </Setting>
        <Setting name="timezone" label={t().timezone} hint={t().timezoneDescription} was={was("timezone", (value) => value)}>
          <Select options={zones()} value={draft().timezone} onChange={(value) => set("timezone", value)} />
        </Setting>
      </SettingsCategory>
      <SettingsCategory title={words().visibility}>
        <Setting name="publicEnabled" label={t().publicPageOn} hint={t().publicPageOnDescription} was={was("publicEnabled", onOff)}>
          <Check
            switch
            label={onOff(draft().publicEnabled)}
            checked={draft().publicEnabled}
            onChange={(value) => set("publicEnabled", value)}
          />
        </Setting>
        <Setting
          name="feedbackEnabled"
          label={t().feedbackActivated}
          hint={t().feedbackActivatedDescription}
          was={was("feedbackEnabled", onOff)}
        >
          <Check
            switch
            label={onOff(draft().feedbackEnabled)}
            checked={draft().feedbackEnabled}
            onChange={(value) => set("feedbackEnabled", value)}
          />
        </Setting>
      </SettingsCategory>
      <SettingsCategory title={t().publicBranding}>
        {/* k2b-ui gap: no icon picker in v2; a selection of the curated icons by name. */}
        <Setting name="icon" label={t().icon} hint={t().iconDescription} was={was("icon", iconLabel)}>
          <Select
            options={DEFAULT_ICON_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
            value={draft().icon}
            onChange={(value) => set("icon", value)}
          />
        </Setting>
        <Setting name="accentColor" label={t().themeColor} hint={words().accentHint} was={was("accentColor", (value) => value)}>
          <ColorInput value={draft().accentColor} onChange={(value) => set("accentColor", value)} />
        </Setting>
        <Setting name="logo" label={t().logo} was={was("logoBase64", (value) => (value ? words().otherImage : words().noImage))}>
          <ImageInput value={draft().logoBase64} onChange={(value) => set("logoBase64", value)} />
        </Setting>
        <Setting name="banner" label={t().bannerImage} was={was("bannerBase64", (value) => (value ? words().otherImage : words().noImage))}>
          <ImageInput value={draft().bannerBase64} onChange={(value) => set("bannerBase64", value)} transform={bannerTransform} />
        </Setting>
      </SettingsCategory>
      <Bar
        end={
          <>
            <Button disabled={!changed() || saveMutation.loading()} onClick={() => setDraft(saved())}>
              {words().discard}
            </Button>
            <Button
              variant="primary"
              icon="check"
              mutation={saveMutation}
              failed={slugTaken() ? false : (error) => error.message}
              disabled={!changed() || props.blocked}
              action={save}
            >
              {words().save}
            </Button>
          </>
        }
      />
    </>
  );
}

/** Who works with the venue (people and groups through the access dialog) and the integrations' API keys. */
function AccessArea(props: { settings: VenueSettingsContext; blocked: boolean; reread: (success?: string) => Promise<void> }) {
  const { t, words } = useVenueWords();
  const locale = useLocale();
  const toast = useToast();
  const [editing, setEditing] = createSignal(false);
  // the share entry names its target by `currentVenue()`, where the shared resource-sharing test reads it
  const currentVenue = () => props.settings.venue;
  const venueId = () => currentVenue().id;
  const people = () => props.settings.accessEntries.filter((entry) => entry.serviceAccountKind !== "resource_bound");
  const level = (permission: PermissionLevel) => (permission === "admin" ? t().admin : permission === "write" ? t().staff : t().read);
  const levels = [
    { level: "read" as const, label: t().read },
    { level: "write" as const, label: t().staff },
    { level: "admin" as const, label: t().admin },
  ];
  const edit = async () => {
    if (props.blocked || editing()) return;
    setEditing(true);
    let wrote = false;
    const call = async (request: Promise<Answer>, failure: string) => {
      const response = await request;
      if (!response.ok) throw new Error(await readError(response, failure));
      wrote = true;
    };
    try {
      await openAccessDialog({
        target: { type: "venue.venue", id: currentVenue().id },
        resourceName: props.settings.venue.name,
        subtitle: t().accessDialogSubtitle,
        initialEntries: people(),
        grantAccess: async (principal: Principal, permission) => {
          const response = await apiClient.venues[":id"].access.$post({ param: { id: venueId() }, json: { principal, permission } });
          if (!response.ok) throw new Error(await readError(response, t().grantAccessFailed));
          wrote = true;
          return response.json();
        },
        updateAccess: async (accessId, permission) => {
          await call(
            apiClient.venues[":id"].access[":accessId"].$patch({ param: { id: venueId(), accessId }, json: { permission } }),
            t().updateAccessFailed,
          );
        },
        revokeAccess: async (accessId) => {
          await call(apiClient.venues[":id"].access[":accessId"].$delete({ param: { id: venueId(), accessId } }), t().revokeAccessFailed);
        },
        allowedLevels: levels,
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { status: "bad" });
    } finally {
      setEditing(false);
    }
    if (wrote) await props.reread(t().accessUpdated);
  };
  return (
    <>
      <Section
        icon="users"
        title={t().peopleAndGroups}
        count={people().length}
        summary={t().peopleAndGroupsDescription}
        actions={[{ label: t().editAccess, icon: "lock-access", disabled: props.blocked || editing(), onClick: () => void edit() }]}
      >
        <Show when={people().length > 0} fallback={<Empty illustration={<Illustration name="welcome" />} text={words().nobodyHasAccess} />}>
          <List label={t().peopleAndGroups}>
            <For each={people()}>
              {(entry) => (
                <Row
                  // a person shows a face, a group the group's symbol (never the initial of its name)
                  {...(entry.principal.type === "group"
                    ? { mark: { icon: "users-group", color: "var(--k2-muted)" } }
                    : { avatar: { name: principalLabel(entry, locale()) } })}
                  lines={[principalLabel(entry, locale()), level(entry.permission)]}
                />
              )}
            </For>
          </List>
        </Show>
      </Section>
      <ResourceApiKeys
        title={t().apiKeys}
        description={t().apiKeysDescription}
        initialKeys={props.settings.apiKeys}
        createKey={async (input) => {
          const response = await apiClient.venues[":id"]["api-keys"].$post({ param: { id: venueId() }, json: input });
          if (!response.ok) throw new Error(await readError(response, t().createApiKeyFailed));
          const created = (await response.json()) as { credential: ResourceApiKey; token: string };
          void props.reread(t().apiKeyCreated);
          return created;
        }}
        revokeKey={async (credentialId) => {
          const response = await apiClient.venues[":id"]["api-keys"][":credentialId"].$delete({ param: { id: venueId(), credentialId } });
          if (!response.ok) throw new Error(await readError(response, t().revokeApiKeyFailed));
          void props.reread(t().apiKeyRevoked);
        }}
      />
    </>
  );
}

/** When the venue opens (regular hours, exceptions) and which shifts it plans; each entry has its deeds behind "…". */
function ScheduleArea(props: {
  settings: VenueSettingsContext;
  busy: boolean;
  locale: string;
  openSaving: (render: SavingDialog["render"], success: () => string) => void;
  submitter: <V>(request: (value: V) => Promise<Answer>, failure: string) => (value: V) => Promise<string | null>;
  write: (run: (signal: AbortSignal) => Promise<void>, success: string) => Promise<void>;
}) {
  const { t, words } = useVenueWords();
  const venue = () => props.settings.venue;
  const id = () => venue().id;
  const weekday = (value: number) =>
    new Intl.DateTimeFormat(props.locale, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + value)));
  const today = () => dates.formatDateKey(new Date(), { timeZone: venue().timezone });
  const day = (date: string) => formatDateKey(date, props.locale, { weekday: "short", day: "numeric", month: "numeric", year: "numeric" });
  const upcoming = () => sortOverrides(props.settings.overrides).filter((entry) => entry.date >= today());
  const past = () =>
    sortOverrides(props.settings.overrides)
      .filter((entry) => entry.date < today())
      .reverse();
  const weekly = () => sortShiftTemplates(props.settings.templates.filter((template) => template.date === null));
  const oneOff = () =>
    props.settings.templates
      .filter((template): template is ShiftTemplate & { date: string } => template.date !== null && template.date >= today())
      .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
  const del = (path: (signal: AbortSignal) => Promise<Answer>, failure: string) => async (signal: AbortSignal) => {
    const response = await path(signal);
    if (!response.ok) throw new Error(await readError(response, failure));
  };
  const confirmThen = async (
    question: { title: string; description: string },
    run: (signal: AbortSignal) => Promise<void>,
    success: string,
  ) => {
    if (await Dialog.confirm({ ...question, confirm: t().delete, danger: true, cancel: t().cancel })) await props.write(run, success);
  };

  const addOpening = () =>
    props.openSaving(
      (close, open) => (
        <OpeningRuleDialog
          close={close}
          open={open()}
          submit={props.submitter(
            (json) => apiClient.venues[":id"]["opening-rules"].$post({ param: { id: id() }, json }),
            t().addOpeningFailed,
          )}
        />
      ),
      () => t().openingAdded,
    );
  const editOpening = (rule: OpeningRule) =>
    props.openSaving(
      (close, open) => (
        <OpeningRuleDialog
          close={close}
          open={open()}
          initial={{ ...rule }}
          submit={props.submitter(
            (json) => apiClient.venues[":id"]["opening-rules"][":resourceId"].$patch({ param: { id: id(), resourceId: rule.id }, json }),
            t().updateOpeningFailed,
          )}
        />
      ),
      () => t().openingUpdated,
    );
  const addException = () =>
    props.openSaving(
      (close, open) => (
        <ExceptionDialog
          close={close}
          open={open()}
          timeZone={venue().timezone}
          today={today()}
          takenDates={props.settings.overrides.map((entry) => entry.date)}
          submit={props.submitter((json) => apiClient.venues[":id"].overrides.$post({ param: { id: id() }, json }), t().addExceptionFailed)}
        />
      ),
      () => t().exceptionAdded,
    );
  const editException = (entry: DateOverride) =>
    props.openSaving(
      (close, open) => (
        <ExceptionDialog
          close={close}
          open={open()}
          timeZone={venue().timezone}
          initial={{ ...entry }}
          takenDates={props.settings.overrides.filter((other) => other.id !== entry.id).map((other) => other.date)}
          submit={async (json) => {
            const response = await apiClient.venues[":id"].overrides[":resourceId"].$patch({
              param: { id: id(), resourceId: entry.id },
              json,
            });
            if (response.status === 409) return t().exceptionDateTaken;
            return response.ok ? null : await readError(response, t().updateExceptionFailed);
          }}
        />
      ),
      () => t().exceptionUpdated,
    );
  const addShift = () => {
    let count = 1;
    return props.openSaving(
      (close, open) => (
        <ShiftTemplateDialog
          close={close}
          open={open()}
          timeZone={venue().timezone}
          today={today()}
          submit={(templates) => {
            count = templates.length;
            return props.submitter(
              (json: { templates: typeof templates }) => apiClient.venues[":id"].templates.batch.$post({ param: { id: id() }, json }),
              t().addShiftFailed,
            )({
              templates,
            });
          }}
        />
      ),
      () => (count > 1 ? t().shiftsAdded({ count }) : t().shiftAdded),
    );
  };
  const editShift = (shift: ShiftTemplate) =>
    props.openSaving(
      (close, open) => (
        <ShiftTemplateDialog
          close={close}
          open={open()}
          timeZone={venue().timezone}
          today={today()}
          initial={{ ...shift }}
          submit={([json]) =>
            json
              ? props.submitter(
                  (input: typeof json) =>
                    apiClient.venues[":id"].templates[":resourceId"].$patch({ param: { id: id(), resourceId: shift.id }, json: input }),
                  t().updateShiftFailed,
                )(json)
              : Promise.resolve(t().updateShiftFailed)
          }
        />
      ),
      () => t().shiftUpdated,
    );
  const setActive = (shift: ShiftTemplate, active: boolean) => {
    const { id: resourceId, venueId: _venueId, createdAt: _createdAt, updatedAt: _updatedAt, ...input } = shift;
    return props.write(
      del(
        (signal) =>
          apiClient.venues[":id"].templates[":resourceId"].$patch(
            { param: { id: id(), resourceId }, json: { ...input, active } },
            { init: { signal } },
          ),
        active ? t().resumeShiftFailed : t().pauseShiftFailed,
      ),
      active ? t().shiftResumed : t().shiftPaused,
    );
  };
  const shiftMenu = (shift: ShiftTemplate) => (
    <Menu
      label={`${t().editShift}: ${shift.title}`}
      disabled={props.busy}
      items={[
        { label: t().editShift, icon: "pencil", onClick: () => void editShift(shift) },
        {
          label: shift.active ? t().pauseShift : t().resumeShift,
          icon: shift.active ? "player-pause" : "player-play",
          onClick: () => void setActive(shift, !shift.active),
        },
        {
          label: t().deleteShift,
          icon: "trash",
          danger: true,
          onClick: () =>
            void confirmThen(
              { title: t().deleteShift, description: t().deleteShiftQuestion({ title: shift.title }) },
              del(
                (signal) =>
                  apiClient.venues[":id"].templates[":resourceId"].$delete(
                    { param: { id: id(), resourceId: shift.id } },
                    { init: { signal } },
                  ),
                t().deleteShiftFailed,
              ),
              t().shiftDeleted,
            ),
        },
      ]}
    />
  );
  const exceptionMenu = (entry: DateOverride) => (
    <Menu
      label={`${t().editException}: ${day(entry.date)}`}
      disabled={props.busy}
      items={[
        { label: t().editException, icon: "pencil", onClick: () => void editException(entry) },
        {
          label: t().deleteException,
          icon: "trash",
          danger: true,
          onClick: () =>
            void confirmThen(
              { title: t().deleteException, description: t().deleteExceptionQuestion({ date: day(entry.date) }) },
              del(
                (signal) =>
                  apiClient.venues[":id"].overrides[":resourceId"].$delete(
                    { param: { id: id(), resourceId: entry.id } },
                    { init: { signal } },
                  ),
                t().deleteExceptionFailed,
              ),
              t().exceptionDeleted,
            ),
        },
      ]}
    />
  );
  const openingMenu = (rule: OpeningRule) => (
    <Menu
      label={`${t().editOpening}: ${weekday(rule.weekday)}`}
      disabled={props.busy}
      items={[
        { label: t().editOpening, icon: "pencil", onClick: () => void editOpening(rule) },
        {
          label: t().deleteOpening,
          icon: "trash",
          danger: true,
          onClick: () =>
            void confirmThen(
              {
                title: t().deleteOpening,
                description: t().deleteOpeningQuestion({ label: `${weekday(rule.weekday)} ${rule.startTime}–${rule.endTime}` }),
              },
              del(
                (signal) =>
                  apiClient.venues[":id"]["opening-rules"][":resourceId"].$delete(
                    { param: { id: id(), resourceId: rule.id } },
                    { init: { signal } },
                  ),
                t().deleteOpeningFailed,
              ),
              t().openingDeleted,
            ),
        },
      ]}
    />
  );
  // the week on one scale from 06:00 to 24:00 (mockup), every day of the week, a closed day quiet
  const minutes = (time: string) => {
    const [hours = 0, mins = 0] = time.split(":").map(Number);
    return hours * 60 + mins;
  };
  const SCALE_START = 6 * 60;
  const SCALE_SPAN = 18 * 60;
  const onScale = (value: number) => Math.min(100, Math.max(0, ((value - SCALE_START) / SCALE_SPAN) * 100));
  const todayWeekday = () => new Date(`${today()}T12:00:00Z`).getUTCDay();
  const weekRows = (): PortWeekRow[] =>
    WEEKDAY_ORDER.flatMap((weekdayValue): PortWeekRow[] => {
      const rules = sortOpeningRules(props.settings.openingRules.filter((rule) => rule.weekday === weekdayValue));
      const isToday = weekdayValue === todayWeekday();
      if (rules.length === 0)
        return [
          { key: `closed-${weekdayValue}`, day: weekday(weekdayValue), today: isToday ? words().today : undefined, time: t().closed },
        ];
      return rules.map((rule, index) => {
        const start = onScale(minutes(rule.startTime));
        // an opening that runs past midnight ends at the scale's end on its day
        const end = onScale(minutes(rule.endTime) <= minutes(rule.startTime) ? 24 * 60 : minutes(rule.endTime));
        return {
          key: rule.id,
          day: index === 0 ? weekday(weekdayValue) : undefined,
          today: index === 0 && isToday ? words().today : undefined,
          time: `${rule.startTime}–${rule.endTime}`,
          bar: { left: start, width: Math.max(0.5, end - start), today: isToday },
          menu: openingMenu(rule),
        };
      });
    });
  const hints = () =>
    sortOpeningRules(props.settings.openingRules)
      .filter((rule) => rule.note)
      .map((rule) => `${weekday(rule.weekday)}: ${rule.note}`);
  const monthShort = (date: string) =>
    new Intl.DateTimeFormat(props.locale, { month: "short", timeZone: "UTC" })
      .format(new Date(`${date}T12:00:00Z`))
      .replace(".", "")
      .toUpperCase();
  const exceptionRows = (entries: DateOverride[]): PortException[] =>
    entries.map((entry) => {
      const special = entry.kind === "open";
      return {
        key: entry.id,
        month: monthShort(entry.date),
        day: String(Number(entry.date.slice(8, 10))),
        name: entry.note || (special ? t().specialOpeningKind : t().closed),
        meta: [day(entry.date), special && entry.startTime && entry.endTime ? `${entry.startTime}–${entry.endTime}` : ""]
          .filter(Boolean)
          .join(" · "),
        badge: special ? t().specialOpeningKind : t().closed,
        tone: special ? ("app" as const) : undefined,
        menu: exceptionMenu(entry),
      };
    });
  const weekdayShort = (value: number) =>
    new Intl.DateTimeFormat(props.locale, { weekday: "short", timeZone: "UTC" })
      .format(new Date(Date.UTC(2026, 0, 4 + value)))
      .replace(".", "");
  const shiftRows = (shifts: ShiftTemplate[]): PortShift[] =>
    shifts.map((shift) => ({
      key: shift.id,
      sign: shift.active ? { icon: "calendar-event", color: venue().accentColor } : { icon: "player-pause" },
      name: shift.title,
      day: shift.date ? formatDateKey(shift.date, props.locale, { day: "numeric", month: "numeric" }) : weekdayShort(shift.weekday),
      time: `${shift.startTime}–${shift.endTime}`,
      // the staffing in words, so "3–4" reads as people and not as a time
      need: words().peopleNeeded({ count: shift.maxPeople ?? shift.minPeople, range: slotTarget(shift) }),
      paused: shift.active ? undefined : t().paused,
      menu: shiftMenu(shift),
    }));
  const columns = () => ({ shift: words().shiftColumn, when: words().whenColumn, need: words().needColumn });
  const addButton = (label: string, run: () => unknown) => (
    <Button icon="plus" disabled={props.busy} onClick={() => void run()}>
      {label}
    </Button>
  );
  return (
    <SchedulePort>
      <SectionPort
        title={words().openingHoursShort}
        count={
          props.settings.openingRules.length
            ? words().daysCount({ count: new Set(props.settings.openingRules.map((rule) => rule.weekday)).size })
            : undefined
        }
        desc={words().regularHoursHint}
        action={addButton(words().addHoursShort, addOpening)}
      >
        <Show
          when={props.settings.openingRules.length > 0}
          fallback={<Empty illustration={<Illustration name="calendar" />} text={t().noRegularHours} />}
        >
          <WeekPort label={t().regularHours} scale={["06", "10", "14", "18", "22"]} rows={weekRows()} hints={hints()} />
        </Show>
      </SectionPort>
      <SectionPort
        title={words().exceptionsShort}
        count={upcoming().length ? String(upcoming().length) : undefined}
        desc={words().exceptionsHint}
        action={addButton(words().addExceptionShort, addException)}
      >
        <Show
          when={upcoming().length > 0}
          fallback={<Empty illustration={<Illustration name="calendar" />} text={t().noUpcomingExceptions} />}
        >
          <ExceptionsPort label={t().exceptions} rows={exceptionRows(upcoming())} />
        </Show>
      </SectionPort>
      <Show when={past().length > 0}>
        <SectionPort title={t().pastExceptionsTitle} count={String(past().length)}>
          <ExceptionsPort label={t().pastExceptionsTitle} rows={exceptionRows(past())} />
        </SectionPort>
      </Show>
      <SectionPort
        title={t().shifts}
        count={weekly().length ? String(weekly().length) : undefined}
        desc={words().shiftsHint}
        action={addButton(words().addShiftShort, addShift)}
      >
        <Show when={weekly().length > 0} fallback={<Empty illustration={<Illustration name="calendar" />} text={t().noShifts} />}>
          <ShiftsPort
            label={t().shifts}
            columns={columns()}
            rows={shiftRows(WEEKDAY_ORDER.flatMap((weekdayValue) => weekly().filter((shift) => shift.weekday === weekdayValue)))}
          />
        </Show>
      </SectionPort>
      <Show when={oneOff().length > 0}>
        <SectionPort title={t().oneOffShifts} count={String(oneOff().length)}>
          <ShiftsPort label={t().oneOffShifts} columns={columns()} rows={shiftRows(oneOff())} />
        </SectionPort>
      </Show>
    </SchedulePort>
  );
}

/** Deleting the venue removes shifts, sign-ups, feedback and the public page for good, so it takes the typed name. */
function DangerArea(props: { venue: Venue }) {
  const { t, words } = useVenueWords();
  const [open, setOpen] = createSignal(false);
  const [typed, setTyped] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  // A name with a line break cannot be typed into one line; the address stands in for it.
  const phrase = () => (/[\r\n\t]/.test(props.venue.name) ? props.venue.slug : props.venue.name);
  const deletion = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      setError(null);
      const response = await apiClient.venues[":id"].$delete({ param: { id: props.venue.id } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readError(response, t().deleteVenueFailed));
      await swapPage("/app/venue");
    },
    onError: (failure) => setError(failure.message || t().deleteVenueFailed),
  });
  const remove = () => {
    if (typed() !== phrase()) return;
    return deletion.mutate();
  };
  return (
    <Section icon="alert-triangle" title={t().dangerZone} summary={t().dangerZoneDescription}>
      <List label={t().dangerZone}>
        <Row
          icon="trash"
          lines={[t().deleteVenue, t().deleteVenueDescription]}
          action={{ label: t().deleteVenue, icon: "trash", danger: true, onClick: () => setOpen(true) }}
        />
      </List>
      <Dialog
        title={t().deleteVenue}
        open={open()}
        onOpenChange={(next) => {
          if (!next && !deletion.loading()) {
            setOpen(false);
            setTyped("");
          }
        }}
        foot={
          <>
            <Button disabled={deletion.loading()} onClick={() => setOpen(false)}>
              {t().cancel}
            </Button>
            <Button
              variant="primary"
              danger
              icon="trash"
              mutation={deletion}
              failed={false}
              disabled={typed() !== phrase()}
              action={remove}
            >
              {t().deleteVenue}
            </Button>
          </>
        }
      >
        <Show when={error()}>
          {(message) => (
            <Notice tone="bad" icon="alert-circle">
              {message()}
            </Notice>
          )}
        </Show>
        <Text>{t().deleteVenueQuestion({ name: props.venue.name })}</Text>
        <Field name="confirm-name" label={words().typeToConfirm({ phrase: phrase() })}>
          <Input value={typed()} onInput={setTyped} />
        </Field>
      </Dialog>
    </Section>
  );
}
