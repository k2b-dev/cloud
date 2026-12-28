import { type PickedPrincipal, PrincipalPicker } from "@k2b/cloud/access/v2";
import { renderPersonAvatar } from "@k2b/cloud/shared";
import { i18n } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { Button, Choice, Dialog, Field, Inline, Input, List, Mark, Picture, Row, Select, Text, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Match, Show, Switch } from "solid-js";
import { MEMBER_PAGE_SIZE } from "../../service/contracts";
import { createChannelForm } from "../ChannelDialogs";
import { useChatMessages } from "../chat-dialog";
import { listTime } from "../chat-format";
import { createNewChat, type NewChatProps } from "../NewChatDialog";
import { type Shown, show } from "./chat-v2-show";
import { newChatMessages } from "./new-chat-messages";
import { type NewChatKind, type Refusal, refusalOf } from "./new-chat-refusals";
import { membersOf, pickedOf } from "./picked-members";

// New chat on v2, loaded on demand with Chat's other v2 dialogs. Its state and requests are v1's (`createNewChat` and
// `createChannelForm`), so both frames create the same way.

export const openNewChatDialog = (props: NewChatProps) => show(props.locale, NewChatDialogV2, props);

const useWords = () => {
  const locale = useLocale();
  return () => newChatMessages.resolve([locale()]).t;
};

// the people of the pictures are made up
type PersonAvatar = Parameters<typeof renderPersonAvatar>[0];
const plain = { v: 1, kind: "person", brows: "straight", beard: "none", glasses: "none", head: "none", extra: "none" } as const;
const face = (look: Omit<PersonAvatar, keyof typeof plain> & Partial<PersonAvatar>) => ({
  name: "",
  image: `data:image/svg+xml,${encodeURIComponent(renderPersonAvatar({ ...plain, ...look }, "thumbnail"))}`,
});
const inside = [
  face({ face: "round", skin: "s2", hair: "long", hairColor: "brown", eyes: "ovals", mouth: "smile", extra: "blush", bg: "sky" }),
  face({ face: "square", skin: "s1", hair: "short", hairColor: "blond", eyes: "dots", mouth: "soft", beard: "stubble", bg: "mint" }),
  face({ face: "oval", skin: "s4", hair: "curly", hairColor: "black", eyes: "happy", mouth: "grin", bg: "peach" }),
];
const reached = [
  face({ face: "round", skin: "s3", hair: "short", hairColor: "dark", eyes: "calm", mouth: "smile", glasses: "round", bg: "lilac" }),
  face({ face: "oval", skin: "s1", hair: "bob", hairColor: "grey", eyes: "ovals", mouth: "smile", glasses: "half", bg: "sand" }),
];

const everyone = "authenticated";
const newChatForm = "chat-new";

/**
 * New chat: a chat with chosen people, or a channel that people find and join, told apart by two pictures. Both ways
 * share one place, so the dialog and its buttons never move, whatever a person chooses, types or gets as an error. A
 * chat with exactly the same people may exist: then its rows take the place of the form, the most recently active on
 * top, and opening one is the main action.
 */
