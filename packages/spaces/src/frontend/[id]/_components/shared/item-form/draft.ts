import { dates } from "@k2b/stdlib";
import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { SpaceItemAssignee } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { instantFromLocalDateTime } from "./date";
import { createEventTime, type EventTime, type FormDateContext, nextFullHour } from "./event-time";
import { useItemFormMessages } from "./messages";
import { type RepeatDraft, repeatDraft, repeatRule, savedRepeat } from "./repeat";
import type { FieldErrors, ItemFormData, ItemFormProps, ItemType, Priority } from "./types";

const PRIORITIES: readonly Priority[] = ["low", "medium", "high", "urgent"];

/** What a person fills in for an item, from the item or the opener's defaults to the data that is saved. */
export const createItemDraft = (props: ItemFormProps, dateConfig: FormDateContext) => {
  const t = useItemFormMessages();
  const { item, defaults } = props;
  /** A deadline on the person's clock: a day, or a day and a time. */
  const dueOf = (deadline?: string | null) =>
    !deadline || isDateOnlyDeadline(deadline) ? (deadline ?? "") : dates.instantToZonedInput(deadline, dateConfig.timeZone);

  const [kind, setKind] = createSignal<ItemType>(item ? (item.startsAt && item.endsAt ? "event" : "task") : (defaults?.type ?? "task"));
  const priority: string = item?.priority ?? defaults?.priority ?? "";
  const [fields, setFields] = createStore({
    title: item?.title ?? defaults?.title ?? "",
    description: item?.description ?? "",
    place: item?.location ?? "",
    link: item?.url ?? "",
    columnId: item?.columnId ?? defaults?.columnId ?? props.columns[0]?.id ?? "",
    due: dueOf(item?.deadline ?? defaults?.deadline),
    estimate: item?.estimatedDurationMinutes ?? defaults?.estimatedDurationMinutes ?? null,
    priority,
    tagIds: item?.tags?.map((tag) => tag.id) ?? defaults?.tagIds ?? [],
    checklist: defaults?.checklist ?? [],
    assignCreator: defaults?.assignCreator ?? false,
    references: defaults?.references ?? [],
  });
  const [people, setPeople] = createSignal<SpaceItemAssignee[]>(item?.assignees ?? []);
  const given = item ?? defaults;
  const openedAt: EventTime =
    given?.startsAt && given.endsAt
      ? { startsAt: given.startsAt, endsAt: given.endsAt, allDay: given.allDay ?? false }
      : nextFullHour(new Date(), dateConfig);
  const time = createEventTime(openedAt, dateConfig);
  const [repeat, setRepeat] = createStore<RepeatDraft>(repeatDraft(given?.recurrence, dateConfig));

  /** The first thing that keeps the item from being saved, in the order of the form. */
  const check = (): FieldErrors => {
    const event = kind() === "event";
    if (!fields.title.trim()) return { title: event ? t.eventNeedsTitle : t.taskNeedsTitle };
    if (event) {
      if (!time.startsAt()) return { start: t.eventNeedsStart };
      if (!time.endsAt()) return { end: t.eventNeedsEnd };
      const length = Date.parse(time.endsAt()) - Date.parse(time.startsAt());
      if (length <= 0) return { end: length < 0 ? t.endBeforeStart : t.endIsStart };
      const rule = repeatRule(repeat);
      if (rule.preset !== "never" && rule.endMode === "on") {
        if (!rule.until) return { until: t.seriesNeedsLastEvent };
        if (rule.until < time.firstDay()) return { until: t.lastEventBeforeStart };
      }
      if (rule.preset !== "never" && rule.endMode === "after" && !rule.count) return { count: t.seriesNeedsNumber };
      const link = fields.link.trim();
      if (link && !URL.canParse(link)) return { link: t.linkInvalid };
    }
    return fields.columnId ? {} : { status: t.needsStatus };
  };

  const before = item?.assignees?.map((person) => person.id) ?? [];
  /**
   * People are sent only when they changed, so a change of the title never replaces a list that changed meanwhile, such
   * as by someone claiming the task.
   */
  const peopleData = (): Partial<ItemFormData> => {
    const ids = people().map((person) => person.id);
    if (ids.length === before.length && ids.every((id) => before.includes(id))) return {};
    if (!item) return { assigneeIds: ids };
    return {
      assigneeIds: ids,
      addAssigneeIds: ids.filter((id) => !before.includes(id)),
      removeAssigneeIds: before.filter((id) => !ids.includes(id)),
    };
  };
  // The form shows moments to the minute on the person's clock. What nobody changed is saved as it was, so another zone,
  // a second or the hour that comes twice in autumn never moves an item by opening it.
  const eventData = (): Partial<ItemFormData> => {
    const when = item && !time.changed() ? openedAt : time.span();
    return {
      location: fields.place.trim() || (item ? null : undefined),
      url: fields.link.trim() || (item ? null : undefined),
      ...when,
      recurrence: savedRepeat(repeat, when.startsAt, dateConfig, item),
    };
  };
  const dueData = () => {
    if (item?.deadline && fields.due === dueOf(item.deadline)) return item.deadline;
    return fields.due.length > 10
      ? instantFromLocalDateTime(fields.due.slice(0, 10), fields.due.slice(11), dateConfig)
      : fields.due || undefined;
  };
  const taskData = (): Partial<ItemFormData> => ({
    allDay: false,
    recurrence: null,
    deadline: dueData(),
    estimatedDurationMinutes: fields.estimate ?? (item ? null : undefined),
  });
  const data = (): ItemFormData => ({
    columnId: fields.columnId,
    title: fields.title.trim(),
    description: fields.description.trim() || undefined,
    ...(kind() === "event" ? eventData() : taskData()),
    priority: PRIORITIES.find((known) => known === fields.priority) ?? (item ? null : undefined),
    ...peopleData(),
    tagIds: item || fields.tagIds.length > 0 ? [...fields.tagIds] : undefined,
    ...(item ? { expectedTitle: item.title } : {}),
    ...(!item && fields.references.length > 0 ? { references: [...fields.references] } : {}),
    ...(!item && kind() === "task" && fields.checklist.length > 0 ? { checklist: [...fields.checklist] } : {}),
    ...(!item && fields.assignCreator ? { assignCreator: true } : {}),
  });

  return { kind, setKind, fields, setFields, people, setPeople, time, repeat, setRepeat, dueOf, check, data };
};

export type ItemDraft = ReturnType<typeof createItemDraft>;
