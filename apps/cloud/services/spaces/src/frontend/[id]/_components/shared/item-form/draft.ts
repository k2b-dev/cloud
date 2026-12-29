import { dates } from "@k2b/stdlib";
import { batch, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { SpaceItem, SpaceItemAssignee, UpdateItem } from "@/contracts";
import { isDateOnlyDeadline } from "@/presentation/deadline";
import { instantFromLocalDateTime } from "./date";
import { createEventTime, type EventTime, type FormDateContext, nextFullHour } from "./event-time";
import { useItemFormMessages } from "./messages";
import { type RepeatDraft, repeatDraft, repeatRule, sameRepeat, savedRepeat } from "./repeat";
import type { FieldErrors, ItemFormData, ItemFormProps, ItemType, Priority } from "./types";

/** The texts of an item that a save never replaces unseen when someone else changed them. */
export type ItemText = "title" | "description";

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
  let firstDay = time.firstDay();
  /** The item the person's changes start from: as the form opened with it, field by field as it was loaded since. */
  const [base, setBase] = createSignal(item);
  const knownRepeat = () => (base() ?? given)?.recurrence ?? null;
  const [repeat, setRepeat] = createStore<RepeatDraft>(repeatDraft(knownRepeat(), dateConfig));
  const repeatChanged = () => !sameRepeat(repeat, repeatDraft(knownRepeat(), dateConfig), dateConfig);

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

  const sameIds = (one: readonly string[], other: readonly string[]) =>
    one.length === other.length && one.every((id) => other.includes(id));
  const peopleBefore = () => base()?.assignees?.map((person) => person.id) ?? [];
  const tagsBefore = () => base()?.tags?.map((tag) => tag.id) ?? [];
  /** The people, only when they changed. */
  const peopleData = (): Partial<ItemFormData> => {
    const ids = people().map((person) => person.id);
    return sameIds(ids, peopleBefore()) ? {} : { assigneeIds: ids };
  };
  // The form shows moments to the minute on the person's clock. What nobody changed is saved as it was, so another zone,
  // a second or the hour that comes twice in autumn never moves an item by opening it.
  const eventData = (): Partial<ItemFormData> => {
    const when = item && !time.changed() ? time.initial() : time.span();
    return {
      location: fields.place.trim() || (item ? null : undefined),
      url: fields.link.trim() || (item ? null : undefined),
      ...when,
      recurrence: savedRepeat(repeat, when.startsAt, dateConfig),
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
    ...(!item && fields.references.length > 0 ? { references: [...fields.references] } : {}),
    ...(!item && kind() === "task" && fields.checklist.length > 0 ? { checklist: [...fields.checklist] } : {}),
    ...(!item && fields.assignCreator ? { assignCreator: true } : {}),
  });

  /** Whether the person changed a text since the form opened; changed and changed back is not changed. */
  const textChanged = (text: ItemText) => fields[text].trim() !== (base()?.[text] ?? "").trim();
  const placeChanged = () => fields.place.trim() !== (base()?.location ?? "").trim();
  const linkChanged = () => fields.link.trim() !== (base()?.url ?? "").trim();
  /**
   * Shows the event as it is by now, because someone else changed how it repeats. Its time and its repetition are one
   * entry, which is the event's own again; any other field keeps what the person changed in it.
   */
  const load = (current: SpaceItem) =>
    batch(() => {
      const before = base();
      if (!before) return;
      const next = { ...current };
      if (textChanged("title")) next.title = before.title;
      else setFields("title", current.title);
      if (textChanged("description")) next.description = before.description;
      else setFields("description", current.description ?? "");
      if (placeChanged()) next.location = before.location;
      else setFields("place", current.location ?? "");
      if (linkChanged()) next.url = before.url;
      else setFields("link", current.url ?? "");
      if (fields.columnId !== before.columnId) next.columnId = before.columnId;
      else setFields("columnId", current.columnId);
      if (fields.priority !== (before.priority ?? "")) next.priority = before.priority;
      else setFields("priority", current.priority ?? "");
      if (!sameIds(fields.tagIds, tagsBefore())) next.tags = before.tags;
      else setFields("tagIds", current.tags?.map((tag) => tag.id) ?? []);
      if (peopleData().assigneeIds) next.assignees = before.assignees;
      else setPeople(current.assignees ?? []);
      setBase(next);
      setRepeat(repeatDraft(current.recurrence, dateConfig));
      if (current.startsAt && current.endsAt) time.load({ startsAt: current.startsAt, endsAt: current.endsAt, allDay: current.allDay });
      firstDay = time.firstDay();
    });
  /**
   * What the person changed since the form opened, as the server takes it: `null` for a field they emptied. Whatever is
   * left out stays as it is by now, so a save never puts back what someone else changed meanwhile.
   */
  const changes = (): UpdateItem => {
    if (!item) return {};
    const now = data();
    const changed: UpdateItem = {};
    if (textChanged("title")) changed.title = now.title;
    if (textChanged("description")) changed.description = now.description ?? null;
    if (now.columnId !== base()?.columnId) changed.columnId = now.columnId;
    if (now.priority !== base()?.priority) changed.priority = now.priority;
    if (kind() === "event") {
      if (placeChanged()) changed.location = now.location;
      if (linkChanged()) changed.url = now.url;
      // Start, end and whole days are one entry, and a new repetition brings them along: sent one by one, they could
      // combine with someone else's change into an event nobody wanted.
      const known = knownRepeat();
      if (time.changed() || repeatChanged()) {
        changed.expectedRecurrence = known && { rrule: known.rrule, dtstart: known.dtstart ?? base()?.startsAt };
        // Removing the repetition sends no time nobody changed: the event that stays may have its own.
        if (time.changed() || now.recurrence) {
          changed.startsAt = now.startsAt;
          changed.endsAt = now.endsAt;
          changed.allDay = now.allDay;
        }
      }
      // On another day a series gets the weekday and keeps the last day that the form shows, which the server cannot
      // know. Any other new time moves the series as it repeats.
      if (repeatChanged() || (known && time.firstDay() !== firstDay)) changed.recurrence = now.recurrence;
    } else {
      if (fields.due !== dueOf(item.deadline)) changed.deadline = now.deadline ?? null;
      if (fields.estimate !== item.estimatedDurationMinutes) changed.estimatedDurationMinutes = fields.estimate;
    }
    if (now.assigneeIds) {
      const before = peopleBefore();
      changed.addAssigneeIds = now.assigneeIds.filter((id) => !before.includes(id));
      changed.removeAssigneeIds = before.filter((id) => !now.assigneeIds?.includes(id));
    }
    // The server knows no way to add or remove one tag, so a changed list replaces the one there.
    if (!sameIds(fields.tagIds, tagsBefore())) changed.tagIds = now.tagIds;
    return changed;
  };

  return {
    kind,
    setKind,
    fields,
    setFields,
    people,
    setPeople,
    time,
    repeat,
    setRepeat,
    knownRepeat,
    repeatChanged,
    load,
    dueOf,
    check,
    data,
    textChanged,
    changes,
  };
};

export type ItemDraft = ReturnType<typeof createItemDraft>;
