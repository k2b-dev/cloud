import { navigateTo } from "@k2b/ssr/nav";
import { i18n } from "@k2b/stdlib";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Choice,
  ColorInput,
  confirm,
  DangerZone,
  Facts,
  Field,
  Input,
  Mark,
  Notice,
  Section,
  Select,
  Setting,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createSignal, on, onCleanup, Show, untrack } from "solid-js";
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

/** Name, description and colour of the Space; nothing applies before "Save", and the bar says how much changed. */
export function GeneralSection(props: { space: SpaceDetail; onDirtyChange: (dirty: boolean) => void }) {
  const m = useSpaceMessages();
  const locale = useLocale();
  const toast = useToast();
  const [base, setBase] = createSignal({ name: props.space.name, description: props.space.description ?? "", color: props.space.color });
  const [name, setName] = createSignal(base().name);
  const [description, setDescription] = createSignal(base().description);
  const [color, setColor] = createSignal(base().color);
  const changes = () => Number(name() !== base().name) + Number(description() !== base().description) + Number(color() !== base().color);
  createEffect(() => props.onDirtyChange(changes() > 0));
  onCleanup(() => props.onDirtyChange(false));
  // A form without unsaved changes shows the Space as it is now, also after a change elsewhere.
  createEffect(
    on(
      () => ({ name: props.space.name, description: props.space.description ?? "", color: props.space.color }),
      (current) => {
        if (untrack(changes) > 0) return;
        setBase(current);
        setName(current.name);
        setDescription(current.description);
        setColor(current.color);
      },
      { defer: true },
    ),
  );
  type Intent = { name: string; description: string; color: string };
  const save = mutations.create<void, Intent, Intent>({
    onBefore: (intent) => intent,
    mutation: async (intent) => {
      const res = await apiClient[":id"].$patch({
        param: { id: props.space.id },
        json: { name: intent.name, description: intent.description || null, color: intent.color },
      });
      if (!res.ok) throw new Error(await readErrorMessage(res, m.saveSpaceSettingsFailed));
    },
    onSuccess: (_result, intent) => {
      if (intent) setBase(intent);
      toast(m.spaceSettingsSaved, { status: "ok" });
    },
  });
  const submit = () => {
    if (save.loading() || !name().trim()) return;
    void save.mutate({ name: name().trim(), description: description(), color: color() });
  };
  return (
    <>
      <Section id="identity" title={m.identity} summary={m.identityDescription}>
        {/* Settings, not a form letter (rule 10): name and hint on the left, the value in its column beside them, and a
          change says what it was until it is saved. */}
        <Setting
          label={m.name}
          name="space-name"
          hint={m.spaceNameDescription}
          error={!name().trim() ? m.nameRequired : undefined}
          was={name() !== base().name ? base().name : undefined}
        >
          <Input
            value={name()}
            placeholder={m.spaceNamePlaceholder}
            onInput={setName}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.isComposing) submit();
            }}
          />
        </Setting>
        <Setting label={m.description} name="space-description" hint={m.optional}>
          <Input multiline value={description()} onInput={setDescription} />
        </Setting>
        <Setting
          label={m.color}
          name="space-color"
          hint={m.colorHint}
          was={
            color() !== base().color
              ? spaceColorOptions(locale(), base().color).find((option) => option.value === base().color)?.label
              : undefined
          }
        >
          <ColorInput
            value={color()}
            onChange={setColor}
            swatches={SPACE_SWATCHES}
            custom={false}
            preview={<Mark icon={SPACE_MARK_ICON} color={color()} />}
          />
        </Setting>
      </Section>
      {/* A failed save follows the section as the buttons do: inside it, the notice's line would stand on its end line. */}
      <Show when={save.error()}>{(error) => <Notice tone="bad">{error().message}</Notice>}</Show>
      {/* The form's buttons follow the section: inside it, the bar's line would stand on the section's end line. */}
      <Bar
        start={<Text type="meta">{changes() > 0 ? m.changesPending({ count: changes() }) : ""}</Text>}
        end={
          <>
            <Button
              disabled={changes() === 0 || save.loading()}
              onClick={() => {
                setName(base().name);
                setDescription(base().description);
                setColor(base().color);
              }}
            >
              {m.discard}
            </Button>
            <Button variant="primary" busy={save.loading()} disabled={changes() === 0 || !name().trim()} onClick={submit}>
              {m.save}
            </Button>
          </>
        }
      />
    </>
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
