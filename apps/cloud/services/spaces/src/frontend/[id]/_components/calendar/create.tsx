import { type DateContext, dates } from "@k2b/stdlib";
import type { MenuEntry, ShowToast, TimeCalendarDraft, TimeCalendarTimes } from "@k2b/ui/v2";
import type { SpaceColumn, SpaceItem, SpaceItemTemplate, SpaceTag } from "@/contracts";
import { openDialog } from "../../../lib/open-dialog";
import { AlreadyThereError } from "../../../lib/response";
import type { useSpaceMessages } from "../../messages";
import { openTemplateDialog } from "../edit/TemplateDialog";
import { type CreateMenuChoice, createMenuEntries } from "../shared/create-menu";
import { type CreateOnce, createOnce } from "../shared/create-once";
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

  /** What someone creates in the small window, by its draft. It is the same in the full form that goes on with it. */
  const drafts = new Map<string, CreateOnce>();
  const createOf = (draft: TimeCalendarDraft) => {
    const create = drafts.get(draft.id) ?? createOnce(space.id, t);
    drafts.set(draft.id, create);
    return create;
  };

  let open = false;
  const openForm = async (defaults: Defaults, create = createOnce(space.id, t)) => {
    if (open) return;
    open = true;
    let tried = false;
    try {
      // The form stays open until the create answers, so a failure shows in it with the input still there.
      const item = await openDialog<SpaceItem | null>(params.locale(), (close) => (
        <ItemForm
          space={space}
          columns={params.columns}
          tags={params.tags}
          templates={[...params.templates()]}
          defaults={{ ...fromFilter(), ...defaults }}
          onSubmit={async (data, signal) => {
            tried = true;
            close(await create(data, t.createItemFailed, signal));
          }}
          onCancel={() => close(null)}
          dateConfig={dateConfig}
        />
      ));
      if (item) params.toast(item.startsAt && item.endsAt ? t.eventCreated : t.taskCreated, { status: "ok" });
      // A try that failed can have made it as well, and only its answer was lost.
      if (tried) void params.refresh();
    } finally {
      open = false;
    }
  };
  const fromTemplate = (template: SpaceItemTemplate, times = params.times()) =>
    openForm({
      ...defaultsAt(template.kind === "task" ? "task" : template.allDay ? "allday" : "event", times, dateConfig),
      templateId: template.id,
    });

  return {
    /** What the calendar's small window sends. */
    draft: async (draft: TimeCalendarDraft) => {
      const { columnId = params.columns[0]?.id ?? "", tagIds } = fromFilter();
      // Field for field what the full form sends, also what is empty: whoever goes on there and changes nothing tries the same again.
      const data = {
        title: draft.title,
        columnId,
        tagIds: tagIds.length > 0 ? tagIds : undefined,
        recurrence: null,
        ...(draft.kind === "task"
          ? { allDay: false, deadline: deadlineAt(draft, dateConfig) }
          : { startsAt: draft.start.toISOString(), endsAt: draft.end.toISOString(), allDay: draft.allDay }),
      };
      try {
        const { id } = await createOf(draft)(data, t.createItemFailed);
        drafts.delete(draft.id);
        return { id };
      } catch (error) {
        // The small window has only words for it. What was typed there stays, also when the other one opens.
        if (error instanceof AlreadyThereError) {
          const { title, href } = error.item;
          const onClick = () => void window.open(href, "_blank", "noopener");
          params.toast(t.earlierTryInCalendar({ title }), { action: { label: t.calendarOpenTab, onClick } });
        }
        throw error;
      } finally {
        // Also after a failure: the server can have it although its answer was lost.
        await params.refresh();
      }
    },
    /** Goes on in the full form with what was typed. */
    more: (draft: TimeCalendarDraft) =>
      void openForm(
        {
          ...defaultsAt(draft.kind === "task" ? "task" : draft.allDay ? "allday" : "event", draft, dateConfig),
          title: draft.title,
        },
        createOf(draft),
      ),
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
