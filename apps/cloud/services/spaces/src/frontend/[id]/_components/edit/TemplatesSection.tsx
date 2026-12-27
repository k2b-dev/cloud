import type { DateContext } from "@k2b/stdlib";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Check,
  Choice,
  confirm,
  Dialog,
  Empty,
  Field,
  Illustration,
  Input,
  Menu,
  Notice,
  Row,
  Select,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type {
  CreateItemTemplate,
  ItemTemplateKind,
  Priority,
  SpaceItemAssignee,
  SpaceItemTemplate,
  SpaceTag,
  TemplateDateRule,
  TemplateWeekday,
  UpdateItemTemplate,
} from "@/contracts";
import { describeTemplateDateRule, formatTemplateDate, proposeTemplateDates } from "@/presentation/item-templates";
import { weekdayOptions } from "@/presentation/recurrence";
import { useSpaceMessages } from "../../messages";
import { templateIcon } from "../shared/create-menu";
import { assigneeChoice } from "../shared/item-form/assignee-choice";
import { priorityChoices, tagChoices } from "../shared/item-form/options";
import { browserTimeZone } from "../shared/item-form/templates";
import { PortSection } from "./settings-port";
import { readErrorMessage } from "./utils";

export type TemplateValue = Omit<CreateItemTemplate, "kind"> & { kind: ItemTemplateKind };
type Editing = { kind: ItemTemplateKind; template?: SpaceItemTemplate };

/** A few icons that fit most templates; the kind's default comes first. */
const ICONS: Record<ItemTemplateKind, readonly string[]> = {
  task: ["ti ti-checkbox", "ti ti-report", "ti ti-package", "ti ti-alert-triangle", "ti ti-truck", "ti ti-users", "ti ti-receipt"],
  event: ["ti ti-calendar-event", "ti ti-users", "ti ti-coffee", "ti ti-truck", "ti ti-presentation", "ti ti-phone", "ti ti-video"],
};

/** What a new template proposes, such as a text in its title that a placeholder could replace. */
export type TemplateSuggestions = {
  /**
   * Text in the title that names one week or date, such as "KW 44", and what would make it fit every one, such as
   * "KW {{week}}"; the template only suggests it, the person decides.
   */
  title?: { text: string; replacement: string; token: "week" | "date" };
  /** The weekday the item was due on, offered as a weekdays rule. */
  weekday?: TemplateWeekday;
  /** Shows what a template made from an item leaves out, and who dropped out for lack of access. */
  fromItem?: { dropped: string[] };
};

const WEEKDAYS = "template-weekdays";

/** Whether a template has this name already; a Space keeps each name once per kind, in any case of its letters. */
export const sameTemplateName = (template: Pick<SpaceItemTemplate, "kind" | "name">, kind: ItemTemplateKind, name: string) =>
  template.kind === kind && template.name.trim().toLowerCase() === name.trim().toLowerCase();

/** Quarter hours for the time Select; an empty choice keeps the default time. */
/** Minutes typed into a number field; empty or not a positive number is none. */
const minutes = (value: string): number | null => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const TIMES = Array.from(
  { length: 96 },
  (_, index) => `${String(Math.floor(index / 4)).padStart(2, "0")}:${String((index % 4) * 15).padStart(2, "0")}`,
);

