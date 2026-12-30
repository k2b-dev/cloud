import { MarkdownField } from "@k2b/editor/field";
import { dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Canvas,
  Chip,
  Choice,
  createTypedFields,
  Dialog,
  Field,
  Inline,
  Input,
  phoneQuery,
  SegmentedControl,
  Select,
  Text,
} from "@k2b/ui/v2";
import { batch, createSignal, For, onMount, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { apiClient } from "@/api/client";
import type { SpaceItem, SpaceItemAssignee, UpdateItem } from "@/contracts";
import { repeatSentence, sameRecurrence } from "@/presentation/recurrence";
import { spaceCommandMessages } from "../../../../commands";
import { AlreadyThereError, ChangedMeanwhileError, changedMeanwhile, readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import { assigneeChoice } from "./item-form/assignee-choice";
import { createItemDraft, type ItemText } from "./item-form/draft";
import type { FormDateContext } from "./item-form/event-time";
import { focusMainAction, focusProblem, focusTitle } from "./item-form/focus";
import { ChangedText, FormBody, FormEnd, Pair } from "./item-form/ItemFormParts.port";
import { useItemFormMessages } from "./item-form/messages";
import { OrganizeFields } from "./item-form/OrganizeFields.port";
import { PlanFields } from "./item-form/PlanFields.port";
import { RepeatFields } from "./item-form/RepeatFields.port";
import { repeatDraft, repeatRule, sameRepeat } from "./item-form/repeat";
import { TimeFields } from "./item-form/TimeFields.port";
import { createTemplateChoice } from "./item-form/template-choice";
import { BLANK_TEMPLATE, browserTimeZone, MAX_TEMPLATE_CHIPS } from "./item-form/templates";
import type { DateProposals, FieldErrors, ItemFormData, ItemFormProps } from "./item-form/types";

export type { ItemFormData } from "./item-form/types";

/** What a save replaces only once the person saw what someone else made of it, in the order the server checks it. */
const GUARDED = ["title", "description", "repeat"] as const satisfies readonly (ItemText | "repeat")[];
type Guarded = (typeof GUARDED)[number];
const REFUSED = { TITLE_CONFLICT: "title", DESCRIPTION_CONFLICT: "description", RECURRENCE_CONFLICT: "repeat" } as const;

/**
 * The one dialog that creates and edits a task or an event. A new item chooses its kind; an existing one keeps it.
 * `quickCreate` starts with the few fields a new item needs, "More options" shows the others.
 */
export default function ItemForm(props: ItemFormProps) {
  const spaces = useSpaceMessages();
  const t = useItemFormMessages();
  const locale = useLocale();
  const commands = () => spaceCommandMessages.resolve([locale()]).t;
  const timeZone = props.dateConfig?.timeZone ?? browserTimeZone();
  const dateConfig: FormDateContext = { ...props.dateConfig, locale: props.dateConfig?.locale ?? locale(), timeZone };
  const isNew = !props.item;
  const draft = createItemDraft(props, dateConfig);
  const { fields, setFields, time, repeat, setRepeat, people, setPeople } = draft;
  const templates = createTemplateChoice(props, draft, timeZone);
  const isEvent = () => draft.kind() === "event";
  const [short, setShort] = createSignal(isNew && Boolean(props.quickCreate));

  const [errors, setErrors] = createSignal<FieldErrors>({});
  /** Why the last attempt to save failed; the main action offers another one until the item can be saved. */
  const [failure, setFailure] = createSignal("");
  const [again, setAgain] = createSignal(false);
  /** What an earlier try created already, with other fields. */
  const [made, setMade] = createSignal<AlreadyThereError["item"]>();
  /** A sentence under a field goes as soon as someone changes that field. */
  const correct = (...names: (keyof FieldErrors)[]) => {
    if (names.some((name) => errors()[name])) setErrors({});
  };
  let form: HTMLDivElement | undefined;
  let title: HTMLInputElement | HTMLTextAreaElement | undefined;
  // A person starts with the title. The dialog places its own first focus, for a new item on its kind, so the title takes
  // it afterwards, unless the person went elsewhere by then; on the phone the dialog keeps the keyboard closed.
  onMount(() => {
    if (matchMedia(phoneQuery).matches) return;
    requestAnimationFrame(() => {
      const placed = document.activeElement;
      requestAnimationFrame(() => document.activeElement === placed && focusTitle(title));
    });
  });
  onMount(() => {
    const id = props.defaults?.templateId;
    if (id && templates.offered().some((template) => template.id === id)) void templates.choose(id, true);
  });

  /** The texts a save replaces: those the form opened with, or those its status has named since. */
  const [replaced, setReplaced] = createStore({ title: props.item?.title ?? null, description: props.item?.description ?? null });
  /** What the server refused because someone else changed it. */
  const [refused, setRefused] = createSignal<Guarded>();
  /** How often it did; each time the form reads the item as it is by now. */
  const [refusals, setRefusals] = createSignal(0);
  const itemRead = query.create<number, Pick<SpaceItem, ItemText | "recurrence" | "startsAt"> | null>({
    source: refusals,
    enabled: () => refusals() > 0,
    load: async (_, { abortSignal }) => {
      if (!props.item) return null;
      const response = await apiClient[":id"].items[":itemId"].$get(
        { param: { id: props.space.id, itemId: props.item.id } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readResponseError(response, spaces.loadItemFailed));
      return response.json();
    },
  });
  const current = (text: ItemText) => (itemRead.data() ?? replaced)[text];
  /** How the event repeats by now, or `undefined` while that is what the person's changes start from. */
  const newRepeat = () => {
    const read = itemRead.data();
    if (!read || sameRecurrence(draft.knownRepeat(), read.recurrence, dateConfig)) return undefined;
    const day = dates.formatDateKey(new Date(read.recurrence?.dtstart ?? read.startsAt ?? time.startsAt()), dateConfig);
    const theirs = repeatDraft(read.recurrence, dateConfig);
    return {
      repetition: repeatSentence(repeatRule(theirs), day, locale()),
      replaces: draft.repeatChanged() && !sameRepeat(draft.repeat, theirs, dateConfig),
    };
  };
  /**
   * What the status says about a change by someone else. A text the person did not change is not saved, so nothing
   * replaces it; the repetition also counts for a new time, which moves the whole series.
   */
  const changeState = (part: Guarded) => {
    if (part !== "repeat") return draft.textChanged(part) ? changedMeanwhile(replaced[part], current(part), refused() === part) : undefined;
    if (!isEvent() || !(time.changed() || draft.repeatChanged())) return undefined;
    return newRepeat() ? "named" : refused() === part ? "unread" : undefined;
  };
  /** One at a time: the status names it, and only then may the next save replace it. */
  const changedPart = () => GUARDED.find((part) => changeState(part));
  const changedNotice = (part: Guarded) => {
    if (part === "repeat") {
      const now = newRepeat();
      return now ? spaces.repetitionChangedMeanwhile(now) : spaces.repetitionChangedUnread;
    }
    const named = changeState(part) === "named";
    const words = current(part) ?? "";
    if (part === "title") return named ? spaces.titleChangedMeanwhile({ title: words }) : spaces.titleChangedUnread;
    return named ? spaces.descriptionChangedMeanwhile({ description: words }) : spaces.descriptionChangedUnread;
  };

  const failureText = (words: string) => (
    <Text tone="bad" weight="medium" icon="alert-circle">
      {words}
    </Text>
  );
  /** What stands there from an earlier try opens in a tab of its own, so nothing that was typed here is lost. */
  const failureStatus = () => (
    <>
      {failureText(failure())}
      <Show when={made()}>
        {(item) => (
          <Button variant="text" icon="external-link" onClick={() => void window.open(item().href, "_blank", "noopener")}>
            {spaces.calendarOpenTab}
          </Button>
        )}
      </Show>
    </>
  );
  const failed = (error: Error) =>
    batch(() => {
      // fetch says with a TypeError that no server answered
      setFailure(t.notSaved({ reason: error instanceof TypeError ? t.noConnection : error.message }));
      setAgain(true);
      if (error instanceof AlreadyThereError) setMade(error.item);
      if (!(error instanceof ChangedMeanwhileError)) return;
      setRefused(REFUSED[error.code]);
      setRefusals((count) => count + 1);
    });
  const save = mutation.create({
    mutation: ({ data, changes }: { data: ItemFormData; changes: UpdateItem }, { abortSignal }) =>
      Promise.resolve(props.onSubmit(data, abortSignal, changes)),
    onError: failed,
  });
  let confirming = false;
  const typed = createTypedFields();
  const submit = async () => {
    if (save.loading() || confirming) return;
    // The person read this in the status, so this save may replace it.
    const read = failure() ? changedPart() : undefined;
    const now = itemRead.data();
    if (read === "repeat") {
      if (now) draft.readRepeat(now.recurrence);
    } else if (read && changeState(read) === "named") setReplaced(read, current(read));
    setRefused(undefined);
    setErrors({});
    setFailure("");
    setMade(undefined);
    // A date or time that is none, or a moment without its day or its time, says so at its field.
    if (!typed.check()) {
      setAgain(false);
      return;
    }
    const problem = draft.check();
    setErrors(problem);
    if (Object.keys(problem).length > 0) {
      setAgain(false);
      if (problem.status) setShort(false);
      queueMicrotask(() => focusProblem(form));
      return;
    }
    // A number the browser cannot read says so itself.
    const unreadable = form?.querySelector<HTMLInputElement>("input:invalid");
    if (unreadable) {
      unreadable.reportValidity();
      return;
    }
    const data = draft.data();
    const changes = draft.changes();
    if (changes.title !== undefined) changes.expectedTitle = replaced.title ?? undefined;
    if (changes.description !== undefined) changes.expectedDescription = replaced.description;
    if (props.beforeSubmit) {
      confirming = true;
      try {
        if (!(await props.beforeSubmit(data))) return;
      } catch (error) {
        failed(error instanceof Error ? error : new Error(String(error)));
        return;
      } finally {
        confirming = false;
      }
    }
    focusMainAction(form);
    await save.mutate({ data, changes });
  };

  const peopleSeen: SpaceItemAssignee[] = [];
  const loadPeople = async (search: string, context: { signal: AbortSignal; limit: number }) => {
    const response = await apiClient[":id"]["assignable-users"].$get(
      { param: { id: props.space.id }, query: { search } },
      { init: { signal: context.signal } },
    );
    if (!response.ok) throw new Error(spaces.loadAssigneesFailed);
    const users = await response.json();
    peopleSeen.push(...users);
    return { items: users.slice(0, context.limit).map(assigneeChoice) };
  };
  const pickPeople = (ids: string[]) =>
    setPeople(ids.flatMap((id) => [...people(), ...peopleSeen].find((person) => person.id === id) ?? []));

  const changeTime = (day: string) => {
    correct("start", "end", "until");
    templates.dayChanged(day);
  };
  const changeDue = (due: string) => {
    setFields("due", due);
    templates.dayChanged(due.slice(0, 10));
  };
  const proposals = (): DateProposals | undefined => {
    const proposed = templates.proposals();
    return (
      proposed && {
        ...proposed,
        onPick: (day) => {
          correct("start", "end", "until");
          proposed.onPick(day);
        },
      }
    );
  };
  /** The short form names a deadline only where the item has or is offered one, so none is saved unseen. */
  const showsPlan = () => !isEvent() && (!short() || Boolean(props.defaults?.deadline) || Boolean(proposals()));

  // A Choice keeps the browser's tick on a template the person declined, so it is drawn anew from the form's value.
  const [templateRound, setTemplateRound] = createSignal(1);
  const chooseTemplate = async (id: string) => {
    if (await templates.choose(id)) setErrors({});
    else setTemplateRound((round) => round + 1);
  };
  const templateOptions = () => [
    { value: BLANK_TEMPLATE, label: spaces.blankTemplate },
    ...templates.offered().map((template) => ({ value: template.id, label: template.name })),
  ];
  const showAllFields = () => {
    setShort(false);
    // the button that had the focus is gone: the first choice it brought takes it
    queueMicrotask(() => form?.querySelector<HTMLElement>('[role="combobox"][aria-haspopup]')?.focus({ preventScroll: true }));
  };

  const heading = () => (isNew ? (isEvent() ? spaces.newEvent : spaces.newTask) : isEvent() ? spaces.editEvent : spaces.editItem);
  /** The Space, and in the short form, which shows no status, the column whose "+" the item came from. */
  const place = () => {
    const column = short() && props.defaults?.columnId ? props.columns.find(({ id }) => id === props.defaults?.columnId) : undefined;
    return column ? `${props.space.name} · ${spaces.landsInColumn({ column: column.name })}` : props.space.name;
  };
  return (
    <Dialog
      title={heading()}
      mark={{ icon: isEvent() ? "calendar-event" : "checkbox", color: props.space.color }}
      meta={place()}
      open
      wide
      busy={save.loading()}
      onOpenChange={(open) => !open && props.onCancel()}
      status={
        failure() ? (
          <Show when={changedPart()} fallback={failureStatus()}>
            {(part) => (
              <Canvas label={{ title: spaces.title, description: spaces.description, repeat: t.repeat }[part()]}>
                <ChangedText>{failureText(t.notSaved({ reason: changedNotice(part()) }))}</ChangedText>
              </Canvas>
            )}
          </Show>
        ) : undefined
      }
      foot={
        <>
          <Button onClick={props.onCancel} disabled={save.loading()}>
            {spaces.cancel}
          </Button>
          <Button variant="primary" busy={save.loading()} onClick={() => void submit()}>
            {again() ? spaces.retry : isNew ? (isEvent() ? spaces.createEvent : spaces.createTask) : spaces.save}
          </Button>
        </>
      }
    >
      <Canvas label={heading()}>
        <FormBody ref={(element) => (form = element)} busy={save.loading()}>
          <Show when={fields.references.length > 0}>
            <Field label={commands().linkedSource} name="references">
              <Inline>
                <For each={fields.references}>
                  {(reference) => (
                    <Chip
                      icon="link"
                      remove={{
                        name: t.removeSource({ label: reference.label }),
                        onClick: () => setFields("references", (all) => all.filter((entry) => entry !== reference)),
                      }}
                    >
                      {reference.label}
                    </Chip>
                  )}
                </For>
              </Inline>
            </Field>
          </Show>
          <Show when={isNew}>
            <SegmentedControl
              label={spaces.type}
              wide
              value={draft.kind()}
              options={[
                { value: "task", label: spaces.task, icon: "checkbox" },
                { value: "event", label: spaces.event, icon: "calendar-event" },
              ]}
              onChange={(value) => {
                templates.changeKind(value === "event" ? "event" : "task");
                setErrors({});
              }}
            />
          </Show>
          <Show when={short() && templates.offered().length > 0}>
            <Field label={spaces.template} name="template">
              <Show
                when={templates.offered().length <= MAX_TEMPLATE_CHIPS}
                fallback={<Select value={templates.chosenId()} options={templateOptions()} onChange={(id) => void chooseTemplate(id)} />}
              >
                <Show when={templateRound()} keyed>
                  <Choice
                    name="template"
                    inline
                    value={templates.chosenId()}
                    options={templateOptions()}
                    onChange={(id) => void chooseTemplate(id)}
                  />
                </Show>
              </Show>
            </Field>
          </Show>
          <Field label={spaces.title} name="title" required error={errors().title}>
            <Input
              ref={(element) => (title = element)}
              // a long title wraps and stays readable; it is still one line, so Enter saves and a pasted break is a space
              multiline
              rows={1}
              value={fields.title}
              placeholder={isEvent() ? t.eventTitlePlaceholder : t.taskTitlePlaceholder}
              onInput={(value) => {
                setFields("title", value.replace(/\s*\n\s*/g, " "));
                correct("title");
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || isComposingKey(event)) return;
                event.preventDefault();
                void submit();
              }}
            />
          </Field>
          <Show when={isEvent()}>
            <typed.Fields>
              <TimeFields time={time} timeZone={timeZone} errors={errors()} proposals={proposals()} onChange={changeTime}>
                <Show when={!short() && !props.single}>
                  <RepeatFields
                    value={repeat}
                    day={time.firstDay()}
                    timeZone={timeZone}
                    errors={errors()}
                    onChange={(change) => {
                      correct("until", "count");
                      setRepeat(change);
                    }}
                  />
                </Show>
              </TimeFields>
            </typed.Fields>
            <Show when={!short()}>
              <Pair apart>
                <Field label={spaces.location} name="location">
                  <Input
                    icon="map-pin"
                    value={fields.place}
                    placeholder={t.placePlaceholder}
                    onInput={(value) => setFields("place", value)}
                  />
                </Field>
                <Field label={t.link} name="url" error={errors().link}>
                  <Input
                    icon="link"
                    type="url"
                    value={fields.link}
                    placeholder="https://"
                    onInput={(value) => {
                      setFields("link", value);
                      correct("link");
                    }}
                  />
                </Field>
              </Pair>
            </Show>
          </Show>
          <Field label={spaces.description} name="description">
            <MarkdownField
              label={spaces.description}
              value={fields.description}
              onChange={(value) => setFields("description", value)}
              placeholder={t.descriptionPlaceholder}
              rows={isEvent() ? 3 : 5}
            />
          </Field>
          <Show when={!short() && isNew && !isEvent() && (templates.chosen() || fields.checklist.length > 0)}>
            <Field label={spaces.templateChecklist} name="checklist" hint={spaces.templateChecklistDescription}>
              <Input
                multiline
                value={fields.checklist.join("\n")}
                onInput={(value) =>
                  setFields(
                    "checklist",
                    value
                      .split("\n")
                      .map((line) => line.trim())
                      .filter(Boolean),
                  )
                }
              />
            </Field>
          </Show>
          <Show when={showsPlan()}>
            <typed.Fields>
              <PlanFields
                due={fields.due}
                onDue={changeDue}
                proposals={proposals()}
                timeZone={timeZone}
                estimate={short() ? undefined : { minutes: fields.estimate, onChange: (minutes) => setFields("estimate", minutes) }}
              />
            </typed.Fields>
          </Show>
          <Show
            when={!short()}
            fallback={
              <>
                <Show when={templates.summary()}>
                  <Text type="meta">{templates.summary()}</Text>
                </Show>
                <FormEnd>
                  <Button variant="text" icon="chevron-down" onClick={showAllFields}>
                    {spaces.moreOptions}
                  </Button>
                </FormEnd>
              </>
            }
          >
            <OrganizeFields
              columns={props.columns}
              columnId={fields.columnId}
              onColumn={(id) => {
                setFields("columnId", id);
                correct("status");
              }}
              priority={fields.priority}
              onPriority={(priority) => setFields("priority", priority)}
              tags={props.tags ?? []}
              tagIds={fields.tagIds}
              onTags={(ids) => setFields("tagIds", ids)}
              people={people().map(assigneeChoice)}
              loadPeople={loadPeople}
              onPeople={pickPeople}
              errors={errors()}
              assignMe={
                isNew && (templates.chosen() || fields.assignCreator)
                  ? { on: fields.assignCreator, onChange: (on) => setFields("assignCreator", on) }
                  : undefined
              }
            />
          </Show>
        </FormBody>
      </Canvas>
    </Dialog>
  );
}
