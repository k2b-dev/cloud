import { navigateTo } from "@k2b/ssr/nav";
import { i18n } from "@k2b/stdlib";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Choice,
  ColorInput,
  confirm,
  createDraft,
  DangerZone,
  Facts,
  Field,
  Input,
  Mark,
  Section,
  Select,
  Setting,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createSignal, on, Show, untrack } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceDetail } from "@/contracts";
import type { SpaceSettingsContext } from "@/settings-context";
import { SPACE_SWATCHES, spaceColorOptions } from "../../../_components/space-colors";
import { SPACE_MARK_ICON } from "../../../_components/spaces-nav";
import { useSpaceMessages } from "../../messages";
import {
  type EventsDaysAhead,
  readWidgetSettings,
  type SpaceUserSettings,
  type ViewType,
  type WidgetSettings,
  writeSpaceSettings,
  writeWidgetSettings,
} from "../settings/SpaceSettingsStore";
import { readErrorMessage } from "./utils";

/** The Space's name, description and colour as the form shows and stores them. */
export type IdentityValues = { name: string; description: string; color: string };
const identityOf = (space: SpaceDetail): IdentityValues => ({ name: space.name, description: space.description ?? "", color: space.color });

/**
 * Name, description and colour of the Space as one draft against what is stored (`createDraft`): nothing applies
 * before Save in the settings' UnsavedBar, which counts the changes. A form without changes follows the Space as it is
 * now, also after a change elsewhere.
 */
export function createIdentityForm(space: () => SpaceDetail) {
  const m = useSpaceMessages();
  const toast = useToast();
  const draft = createDraft(identityOf(space()));
  createEffect(
    on(
      () => identityOf(space()),
      (current) => {
        if (!untrack(draft.dirty)) draft.saved(current);
      },
      { defer: true },
    ),
  );
  /** Stores the values; a reason it cannot stays in the bar, with its retry. */
  const save = async (value: IdentityValues): Promise<IdentityValues> => {
    const name = value.name.trim();
    if (!name) throw new Error(m.nameRequired);
    const res = await apiClient[":id"].$patch({
      param: { id: space().id },
      json: { name, description: value.description || null, color: value.color },
    });
    if (!res.ok) throw new Error(await readErrorMessage(res, m.saveSpaceSettingsFailed));
    toast(m.spaceSettingsSaved, { status: "ok" });
    return { ...value, name };
  };
  /** Enter in the name saves as the bar's Save does; a reason it cannot says itself as a toast. */
  let sending = false;
  const saveNow = async () => {
    if (sending || !draft.dirty()) return;
    sending = true;
    const sent = draft.value();
    try {
      draft.saved(await save(sent), sent);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { status: "bad" });
    } finally {
      sending = false;
    }
  };
  return { draft, save, saveNow };
}
export type IdentityForm = ReturnType<typeof createIdentityForm>;

/** Name, description and colour of the Space; a change says what it was until it is saved. */
export function GeneralSection(props: { form: IdentityForm }) {
  const m = useSpaceMessages();
  const locale = useLocale();
  const draft = props.form.draft;
  const value = () => draft.value();
  return (
    <Section id="identity" title={m.identity} summary={m.identityDescription}>
      {/* Settings, not a form letter (rule 10): name and hint on the left, the value in its column beside them, and a
          change says what it was until it is saved. */}
      <Setting
        label={m.name}
        name="space-name"
        hint={m.spaceNameDescription}
        error={!value().name.trim() ? m.nameRequired : undefined}
        was={draft.changed("name") ? draft.stored().name : undefined}
      >
        <Input
          value={value().name}
          placeholder={m.spaceNamePlaceholder}
          onInput={(next) => draft.set("name", next)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.isComposing) void props.form.saveNow();
          }}
        />
      </Setting>
      <Setting label={m.description} name="space-description" hint={m.optional}>
        <Input multiline value={value().description} onInput={(next) => draft.set("description", next)} />
      </Setting>
      <Setting
        label={m.color}
        name="space-color"
        hint={m.colorHint}
        was={
          draft.changed("color")
            ? spaceColorOptions(locale(), draft.stored().color).find((option) => option.value === draft.stored().color)?.label
            : undefined
        }
      >
        <ColorInput
          value={value().color}
          onChange={(next) => draft.set("color", next)}
          swatches={SPACE_SWATCHES}
          custom={false}
          preview={<Mark icon={SPACE_MARK_ICON} color={value().color} />}
        />
      </Setting>
    </Section>
  );
}

