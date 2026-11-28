import { cloudAvatarImage } from "@k2b/cloud/account/ui";
import { IconInput, LocaleProvider } from "@k2b/ui";
import { Button, confirm, Dialog, Field, Input, List, Notice, Row, Text } from "@k2b/ui/v2";
import { createEffect, createSignal, For, type JSX, on, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import type { z } from "zod";
import { chatMessages } from "../../messages";
import type { MemberSchema } from "../../service/contracts";
import { createDetailsForm, type DetailsProps } from "../ChatDetailsDialog";
import { createLeave, type LeaveProps } from "../LeaveChatDialog";
import { createMessageMutation, type Props as MessageMutationProps } from "../MessageMutationDialog";
import { createThreadForm, type ThreadDialogProps } from "../ThreadDialog";
import type { Thread } from "../threads";

// Chat's dialogs on v2, loaded on demand by `chat-v2-dialogs.tsx`. Each one's state and request are v1's
// (`create…` in the v1 dialog's module), so both frames save the same way. While a dialog saves, Escape, a press
// outside and the close button wait for it.

type Member = z.infer<typeof MemberSchema>;

/** What every v2 dialog view takes: whether it shows, and how it closes with or without a result. */
type Shown<T> = { open: boolean; close: (value?: T) => void };

/**
 * Shows a dialog until it closes and resolves with what it closed with. The dialog closes first, so focus returns to
 * what opened it, and leaves the page after.
 */
const show = <P, T>(locale: string, View: (props: P & Shown<T>) => JSX.Element, props: P): Promise<T | undefined> =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    host.className = "k2-ui";
    host.style.display = "contents";
    document.body.append(host);
    const [open, setOpen] = createSignal(true);
    let stop = () => {};
    const close = (value?: T) => {
      if (!open()) return;
      setOpen(false);
      resolve(value);
      // the closing dialog keeps its part until it has gone; a second at most
      let frames = 60;
      const leave = () => {
        if (frames-- > 0 && host.querySelector('[data-k2-part="Dialog"]')) return void requestAnimationFrame(leave);
        stop();
        host.remove();
      };
      requestAnimationFrame(leave);
    };
    stop = render(
      () => (
        <LocaleProvider locale={locale}>
          <View {...props} open={open()} close={close} />
        </LocaleProvider>
      ),
      host,
    );
  });

export const openThreadDialog = (props: ThreadDialogProps) => show(props.locale, ThreadDialogV2, props);
export const openChatDetailsDialog = (props: DetailsProps) => show(props.locale, ChatDetailsDialogV2, props);
export const openLeaveChatDialog = (props: LeaveProps) => show(props.locale, LeaveDialogV2, props);

/** Editing opens its dialog; deleting asks v2's question first, and a refusal or a lost answer then offers a retry. */
export const openMessageMutationDialog = async (props: MessageMutationProps) => {
  if (props.operation === "edit") return show(props.locale, MessageEditDialogV2, props);
  const t = chatMessages.resolve([props.locale]).t;
  if (!(await confirm({ title: t.deleteMessage, description: t.deleteMessageHint, confirm: t.deleteMessage, cancel: t.cancel }))) return;
  return show(props.locale, MessageDeleteV2, props);
};

/** Enter in a one-line field saves, as v1's form did. */
const enterSaves = (save: () => void) => (event: KeyboardEvent) => {
  if (event.key !== "Enter" || event.isComposing) return;
  event.preventDefault();
  save();
};

