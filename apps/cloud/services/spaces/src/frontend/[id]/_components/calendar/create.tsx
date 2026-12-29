import { type DateContext, dates } from "@k2b/stdlib";
import type { MenuEntry, ShowToast, TimeCalendarDraft, TimeCalendarTimes } from "@k2b/ui/v2";
import type { SpaceColumn, SpaceItem, SpaceItemTemplate, SpaceTag } from "@/contracts";
import { openDialog } from "../../../lib/open-dialog";
import type { useSpaceMessages } from "../../messages";
import { openTemplateDialog } from "../edit/TemplateDialog";
import { type CreateMenuChoice, createMenuEntries } from "../shared/create-menu";
import { createSpaceItem } from "../shared/editItem";
import ItemForm from "../shared/ItemForm";
import { instantFromLocalDateTime } from "../shared/item-form/date";
import type { ItemFormProps, SpaceSign } from "../shared/item-form/types";
import type { CalendarFilter } from "./filter";
import { deadlineAt } from "./writes";

type Defaults = NonNullable<ItemFormProps["defaults"]>;
type Kind = "event" | "allday" | "task";

/** What a new entry at these times starts with. On a whole day a timed event begins at nine. */
export const defaultsAt = (kind: Kind, times: TimeCalendarTimes, dateConfig?: DateContext): Defaults => {
  if (kind === "task") return { type: "task", deadline: deadlineAt(times, dateConfig) };
  const first = dates.formatDateKey(times.start, dateConfig);
  if (kind === "event" && times.allDay)
    return {
      type: "event",
      allDay: false,
      startsAt: instantFromLocalDateTime(first, "09:00", dateConfig),
      endsAt: instantFromLocalDateTime(first, "10:00", dateConfig),
    };
  if (kind === "allday" && !times.allDay) {
    const start = dates.parseCalendarDate(first, dateConfig);
    return { type: "event", allDay: true, startsAt: start.toISOString(), endsAt: dates.addDays(start, 1, dateConfig).toISOString() };
  }
  return { type: "event", allDay: kind === "allday", startsAt: times.start.toISOString(), endsAt: times.end.toISOString() };
};

/** The ways to make something in the calendar of a Space that need more than its small window: the full form and templates. */
export const createCalendarCreate = (params: {
  space: SpaceSign;
  columns: SpaceColumn[];
  tags: SpaceTag[];
  templates: () => readonly SpaceItemTemplate[];
  filter: () => CalendarFilter;
  dateConfig?: DateContext;
  locale: () => string;
  t: ReturnType<typeof useSpaceMessages>;
  toast: ShowToast;
  /** Where the page's own "New event" creates: the calendar's small window, or `false` when it has none. */
  window: (kind: "event" | "task") => boolean;
  /** The times the calendar would create at. */
  times: () => TimeCalendarTimes;
  refresh: () => Promise<void>;
}) => {
  const { space, dateConfig, t } = params;
  /** Status and tags a new item takes from the filter, so it shows in the calendar it was created in. */
  const fromFilter = () => ({
    tagIds: params.filter().tagIds,
    columnId: params.filter().columnIds.length === 1 ? params.filter().columnIds[0] : undefined,
  });

  let open = false;
  const openForm = async (defaults: Defaults) => {
    if (open) return;
    open = true;
    try {
      // The form stays open until the create answers, so a failure shows in it with the input still there.
      const item = await openDialog<SpaceItem | null>(params.locale(), (close) => (
        <ItemForm
          space={space}
          columns={params.columns}
          tags={params.tags}
          templates={[...params.templates()]}
          defaults={{ ...fromFilter(), ...defaults }}
          onSubmit={async (data, signal) => close(await createSpaceItem(space.id, data, t.createItemFailed, signal))}
          onCancel={() => close(null)}
          dateConfig={dateConfig}
        />
      ));
      if (!item) return;
      params.toast(item.startsAt && item.endsAt ? t.eventCreated : t.taskCreated, { status: "ok" });
      void params.refresh();
    } finally {
      open = false;
    }
  };
  const fromTemplate = (template: SpaceItemTemplate, times = params.times()) =>
    openForm({
      ...defaultsAt(template.kind === "task" ? "task" : template.allDay ? "allday" : "event", times, dateConfig),
      templateId: template.id,
    });

  /** What was sent last and has no answer yet: sent once more, the server knows it and makes no second one. */
  let attempt: { input: string; key: string } | undefined;
  return {
    /** What the calendar's small window sends. */
    draft: async (draft: TimeCalendarDraft) => {
      const { columnId = params.columns[0]?.id ?? "", tagIds } = fromFilter();
      const data = {
        title: draft.title,
        columnId,
        tagIds,
        ...(draft.kind === "task"
          ? { deadline: deadlineAt(draft, dateConfig) }
          : { startsAt: draft.start.toISOString(), endsAt: draft.end.toISOString(), allDay: draft.allDay }),
      };
      const input = JSON.stringify(data);
      const sent = attempt?.input === input ? attempt : { input, key: crypto.randomUUID() };
      attempt = sent;
      const made = await createSpaceItem(space.id, { ...data, requestKey: sent.key }, t.createItemFailed);
      if (attempt === sent) attempt = undefined;
      await params.refresh();
      return { id: made.id };
    },
    /** Goes on in the full form with what was typed. */
    more: (draft: TimeCalendarDraft) =>
      void openForm({
        ...defaultsAt(draft.kind === "task" ? "task" : draft.allDay ? "allday" : "event", draft, dateConfig),
        title: draft.title,
      }),
    /** The head's create menu. */
    choose: (choice: CreateMenuChoice) => {
      if (choice.type === "template") return void fromTemplate(choice.template);
      if (choice.type === "blank") {
        if (!choice.title && params.window(choice.kind)) return;
        return void openForm({ ...defaultsAt(choice.kind, params.times(), dateConfig), title: choice.title });
      }
      void openTemplateDialog({
        spaceId: space.id,
        kind: choice.kind,
        tags: params.tags,
        templates: [...params.templates()],
        dateConfig,
        locale: params.locale(),
      }).then((saved) => {
        if (saved) void params.refresh();
      });
    },
    /** The entries of the menu on free time, after the calendar's own. */
    menu: (times: TimeCalendarTimes): MenuEntry[] => [
      { label: t.newAllDayEvent, icon: "sun", onClick: () => void openForm(defaultsAt("allday", times, dateConfig)) },
      { label: t.newTaskWithDeadline, icon: "checkbox", onClick: () => void openForm(defaultsAt("task", times, dateConfig)) },
      ...createMenuEntries({
        kind: "calendar",
        templates: params.templates(),
        t,
        locale: params.locale(),
        choose: (choice) => choice.type === "template" && void fromTemplate(choice.template, times),
      }).filter((entry) => entry !== "separator" && "title" in entry),
    ],
  };
};