/** This person's own choices in this browser: the view the Space opens with and what the home widgets show. */
export function DefaultsSection(props: { spaceId: string; initialSettings: SpaceUserSettings }) {
  const m = useSpaceMessages();
  const [view, setView] = createSignal<ViewType>(props.initialSettings.view);
  // Nothing here waits as a draft (each choice saves at once), so a fresh read of the settings is what it shows.
  createEffect(
    on(
      () => props.initialSettings.view,
      (next) => setView(next),
      { defer: true },
    ),
  );
  const [widgets, setWidgets] = createSignal<WidgetSettings>(readWidgetSettings());
  const views: { value: ViewType; label: string }[] = [
    { value: "list", label: m.list },
    { value: "table", label: m.table },
    { value: "kanban", label: m.kanban },
    { value: "calendar", label: m.calendar },
  ];
  const updateWidgets = <K extends keyof WidgetSettings>(key: K, value: WidgetSettings[K]) => {
    const next = { ...widgets(), [key]: value };
    setWidgets(next);
    writeWidgetSettings(next);
  };
  return (
    <>
      <Section id="defaults" title={m.thisSpace} summary={m.localSettingsDescription}>
        <Field label={m.defaultView} name="default-view" hint={m.defaultViewDescription}>
          <Select
            value={view()}
            options={views}
            onChange={(value) => {
              const next = views.find((entry) => entry.value === value)?.value;
              if (!next) return;
              setView(next);
              // Merge into the stored settings: the board writes folded columns to the same entry.
              writeSpaceSettings(props.spaceId, { view: next });
            }}
          />
        </Field>
      </Section>
      <Section title={m.homeWidgets} summary={m.homeWidgetsDescription}>
        <Field label={m.eventRange} name="event-range" hint={m.eventRangeDescription}>
          <Choice
            name="event-range"
            value={String(widgets().eventsDaysAhead)}
            options={[
              { value: "1", label: m.today },
              { value: "3", label: m.threeDays },
              { value: "7", label: m.oneWeek },
              { value: "14", label: m.twoWeeks },
            ]}
            onChange={(value) => {
              const days = ([1, 3, 7, 14] as const).find((entry) => String(entry) === value);
              if (days) updateWidgets("eventsDaysAhead", days satisfies EventsDaysAhead);
            }}
          />
        </Field>
        <Field label={m.taskPriority} name="task-priority" hint={m.taskPriorityDescription}>
          <Select
            value={widgets().tasksMinPriority ?? ""}
            options={[
              { value: "", label: m.all },
              { value: "low", label: m.lowPlus },
              { value: "medium", label: m.mediumPlus },
              { value: "high", label: m.highPlus },
              { value: "urgent", label: m.urgent },
            ]}
            onChange={(value) => {
              const priority = (["low", "medium", "high", "urgent"] as const).find((entry) => entry === value);
              updateWidgets("tasksMinPriority", priority ?? null);
            }}
          />
        </Field>
      </Section>
    </>
  );
}