/** Creates a thread with a name and an optional line, or renames one; a taken name shows at once. */
export function ThreadDialogV2(props: ThreadDialogProps & Shown<Thread>): JSX.Element {
  const form = createThreadForm(props);
  const t = form.t;
  const ready = () => !form.busy() && Boolean(form.name().trim()) && !form.duplicate() && !form.unchanged();
  const save = () => {
    if (ready()) void form.save();
  };
  return (
    <Dialog
      title={props.thread ? t().renameThread : t().newThreadTitle({ title: props.title })}
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !form.busy()) props.close();
      }}
      foot={
        <>
          <Button disabled={form.busy()} onClick={() => props.close()}>
            {t().cancel}
          </Button>
          <Button variant="primary" busy={form.busy()} disabled={!ready() && !form.busy()} onClick={save}>
            {form.failed() ? t().retry : props.thread ? t().rename : t().create}
          </Button>
        </>
      }
    >
      <Text>{props.thread ? t().renameIntro : t().newThreadIntro({ count: props.memberCount })}</Text>
      <Field
        label={t().threadName}
        error={form.duplicate() ? t().threadNameExists({ name: form.name().trim(), title: props.title }) : undefined}
      >
        <Input
          icon="hash"
          placeholder={t().threadNamePlaceholder}
          maxLength={80}
          value={form.name()}
          disabled={form.busy()}
          onKeyDown={enterSaves(save)}
          onInput={(value) => {
            form.setName(value);
            form.setFailed(false);
          }}
        />
      </Field>
      <Field label={t().threadDescription} hint={t().threadDescriptionHint}>
        <Input
          placeholder={t().threadDescriptionPlaceholder}
          maxLength={80}
          value={form.description()}
          disabled={form.busy()}
          onKeyDown={enterSaves(save)}
          onInput={(value) => {
            form.setDescription(value);
            form.setFailed(false);
          }}
        />
      </Field>
      <Show when={form.failed()}>
        <Notice tone="bad">{props.thread ? t().renameThreadFailed : t().createThreadFailed}</Notice>
      </Show>
    </Dialog>
  );
}

/** Edits a message's text; a lost answer retries the same attempt, and a refused one says why. */
export function MessageEditDialogV2(props: MessageMutationProps & Shown<void>): JSX.Element {
  const mutation = createMessageMutation({ ...props, close: () => props.close() });
  const t = mutation.t;
  return (
    <Dialog
      title={t().editMessage}
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !mutation.busy()) props.close();
      }}
      foot={
        <>
          <Button disabled={mutation.busy()} onClick={() => props.close()}>
            {t().cancel}
          </Button>
          <Show when={!mutation.blocked()}>
            <Button
              variant="primary"
              busy={mutation.busy()}
              disabled={!mutation.busy() && (mutation.body() === props.body || mutation.body().trim() === "")}
              onClick={() => void mutation.save()}
            >
              {mutation.error() ? t().retry : t().saveMessage}
            </Button>
          </Show>
        </>
      }
    >
      <Field label={t().messageBody}>
        <Input
          multiline
          maxLength={20_000}
          value={mutation.body()}
          onInput={mutation.setBody}
          disabled={mutation.busy() || mutation.blocked() || mutation.sent()}
        />
      </Field>
      <Show when={mutation.error()}>
        <Notice tone="bad">{mutation.error()}</Notice>
      </Show>
    </Dialog>
  );
}

/**
 * Deletes a message once v2's question was answered yes: nothing shows while it goes out. Only a refusal or a lost
 * answer opens the dialog, with the reason and a retry of the same attempt.
 */
export function MessageDeleteV2(props: MessageMutationProps & Shown<void>): JSX.Element {
  const mutation = createMessageMutation({ ...props, close: () => props.close() });
  const t = mutation.t;
  onMount(() => void mutation.save());
  return (
    <Dialog
      title={t().deleteMessage}
      open={props.open && Boolean(mutation.error())}
      onOpenChange={(open) => {
        if (!open && !mutation.busy()) props.close();
      }}
      foot={
        <>
          <Button disabled={mutation.busy()} onClick={() => props.close()}>
            {t().cancel}
          </Button>
          <Show when={!mutation.blocked()}>
            <Button variant="primary" busy={mutation.busy()} onClick={() => void mutation.save()}>
              {t().retry}
            </Button>
          </Show>
        </>
      }
    >
      <Notice tone="bad">{mutation.error()}</Notice>
    </Dialog>
  );
}

/** Writers change a chat's name, symbol and purpose; each change shows as a line in the chat. */
export function ChatDetailsDialogV2(props: DetailsProps & Shown<void>): JSX.Element {
  const form = createDetailsForm({ ...props, close: () => props.close() });
  const t = form.t;
  const save = () => {
    if (!form.busy()) void form.save();
  };
  return (
    <Dialog
      title={t().chatDetails}
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !form.busy()) props.close();
      }}
      foot={
        <>
          <Button disabled={form.busy()} onClick={() => props.close()}>
            {t().cancel}
          </Button>
          <Button variant="primary" busy={form.busy()} onClick={save}>
            {t().save}
          </Button>
        </>
      }
    >
      <Field label={t().name} hint={t().optionalName}>
        <Input maxLength={80} value={form.name()} disabled={form.busy()} onKeyDown={enterSaves(save)} onInput={form.setName} />
      </Field>
      <Field label={t().icon}>
        {/* k2b-ui gap: IconInput (G). v1's picker holds the slot until v2 has one. */}
        <IconInput aria-label={t().icon} value={form.icon} onValueChange={(icon) => form.setIcon(icon ?? "")} disabled={form.busy()} />
      </Field>
      <Field label={t().purpose}>
        <Input multiline maxLength={300} value={form.purpose()} disabled={form.busy()} onInput={form.setPurpose} />
      </Field>
      <Show when={form.error()}>
        <Notice tone="bad">{form.error()}</Notice>
      </Show>
    </Dialog>
  );
}

