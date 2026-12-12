import { CloudAvatar } from "@k2b/cloud/account/ui";
import { pwaDrafts } from "@k2b/cloud/browser/pwa-drafts";
import type { DateContext } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { Button, DateTimePicker, Dropdown, type DropdownSearch, IconButton, TextInput, useLocale } from "@k2b/ui";
import { createEffect, createSignal, For, on, onMount, Show } from "solid-js";
import type { ItemTemplateDraft, SpaceItemAssignee, SpaceItemTemplate } from "@/contracts";
import { hexColor } from "@/frontend/lib/color";
import { formatDeadline } from "@/presentation/deadline";
import { DEADLINE_DEFAULT_TIME, deadlinePresets } from "../frontend/[id]/_components/shared/item-form/date";
import { type Outgoing, readTemplateDraft } from "./create";
import { myTasksMessages } from "./messages";
import PeoplePicker from "./PeoplePicker";
import { firstOpenStatus, type QuickAddTarget } from "./QuickAdd";
import type { PwaSpaceChoice } from "./space";

type ComposerProps = {
  userId: string;
  me: SpaceItemAssignee;
  /** The Space the task goes to; undefined while "My tasks" reads the Space just chosen. */
  target?: QuickAddTarget;
  /** In "My tasks": the Spaces a task may go to, with a chip to switch; the task is assigned to the person. */
  spaces?: PwaSpaceChoice[];
  /** The chip's search on the server, when it lists only the first writable Spaces. */
  spaceSearch?: DropdownSearch;
  onSpaceChange?: (shortId: string) => void;
  /** In "My tasks": the Space chosen, and that reading its statuses failed, with a way to try again. */
  targetShortId?: string;
  targetFailed?: boolean;
  onRetryTarget?: () => void;
  template?: SpaceItemTemplate;
  correction?: Outgoing;
  online: boolean;
  dateConfig: DateContext;
  onSubmit: (task: { people: SpaceItemAssignee[]; spaceShortId: string; body: Outgoing["body"] }) => void;
  onClose: () => void;
};

/**
 * The quick add above the keyboard: × to close, the title, and Add; below it what the task gets: its Space in "My
 * tasks", its status (the first open one), when it is due, and who does it. Enter adds the task and keeps the field
 * open for the next; × closes it, and the text stays on the device as a draft. Offline, Add is off and says why.
 */
