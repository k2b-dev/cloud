import { swapPage } from "@k2b/ssr/nav";
import { i18n } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  ColorInput,
  confirm,
  createDraft,
  DangerZone,
  Disclosure,
  Empty,
  type Fact,
  Facts,
  Illustration,
  Input,
  Mark,
  Select,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createSignal, on, Show, untrack } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceDetail } from "@/contracts";
import type { SpaceSettingsContext } from "@/settings-context";
import { SPACE_SWATCHES, spaceColorOptions } from "../../../_components/space-colors";
import { SPACE_MARK_ICON } from "../../../_components/space-mark";
import { useSpaceMessages } from "../../messages";
import { type SpaceUserSettings, type ViewType, writeSpaceSettings } from "../settings/SpaceSettingsStore";
import { calendarAddress } from "../sidebar/CopyICalButton";
import { useCalendarFeedMessages } from "./calendar-messages";
import { PortRow, PortSection } from "./settings-port";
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
  return { draft, save };
}
export type IdentityForm = ReturnType<typeof createIdentityForm>;

/** Name, description and colour of the Space; a change says what it was until it is saved. */
export function GeneralSection(props: { form: IdentityForm; onSave: () => void }) {
  const m = useSpaceMessages();
  const locale = useLocale();
  const draft = props.form.draft;
  const value = () => draft.value();
  return (
    <PortSection id="identity" title={m.identity}>
      <PortRow
        label={m.name}
        error={!value().name.trim() ? m.nameRequired : undefined}
        was={draft.changed("name") ? draft.stored().name : undefined}
      >
        <Input
          name="space-name"
          label={m.name}
          value={value().name}
          placeholder={m.spaceNamePlaceholder}
          onInput={(next) => draft.set("name", next)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isComposingKey(event)) props.onSave();
          }}
        />
      </PortRow>
      <PortRow label={m.description}>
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
        was={
          draft.changed("color")
            ? spaceColorOptions(locale(), draft.stored().color).find((option) => option.value === draft.stored().color)?.label
            : undefined
        }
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

/** This person's own choices in this browser: the view the Space opens with. */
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
  const views: { value: ViewType; label: string }[] = [
    { value: "list", label: m.list },
    { value: "table", label: m.table },
    { value: "kanban", label: m.kanban },
    { value: "calendar", label: m.calendar },
  ];
  return (
    <PortSection id="defaults" title={m.thisSpace} description={m.localSettingsDescription}>
      <PortRow label={m.defaultView}>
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
  );
}

/** The person's own iCal address of the Space: made on request, copied, renewed, and how calendar apps add it. */
export function CalendarSection(props: { spaceId: string; icalToken: string | null; baseUrl: string }) {
  const m = useCalendarFeedMessages();
  const toast = useToast();
  const [token, setToken] = createSignal(props.icalToken);
  /** With the first address "Create address" leaves; the copy button beside the address takes over the focus it had. */
  const show = (icalToken: string | null) => {
    const focused = document.activeElement;
    const ring = focused?.matches(":focus-visible") ?? false;
    setToken(icalToken);
    queueMicrotask(() => {
      if (!focused || focused.isConnected || document.activeElement !== document.body) return;
      const options: FocusOptions & { focusVisible?: boolean } = { preventScroll: true, focusVisible: ring };
      document.querySelector<HTMLElement>('#calendar [data-k2-part="Facts"] button')?.focus(options);
    });
  };
  // A new address the person made elsewhere (another tab, another device) replaces the old one, which no longer works.
  createEffect(on(() => props.icalToken, show, { defer: true }));
  const create = mutations.create<{ icalToken: string }, void>({
    mutation: async () => {
      const res = await apiClient[":id"]["ical-token"].$post({ param: { id: props.spaceId } });
      if (!res.ok) throw new Error(await readErrorMessage(res, m.createCalendarUrlFailed));
      return res.json();
    },
    onSuccess: (data) => {
      show(data.icalToken);
      toast(m.calendarUrlCreated, { status: "ok" });
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const regenerate = mutations.create<{ icalToken: string }, void>({
    mutation: async () => {
      const res = await apiClient[":id"]["regenerate-ical-token"].$post({ param: { id: props.spaceId } });
      if (!res.ok) throw new Error(await readErrorMessage(res, m.regenerateTokenFailed));
      return res.json();
    },
    onSuccess: (data) => {
      show(data.icalToken);
      toast(m.calendarTokenRegenerated, { status: "ok" });
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const ask = async () => {
    if (regenerate.loading()) return;
    if (await confirm({ title: m.regenerateToken, description: m.regenerateTokenConfirm, confirm: m.regenerateUrl, danger: true }))
      void regenerate.mutate();
  };
  const icalUrl = () => {
    const icalToken = token();
    return icalToken ? calendarAddress(icalToken, props.baseUrl) : null;
  };
  // One fact whose address changes: a new object for each address would build the copy button anew and drop its focus.
  const address: Fact[] = [
    {
      label: m.icalAddress,
      mono: true,
      get value() {
        return icalUrl();
      },
      get copy() {
        return icalUrl() ?? "";
      },
    },
  ];
  return (
    <PortSection
      id="calendar"
      title={m.calendarFeed}
      description={m.calendarFeedDescription}
      action={icalUrl() ? { label: m.regenerateUrl, icon: "refresh", busy: regenerate.loading(), onClick: () => void ask() } : undefined}
    >
      <Show
        when={icalUrl()}
        fallback={
          <Empty
            illustration={<Illustration name="missing" />}
            text={m.noCalendarUrl}
            action={{ label: m.createCalendarUrl, icon: "plus", busy: create.loading(), onClick: () => void create.mutate() }}
          />
        }
      >
        <Facts items={address} />
      </Show>
      <Disclosure title={m.calendarApps}>
        <Facts
          items={[
            { label: "Thunderbird", value: m.thunderbirdInstructions },
            { label: "Google Calendar", value: m.googleCalendarInstructions },
            { label: "Apple Calendar", value: m.appleCalendarInstructions },
            { label: "Outlook", value: m.outlookInstructions },
          ]}
        />
      </Disclosure>
    </PortSection>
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
      void swapPage("/app/spaces", { replace: true });
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const ask = async () => {
    if (remove.loading()) return;
    if (
      await confirm({
        title: m.deleteSpace,
        description: m.deleteSpaceConfirm({ name: props.spaceName }),
        confirm: m.deleteSpace,
        danger: true,
      })
    )
      void remove.mutate();
  };
  // The end of the General tab, a section of its own, so an address can lead to it (`#danger`); its deeds stand in the
  // one danger zone, a row each with its sentence and its button (#4679).
  return (
    <PortSection id="danger" title={m.dangerZone} description={m.dangerZoneDescription}>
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
