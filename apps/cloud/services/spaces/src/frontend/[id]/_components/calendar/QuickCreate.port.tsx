import { type DateContext, dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { Button, Dialog, Field, Input, Menu, type MenuEntry, Notice, SegmentedControl, TimeInput, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import type { ItemTemplateKind, SpaceItem, SpaceItemTemplate } from "@/contracts";
import { draftFromTemplate, templateText } from "@/presentation/item-templates";
import { useSpaceMessages } from "../../messages";
import { templateHint, templateIcon } from "../shared/create-menu";
import { createSpaceItem } from "../shared/editItem";
import { allDayEnd, allDayStart, instantFromLocalDateTime } from "../shared/item-form/date";
import { browserTimeZone, templateDraftSource } from "../shared/item-form/templates";
import type { ItemFormData, ItemFormProps } from "../shared/item-form/types";

/** The selected days as `YYYY-MM-DD` keys, both inclusive. */
export type CalendarDays = { first: string; last: string };

export type QuickCreateDefaults = NonNullable<ItemFormProps["defaults"]>;

/** What the quick create makes: a timed event, an all-day event, or a task with a deadline. */
export type QuickCreateKind = "event" | "allday" | "task";

const KINDS: readonly QuickCreateKind[] = ["event", "allday", "task"];

/** The kind a menu entry asked for, or the default for the days: one day gets a timed event, several an all-day one. */
export const quickCreateKind = (create: string | undefined, days: CalendarDays): QuickCreateKind =>
  KINDS.find((kind) => kind === create) ?? (days.first === days.last ? "event" : "allday");

/** A timed event over the days: from 09:00 on the first to 10:00 on one day, or to 17:00 on the last of several. */
const initialEnd = (days: CalendarDays) => (days.first === days.last ? "10:00" : "17:00");
export const timedEventDefaults = (days: CalendarDays, dateConfig?: DateContext) => ({
  startsAt: instantFromLocalDateTime(days.first, "09:00", dateConfig),
  endsAt: instantFromLocalDateTime(days.last, initialEnd(days), dateConfig),
});

/** Without a time slot, a task is due all day on the last selected day. */
export const taskDeadline = (days: CalendarDays) => days.last;

/** A time slot of the day or week view, as ISO instants. */
export type CalendarSlot = { start: string; end: string };

/**
 * The item the quick create would make of the days, before its title. A time slot of the day or week view gives an
 * event its times and a task its deadline.
 */
export const quickCreateDefaults = (
  kind: QuickCreateKind,
  days: CalendarDays,
  dateConfig?: DateContext,
  time?: CalendarSlot,
): QuickCreateDefaults => {
  if (kind === "task") return { type: "task", deadline: time?.start ?? taskDeadline(days) };
  if (kind === "allday")
    return { type: "event", allDay: true, startsAt: allDayStart(days.first, dateConfig), endsAt: allDayEnd(days.last, dateConfig) };
  if (time) return { type: "event", allDay: false, startsAt: time.start, endsAt: time.end };
  return { type: "event", allDay: false, ...timedEventDefaults(days, dateConfig) };
};

/**
 * The quick create at the selected days of the month view, or at a time slot of the day and week views: a title,
 * Event, All day, or Task, and editable times for a month selection. With details carries the draft into the full dialog.
 */
export default function QuickCreate(props: {
  spaceId: string;
  days: CalendarDays;
  /** A time slot of the day or week view; without it an event starts at nine. */
  time?: CalendarSlot;
  kind: QuickCreateKind;
  dateConfig?: DateContext;
  /** Status and tags a new item takes from the calendar's filter. */
  defaults: Pick<QuickCreateDefaults, "columnId" | "tagIds">;
  columnId: string;
  /** The Space's templates; "Template" offers those of the chosen kind. */
  templates?: readonly SpaceItemTemplate[];
  /** Opens the template form for "Create template…"; the quick create closes first. */
  onCreateTemplate?: (kind: ItemTemplateKind) => void;
  onCreated: (item: SpaceItem) => void;
  onMoreOptions: (defaults: QuickCreateDefaults) => void;
}) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const [title, setTitle] = createSignal("");
  const [kind, setKind] = createSignal<QuickCreateKind>(props.kind);
  const [start, setStart] = createSignal("09:00");
  const [end, setEnd] = createSignal(initialEnd(props.days));
  const editTimes = () => kind() === "event" && !props.time;
  let form: HTMLFormElement | undefined;
  const [template, setTemplate] = createSignal<SpaceItemTemplate>();
  const templateKind = (): ItemTemplateKind => (kind() === "task" ? "task" : "event");
  const kindTemplates = createMemo(() => (props.templates ?? []).filter((candidate) => candidate.kind === templateKind()));
  /** The day a template's placeholders name: the due day of a task, the first day of an event. */
  const templateDay = () => (kind() === "task" ? props.days.last : props.days.first);
  /** The title the last template filled in; anything else in the field is the person's own. */
  let filled = "";
  const chooseTemplate = async (chosen: SpaceItemTemplate) => {
    const typed = title().trim() && title() !== filled;
    if (typed && !(await Dialog.confirm({ title: t.replaceInputTitle, description: t.replaceInputQuestion, confirm: t.replaceInput })))
      return;
    setTemplate(chosen);
    filled = templateText(chosen, { date: templateDay(), locale: locale() }).title;
    setTitle(filled);
    setError("");
  };
  /** A template belongs to one kind, so switching the kind leaves it; the typed title stays. */
  const changeKind = (next: QuickCreateKind) => {
    setKind(next);
    setError("");
    if (template() && template()!.kind !== templateKind()) setTemplate(undefined);
  };
  /** What the chosen template adds beyond its title, and that the selection decides when. */
  const fromTemplate = () => {
    const chosen = template();
    if (!chosen) return kindTemplates().length || props.onCreateTemplate ? t.quickCreateTemplateHint : "";
    const parts =
      chosen.kind === "task"
        ? [
            chosen.tags[0]?.name,
            chosen.checklist.length ? t.templateHintChecklist({ count: chosen.checklist.length }) : undefined,
            chosen.assignees[0]?.displayName,
            t.quickCreateDueFromSelection,
          ]
        : [chosen.location ? t.templateHintPlace({ place: chosen.location }) : undefined, t.quickCreateTimeFromSelection];
    return parts.filter(Boolean).join(" · ");
  };
  const templateItems = (): MenuEntry[] => [
    ...(kindTemplates().length
      ? [
          {
            // A short category/date heading also gives the phone sheet the selected day's context.
            title: `${kind() === "task" ? t.createMenuTaskTemplates : t.createMenuEventTemplates} · ${day(templateDay())}`,
            items: kindTemplates().map((candidate) => ({
              label: candidate.name,
              icon: templateIcon(candidate).replace(/^ti\s+ti-/, ""),
              meta: templateHint(candidate, t, locale()) || undefined,
              onClick: () => void chooseTemplate(candidate),
            })),
          },
        ]
      : []),
    ...(props.onCreateTemplate
      ? [
          {
            label: t.createMenuCreateTemplate,
            icon: "template",
            description: kindTemplates().length
              ? undefined
              : kind() === "task"
                ? t.quickCreateNoTaskTemplates
                : t.quickCreateNoEventTemplates,
            onClick: () => props.onCreateTemplate?.(templateKind()),
          },
        ]
      : []),
  ];
  let createAttempt: { input: string; key: string } | undefined;
  const [error, setError] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);

  const context = () => ({ weekStartsOn: 1 as const, ...props.dateConfig });
  /** A short day such as "Wed, Oct 14", or "Mi 14. Okt" in German without the abbreviation dots. */
  const day = (key: string) => {
    const locale = props.dateConfig?.locale ?? "en";
    const format = new Intl.DateTimeFormat(locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone: props.dateConfig?.timeZone,
    });
    const date = dates.parseCalendarDate(key, context());
    if (!locale.startsWith("de")) return format.format(date);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      format
        .formatToParts(date)
        .find((entry) => entry.type === type)
        ?.value.replace(/\.$/, "") ?? "";
    return `${part("weekday")} ${part("day")}. ${part("month")}`;
  };
  const time = (value: string) => dates.formatTime(new Date(value), context());
  /** When the item would be, as one short line. */
  const when = () => {
    const values = quickCreateDefaults(kind(), props.days, props.dateConfig, props.time);
    // A task without a time slot is due all day, so its line names the day alone.
    if (kind() === "task")
      return t.quickCreateDue({
        date: props.time ? `${day(props.days.last)}, ${time(values.deadline ?? "")}` : day(props.days.last),
      });
    const range = props.days.first === props.days.last ? day(props.days.first) : `${day(props.days.first)} – ${day(props.days.last)}`;
    if (kind() === "allday") return t.quickCreateAllDay({ range });
    if (editTimes()) return range;
    if (props.days.first === props.days.last) return `${range} · ${time(values.startsAt ?? "")}–${time(values.endsAt ?? "")}`;
    return `${day(props.days.first)}, ${time(values.startsAt ?? "")} – ${day(props.days.last)}, ${time(values.endsAt ?? "")}`;
  };

  const formDefaults = (): QuickCreateDefaults | undefined => {
    if (!form?.reportValidity()) return;
    let slot = props.time;
    if (editTimes()) {
      if (!start() || !end()) {
        setError(t.invalidTime);
        return;
      }
      slot = {
        start: instantFromLocalDateTime(props.days.first, start(), props.dateConfig),
        end: instantFromLocalDateTime(props.days.last, end(), props.dateConfig),
      };
      if (Date.parse(slot.end) <= Date.parse(slot.start)) {
        setError(t.endAfterStart);
        return;
      }
    }
    return {
      ...props.defaults,
      ...quickCreateDefaults(kind(), props.days, props.dateConfig, slot),
      title: title().trim() || undefined,
      templateId: template()?.id,
    };
  };

  const submit = async () => {
    if (submitting()) return;
    setError("");
    const defaults = formDefaults();
    if (!defaults) return;
    if (!defaults.title) {
      setError(t.titleRequired);
      return;
    }
    const data: ItemFormData = {
      columnId: defaults.columnId ?? props.columnId,
      title: defaults.title,
      startsAt: defaults.type === "event" ? defaults.startsAt : undefined,
      endsAt: defaults.type === "event" ? defaults.endsAt : undefined,
      allDay: defaults.type === "event" ? Boolean(defaults.allDay) : false,
      deadline: defaults.type === "task" ? defaults.deadline : undefined,
      tagIds: defaults.tagIds?.length ? defaults.tagIds : undefined,
    };
    // The template fills in the rest; the selection keeps the date, the time, and the length.
    const chosen = template();
    if (chosen) {
      const draft = draftFromTemplate(templateDraftSource(chosen), {
        date: null,
        timeZone: props.dateConfig?.timeZone ?? browserTimeZone(),
        locale: locale(),
      });
      // Placeholders name the selected day, in every time zone.
      const text = templateText(chosen, { date: templateDay(), locale: locale() });
      const tagIds = [...new Set([...(data.tagIds ?? []), ...draft.tagIds])];
      Object.assign(data, {
        description: text.description.trim() ? text.description : undefined,
        priority: draft.priority,
        tagIds: tagIds.length ? tagIds : undefined,
        assigneeIds: draft.assigneeIds.length ? draft.assigneeIds : undefined,
        ...(draft.assignCreator ? { assignCreator: true } : {}),
        ...(defaults.type === "task"
          ? { checklist: draft.checklist.length ? draft.checklist : undefined, estimatedDurationMinutes: draft.estimatedDurationMinutes }
          : { location: draft.location, url: draft.url }),
      } satisfies Partial<ItemFormData>);
    }
    const input = JSON.stringify(data);
    if (createAttempt?.input !== input) createAttempt = { input, key: crypto.randomUUID() };
    data.requestKey = createAttempt.key;
    setSubmitting(true);
    try {
      props.onCreated(await createSpaceItem(props.spaceId, data, t.createItemFailed));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      ref={form}
      class="sp-qc"
      data-port
      data-spaces-quick-create
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Input
        disabled={submitting()}
        label={t.title}
        placeholder={t.quickCreatePlaceholder}
        value={title()}
        onInput={setTitle}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isComposingKey(event)) return;
          event.preventDefault();
          void submit();
        }}
      />
      {/* The item-kind choice keeps its natural width; the summary has its own line. */}
      <div class="sp-qc-kind">
        {/* k2b-ui gap: Choice inline supports multiple values only; this is one item-kind value, not a view. */}
        <SegmentedControl
          disabled={submitting()}
          label={t.type}
          value={kind()}
          onChange={(next) => {
            const chosen = KINDS.find((candidate) => candidate === next);
            if (chosen) changeKind(chosen);
          }}
          options={[
            { value: "event", label: t.event },
            { value: "allday", label: t.allDay },
            { value: "task", label: t.task },
          ]}
        />
      </div>
      <p class="sp-qc-when" data-spaces-quick-create-when="">
        {when()}
      </p>
      <Show when={editTimes()}>
        <div class="sp-qc-times">
          <Field label={t.startTime} name="start">
            <TimeInput value={start()} onInput={setStart} />
          </Field>
          <Field label={t.end} name="end">
            <TimeInput value={end()} onInput={setEnd} />
          </Field>
        </div>
      </Show>
      <Show when={error()}>
        {/* k2b-ui gap: InlineGuidance has no v2 export; Notice owns inline failure feedback. */}
        <Notice tone="bad">{error()}</Notice>
      </Show>
      {/* Always one line high, so choosing a template moves nothing. */}
      <p class="sp-qc-from" data-spaces-quick-create-from="" aria-live="polite">
        {fromTemplate()}
      </p>
      <div class="sp-qc-foot">
        <Show when={kindTemplates().length || props.onCreateTemplate} fallback={<span class="sp-qc-template" />}>
          <span class="sp-qc-template">
            <Menu
              disabled={submitting()}
              items={templateItems()}
              icon={template() ? templateIcon(template()!).replace(/^ti\s+ti-/, "") : "template"}
            >
              <span class="sp-qc-template-name" title={template()?.name}>
                {template()?.name ?? t.quickCreateTemplate}
              </span>
              {/* Menu's label only names icon triggers; keep the selected day in the text's accessible name. */}
              <span class="sp-qc-context">
                {" · "}
                {kind() === "task"
                  ? t.quickCreateTaskTemplateFor({ day: day(templateDay()) })
                  : t.quickCreateEventTemplateFor({ day: day(templateDay()) })}
              </span>
            </Menu>
          </span>
        </Show>
        {/* While a save runs, the full form would create the same item a second time. */}
        <Button
          type="button"
          variant="ghost"
          disabled={submitting()}
          onClick={() => {
            const defaults = formDefaults();
            if (defaults) props.onMoreOptions(defaults);
          }}
        >
          {t.withDetails}
        </Button>
        <Button type="submit" variant="primary" label={kind() === "task" ? t.quickCreateTask : undefined} busy={submitting()}>
          {t.quickCreateSubmit}
        </Button>
      </div>
    </form>
  );
}
