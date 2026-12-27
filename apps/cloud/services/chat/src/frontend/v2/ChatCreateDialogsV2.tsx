import { type PickedPrincipal, PrincipalPicker } from "@k2b/cloud/access/v2";
import { cloudAvatarImage } from "@k2b/cloud/account/ui";
import { isComposingKey } from "@k2b/stdlib/browser";
import { Button, Choice, Dialog, Field, Input, List, Menu, type MenuEntry, Notice, Row, Text, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { MEMBER_PAGE_SIZE, type MemberPrincipal } from "../../service/contracts";
import { type AddPeopleProps, createAddPeople, DISCOVERABLE_FROM, QUIET_FROM } from "../AddPeopleDialog";
import { createChannelForm, type EditProps } from "../ChannelDialogs";
import { useChatMessages } from "../chat-dialog";
import { listTime } from "../chat-format";
import {
  accountKindLabel,
  type ChosenMember,
  chatAccountFilter,
  type MemberPickerProps,
  MemberSearch,
  removeChosen,
} from "../MemberPicker";
import { createNewChat, type NewChatProps } from "../NewChatDialog";
import { chatV2Messages } from "./chat-v2-messages";
import { type Shown, show } from "./chat-v2-show";

// New chat, Add people and a channel's audience on v2, loaded on demand with Chat's other v2 dialogs. Each one's state
// and requests are v1's (`create…` in the v1 dialog's module), so both frames create and add the same way.

export const openNewChatDialog = (props: NewChatProps) => show(props.locale, NewConversationDialogV2, props);
export const openAddPeopleDialog = (props: AddPeopleProps) => show(props.locale, AddPeopleDialogV2, props);
export const openChannelDialog = (props: EditProps) => show(props.locale, ChannelDialogV2, props);

/** Enter in a one-line field saves, as v1's form did. */
const enterSaves = (save: () => void) => (event: KeyboardEvent) => {
  if (event.key !== "Enter" || isComposingKey(event)) return;
  event.preventDefault();
  save();
};

/** A chosen person or account with their picture, a group with its sign. */
const chosenFace = (member: ChosenMember) =>
  member.principal.type === "group"
    ? { icon: "users-group" }
    : {
        avatar: {
          name: member.displayName,
          image: cloudAvatarImage({
            kind: member.principal.type === "service_account" ? "service_account" : "user",
            userId: member.principal.type === "user" ? member.principal.userId : undefined,
          }),
        },
      };

/** A principal a chat can take: a person, a group or a service account (no audience such as everyone signed in). */
const isMember = (principal: PickedPrincipal["principal"]): principal is MemberPrincipal =>
  principal.type === "user" || principal.type === "group" || principal.type === "service_account";

/**
 * The people and groups of a new chat or an addition. A full account picks them with the platform's v2 picker (chips,
 * and "Add" that searches the directory); a chat takes one page of new entries per request.
 */
function MembersV2(props: MemberPickerProps): JSX.Element {
  const t = useChatMessages();
  const picked = (): PickedPrincipal[] =>
    props.chosen.map((member) => ({
      principal: member.principal,
      display: { displayName: member.displayName, ...(member.serviceAccountKind ? { serviceAccountKind: member.serviceAccountKind } : {}) },
    }));
  return (
    <Show
      when={props.guest}
      fallback={
        <Field label={t().people}>
          <PrincipalPicker
            label={t().people}
            value={picked()}
            onChange={(value) =>
              props.onChange(
                value
                  .flatMap(({ principal, display }) =>
                    isMember(principal)
                      ? [
                          {
                            principal,
                            displayName: display.displayName,
                            ...(display.serviceAccountKind ? { serviceAccountKind: display.serviceAccountKind } : {}),
                          },
                        ]
                      : [],
                  )
                  .slice(0, MEMBER_PAGE_SIZE),
              )
            }
            existing={[...props.excluded]}
            allowServiceAccounts
            serviceAccountFilter={chatAccountFilter(props.conversationId)}
            allowAuthenticated={false}
            disabled={props.disabled}
          />
        </Field>
      }
    >
      <GuestMembersV2 {...props} />
    </Show>
  );
}

/** A guest chooses among the people they already share a chat with; they cannot search the directory or add groups. */
function GuestMembersV2(props: MemberPickerProps): JSX.Element {
  const t = useChatMessages();
  let field: HTMLDivElement | undefined;
  return (
    <>
      <Field label={t().people}>
        {/* k2b-ui gap: a v2 search over a list the app gives (a guest's people); the v1 search holds the slot. */}
        <MemberSearch {...props} ref={(element) => (field = element)} />
      </Field>
      <Show when={props.chosen.length > 0}>
        <List label={t().chosenPeople}>
          <For each={props.chosen}>
            {(member) => (
              <Row
                {...chosenFace(member)}
                lines={[member.displayName, member.serviceAccountKind ? accountKindLabel(t, member.serviceAccountKind) : ""]}
                end={
                  <Button
                    danger={false /* takes a name off a list that is only being made */}
                    variant="ghost"
                    icon="x"
                    label={t().removeName({ name: member.displayName })}
                    disabled={props.disabled}
                    onClick={() => removeChosen(props, member, field)}
                  />
                }
              />
            )}
          </For>
        </List>
      </Show>
    </>
  );
}

/**
 * New chat: a chat with chosen people, or a channel that people find and join. A chat with exactly the same people
 * may exist: then its rows come first, the most recently active on top, and opening one is the main action.
 */
export function NewConversationDialogV2(props: NewChatProps & Shown<string>): JSX.Element {
  const t = useChatMessages();
  const locale = useLocale();
  const v2t = () => chatV2Messages.resolve([locale()]).t;
  const [kind, setKind] = createSignal<"chat" | "channel">("chat");
  // Each form keeps its state while it shows; switching starts the other one fresh, as v1's switch does.
  const chat = createMemo(() => (kind() === "chat" ? createNewChat(props) : undefined));
  const channel = createMemo(() => (kind() === "channel" ? createChannelForm({ ...props, close: props.close }) : undefined));
  const busy = () => chat()?.busy() || channel()?.busy() || false;
  const now = new Date();
  return (
    <Dialog
      title={t().newChat}
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !busy()) props.close();
      }}
      foot={
        <>
          <Show when={chat()}>{(form) => <NewChatFoot form={form()} />}</Show>
          <Show when={channel()}>{(form) => <ChannelFoot form={form()} creating />}</Show>
        </>
      }
    >
      <Show when={!chat()?.matches()}>
        <Choice
          name="kind"
          label={v2t().newKind}
          value={kind()}
          disabled={busy()}
          options={[
            { value: "chat", label: t().chatChoice },
            { value: "channel", label: t().channelChoice },
          ]}
          onChange={(value) => {
            if (value === "chat" || value === "channel") setKind(value);
          }}
        />
      </Show>
      <Show when={chat()}>
        {(form) => (
          <Show
            when={form().matches()}
            fallback={
              <>
                <MembersV2
                  guest={props.guest}
                  chosen={form().chosen()}
                  excluded={[{ type: "user", userId: props.viewerId }]}
                  people={props.store.people}
                  disabled={form().busy() || !!form().intent.pending()}
                  onChange={form().setChosen}
                />
                <Show when={form().chosen().length === 0}>
                  <Text type="meta">{t().selfChatHint}</Text>
                </Show>
                <Field label={t().name} hint={t().optionalName}>
                  <Input
                    maxLength={80}
                    value={form().name()}
                    disabled={form().busy() || !!form().intent.pending()}
                    onKeyDown={enterSaves(() => void form().create(false))}
                    onInput={form().setName}
                  />
                </Field>
              </>
            }
          >
            {(found) => (
              <>
                <Text>{found().length === 1 ? t().existingChat : t().existingChats}</Text>
                <List label={t().existingChatsLabel}>
                  <For each={found()}>
                    {(match) => (
                      <Row
                        avatar={{ name: match.title }}
                        lines={[match.title, match.archived ? t().archived : ""]}
                        time={listTime(match.lastActivityAt, now, { ...props.dateConfig, locale: locale() })}
                        onOpen={() => {
                          if (!form().busy() && !form().intent.pending()) props.close(match.id);
                        }}
                      />
                    )}
                  </For>
                </List>
              </>
            )}
          </Show>
        )}
      </Show>
      <Show when={channel()}>{(form) => <ChannelFieldsV2 form={form()} guest={props.guest} />}</Show>
      <Show when={chat()?.contactConflict()}>
        <Notice tone="bad">{t().createContactConflict}</Notice>
      </Show>
      <Show when={chat()?.intent.pending() && !chat()?.busy() && !chat()?.contactConflict()}>
        <Notice tone="warn">{t().createRecovery}</Notice>
      </Show>
      <Show when={chat()?.error()}>
        <Notice tone="bad">{chat()?.error()}</Notice>
      </Show>
    </Dialog>
  );

  function NewChatFoot(foot: { form: ReturnType<typeof createNewChat> }) {
    const form = foot.form;
    return (
      <Show
        when={form.matches()}
        fallback={
          <>
            <Button disabled={form.busy()} onClick={form.cancel}>
              {form.contactConflict() ? t().close : t().cancel}
            </Button>
            <Button variant="primary" busy={form.busy()} disabled={form.contactConflict()} onClick={() => void form.create(false)}>
              {form.intent.pending() && !form.contactConflict() ? t().retry : t().startChat}
            </Button>
          </>
        }
      >
        {(found) => (
          <>
            <Show
              when={!form.intent.pending()}
              fallback={
                <Button disabled={form.busy()} onClick={form.cancel}>
                  {t().cancel}
                </Button>
              }
            >
              <Button disabled={form.busy()} onClick={form.back}>
                {t().back}
              </Button>
            </Show>
            <Button busy={form.busy()} onClick={() => void form.create(true)}>
              {form.intent.pending() ? t().retry : t().createAnyway}
            </Button>
            {/* The most recently active match is the one the person most likely means. */}
            <Button variant="primary" disabled={form.busy() || !!form.intent.pending()} onClick={() => props.close(found()[0]?.id)}>
              {t().openExisting}
            </Button>
          </>
        )}
      </Show>
    );
  }
}