/**
 * Leaving asks v2's plain question. Only the last manager sees the dialog: they choose who manages the chat after
 * them from a search of the members who can (direct people and standalone agents), or learn that nobody can. A
 * refusal also opens it, with the reason; when someone made the viewer the last manager meanwhile, with the choice.
 */
export function LeaveDialogV2(props: LeaveProps & Shown<boolean>): JSX.Element {
  const leave = createLeave(props);
  const t = leave.t;
  const description = () => (props.conversation.channel ? t().leaveChannelDescription : t().leaveChatDescription);
  // The dialog shows once the check says a choice or a reason is needed; until then only the question asks.
  const [form, setForm] = createSignal(false);
  createEffect(
    on(leave.checking, (checking) => {
      if (checking || form()) return;
      if (leave.needsSuccessor() || leave.alone() || leave.page.error) return setForm(true);
      void confirm({ title: t().leaveChatTitle, description: description(), confirm: t().leaveChat, cancel: t().cancel }).then((yes) =>
        yes ? leave.leave() : props.close(),
      );
    }),
  );
  createEffect(() => {
    if (leave.error()) setForm(true);
  });
  const [query, setQuery] = createSignal("");
  const [found, setFound] = createSignal<readonly Member[]>([]);
  let request = 0;
  const search = async (text: string) => {
    setQuery(text);
    const mine = ++request;
    const page = await props.store.members(props.conversation.id, { q: text.trim().slice(0, 100) }).catch(() => null);
    if (mine === request && page) setFound(page.items.filter(leave.canSucceed));
  };
  createEffect(
    on(
      () => leave.needsSuccessor() && !leave.alone(),
      (choosing) => {
        if (choosing) void search(query());
      },
    ),
  );
  return (
    <Dialog
      title={t().leaveChatTitle}
      open={props.open && form()}
      onOpenChange={(open) => {
        if (!open && !leave.busy()) props.close();
      }}
      foot={
        <>
          <Button disabled={leave.busy()} onClick={() => props.close()}>
            {t().cancel}
          </Button>
          <Button variant="primary" busy={leave.busy()} disabled={leave.blocked() && !leave.busy()} onClick={() => void leave.leave()}>
            {t().leaveChat}
          </Button>
        </>
      }
    >
      <Text>{description()}</Text>
      <Show when={leave.page.error}>
        <Notice tone="bad" actions={[{ label: t().retry, onClick: () => void leave.refetch() }]}>
          {t().membersFailed}
        </Notice>
      </Show>
      <Show when={leave.alone()}>
        <Notice tone="warn">{t().cannotLeaveAlone}</Notice>
      </Show>
      <Show when={leave.needsSuccessor() && !leave.alone()}>
        <Text>{t().chooseSuccessor}</Text>
        <Field label={t().successor}>
          <Input
            type="search"
            icon="search"
            maxLength={100}
            placeholder={t().searchMembers}
            value={query()}
            disabled={leave.busy()}
            onInput={(text) => void search(text)}
          />
        </Field>
        <List label={t().successor}>
          <For each={found()}>
            {(member) => (
              <Row
                avatar={{
                  name: member.displayName,
                  image: cloudAvatarImage({
                    kind: member.principal.type === "service_account" ? "service_account" : "user",
                    userId: member.principal.type === "user" ? member.principal.userId : undefined,
                    avatarHash: member.avatarHash,
                  }),
                }}
                lines={[member.displayName]}
                current={leave.successor()?.accessId === member.accessId}
                onOpen={() => leave.setSuccessor(member)}
              />
            )}
          </For>
        </List>
        <Show when={leave.successor()}>{(chosen) => <Text type="meta">{t().successorChosen({ name: chosen().displayName })}</Text>}</Show>
      </Show>
      <Show when={leave.error()}>
        <Notice tone="bad">{leave.error()}</Notice>
      </Show>
    </Dialog>
  );
}
