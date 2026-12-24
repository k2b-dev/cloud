import { useLocale } from "@k2b/ui";
import { confirm } from "@k2b/ui/v2";
import { createMemo, createSignal } from "solid-js";
import {
  defaultTemplateDate,
  describeTemplateDateRule,
  draftFromTemplate,
  formatTemplateDate,
  localNow,
  proposeTemplateDates,
  templateSchedule,
  templateText,
} from "@/presentation/item-templates";
import { useSpaceMessages } from "../../../messages";
import type { ItemDraft } from "./draft";
import { priorityOptions } from "./options";
import { BLANK_TEMPLATE, templateDraftSource } from "./templates";
import type { DateProposals, ItemFormProps, ItemType } from "./types";

/** The templates of a new item: which one is chosen, what it fills into the draft, and the days it proposes. */
export const createTemplateChoice = (props: ItemFormProps, draft: ItemDraft, timeZone: string) => {
  const t = useSpaceMessages();
  const locale = useLocale();
  const { kind, fields, setFields, time } = draft;
  const defaults = props.defaults;
  const offered = createMemo(() => (props.item ? [] : (props.templates ?? []).filter((template) => template.kind === kind())));
  const [chosenId, setChosenId] = createSignal(BLANK_TEMPLATE);
  const chosen = () => offered().find((template) => template.id === chosenId());
  const days = createMemo(() => {
    const template = chosen();
    return template ? proposeTemplateDates(template, { now: new Date(), timeZone }) : [];
  });
  /** An event starts out at the next full hour; until a person sets its time, a template may give it its own. */
  let ownTime = Boolean(defaults?.startsAt);
  /**
   * Title and description as the template filled them; anything else counts as the person's own input, including a title
   * the quick create passed on.
   */
  let applied = { title: defaults?.title ? "" : fields.title, description: fields.description };
  const ownInput = () => fields.title.trim() !== applied.title.trim() || fields.description.trim() !== applied.description.trim();

  /** Fills the template's text for `day`; without one for the day the item has, or today. */
  const fillText = (day: string) => {
    const template = chosen();
    if (!template) return;
    const itemDay = template.kind === "event" ? time.firstDay() : fields.due.slice(0, 10);
    applied = templateText(template, { date: day || itemDay || localNow(new Date(), timeZone).date, locale: locale() });
    setFields(applied);
  };
  /** Untouched text of a template follows the item's day, whichever way it changed. */
  const follow = (day: string) => {
    if (!ownInput()) fillText(day);
  };
  const applySchedule = (day: string | null) => {
    const template = chosen();
    if (!template) return;
    const schedule = templateSchedule(templateDraftSource(template), day, timeZone);
    if (template.kind === "task") setFields("due", draft.dueOf(schedule.deadline));
    else if (schedule.startsAt && schedule.endsAt)
      time.replace({ startsAt: schedule.startsAt, endsAt: schedule.endsAt, allDay: template.allDay });
  };
  /** What a template brought beyond its text goes with it; the tags the opener gave stay. */
  const dropRest = () => {
    setFields({
      priority: "",
      tagIds: [...(defaults?.tagIds ?? [])],
      assignCreator: false,
      checklist: [],
      estimate: null,
      place: "",
      link: "",
      ...(kind() === "task" ? { due: "" } : {}),
    });
    draft.setPeople([]);
  };
  const leave = () => {
    applied = { title: "", description: "" };
    setFields(applied);
    dropRest();
  };

  /** Resolves to false when the person keeps what they wrote. `opening`: the item was opened with this template. */
  const choose = async (id: string, opening = false): Promise<boolean> => {
    if (id === chosenId()) return true;
    if (
      !opening &&
      ownInput() &&
      !(await confirm({ title: t.replaceInputTitle, description: t.replaceInputQuestion, confirm: t.replaceInput }))
    )
      return false;
    setChosenId(id);
    const template = chosen();
    if (!template) {
      leave();
      return true;
    }
    // An item opened from a calendar selection keeps its time; the proposals stay one press away.
    const keepsDay = template.kind === "event" ? Boolean(defaults?.startsAt) : Boolean(defaults?.deadline);
    const fallback = template.kind === "event" && !ownTime ? defaultTemplateDate(template, { now: new Date(), timeZone }) : null;
    const day = keepsDay ? null : (days()[0] ?? fallback);
    const filled = draftFromTemplate(templateDraftSource(template), { date: day, timeZone, locale: locale() });
    fillText(day ?? "");
    setFields({
      // A title the opener carried, such as one typed in the calendar's quick create, stays.
      ...(opening && defaults?.title ? { title: defaults.title } : {}),
      priority: filled.priority ?? "",
      // Tags the opener gave, such as a calendar filter's, stay beside the template's, so the item shows where it was made.
      tagIds: opening ? [...new Set([...(defaults?.tagIds ?? []), ...filled.tagIds])] : filled.tagIds,
      assignCreator: filled.assignCreator,
      checklist: filled.checklist,
      estimate: filled.estimatedDurationMinutes ?? null,
      place: filled.location ?? "",
      link: filled.url ?? "",
    });
    draft.setPeople(template.assignees);
    if (day || (template.kind === "task" && !keepsDay)) applySchedule(day);
    return true;
  };

  /** Templates belong to one kind: the text a person entered stays, what only the template brought goes. */
  const changeKind = (next: ItemType) => {
    if (next === kind()) return;
    if (chosenId() !== BLANK_TEMPLATE) {
      dropRest();
      setChosenId(BLANK_TEMPLATE);
    }
    draft.setKind(next);
  };

  /** The days the chosen template proposes, as quick values under the date. */
  const proposals = (): DateProposals | undefined => {
    const template = chosen();
    if (!template || days().length === 0) return undefined;
    return {
      options: days().map((day) => ({ value: day, label: formatTemplateDate(day, locale()) })),
      hint: t.templateProposal({ rule: describeTemplateDateRule(template, locale()) }),
      onPick: (day) => {
        applySchedule(day);
        follow(day);
      },
    };
  };
  /** What the template brings beyond the fields the short form shows. */
  const summary = (): string => {
    const template = chosen();
    if (!template) return "";
    const priority = template.priority ? priorityOptions(locale()).find((option) => option.id === template.priority)?.label : undefined;
    const event = template.kind === "event";
    const parts = [
      ...(!event && fields.checklist.length > 0 ? [t.checklistCount({ count: fields.checklist.length })] : []),
      ...template.tags.map((tag) => tag.name),
      ...(priority ? [priority] : []),
      ...template.assignees.map((assignee) => assignee.displayName),
      ...(fields.assignCreator ? [t.you] : []),
      ...(event && template.location ? [template.location] : []),
      ...(event && !template.allDay && template.durationMinutes ? [t.minutesShort({ count: template.durationMinutes })] : []),
    ];
    return parts.length > 0 ? `${t.fromTemplate} ${parts.join(" · ")}` : "";
  };

  return {
    offered,
    chosenId,
    chosen,
    choose,
    changeKind,
    proposals,
    summary,
    /** A person set the item's day themselves, "" for none. */
    dayChanged: (day: string) => {
      ownTime = true;
      follow(day);
    },
  };
};