/**
 * Only managers open this dialog, and the server decides again. Every change of the choice asks the server who would
 * join, so the line under the people says what adding does. An unnamed chat can get a name, or become a new chat
 * without the history when one page holds every entry.
 */
export function AddPeopleDialogV2(props: AddPeopleProps & Shown<string>): JSX.Element {
  const form = createAddPeople(props);
  const t = form.t;
  const save = () => void form.add();
  return (
    <Dialog
      title={t().addPeople}
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !form.busy()) props.close();
      }}
      foot={
        <>
          <Button disabled={form.busy()} onClick={form.cancel}>
            {t().cancel}
          </Button>
          <Show when={form.intent.pending() || (!form.added() && form.freshMembers())}>
            <Button disabled={form.busy() || (!form.intent.pending() && !form.ready())} onClick={() => void form.startFresh()}>
              {form.intent.pending() ? t().retry : t().startWithoutHistory}
            </Button>
          </Show>
          <Button variant="primary" busy={form.busy()} disabled={!form.busy() && (!!form.intent.pending() || !form.ready())} onClick={save}>
            {form.added() ? t().saveName : t().add}
          </Button>
        </>
      }
    >
      <MembersV2
        guest={props.guest}
        chosen={form.chosen()}
        excluded={[{ type: "user", userId: props.viewerId }]}
        people={props.store.people}
        conversationId={props.conversation.id}
        disabled={form.busy() || form.added() || !!form.intent.pending()}
        onChange={form.setChosen}
      />
      <Show when={form.chosen().length > 0}>
        {/* The last answer stays while the next one loads, so the words change in place. */}
        <Show
          when={form.previewError()}
          fallback={
            <Show when={form.preview()} fallback={<Text type="meta">{t().previewLoading}</Text>}>
              {(answer) => {
                const before = () => answer().memberCount - answer().joining;
                return (
                  <>
                    <Text>{answer().joining > 0 ? t().joining({ count: answer().joining }) : t().alreadyMembers}</Text>
                    <Show when={before() < QUIET_FROM && answer().memberCount >= QUIET_FROM}>
                      <Text type="meta">{t().quietChat}</Text>
                    </Show>
                    <Show when={answer().throughGroups >= DISCOVERABLE_FROM}>
                      <Text type="meta">{t().discoverableSuggestion}</Text>
                    </Show>
                  </>
                );
              }}
            </Show>
          }
        >
          <Notice tone="bad" actions={[{ label: t().retry, onClick: form.retryPreview }]}>
            {form.previewError()}
          </Notice>
        </Show>
      </Show>
      <Show when={form.unnamed()}>
        <Field label={t().name} hint={t().unnamedChat}>
          <Input
            maxLength={80}
            value={form.name()}
            disabled={form.busy() || !!form.intent.pending()}
            onKeyDown={enterSaves(save)}
            onInput={form.setName}
          />
        </Field>
      </Show>
      <Show when={form.intent.pending() && !form.busy()}>
        <Notice tone="warn">{t().createRecovery}</Notice>
      </Show>
      <Show when={form.error()}>
        <Notice tone="bad">{form.error()}</Notice>
      </Show>
    </Dialog>
  );
}