export function TemplateForm(props: {
  spaceId: string;
  kind: ItemTemplateKind;
  /** The template being edited; without it the form creates one. */
  initial?: SpaceItemTemplate;
  /** Values a new template starts with, such as those of an item saved as a template. */
  draft?: Omit<SpaceItemTemplate, "id" | "spaceId" | "createdAt" | "updatedAt">;
  suggestions?: TemplateSuggestions;
  tags: SpaceTag[];
  timeZone: string;
  loading: boolean;
  mutation?: import("@k2b/ui/v2").ButtonMutation;
  /** A save error that keeps the input, such as a lost connection; the button then offers to try again. */
  saveError?: string;
  /** The name is taken; the field says so and stays editable. */
  nameTaken?: boolean;
  onNameInput?: () => void;
  /** The dialog's title, such as "New task template" or "Save as template". */
  title: string;
  /** From the create menu or an item, the dialog points to the settings, where templates are managed. */
  variant?: "settings" | "dialog";
  onCancel: () => void;
  onSave: (value: TemplateValue) => void;
}) {
  const t = useSpaceMessages();
  const locale = useLocale();
  const initial = props.initial ?? props.draft;
  const isEvent = props.kind === "event";
  const [name, setName] = createSignal(initial?.name ?? "");
  const [icon, setIcon] = createSignal<string>(initial?.icon ?? ICONS[props.kind][0]!);
  const iconOptions = () =>
    [...new Set([...(initial?.icon ? [initial.icon] : []), ...ICONS[props.kind]])].map((value) => ({
      value,
      label: value.replace(/^ti ti-/, "").replaceAll("-", " "),
      icon: value,
    }));
  const [title, setTitle] = createSignal(initial?.title ?? "");
  const [description, setDescription] = createSignal(initial?.description ?? "");
  const [priority, setPriority] = createSignal<string>(initial?.priority ?? "");
  const [tagIds, setTagIds] = createSignal(initial?.tags.map((tag) => tag.id) ?? []);
  const [assignees, setAssignees] = createSignal<SpaceItemAssignee[]>(initial?.assignees ?? []);
  const [assignCreator, setAssignCreator] = createSignal(initial?.assignCreator ?? false);
  const [checklist, setChecklist] = createSignal((initial?.checklist ?? []).join("\n"));
  const [estimate, setEstimate] = createSignal<number | null>(initial?.estimatedDurationMinutes ?? null);
  const [location, setLocation] = createSignal(initial?.location ?? "");
  const [url, setUrl] = createSignal(initial?.url ?? "");
  const [allDay, setAllDay] = createSignal(initial?.allDay ?? false);
  const [duration, setDuration] = createSignal<number | null>(initial?.durationMinutes ?? null);
  const [timeOfDay, setTimeOfDay] = createSignal<string | null>(initial?.timeOfDay ?? null);
  const [ruleType, setRuleType] = createSignal<TemplateDateRule["type"]>(initial?.dateRule.type ?? "none");
  const [weekdays, setWeekdays] = createSignal<TemplateWeekday[]>(initial?.dateRule.type === "weekdays" ? initial.dateRule.weekdays : []);
  const [offsetDays, setOffsetDays] = createSignal<number | null>(initial?.dateRule.type === "offset" ? initial.dateRule.days : 1);
  /** What a save refused, at its field, which takes the focus so that it is in view. */
  const [error, setError] = createSignal<{ at: "name" | "weekdays" | "url"; text: string }>();
  const fields: { name?: HTMLElement; url?: HTMLElement } = {};
  const errorAt = (at: "name" | "weekdays" | "url") => (error()?.at === at ? error()?.text : undefined);
  const refuse = (at: "name" | "weekdays" | "url", text: string) => {
    setError({ at, text });
    const field = at === "weekdays" ? document.getElementById(WEEKDAYS)?.querySelector<HTMLElement>("input") : fields[at];
    field?.focus();
  };
  createEffect(() => {
    if (props.nameTaken) fields.name?.focus();
  });
  const suggested = props.suggestions?.title;
  /** `offered` until the person answers, then whether the placeholder replaced the text. */
  const [titleSuggestion, setTitleSuggestion] = createSignal<"offered" | "replaced" | "kept">("offered");
  const replaceInTitle = () => {
    if (!suggested) return;
    setTitle((value) => value.replace(suggested.text, suggested.replacement));
    setTitleSuggestion("replaced");
  };
  const undoTitle = () => {
    if (!suggested) return;
    setTitle((value) => value.replace(suggested.replacement, suggested.text));
    setTitleSuggestion("kept");
  };
  const suggestedWeekday = props.suggestions?.weekday;
  const [weekdayTaken, setWeekdayTaken] = createSignal(false);
  const weekdayName = () =>
    suggestedWeekday ? (weekdayOptions({ locale: locale() }).find((day) => day.id === suggestedWeekday)?.fullLabel ?? "") : "";
  const takeWeekday = () => {
    if (!suggestedWeekday) return;
    setRuleType("weekdays");
    setWeekdays([suggestedWeekday]);
    setError(undefined);
    setWeekdayTaken(true);
  };
  /** The text field a placeholder button writes into: the one focused last. */
  let placeholderTarget: "title" | "description" = "title";

  const dateRule = (): TemplateDateRule =>
    ruleType() === "weekdays"
      ? { type: "weekdays", weekdays: weekdays() }
      : ruleType() === "offset"
        ? { type: "offset", days: offsetDays() ?? 0 }
        : { type: "none" };
  /** The next dates a rule proposes, at the time chosen now. */
  const proposals = (rule: TemplateDateRule) => {
    if (rule.type === "weekdays" && rule.weekdays.length === 0) return t.chooseWeekday;
    const timing = { kind: props.kind, allDay: isEvent && allDay(), timeOfDay: timeOfDay(), dateRule: rule };
    const dates = proposeTemplateDates(timing, { now: new Date(), timeZone: props.timeZone });
    return dates.length ? t.nextProposals({ dates: dates.map((date) => formatTemplateDate(date, locale())).join(", ") }) : t.noProposals;
  };
  const insertPlaceholder = (name: string) => {
    const token = `{{${name}}}`;
    if (placeholderTarget === "description") setDescription((value) => (value ? `${value} ${token}` : token));
    else setTitle((value) => (value ? `${value} ${token}` : token));
  };
  /** Keeps the order in which the days were chosen, as the template stores it. */
  const chooseWeekdays = (days: readonly string[]) => {
    setError(undefined);
    setWeekdays((current) => [
      ...current.filter((day) => days.includes(day)),
      ...weekdayOptions({ locale: locale() }).flatMap(({ id }) => (days.includes(id) && !current.includes(id) ? [id] : [])),
    ]);
  };

  const submit = () => {
    setError(undefined);
    if (!name().trim()) return refuse("name", t.nameRequired);
    if (ruleType() === "weekdays" && weekdays().length === 0) return refuse("weekdays", t.chooseWeekday);
    if (isEvent && url().trim()) {
      try {
        new URL(url().trim());
      } catch {
        return refuse("url", t.validEventUrl);
      }
    }
    props.onSave({
      kind: props.kind,
      name: name().trim(),
      icon: icon(),
      title: title(),
      description: description().trim() || null,
      priority: (priority() || null) as Priority | null,
      tagIds: tagIds(),
      assigneeIds: assignees().map((assignee) => assignee.id),
      assignCreator: assignCreator(),
      checklist: isEvent
        ? []
        : checklist()
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
      estimatedDurationMinutes: isEvent ? null : estimate(),
      location: isEvent ? location().trim() || null : null,
      url: isEvent ? url().trim() || null : null,
      allDay: isEvent && allDay(),
      durationMinutes: isEvent && !allDay() ? duration() : null,
      timeOfDay: isEvent && allDay() ? null : timeOfDay(),
      dateRule: dateRule(),
    });
  };

  const loadPeople = async (search: string, context: { signal: AbortSignal; limit: number }) => {
    const response = await apiClient[":id"]["assignable-users"].$get(
      { param: { id: props.spaceId }, query: { search } },
      { init: { signal: context.signal } },
    );
    if (!response.ok) throw new Error(await readErrorMessage(response, t.loadAssigneesFailed));
    const users = await response.json();
    peopleSeen.push(...users);
    return { items: users.slice(0, context.limit).map(assigneeChoice) };
  };
  /** People the lookup offered, so a pick keeps the name and kind the template stores. */
  const peopleSeen: SpaceItemAssignee[] = [];
  const pickPeople = (ids: string[]) =>
    setAssignees(
      ids.flatMap((id) => {
        const known = assignees().find((person) => person.id === id) ?? peopleSeen.find((person) => person.id === id);
        return known ? [known] : [];
      }),
    );

  return (
    <Dialog
      title={props.title}
      wide
      open
      onOpenChange={(open) => !open && props.onCancel()}
      status={props.saveError ? <Text tone="bad">{props.saveError}</Text> : undefined}
      foot={
        <>
          <Button onClick={props.onCancel} disabled={props.loading}>
            {t.cancel}
          </Button>
          <Button
            variant="primary"
            busy={props.mutation ? undefined : props.loading}
            mutation={props.mutation}
            failed={false}
            action={submit}
          >
            {props.saveError ? t.retry : props.initial ? t.save : props.variant === "dialog" ? t.saveTemplate : t.createTemplate}
          </Button>
        </>
      }
    >
      <Field
        label={t.templateName}
        name="template-name"
        hint={t.templateNameDescription}
        error={props.nameTaken ? t.templateNameTaken : errorAt("name")}
        required
      >
        <Input
          ref={(element) => {
            fields.name = element;
          }}
          value={name()}
          onInput={(value) => {
            setName(value);
            setError(undefined);
            props.onNameInput?.();
          }}
        />
      </Field>
      <Field label={t.templateIcon} name="template-icon">
        <Select value={icon()} options={iconOptions().map((option) => ({ value: option.value, label: option.label }))} onChange={setIcon} />
      </Field>
      <Field label={t.title} name="template-title" hint={t.templateTitleDescription} optional={t.optional}>
        <Input
          value={title()}
          placeholder={isEvent ? t.eventTitle : t.titlePlaceholder}
          onInput={(value) => {
            setTitle(value);
            placeholderTarget = "title";
          }}
        />
      </Field>
      <Show when={suggested}>
        {(found) => (
          <Notice
            tone="ai"
            icon="sparkles"
            actions={
              titleSuggestion() === "offered"
                ? [{ label: t.templateSuggestReplace, onClick: replaceInTitle }]
                : titleSuggestion() === "replaced"
                  ? [{ label: t.templateSuggestUndo, onClick: undoTitle }]
                  : undefined
            }
          >
            {titleSuggestion() === "offered"
              ? found().token === "week"
                ? t.templateSuggestWeek({ text: found().text })
                : t.templateSuggestDate({ text: found().text })
              : titleSuggestion() === "replaced"
                ? t.templateSuggestReplaced
                : t.templateSuggestKept({ text: found().text })}
          </Notice>
        )}
      </Show>
      <Field label={t.description} name="template-description" optional={t.optional}>
        <Input
          multiline
          value={description()}
          onInput={(value) => {
            setDescription(value);
            placeholderTarget = "description";
          }}
        />
      </Field>
      <Bar
        start={<Text type="meta">{t.insertPlaceholder}</Text>}
        end={
          <For
            each={[
              { name: "date", label: t.placeholderDate },
              { name: "weekday", label: t.placeholderWeekday },
              { name: "week", label: t.placeholderWeek },
            ]}
          >
            {(placeholder) => (
              <Button variant="text" title={`{{${placeholder.name}}}`} onClick={() => insertPlaceholder(placeholder.name)}>
                {placeholder.label}
              </Button>
            )}
          </For>
        }
      />
      <Field label={t.templateDates} name="template-dates" hint={t.templateDatesDescription}>
        <Choice
          name="template-dates"
          cards
          value={ruleType()}
          options={[
            { value: "none", label: t.dateRuleNone, meta: t.dateRuleNoneMeta },
            { value: "weekdays", label: t.dateRuleWeekdays, meta: t.dateRuleWeekdaysMeta },
            { value: "offset", label: t.dateRuleOffset, meta: t.dateRuleOffsetMeta },
          ]}
          onChange={(value) => {
            const next = (["none", "weekdays", "offset"] as const).find((entry) => entry === value);
            if (!next) return;
            setError(undefined);
            setRuleType(next);
          }}
        />
      </Field>
      <Show when={suggestedWeekday && weekdayName()}>
        <Notice tone="ai" icon="sparkles" actions={weekdayTaken() ? undefined : [{ label: t.templateSuggestYes, onClick: takeWeekday }]}>
          {weekdayTaken() ? t.templateSuggestWeekdayDone({ day: weekdayName() }) : t.templateSuggestWeekday({ day: weekdayName() })}
        </Notice>
      </Show>
      <Field.Swap
        shown={ruleType()}
        versions={{
          none: <Text type="meta">{proposals({ type: "none" })}</Text>,
          weekdays: (
            <Field
              label={t.dateRuleWeekdays}
              name="template-weekdays"
              hint={proposals({ type: "weekdays", weekdays: weekdays() })}
              error={errorAt("weekdays")}
            >
              <Choice
                id={WEEKDAYS}
                name="template-weekdays"
                multiple
                inline
                wide
                value={weekdays()}
                options={weekdayOptions({ locale: locale() }).map((day) => ({ value: day.id, label: day.fullLabel, short: day.label }))}
                onChange={chooseWeekdays}
              />
            </Field>
          ),
          offset: (
            <>
              <Field label={t.offsetDays} name="template-offset" hint={t.offsetDaysDescription}>
                <Input
                  type="number"
                  min={0}
                  max={365}
                  value={offsetDays() === null ? "" : String(offsetDays())}
                  onInput={(value) => setOffsetDays(value === "" ? null : Math.max(0, Math.min(365, Number.parseInt(value, 10) || 0)))}
                />
              </Field>
              <Text type="meta">{proposals({ type: "offset", days: offsetDays() ?? 0 })}</Text>
            </>
          ),
        }}
      />
      <Show when={isEvent}>
        <Check switch label={t.allDayEvent} checked={allDay()} onChange={setAllDay} />
      </Show>
      <Field.Row>
        <Show when={!(isEvent && allDay())}>
          <Field
            label={isEvent ? t.startTime : t.dueTime}
            name="template-time"
            hint={isEvent ? t.timeDescriptionEvent : t.timeDescriptionTask}
          >
            <Select
              value={timeOfDay() ?? ""}
              options={[{ value: "", label: t.noTime }, ...TIMES.map((time) => ({ value: time, label: time }))]}
              onChange={(value) => setTimeOfDay(value || null)}
            />
          </Field>
        </Show>
        <Show when={isEvent && !allDay()}>
          <Field label={t.durationMinutes} name="template-duration" hint={t.durationDescription} optional="min">
            <Input
              type="number"
              min={1}
              value={duration() === null ? "" : String(duration())}
              onInput={(value) => setDuration(minutes(value))}
            />
          </Field>
        </Show>
        <Show when={!isEvent}>
          <Field label={t.estimatedDuration} name="template-estimate" optional="min">
            <Input
              type="number"
              min={1}
              value={estimate() === null ? "" : String(estimate())}
              onInput={(value) => setEstimate(minutes(value))}
            />
          </Field>
        </Show>
      </Field.Row>
      <Show when={isEvent}>
        <Field.Row>
          <Field label={t.location} name="template-location" optional={t.optional}>
            <Input value={location()} onInput={setLocation} />
          </Field>
          <Field label={t.url} name="template-url" optional={t.optional} error={errorAt("url")}>
            <Input
              type="url"
              ref={(element) => {
                fields.url = element;
              }}
              value={url()}
              placeholder="https://"
              onInput={(value) => {
                setError(undefined);
                setUrl(value);
              }}
            />
          </Field>
        </Field.Row>
      </Show>
      <Show when={!isEvent}>
        <Field label={t.templateChecklist} name="template-checklist" hint={t.templateChecklistDescription} optional={t.optional}>
          <Input multiline value={checklist()} onInput={setChecklist} />
        </Field>
      </Show>
      <Field label={t.priority} name="template-priority" optional={t.optional}>
        <Select value={priority()} options={priorityChoices(locale())} onChange={setPriority} />
      </Field>
      <Show when={props.tags.length > 0}>
        <Field label={t.tags} name="template-tags" optional={t.optional}>
          <Select
            multiple
            search
            placeholder={t.findTag}
            noResults={t.noTagFound}
            value={tagIds()}
            options={tagChoices(props.tags)}
            onChange={setTagIds}
          />
        </Field>
      </Show>
      <Field label={t.assignees} name="template-assignees" optional={t.optional}>
        <Select
          multiple
          placeholder={t.findPerson}
          noResults={t.nobodyFound}
          value={assignees().map((person) => person.id)}
          known={assignees().map(assigneeChoice)}
          load={loadPeople}
          onChange={pickPeople}
        />
      </Field>
      <Check switch label={t.assignMe} checked={assignCreator()} onChange={setAssignCreator} />
      <Text type="meta">{t.assignMeDescription}</Text>
      <Show when={props.suggestions?.fromItem}>
        {(fromItem) => (
          <Notice tone="note">
            {fromItem().dropped.length
              ? `${t.templateNotCopied} ${t.templateAssigneesDropped({ names: fromItem().dropped.join(", ") })}`
              : t.templateNotCopied}
          </Notice>
        )}
      </Show>
      <Show when={props.variant === "dialog"}>
        <Text type="meta">{t.templateManageInSettings}</Text>
      </Show>
    </Dialog>
  );
}