export default function Composer(props: ComposerProps) {
  const locale = useLocale();
  const t = () => myTasksMessages.resolve([locale()]).t;
  const space = () => props.target?.shortId ?? "mine";
  // The draft stays on the device for this account, as a comment's does, one per Space and one for "My tasks".
  const draftField = () => `spaces.quick-add:${props.spaces ? "mine" : space()}`;
  const correction = props.correction;
  const keep = (text: string) => {
    if (correction) return;
    if (text) pwaDrafts.write(props.userId, draftField(), text);
    else pwaDrafts.remove(props.userId, draftField());
  };
  const [title, setTitle] = createSignal(correction?.title ?? pwaDrafts.read(props.userId, draftField()) ?? "");
  const [statusId, setStatusId] = createSignal<string | undefined>(correction?.statusId);
  const [deadline, setDeadline] = createSignal<string | null>(correction?.body.deadline ?? null);
  const [people, setPeople] = createSignal<SpaceItemAssignee[]>(correction?.people ?? (props.spaces ? [props.me] : []));
  let deadlineEdited = false;
  let peopleEdited = false;
  let request = 0;
  const [draft, setDraft] = createSignal<ItemTemplateDraft | null>(null);
  /** A template fills the task before it may go: `loading` until its draft is here, `failed` with a way to try again. */
  const [templateState, setTemplateState] = createSignal<"none" | "loading" | "failed" | "ready">("none");
  let field: HTMLTextAreaElement | undefined;

  // A new Space starts at its first open status; the person's own choice holds while the Space stays, also when the
  // list reads it again.
  createEffect(
    on(
      () => props.target,
      (target, previous) => {
        if (!target) return;
        const chosen = statusId();
        const kept =
          (previous?.shortId ?? correction?.spaceShortId) === target.shortId &&
          target.statuses.some((entry) => entry.id === chosen && !entry.done);
        if (!kept) setStatusId(firstOpenStatus(target.statuses)?.id);
      },
    ),
  );
  // A template fills what it proposes, as the form on the web does; the title stays the person's.
  createEffect(
    on([() => props.template?.id, () => props.target?.shortId], ([templateId, spaceShortId]) => void fill(templateId, spaceShortId)),
  );
  createEffect(on(title, keep, { defer: true }));

  async function fill(templateId: string | undefined, spaceShortId: string | undefined) {
    const asked = ++request;
    setDraft(null);
    if (!templateId || !spaceShortId) return setTemplateState("none");
    setTemplateState("loading");
    const read = await readTemplateDraft(spaceShortId, templateId, props.dateConfig.timeZone ?? "UTC");
    const template = props.template;
    if (asked !== request || !template || template.id !== templateId || props.target?.shortId !== spaceShortId) return;
    setDraft(read);
    setTemplateState(read ? "ready" : "failed");
    if (!deadlineEdited && read?.item.deadline) setDeadline(read.item.deadline);
    if (!peopleEdited && read) {
      const proposed = template.assignees.filter((person) => read.item.assigneeIds.includes(person.id));
      if (read.item.assignCreator && !proposed.some((person) => person.id === props.me.id)) proposed.push(props.me);
      setPeople(proposed);
    }
  }
  const status = () => props.target?.statuses.find((entry) => entry.id === statusId());
  const templateReady = () => templateState() === "none" || templateState() === "ready";
  const ready = () => Boolean(title().trim() && props.target && statusId() && props.online && templateReady());

  const grow = () => {
    if (!field) return;
    field.style.height = "auto";
    // Up to three lines, then the field scrolls.
    const line = Number.parseFloat(getComputedStyle(field).lineHeight) || 24;
    const padding = field.offsetHeight - field.clientHeight + Number.parseFloat(getComputedStyle(field).paddingTop) * 2;
    field.style.height = `${Math.min(field.scrollHeight, line * 3 + padding)}px`;
  };
  onMount(() => {
    field = document.querySelector<HTMLTextAreaElement>(".spaces-pwa-composer__field textarea") ?? undefined;
    field?.focus();
    grow();
  });

  const submit = () => {
    const target = props.target;
    const column = statusId();
    const text = title().trim();
    if (!target || !column || !text || !props.online || !templateReady()) return;
    const filled = correction?.body ?? draft()?.item;
    props.onSubmit({
      people: people(),
      spaceShortId: target.shortId,
      body: {
        title: text,
        columnId: column,
        requestKey: crypto.randomUUID(),
        ...(deadline() ? { deadline: deadline()! } : {}),
        ...(people().length ? { assigneeIds: people().map((person) => person.id) } : {}),
        ...(filled?.description ? { description: filled.description } : {}),
        ...(filled?.priority ? { priority: filled.priority } : {}),
        ...(filled?.tagIds?.length ? { tagIds: filled.tagIds } : {}),
        ...(filled?.checklist?.length ? { checklist: filled.checklist } : {}),
        ...(filled?.estimatedDurationMinutes ? { estimatedDurationMinutes: filled.estimatedDurationMinutes } : {}),
      },
    });
    if (correction) return props.onClose();
    setTitle("");
    queueMicrotask(grow);
    field?.focus();
  };

  const close = () => {
    keep(title());
    props.onClose();
  };

  const toggle = (person: SpaceItemAssignee, chosen: boolean) => {
    peopleEdited = true;
    setPeople((current) =>
      chosen ? [...current.filter((entry) => entry.id !== person.id), person] : current.filter((entry) => entry.id !== person.id),
    );
  };
  const peopleLabel = () => {
    const chosen = people();
    if (!chosen.length) return t().assignee;
    if (chosen.length === 1 && chosen[0]!.id === props.userId) return t().me;
    return chosen.map((person) => (person.id === props.userId ? t().me : person.displayName.split(" ")[0])).join(", ");
  };
  const template = () => props.template;

  return (
    <div class="spaces-pwa-composer" data-k2b-shell-bottom="keyboard" role="group" aria-label={t().newTask}>
      <Show when={!props.online}>
        <p class="spaces-pwa__offline" role="status">
          <i class="ti ti-wifi-off" aria-hidden="true" />
          {t().offlineCreate}
        </p>
      </Show>
      <Show when={template()}>
        {(chosen) => (
          <p class="spaces-pwa-composer__from" role="status">
            <i class={templateState() === "loading" ? "ti ti-loader-2 k2b-spin" : (chosen().icon ?? "ti ti-template")} aria-hidden="true" />
            {templateState() === "failed" ? t().templateFailed({ name: chosen().name }) : t().fromTemplate({ name: chosen().name })}
            <Show when={templateState() === "failed"}>
              <Button variant="ghost" size="sm" onClick={() => void fill(chosen().id, props.target?.shortId)}>
                {t().retry}
              </Button>
            </Show>
          </p>
        )}
      </Show>
      <Show when={props.targetFailed}>
        <p class="spaces-pwa-composer__from spaces-pwa-composer__failed" role="alert">
          <i class="ti ti-alert-circle" aria-hidden="true" />
          {t().spaceLoadFailed({ space: props.spaces?.find((entry) => entry.shortId === props.targetShortId)?.name ?? "" })}
          <Button variant="ghost" size="sm" onClick={() => props.onRetryTarget?.()}>
            {t().retry}
          </Button>
        </p>
      </Show>
      <div class="spaces-pwa-composer__row">
        <IconButton class="spaces-pwa-composer__close" label={t().closeKeepsDraft} tooltip={false} onClick={close}>
          <i class="ti ti-x" aria-hidden="true" />
        </IconButton>
        <TextInput
          class="spaces-pwa-composer__field"
          aria-label={t().taskTitle}
          placeholder={template() ? t().templatePlaceholder({ name: template()!.name }) : t().whatToDo}
          value={title}
          onValueChange={(value) => {
            setTitle(value);
            grow();
          }}
          multiline
          lines={1}
          maxLength={200}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !isComposingKey(event)) {
              event.preventDefault();
              submit();
            }
            if (event.key === "Escape") close();
          }}
        />
        <IconButton
          class="spaces-pwa-composer__send"
          variant="primary"
          label={t().addTask}
          tooltip={false}
          disabled={!ready()}
          onClick={submit}
        >
          <i class="ti ti-arrow-up" aria-hidden="true" />
        </IconButton>
      </div>
      <div class="spaces-pwa-composer__chips">
        <Show when={props.spaces}>
          {(spaces) => (
            <Dropdown
              phone="sheet"
              variant="touch"
              label={t().spaceChip}
              search={props.spaceSearch}
              items={spaces().map((entry) => ({
                label: entry.name,
                color: entry.color,
                choice: "radio" as const,
                checked: () => entry.shortId === props.target?.shortId,
                action: () => props.onSpaceChange?.(entry.shortId),
              }))}
            >
              <Dropdown.Trigger variant="secondary" size="sm" class="spaces-pwa-composer__chip" data-set="">
                <span
                  class="spaces-pwa__dot"
                  style={{ "background-color": hexColor(props.target?.color) ?? "var(--k2b-text-muted)" }}
                  aria-hidden="true"
                />
                {props.target?.name ?? spaces().find((entry) => entry.shortId === space())?.name ?? t().spaceChip}
                <i class="ti ti-chevron-down" aria-hidden="true" />
              </Dropdown.Trigger>
            </Dropdown>
          )}
        </Show>
        <Dropdown
          phone="sheet"
          variant="touch"
          label={t().status}
          disabled={!props.target}
          items={(props.target?.statuses ?? [])
            .filter((entry) => !entry.done)
            .map((entry) => ({
              label: entry.name,
              color: entry.color,
              choice: "radio" as const,
              checked: () => entry.id === statusId(),
              action: () => setStatusId(entry.id),
            }))}
        >
          <Dropdown.Trigger variant="secondary" size="sm" class="spaces-pwa-composer__chip" disabled={!props.target}>
            <span
              class="spaces-pwa__dot"
              style={{ "background-color": hexColor(status()?.color) ?? "var(--k2b-text-muted)" }}
              aria-hidden="true"
            />
            {status()?.name ?? t().status}
            <i class="ti ti-chevron-down" aria-hidden="true" />
          </Dropdown.Trigger>
        </Dropdown>
        <span class="spaces-pwa-composer__chip spaces-pwa-composer__date" data-set={deadline() ? "" : undefined}>
          <DateTimePicker
            aria-label={t().due}
            appearance="plain"
            placeholder={t().due}
            value={deadline}
            onValueChange={(value) => {
              deadlineEdited = true;
              setDeadline(value);
            }}
            renderValue={(value) => (
              <span class="spaces-pwa-composer__chip-value">
                <i class="ti ti-calendar-due" aria-hidden="true" />
                {formatDeadline(value, props.dateConfig)}
              </span>
            )}
            presets={deadlinePresets(props.dateConfig)}
            optionalTime
            defaultTime={DEADLINE_DEFAULT_TIME}
            dateConfig={props.dateConfig}
            clearable
          />
        </span>
        <Show when={props.target}>
          {(target) => (
            <PeoplePicker
              spaceShortId={target().shortId}
              userId={props.userId}
              me={props.me}
              selected={people()}
              onToggle={toggle}
              label={t().assignee}
              appearance="chip"
              class="spaces-pwa-composer__chip"
            >
              <Show when={people().length} fallback={<i class="ti ti-user-plus" aria-hidden="true" />}>
                <span class="spaces-pwa-space__people" aria-hidden="true">
                  <For each={people().slice(0, 3)}>
                    {(person) => (
                      <CloudAvatar
                        username={person.displayName}
                        userId={person.id}
                        avatarHash={person.avatarHash}
                        kind={person.kind}
                        size="xs"
                      />
                    )}
                  </For>
                </span>
              </Show>
              {peopleLabel()}
            </PeoplePicker>
          )}
        </Show>
        <Show when={correction?.body.checklist?.length ?? draft()?.item.checklist.length}>
          {(count) => (
            <span class="spaces-pwa-composer__note">
              <i class="ti ti-list-check" aria-hidden="true" />
              {t().checklistCount({ count: count() })}
            </span>
          )}
        </Show>
      </div>
    </div>
  );
}
