import { navigateTo } from "@k2b/ssr/nav";
import { i18n } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Chip, Choice, ColorInput, confirm, createDraft, DangerZone, Facts, Input, Mark, Select, Text, useToast } from "@k2b/ui/v2";
import { createEffect, createSignal, on, Show, untrack } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceDetail } from "@/contracts";
import type { SpaceSettingsContext } from "@/settings-context";
import { SPACE_SWATCHES, spaceColorOptions } from "../../../_components/space-colors";
import { SPACE_MARK_ICON } from "../../../_components/space-mark";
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
import { PortNote, PortRow, PortSection } from "./settings-port";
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
  const was = (before: string | undefined) => (before === undefined ? undefined : <Chip yours>{m.changedFrom({ value: before })}</Chip>);
  return (
    <PortSection id="identity" title={m.identity} description={m.identityDescription}>
      {/* Settings, not a form letter (rule 10): name and hint on the left, the value in its column beside them, and a
          change says what it was until it is saved. */}
      <PortRow
        label={m.name}
        hint={m.spaceNameDescription}
        note={
          <>
            <Show when={!value().name.trim()}>
              <PortNote error>{m.nameRequired}</PortNote>
            </Show>
            {was(draft.changed("name") ? draft.stored().name : undefined)}
          </>
        }
      >
        <Input
          name="space-name"
          label={m.name}
          value={value().name}
          placeholder={m.spaceNamePlaceholder}
          onInput={(next) => draft.set("name", next)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isComposingKey(event)) void props.form.saveNow();
          }}
        />
      </PortRow>
      <PortRow label={m.description} hint={m.optional}>
        <Input
          name="space-description"
          label={m.description}
          multiline
          value={value().description}
          onInput={(next) => draft.set("description", next)}
        />
      </PortRow>
      <PortRow
        label={m.color}
        hint={m.colorHint}
        note={was(
          draft.changed("color")
            ? spaceColorOptions(locale(), draft.stored().color).find((option) => option.value === draft.stored().color)?.label
            : undefined,
        )}
      >
        <ColorInput
          label={m.color}
          value={value().color}
          onChange={(next) => draft.set("color", next)}
          swatches={SPACE_SWATCHES}
          custom={false}
          preview={<Mark icon={SPACE_MARK_ICON} color={value().color} />}
        />
      </PortRow>
    </PortSection>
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
      <PortSection id="defaults" title={m.thisSpace} description={m.localSettingsDescription}>
        <PortRow label={m.defaultView} hint={m.defaultViewDescription}>
          <Select
            name="default-view"
            label={m.defaultView}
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
        </PortRow>
      </PortSection>
      <PortSection title={m.homeWidgets} description={m.homeWidgetsDescription}>
        <PortRow label={m.eventRange} hint={m.eventRangeDescription}>
          <Choice
            name="event-range"
            label={m.eventRange}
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
        </PortRow>
        <PortRow label={m.taskPriority} hint={m.taskPriorityDescription}>
          <Select
            name="task-priority"
            label={m.taskPriority}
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
        </PortRow>
      </PortSection>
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
      <PortSection
        id="calendar"
        title={m.calendarFeed}
        description={m.calendarFeedDescription}
        action={
          props.isAdmin && icalUrl() ? (
            <Button icon="refresh" disabled={regenerate.loading()} onClick={() => void ask()}>
              {m.regenerateUrl}
            </Button>
          ) : undefined
        }
      >
        <Show when={icalUrl()} fallback={<Text>{m.noCalendarUrl}</Text>}>
          {(url) => <Facts items={[{ label: m.icalAddress, value: url(), mono: true, copy: url() }]} />}
        </Show>
      </PortSection>
      <PortSection title={m.calendarApps} description={m.calendarAppsDescription}>
        <Facts
          items={[
            { label: "Thunderbird", value: m.thunderbirdInstructions },
            { label: "Google Calendar", value: m.googleCalendarInstructions },
            { label: "Apple Calendar", value: m.appleCalendarInstructions },
            { label: "Outlook", value: m.outlookInstructions },
          ]}
        />
      </PortSection>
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
    <PortSection id="danger" danger title={m.dangerZone} description={m.dangerZoneDescription}>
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
    </PortSection>
  );
}