/** The Space's calendar as an iCal address to copy, a new address for admins, and how calendar apps add it. */
export function CalendarSection(props: { spaceId: string; icalToken: string | null; baseUrl: string; isAdmin: boolean }) {
  const m = useSpaceMessages();
  const toast = useToast();
  const [token, setToken] = createSignal(props.icalToken);
  // A new address made elsewhere (another admin, another tab) replaces the old one, which no longer works.
  createEffect(
    on(
      () => props.icalToken,
      (next) => setToken(next),
      { defer: true },
    ),
  );
  const regenerate = mutations.create<{ icalToken: string }, void>({
    mutation: async () => {
      const res = await apiClient[":id"]["regenerate-ical-token"].$post({ param: { id: props.spaceId } });
      if (!res.ok) throw new Error(await readErrorMessage(res, m.regenerateTokenFailed));
      return res.json();
    },
    onSuccess: (data) => {
      setToken(data.icalToken);
      toast(m.calendarTokenRegenerated, { status: "ok" });
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const ask = async () => {
    if (regenerate.loading()) return;
    if (await confirm({ title: m.regenerateToken, description: m.regenerateTokenConfirm, confirm: m.regenerateUrl }))
      void regenerate.mutate();
  };
  const icalUrl = () => (token() ? `${props.baseUrl}/api/spaces/calendar/ical/${token()}.ics` : null);
  return (
    <>
      <Section
        id="calendar"
        title={m.calendarFeed}
        summary={m.calendarFeedDescription}
        actions={
          props.isAdmin && icalUrl()
            ? [{ label: m.regenerateUrl, icon: "refresh", disabled: regenerate.loading(), onClick: () => void ask() }]
            : undefined
        }
      >
        <Show when={icalUrl()} fallback={<Text>{m.noCalendarUrl}</Text>}>
          {(url) => <Facts items={[{ label: m.icalAddress, value: url(), mono: true, copy: url() }]} />}
        </Show>
      </Section>
      <Section title={m.calendarApps} summary={m.calendarAppsDescription}>
        <Facts
          items={[
            { label: "Thunderbird", value: m.thunderbirdInstructions },
            { label: "Google Calendar", value: m.googleCalendarInstructions },
            { label: "Apple Calendar", value: m.appleCalendarInstructions },
            { label: "Outlook", value: m.outlookInstructions },
          ]}
        />
      </Section>
    </>
  );
}

/**
 * What deleting the Space takes away, as the server counted it: the kinds it holds (none left out as "0 tags"), listed
 * as the locale lists them, and every comment last.
 */
const deletionLine = (m: ReturnType<typeof useSpaceMessages>, locale: string, scope: NonNullable<SpaceSettingsContext["deletion"]>) => {
  const kinds = [
    scope.open + scope.done > 0 ? m.deleteItems(scope) : undefined,
    scope.tags > 0 ? m.deleteTags({ count: scope.tags }) : undefined,
    scope.templates > 0 ? m.deleteTemplates({ count: scope.templates }) : undefined,
  ].filter((kind) => kind !== undefined);
  return kinds.length === 0 ? m.deleteSpaceOnly : m.deleteSpaceScope({ list: i18n.formatList([...kinds, m.deleteEveryComment], locale) });
};

/** Deleting the Space with everything in it, after one question. */
export function DangerSection(props: { spaceId: string; spaceName: string; deletion: SpaceSettingsContext["deletion"] }) {
  const m = useSpaceMessages();
  const locale = useLocale();
  const toast = useToast();
  const remove = mutations.create<void, void>({
    mutation: async () => {
      const res = await apiClient[":id"].$delete({ param: { id: props.spaceId } });
      if (!res.ok) throw new Error(await readErrorMessage(res, m.deleteSpaceFailed));
    },
    onSuccess: () => {
      toast(m.spaceDeleted, { status: "ok" });
      navigateTo("/app/spaces");
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const ask = async () => {
    if (remove.loading()) return;
    if (await confirm({ title: m.deleteSpace, description: m.deleteSpaceConfirm({ name: props.spaceName }), confirm: m.deleteSpace }))
      void remove.mutate();
  };
  // The end of the General tab, a section of its own, so an address can lead to it (`#danger`); its deeds stand in the
  // one danger zone, a row each with its sentence and its button (#4679).
  return (
    <Section id="danger" icon="alert-triangle" color="#dc2626" title={m.dangerZone} summary={m.dangerZoneDescription}>
      <DangerZone
        label={m.dangerZone}
        items={[
          {
            title: m.deleteSpace,
            // what deleting takes away, counted by the server; the general sentence where no count came
            text: props.deletion ? deletionLine(m, locale(), props.deletion) : m.deleteSpaceDescription,
            action: { label: m.deleteSpace, icon: "trash", disabled: remove.loading(), onClick: () => void ask() },
          },
        ]}
      />
    </Section>
  );
}