/** Settings tab for the task and event templates of a Space; everyone who writes may change them. */
export function TemplatesSection(props: {
  spaceId: string;
  templates: SpaceItemTemplate[];
  tags: SpaceTag[];
  dateConfig?: DateContext;
  onWorkspaceChange?: () => void;
  onSettingsChange?: () => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const t = useSpaceMessages();
  const toast = useToast();
  const locale = useLocale();
  const [editing, setEditing] = createSignal<Editing | null>(null);
  createEffect(() => props.onDirtyChange(editing() !== null));
  onCleanup(() => props.onDirtyChange(false));

  const reconcile = () => {
    props.onWorkspaceChange?.();
    void props.onSettingsChange?.().catch((error) => toast(error.message, { status: "bad" }));
  };

  /** What the last save refused; the form stays open with it. */
  const [saveError, setSaveError] = createSignal<string>();
  const [nameTaken, setNameTaken] = createSignal(false);
  const edit = (next: Editing | null) => {
    setSaveError(undefined);
    setNameTaken(false);
    setEditing(next);
  };
  /** Whether another template got the name: the server answers 409 for a taken name and for a full list. */
  const taken = async (id: string | undefined, value: TemplateValue) => {
    const response = await apiClient[":id"].templates.$get({ param: { id: props.spaceId }, query: { kind: value.kind } }).catch(() => null);
    return !!response?.ok && (await response.json()).some((other) => other.id !== id && sameTemplateName(other, value.kind, value.name));
  };
  const refused = async (
    response: Pick<Response, "status" | "json"> | null,
    id: string | undefined,
    value: TemplateValue,
  ): Promise<never> => {
    if (response?.status === 409 && (await taken(id, value))) setNameTaken(true);
    throw new Error(response ? await readErrorMessage(response, t.templateSaveFailed) : t.templateSaveFailed);
  };

  const saveMutation = mutations.create<SpaceItemTemplate, { id?: string; value: TemplateValue }>({
    mutation: async ({ id, value }) => {
      setSaveError(undefined);
      if (id) {
        const { kind: _kind, ...changes } = value;
        const response = await apiClient[":id"].templates[":templateId"]
          .$patch({ param: { id: props.spaceId, templateId: id }, json: changes satisfies UpdateItemTemplate })
          .catch(() => null);
        return response?.ok ? response.json() : refused(response, id, value);
      }
      const response = await apiClient[":id"].templates.$post({ param: { id: props.spaceId }, json: value }).catch(() => null);
      return response?.ok ? response.json() : refused(response, undefined, value);
    },
    onSuccess: () => {
      edit(null);
      reconcile();
    },
    onError: (error) => {
      if (!nameTaken()) setSaveError(error.message);
    },
  });

  const deleteMutation = mutations.create<string, SpaceItemTemplate>({
    mutation: async (template) => {
      const response = await apiClient[":id"].templates[":templateId"].$delete({
        param: { id: props.spaceId, templateId: template.id },
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, t.deleteTemplateFailed));
      return template.id;
    },
    onSuccess: (id) => {
      if (editing()?.template?.id === id) edit(null);
      reconcile();
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  let deletePromptPending = false;
  const deleteTemplate = async (template: SpaceItemTemplate) => {
    if (deletePromptPending || deleteMutation.loading()) return;
    deletePromptPending = true;
    try {
      const confirmed = await confirm({
        title: t.deleteTemplate,
        description: t.deleteTemplateConfirm({ name: template.name }),
        confirm: t.delete,
        danger: true,
      });
      if (confirmed) void deleteMutation.mutate(template);
    } finally {
      deletePromptPending = false;
    }
  };

  const collection = (kind: ItemTemplateKind) => {
    const list = () => props.templates.filter((template) => template.kind === kind);
    return (
      <PortSection
        id={kind === "task" ? "templates" : undefined}
        title={kind === "task" ? t.taskTemplates : t.eventTemplates}
        description={kind === "task" ? t.taskTemplatesDescription : t.eventTemplatesDescription}
        count={list().length}
        action={{
          icon: "plus",
          disabled: editing() !== null,
          onClick: () => edit({ kind }),
          label: kind === "task" ? t.newTaskTemplate : t.newEventTemplate,
        }}
      >
        <Show
          when={list().length > 0}
          fallback={
            <Empty illustration={<Illustration name="welcome" />} text={kind === "task" ? t.noTaskTemplates : t.noEventTemplates} />
          }
        >
          <For each={list()}>
            {(template) => (
              <Row
                icon={templateIcon(template).replace(/^ti\s+ti-/, "")}
                lines={[template.name, describeTemplateDateRule(template, locale())]}
                onOpen={editing() === null ? () => edit({ kind, template }) : undefined}
                end={
                  <Menu
                    label={t.moreActionsFor({ label: template.name })}
                    items={[
                      {
                        label: t.editTemplate,
                        icon: "pencil",
                        disabled: editing() !== null,
                        onClick: () => edit({ kind, template }),
                      },
                      {
                        label: t.deleteTemplate,
                        icon: "trash",
                        danger: true,
                        disabled: deleteMutation.loading(),
                        onClick: () => void deleteTemplate(template),
                      },
                    ]}
                  />
                }
              />
            )}
          </For>
        </Show>
      </PortSection>
    );
  };

  return (
    <>
      {collection("task")}
      {collection("event")}
      <Show when={editing()} keyed>
        {(current) => (
          <TemplateForm
            title={current.template ? t.editTemplate : current.kind === "task" ? t.newTaskTemplate : t.newEventTemplate}
            spaceId={props.spaceId}
            kind={current.kind}
            initial={current.template}
            tags={props.tags}
            timeZone={props.dateConfig?.timeZone ?? browserTimeZone()}
            loading={saveMutation.loading()}
            saveError={saveError()}
            nameTaken={nameTaken()}
            onNameInput={() => setNameTaken(false)}
            onCancel={() => edit(null)}
            onSave={(value) => void saveMutation.mutate({ id: current.template?.id, value })}
          />
        )}
      </Show>
    </>
  );
}