export function NewChatDialogV2(props: NewChatProps & Shown<string>): JSX.Element {
  const t = useChatMessages();
  const words = useWords();
  const locale = useLocale();
  const now = new Date();
  const [kind, setKind] = createSignal<NewChatKind>("chat");
  /** Enter was pressed on a channel that is not complete yet, so its fields say what is missing. */
  const [tried, setTried] = createSignal(false);
  // both live as long as the dialog, so switching keeps what was entered
  const chat = createNewChat(props);
  const channel = createChannelForm(props);
  const active = () => (kind() === "chat" ? chat : channel);
  const busy = () => chat.busy() || channel.busy();
  const pending = () => !!active().intent?.pending();
  const locked = () => busy() || pending();
  let form: HTMLFormElement | undefined;

  const refusal = createMemo((): Refusal => {
    const failure = active().failure();
    if (failure === undefined) return {};
    const refused = refusalOf(failure, kind(), words());
    // after an attempt without an answer the entries stay as they were sent, so nothing can be taken out
    return pending() && (refused.people || refused.audience || refused.name || refused.about)
      ? { ...refused, words: words().locked }
      : refused;
  });
  const counted = createMemo((): Refusal => {
    if (pending() || !channel.previewError()) return {};
    const refused = refusalOf(channel.previewFailure(), "channel", words());
    if (refused.audience) return refused;
    return { audience: words().notCounted, ...(refused.signedOut ? { words: refused.words, signedOut: true } : {}) };
  });
  const optionsFailed = () => !pending() && !!channel.options.error;
  const optionsReady = () => !channel.options.loading && !channel.options.error;
  const allowEveryone = () => optionsReady() && !!channel.options()?.allowAuthenticated;
  /** Everyone was chosen before the setting forbade it. */
  const everyoneOff = () => optionsReady() && channel.disabledAudience();
  const noAudience = () => channel.entries().length === 0;
  /** A guest cannot search the directory for groups, so without everyone there is nobody to offer a channel to. */
  const guestAlone = () => props.guest && !pending() && optionsReady() && !allowEveryone() && noAudience();
  const lacks = (value: string) => kind() === "channel" && !pending() && !value.trim();
  /** Why the channel cannot be created yet. */
  const missing = () => {
    if (kind() === "chat" || pending()) return undefined;
    if (optionsFailed()) return words().optionsFailed;
    if (guestAlone()) return words().askFullAccount;
    if (noAudience()) return words().chooseAudience;
    if (everyoneOff()) return words().chooseGroups;
    if (lacks(channel.name())) return words().giveName;
    if (lacks(channel.purpose())) return words().sayAbout;
    if (channel.previewError()) return words().countFirst;
    return channel.canSave() ? undefined : words().waitForCount;
  };

  const choose = (value: string) => {
    if (value !== "chat" && value !== "channel") return;
    setKind(value);
    setTried(false);
  };
  // one name for both: whoever sees that a channel fits better keeps it
  const setName = (value: string) => {
    for (const each of [chat, channel]) if (!each.intent?.pending()) each.setName(value);
    active().forgive();
  };
  const edit =
    <T,>(change: (value: T) => void) =>
    (value: T) => {
      change(value);
      active().forgive();
    };

  const controls = () => [...(form?.elements ?? [])].filter((element) => element instanceof HTMLElement && !element.matches(":disabled"));
  const firstField = () => controls().find((element) => element instanceof HTMLInputElement && !["radio", "hidden"].includes(element.type));
  const focus = (element: Element | undefined) => {
    if (element instanceof HTMLElement) element.focus();
  };
  /** Sends the request. The fields are off meanwhile, so the one that had the focus gets it back after a refusal. */
  const send = async (request: () => Promise<void>) => {
    const from = document.activeElement;
    await request();
    if (refusal().stale) void channel.refetch();
    if (!props.open || (document.activeElement && document.activeElement !== document.body)) return;
    focus(from && !from.matches(":disabled") ? from : controls().findLast((element) => element instanceof HTMLButtonElement));
  };
  const submit = () => {
    if (busy() || chat.matches() || (kind() === "chat" ? chat.contactConflict() : missing())) return;
    void send(() => (kind() === "chat" ? chat.create(false) : channel.save()));
  };
  const enter = (event: KeyboardEvent & { target: Element }) => {
    const field = event.target;
    if (event.key !== "Enter" || isComposingKey(event) || !(field instanceof HTMLInputElement)) return;
    if (field.type === "radio") {
      // the question is answered: on to the first field
      event.preventDefault();
      focus(firstField());
    } else if (field.getAttribute("role") === "combobox") {
      // Enter in a list chooses, it never sends the form
      event.preventDefault();
    } else if (missing()) {
      event.preventDefault();
      setTried(true);
      focus(noAudience() ? firstField() : controls().find((element) => element.getAttribute("aria-invalid") === "true"));
    }
  };

  const memberHint = () => {
    const chosen = chat.chosen();
    if (chosen.length === 0) return words().justYou;
    if (chosen.length >= MEMBER_PAGE_SIZE) return words().full({ count: MEMBER_PAGE_SIZE });
    const count = (type: string) => chosen.filter((member) => member.principal.type === type).length;
    const parts = [
      { count: count("user"), say: words().personCount },
      { count: count("group"), say: words().groupCount },
      { count: count("service_account"), say: words().accountCount },
    ];
    return i18n.formatList([words().you, ...parts.flatMap((part) => (part.count ? [part.say(part)] : []))], locale());
  };
  const audienceError = () =>
    refusal().audience ??
    counted().audience ??
    (optionsFailed()
      ? words().notLoaded
      : guestAlone()
        ? words().audienceGuest
        : !pending() && everyoneOff()
          ? words().everyoneOff
          : tried() && !pending() && noAudience()
            ? words().audienceMissing
            : undefined);
  const audienceHint = () => {
    if (noAudience()) return words().audienceMissing;
    if (pending()) return undefined;
    const count = channel.count();
    return count === undefined ? words().counting : words().readers({ count });
  };
  const nameError = () => refusal().name ?? (tried() && lacks(channel.name()) ? words().nameMissing : undefined);

  const Members = () => (
    <Field label={props.guest ? t().people : words().members} hint={memberHint()} error={kind() === "chat" ? refusal().people : undefined}>
      <Show
        when={props.guest}
        fallback={
          <PrincipalPicker
            label={words().members}
            oneLine
            placeholder={words().chooseMembers}
            noResults={words().nobodyFound}
            value={pickedOf(chat.chosen())}
            onChange={edit((picked: PickedPrincipal[]) => chat.setChosen(membersOf(picked).slice(0, MEMBER_PAGE_SIZE)))}
            existing={[{ type: "user", userId: props.viewerId }]}
            allowServiceAccounts
            serviceAccountKinds={["standalone", "agent", "code"]}
            serviceAccountStatus="active"
            allowAuthenticated={false}
            disabled={locked()}
          />
        }
      >
        <GuestPeople />
      </Show>
    </Field>
  );
  /** A guest chooses among the people they already share a chat with; they cannot search the directory or add groups. */
  const GuestPeople = () => {
    const found = new Map<string, string>();
    const chosen = () =>
      chat
        .chosen()
        .flatMap((member) => (member.principal.type === "user" ? [{ value: member.principal.userId, label: member.displayName }] : []));
    return (
      <Select
        multiple
        oneLine
        openOnFocus
        placeholder={words().choosePeople}
        noResults={words().nobodyFound}
        known={chosen()}
        value={chosen().map((person) => person.value)}
        load={async (search, { signal }) => {
          const page = await props.store.people(search.slice(0, 100), signal);
          const people = page.items.filter((person) => person.id !== props.viewerId);
          for (const person of people) found.set(person.id, person.displayName);
          return {
            items: people.map((person) => ({
              value: person.id,
              label: person.displayName,
              face: { avatar: { name: person.displayName } },
            })),
          };
        }}
        onChange={edit((values: string[]) => {
          // someone taken out stays in the open list and can be chosen again, also when no search brought them
          for (const person of chosen()) found.set(person.value, person.label);
          chat.setChosen(
            values
              .slice(0, MEMBER_PAGE_SIZE)
              .map((userId) => ({ principal: { type: "user", userId }, displayName: found.get(userId) ?? t().unavailable })),
          );
        })}
        disabled={locked()}
      />
    );
  };
  const Audience = () => (
    <Field label={words().audience} hint={audienceHint()} error={kind() === "channel" ? audienceError() : undefined} required>
      <Show
        when={props.guest}
        fallback={
          <PrincipalPicker
            label={words().audience}
            oneLine
            placeholder={words().choose}
            noResults={words().noGroupFound}
            value={channel.entries().map(({ principal, displayName }) => ({ principal, display: { displayName } }))}
            onChange={edit((picked: PickedPrincipal[]) =>
              channel.setAudience(
                picked.flatMap(({ principal, display }) =>
                  principal.type === "group" || principal.type === "authenticated" ? [{ principal, displayName: display.displayName }] : [],
                ),
              ),
            )}
            kinds={["group"]}
            allowServiceAccounts={false}
            allowAuthenticated={allowEveryone()}
            signedIn={{ label: words().everyone, description: words().everyoneMeta }}
            disabled={locked()}
          />
        }
      >
        <Select
          multiple
          oneLine
          openOnFocus
          placeholder={words().choose}
          noResults={words().noGroupFound}
          known={[{ value: everyone, label: words().everyone }]}
          value={noAudience() ? [] : [everyone]}
          load={async () => ({
            items: allowEveryone() ? [{ value: everyone, label: words().everyone, meta: words().everyoneMeta }] : [],
          })}
          onChange={edit((values: string[]) =>
            channel.setAudience(values.map(() => ({ principal: { type: everyone }, displayName: words().everyone }))),
          )}
          disabled={locked()}
        />
      </Show>
    </Field>
  );

  const main = () => (kind() === "chat" ? t().startChat : words().createChannel);
  return (
    <Dialog
      wide
      title={t().newChat}
      open={props.open}
      busy={busy()}
      onOpenChange={(open) => {
        if (!open && !busy()) props.close();
      }}
      status={
        <Switch>
          <Match when={kind() === "chat" && chat.contactConflict()}>
            <Failed>{words().contactConflict}</Failed>
          </Match>
          <Match when={refusal().words}>{(said) => <Failed signedOut={refusal().signedOut}>{said()}</Failed>}</Match>
          <Match when={pending() && !busy()}>{words().recovery({ kind: kind() })}</Match>
          <Match when={kind() === "channel" && optionsFailed()}>
            <Failed again={{ label: words().loadAgain, onClick: () => void channel.refetch() }}>{words().optionsFailed}</Failed>
          </Match>
          <Match when={kind() === "channel" && guestAlone()}>{words().askFullAccount}</Match>
          <Match when={kind() === "channel" && !pending() && everyoneOff()}>
            <Failed>{words().chooseGroups}</Failed>
          </Match>
          <Match when={kind() === "channel" && counted().words}>
            {(said) => <Failed signedOut={counted().signedOut}>{said()}</Failed>}
          </Match>
          <Match when={kind() === "channel" && counted().audience}>
            <Failed again={{ label: words().countAgain, onClick: () => void channel.preview() }}>{words().countFailed}</Failed>
          </Match>
        </Switch>
      }
      foot={
        <Show
          when={chat.matches()}
          fallback={
            <>
              <Button disabled={busy()} onClick={() => active().cancel()}>
                {kind() === "chat" && chat.contactConflict() ? t().close : t().cancel}
              </Button>
              <Button
                variant="primary"
                type="submit"
                form={newChatForm}
                busy={busy()}
                disabled={!busy() && (kind() === "chat" ? chat.contactConflict() : !!missing())}
                reason={kind() === "chat" ? words().contactConflict : missing()}
                reserve={[t().startChat, words().createChannel, t().retry]}
              >
                {pending() && !busy() && !chat.contactConflict() ? t().retry : main()}
              </Button>
            </>
          }
        >
          {(found) => (
            <>
              <Show
                when={!chat.intent.pending()}
                fallback={
                  <Button disabled={busy()} onClick={chat.cancel}>
                    {t().cancel}
                  </Button>
                }
              >
                <Button disabled={busy()} onClick={chat.back}>
                  {t().back}
                </Button>
              </Show>
              {/* The most recently active match is the one the person most likely means. */}
              <Button variant="primary" disabled={locked()} onClick={() => props.close(found()[0]?.id)}>
                {t().openExisting}
              </Button>
            </>
          )}
        </Show>
      }
    >
      <form
        ref={(element) => {
          form = element;
        }}
        id={newChatForm}
        noValidate
        onKeyDown={enter}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field.Swap
          shown={chat.matches() ? "found" : "form"}
          scroll="found"
          versions={{
            form: (
              <>
                {/* the title says it already, so the question is only heard */}
                <Field>
                  <Choice
                    name="kind"
                    label={words().kind}
                    cards
                    value={kind()}
                    disabled={busy()}
                    onChange={choose}
                    options={[
                      {
                        value: "chat",
                        label: t().chatChoice,
                        meta: words().chatMeta,
                        picture: (
                          <>
                            <Picture.Bubble>
                              <Picture.Faces people={inside} />
                            </Picture.Bubble>
                            <Picture.Gap />
                            <Picture.Faces />
                          </>
                        ),
                      },
                      {
                        value: "channel",
                        label: t().channelChoice,
                        meta: words().channelMeta,
                        picture: (
                          <>
                            <Picture.Bubble>
                              <Mark icon="speakerphone" color="var(--k2-app)" />
                              <Picture.Lines />
                            </Picture.Bubble>
                            <Picture.Gap dotted />
                            <Picture.Faces people={reached} />
                          </>
                        ),
                      },
                    ]}
                  />
                </Field>
                <Field.Swap
                  shown={kind()}
                  versions={{
                    chat: <Members />,
                    channel: (
                      <Field.Row pair>
                        <Audience />
                        <Field label={words().joining}>
                          <Select
                            options={[
                              { value: "read", label: words().read },
                              { value: "write", label: words().readAndWrite },
                            ]}
                            value={channel.permission()}
                            onChange={edit((value: string) => channel.setJoining(value === "write" ? "write" : "read"))}
                            disabled={locked()}
                          />
                        </Field>
                      </Field.Row>
                    ),
                  }}
                />
                <Field.Row pair>
                  <Field label={t().name} error={nameError()} required={kind() === "channel"}>
                    <Input maxLength={80} autocomplete="off" value={active().name()} disabled={locked()} onInput={setName} />
                  </Field>
                  <Field.Swap
                    shown={kind()}
                    versions={{
                      chat: (
                        <Field>
                          <Text type="meta">{words().withoutName}</Text>
                        </Field>
                      ),
                      channel: (
                        <Field
                          label={words().about}
                          hint={words().oneSentence}
                          error={refusal().about ?? (tried() && lacks(channel.purpose()) ? words().aboutMissing : undefined)}
                          required
                        >
                          <Input
                            maxLength={300}
                            autocomplete="off"
                            value={channel.purpose()}
                            disabled={locked()}
                            onInput={edit(channel.setPurpose)}
                          />
                        </Field>
                      ),
                    }}
                  />
                </Field.Row>
              </>
            ),
            found: (
              <Show when={chat.matches()}>
                {(found) => (
                  <>
                    <Text>{found().length === 1 ? t().existingChat : t().existingChats}</Text>
                    {/* here, not in the foot: three buttons would take a second line of a phone and move the dialog; above the list, which may scroll */}
                    <Inline>
                      <Button icon="plus" busy={busy()} onClick={() => void send(() => chat.create(true))}>
                        {chat.intent.pending() ? t().retry : t().createAnyway}
                      </Button>
                    </Inline>
                    <List label={t().existingChatsLabel}>
                      <For each={found()}>
                        {(match) => (
                          <Row
                            avatar={{ name: match.title }}
                            lines={[match.title, match.archived ? t().archived : ""]}
                            time={listTime(match.lastActivityAt, now, { ...props.dateConfig, locale: locale() })}
                            onOpen={() => {
                              if (!locked()) props.close(match.id);
                            }}
                          />
                        )}
                      </For>
                    </List>
                  </>
                )}
              </Show>
            ),
          }}
        />
      </form>
    </Dialog>
  );
}

/** What went wrong, with the one way on: sign in beside the dialog, which keeps its entries, or ask again. */
function Failed(props: { children: JSX.Element; signedOut?: boolean; again?: { label: string; onClick: () => void } }): JSX.Element {
  const words = useWords();
  const { pathname, search } = window.location;
  return (
    <>
      <Text tone="bad" icon="alert-circle">
        {props.children}
      </Text>
      <Show when={props.signedOut}>
        {" "}
        <Text href={`/auth/login?${new URLSearchParams({ redirectTo: pathname + search })}`} newTab>
          {words().signInAgain}
        </Text>
      </Show>
      <Show when={props.again}>
        {(again) => (
          <>
            {" "}
            <Button variant="text" onClick={again().onClick}>
              {again().label}
            </Button>
          </>
        )}
      </Show>
    </>
  );
}