/** A channel's discoverability: who finds it, at which level they join, and how many accounts that is. */
export function ChannelDialogV2(props: EditProps & Shown<string>): JSX.Element {
  const form = createChannelForm(props);
  const t = form.t;
  return (
    <Dialog
      title={props.conversation ? t().discoverySettings : t().newChannel}
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !form.busy()) props.close();
      }}
      foot={<ChannelFoot form={form} creating={!props.conversation} />}
    >
      <ChannelFieldsV2 form={form} guest={props.guest} />
    </Dialog>
  );
}

type ChannelForm = ReturnType<typeof createChannelForm>;

function ChannelFoot(props: { form: ChannelForm; creating: boolean }): JSX.Element {
  const form = props.form;
  const t = form.t;
  return (
    <>
      <Button disabled={form.busy()} onClick={form.cancel}>
        {t().cancel}
      </Button>
      <Button variant="primary" busy={form.busy()} disabled={!form.busy() && !form.canSave()} onClick={() => void form.save()}>
        {props.creating ? (form.recovering() ? t().retry : t().newChannel) : t().save}
      </Button>
    </>
  );
}

function ChannelFieldsV2(props: { form: ChannelForm; guest: boolean }): JSX.Element {
  const form = props.form;
  const t = form.t;
  const permissionLabel = (level: "read" | "write") => (level === "read" ? t().permissionRead : t().permissionWrite);
  // The group search: a field and the groups found for it, ten at most.
  const [query, setQuery] = createSignal("");
  const [groups, setGroups] = createSignal<readonly { id: string; name: string }[]>([]);
  const [searchFailed, setSearchFailed] = createSignal(false);
  let search: AbortController | undefined;
  const find = async (text: string) => {
    setQuery(text);
    search?.abort();
    const mine = new AbortController();
    search = mine;
    try {
      const found = await form.findGroups(text, mine.signal);
      if (search === mine) {
        setGroups(found);
        setSearchFailed(false);
      }
    } catch {
      if (search === mine && !mine.signal.aborted) setSearchFailed(true);
    }
  };
  const entryMenu = (entry: ReturnType<ChannelForm["entries"]>[number]): readonly MenuEntry[] => [
    {
      title: t().joiningPermission,
      choice: entry.permission,
      onChoose: (value: string) => {
        if (value === "read" || value === "write") form.setEntryPermission(entry, value);
      },
      items: (["read", "write"] as const).map((level) => ({ label: permissionLabel(level), value: level, disabled: form.locked() })),
    },
    "separator",
    {
      label: t().removeName({ name: entry.displayName }),
      icon: "x",
      danger: true,
      disabled: form.locked(),
      onClick: () => form.removeEntry(entry),
    },
  ];
  return (
    <>
      <Field label={t().name}>
        <Input
          maxLength={80}
          value={form.name()}
          disabled={form.locked()}
          onKeyDown={enterSaves(() => void form.save())}
          onInput={form.setName}
        />
      </Field>
      <Field label={t().purpose}>
        <Input
          maxLength={300}
          value={form.purpose()}
          disabled={form.locked()}
          onKeyDown={enterSaves(() => void form.save())}
          onInput={form.setPurpose}
        />
      </Field>
      <Notice tone="note" icon="history">
        {t().discoveryHistory}
      </Notice>
      <Show when={!form.intent?.pending() && form.options.loading}>
        <Text type="meta">{t().loadingChats}</Text>
      </Show>
      <Show when={!form.intent?.pending() && form.options.error}>
        <Notice tone="bad" actions={[{ label: t().retry, onClick: () => void form.refetch() }]}>
          {t().requestFailed}
        </Notice>
      </Show>
      <Show when={form.intent?.pending() || (!form.options.loading && !form.options.error)}>
        <Show when={form.disabledAudience()}>
          <Notice tone="warn">
            {t().authenticatedDiscoveryDisabled} {t().removeDisabledAudience}
          </Notice>
        </Show>
        <Show when={!form.recovering()}>
          <Choice
            name="permission"
            label={t().joiningPermission}
            value={form.permission()}
            disabled={form.locked()}
            options={(["read", "write"] as const).map((level) => ({ value: level, label: permissionLabel(level) }))}
            onChange={(value) => {
              if (value === "read" || value === "write") form.setPermission(value);
            }}
          />
          <Show when={!props.guest}>
            <Field label={t().findGroup}>
              <Input
                type="search"
                icon="search"
                maxLength={100}
                value={query()}
                disabled={form.locked()}
                onInput={(text) => void find(text)}
              />
            </Field>
            <Show when={searchFailed()}>
              <Notice tone="bad" actions={[{ label: t().retry, onClick: () => void find(query()) }]}>
                {t().requestFailed}
              </Notice>
            </Show>
            <Show when={query().trim().length >= 2 && groups().length > 0}>
              <List label={t().findGroup}>
                <For each={groups()}>
                  {(group) => (
                    <Row
                      icon="users-group"
                      lines={[group.name]}
                      action={{
                        label: t().add,
                        icon: "plus",
                        disabled: form.locked(),
                        onClick: () => {
                          form.choose({ type: "group", groupId: group.id }, group.name);
                          void find(query());
                        },
                      }}
                    />
                  )}
                </For>
              </List>
            </Show>
          </Show>
        </Show>
        {/* the rows run to the dialog's edges, so the list stands on its own under its words */}
        <Text weight="strong">{t().discoverableFor}</Text>
        <List label={t().discoverableFor}>
          <Show
            when={
              !form.recovering() &&
              form.options()?.allowAuthenticated &&
              !form.entries().some((entry) => entry.principal.type === "authenticated")
            }
          >
            <Row
              icon="world"
              lines={[t().allAuthenticated]}
              action={{
                label: t().add,
                icon: "plus",
                disabled: form.locked(),
                onClick: () => form.choose({ type: "authenticated" }, t().allAuthenticated),
              }}
            />
          </Show>
          <For each={form.entries()}>
            {(entry) => (
              <Row
                icon={entry.principal.type === "group" ? "users-group" : "world"}
                lines={[entry.displayName, permissionLabel(entry.permission)]}
                end={<Menu label={`${t().joiningPermission}: ${entry.displayName}`} items={entryMenu(entry)} />}
              />
            )}
          </For>
        </List>
        <Show when={form.entries().some((entry) => entry.principal.type === "authenticated")}>
          <Text type="meta">{t().authenticatedExplanation}</Text>
        </Show>
        {/* Counting, its result, a failure and the wait before it (a space that keeps the height) share one line, so
            nothing moves: the dialog is centred, and an open menu and the button being pressed would move with it. */}
        <Text type="meta">
          {!form.intent?.pending() && form.previewError()
            ? t().audienceCountFailed
            : !form.intent?.pending() && form.countLoading()
              ? t().countingAudience
              : !form.recovering() && form.count() !== undefined
                ? t().discoveryAudience({ count: form.count() ?? 0 })
                : "\u00a0"}
        </Text>
        <Show when={!form.intent?.pending() && form.previewError()}>
          <Button variant="text" onClick={() => void form.preview()}>
            {t().retry}
          </Button>
        </Show>
      </Show>
      <Show when={form.intent?.pending() && !form.busy()}>
        <Notice tone="warn">{t().createRecovery}</Notice>
      </Show>
      <Show when={form.error()}>
        <Notice tone="bad">{form.error()}</Notice>
      </Show>
    </>
  );
}
