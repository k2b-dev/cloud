import { principalKey } from "@k2b/cloud/access/ui";
import { Button, InlineGuidance, TextInput } from "@k2b/ui";
import { createEffect, createMemo, createResource, createSignal, type JSX, on, onCleanup, Show } from "solid-js";
import type { z } from "zod";
import { MEMBER_PAGE_SIZE, type MemberPreviewSchema, type MemberPrincipal } from "../service/contracts";
import { type ChatDialogStore, type Conversation, DialogActions, DialogError, errorMessage, useChatMessages } from "./chat-dialog";
import { ChatRequestError } from "./chat-store";
import { createIntent } from "./create-intent";
import MemberPicker, { type ChosenMember } from "./MemberPicker";
import { canStartWith } from "./member-accounts";

type Preview = z.infer<typeof MemberPreviewSchema>;
export type AddPeopleProps = {
  store: ChatDialogStore;
  conversation: Conversation;
  guest: boolean;
  viewerId: string;
  locale: string;
  /** The chat has new members; a member list on screen reads them again. */
  onAdded?: () => void;
};

/** From this size a chat no longer notifies everyone by default (SCOPE 8.2). */
export const QUIET_FROM = 21;
/** From this many people through groups, a chat that people join themselves fits better. */
export const DISCOVERABLE_FROM = 21;
const PREVIEW_DELAY_MS = 250;

/** Adds people and groups; resolves with a new chat's ID when the person starts one without the history instead. */

/**
 * What an addition means for the chat: who joins and sees the history, and when the chat becomes quiet. Both sizes come
 * from the server's preview, so a member count the client cached earlier cannot misplace the quiet warning.
 */
export function AddPeopleSummary(props: { preview: Preview; renewed?: readonly string[] }): JSX.Element {
  const t = useChatMessages();
  const before = () => props.preview.memberCount - props.preview.joining;
  return (
    <div class="flex flex-col gap-2 text-sm" aria-live="polite">
      <p>{props.preview.joining > 0 ? t().joining({ count: props.preview.joining }) : t().alreadyMembers}</p>
      <Show when={props.renewed?.length ? props.renewed : undefined}>{(names) => <p>{t().pausedCountsAgain({ names: names() })}</p>}</Show>
      <Show when={before() < QUIET_FROM && props.preview.memberCount >= QUIET_FROM}>
        <p class="text-dimmed">{t().quietChat}</p>
      </Show>
      <Show when={props.preview.throughGroups >= DISCOVERABLE_FROM}>
        <p class="text-dimmed">{t().discoverableSuggestion}</p>
      </Show>
    </div>
  );
}

/**
 * Only managers open this dialog, and the server decides again. Every change of the choice asks the server who would
 * join, with groups expanded, so the counts and hints match what adding does. An unnamed chat can get a name, or
 * become a new chat without the history: that needs every current entry, so it is offered only when one page holds them.
 */
export function createAddPeople(props: AddPeopleProps & { close: (chatId?: string) => void }) {
  const t = useChatMessages();
  const [chosen, setChosen] = createSignal<ChosenMember[]>([]);
  const [name, setName] = createSignal("");
  const [preview, setPreview] = createSignal<Preview | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [previewError, setPreviewError] = createSignal("");
  /** Why the server did not take the last attempt. It blocks nothing, because the name can be the reason too. */
  const [refusal, setRefusal] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const intent = createIntent(`${props.viewerId}:fresh:${props.conversation.id}`, (saved) => {
    setChosen(saved.chosen);
    setName(saved.input.name ?? "");
  });
  const cancel = () => {
    intent.clear();
    props.close();
  };
  const [error, setError] = createSignal("");
  const [added, setAdded] = createSignal(false);
  const unnamed = () => props.conversation.name === null;
  const principals = () => chosen().map((member) => member.principal);
  // Retry asks again for the same choice.
  const [previewAttempt, setPreviewAttempt] = createSignal(0);

  createEffect(
    on([principals, previewAttempt], ([members]) => {
      setPreviewError("");
      setRefusal("");
      if (!members.length) {
        setPreview(null);
        setChecking(false);
        return;
      }
      setChecking(true);
      let current = true;
      const timer = setTimeout(async () => {
        try {
          const result = await props.store.previewMembers(props.conversation.id, members);
          if (current) setPreview(result);
        } catch (failure) {
          if (current) setPreviewError(errorMessage(failure, t().requestFailed));
        } finally {
          if (current) setChecking(false);
        }
      }, PREVIEW_DELAY_MS);
      onCleanup(() => {
        current = false;
        clearTimeout(timer);
      });
    }),
  );

  const [current] = createResource(
    () => unnamed() || undefined,
    () => props.store.members(props.conversation.id, {}),
  );
  /** The current entries without the viewer, plus the chosen ones, when they fit one new chat. */
  const freshMembers = createMemo<MemberPrincipal[] | null>(() => {
    const page = current.error ? undefined : current();
    if (!page || page.nextCursor !== null || (props.guest && page.items.some((entry) => entry.principal.type === "group"))) return null;
    const members = new Map<string, MemberPrincipal>();
    for (const entry of page.items)
      if (canStartWith(entry) && (entry.principal.type !== "user" || entry.principal.userId !== props.viewerId))
        members.set(principalKey(entry.principal), entry.principal);
    for (const member of chosen()) members.set(principalKey(member.principal), member.principal);
    return members.size <= MEMBER_PAGE_SIZE ? [...members.values()] : null;
  });

  /** Whom the server does not take stands at the people, where the choice can change. Everybody else stays chosen. */
  const refuse = (failure: unknown) => {
    const words = errorMessage(failure, t().requestFailed);
    if (failure instanceof ChatRequestError && failure.status === 400) setRefusal(words);
    else setError(words);
  };
  const ready = () => !busy() && (added() || (chosen().length > 0 && preview() !== null && !checking() && !previewError()));
  const add = async () => {
    if (intent.pending() || !ready()) return;
    setBusy(true);
    setError("");
    setRefusal("");
    try {
      if (!added()) {
        await props.store.addMembers(props.conversation.id, principals());
        setAdded(true);
        props.onAdded?.();
      }
      if (unnamed() && name().trim()) await props.store.updateDetails(props.conversation.id, { name: name().trim() });
      props.close();
    } catch (failure) {
      if (added()) setError(t().addedNameFailed);
      else refuse(failure);
    } finally {
      setBusy(false);
    }
  };
  const startFresh = async () => {
    const members = freshMembers();
    if (busy() || added() || (!intent.pending() && (!ready() || !members))) return;
    setBusy(true);
    setError("");
    setRefusal("");
    try {
      const result = await props.store.create(
        intent.begin(
          {
            members: members ?? [],
            ...(name().trim() ? { name: name().trim() } : {}),
            allowDuplicate: true,
          },
          chosen(),
        ),
      );
      intent.clear();
      if (result.outcome === "created") props.close(result.conversation.id);
    } catch (failure) {
      intent.failed(failure);
      if (intent.pending()) setError(errorMessage(failure, t().requestFailed));
      else refuse(failure);
    } finally {
      setBusy(false);
    }
  };
  const retryPreview = () => setPreviewAttempt((attempt) => attempt + 1);
  /** The names of the chosen accounts that are paused and get access again. */
  const renewed = () =>
    chosen().flatMap(({ principal, displayName }) =>
      principal.type === "service_account" && preview()?.renewed?.includes(principal.serviceAccountId) ? [displayName] : [],
    );
  return {
    t,
    chosen,
    setChosen,
    name,
    setName,
    preview,
    renewed,
    checking,
    peopleError: () => refusal() || previewError(),
    retryPreview,
    busy,
    intent,
    cancel,
    error,
    added,
    unnamed,
    freshMembers,
    ready,
    add,
    startFresh,
  };
}

export function AddPeopleDialog(
  props: AddPeopleProps & { setDismissHandler: (handler: () => void) => void; close: (chatId?: string) => void },
): JSX.Element {
  const {
    t,
    chosen,
    setChosen,
    name,
    setName,
    preview,
    renewed,
    checking,
    peopleError,
    retryPreview,
    busy,
    intent,
    cancel,
    error,
    added,
    unnamed,
    freshMembers,
    ready,
    add,
    startFresh,
  } = createAddPeople(props);
  props.setDismissHandler(() => {
    if (!busy()) props.close();
  });
  return (
    <div class="chat-dialog">
      <form
        id="chat-add-people"
        class="chat-dialog__body"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <MemberPicker
          guest={props.guest}
          chosen={chosen()}
          excluded={[{ type: "user", userId: props.viewerId }]}
          people={props.store.people}
          disabled={busy() || added() || !!intent.pending()}
          onChange={setChosen}
        />
        <Show when={chosen().length > 0}>
          {/* The last answer stays while the next one loads, so the text changes in place. */}
          <Show
            when={peopleError()}
            fallback={
              <Show when={preview()} fallback={<InlineGuidance loading>{t().previewLoading}</InlineGuidance>}>
                {(answer) => (
                  <div aria-busy={checking()}>
                    <AddPeopleSummary preview={answer()} renewed={renewed()} />
                  </div>
                )}
              </Show>
            }
          >
            <InlineGuidance tone="danger" icon="ti ti-alert-circle" role="alert">
              {peopleError()}{" "}
              <Button variant="text" size="xs" onClick={retryPreview}>
                {t().retry}
              </Button>
            </InlineGuidance>
          </Show>
        </Show>
        <Show when={unnamed()}>
          <TextInput
            label={t().name}
            description={t().unnamedChat}
            maxLength={80}
            value={name}
            onValueChange={setName}
            disabled={busy() || !!intent.pending()}
          />
        </Show>
      </form>
      <Show when={intent.pending() && !busy()}>
        <p class="text-sm text-dimmed" role="status">
          {t().createRecovery}
        </p>
      </Show>
      <Show when={error()}>
        <DialogError message={error()} />
      </Show>
      {/* Membership loading decides whether a fresh chat is possible. Its own reserved row keeps the main actions still. */}
      <Show when={unnamed() || intent.pending()}>
        <div class="chat-add-people__alternative">
          <Show when={intent.pending() || (!added() && freshMembers())}>
            <Button variant="secondary" disabled={busy() || (!intent.pending() && !ready())} onClick={() => void startFresh()}>
              {intent.pending() ? t().retry : t().startWithoutHistory}
            </Button>
          </Show>
        </div>
      </Show>
      <DialogActions>
        <Button variant="secondary" disabled={busy()} onClick={cancel}>
          {t().cancel}
        </Button>
        <Button type="submit" form="chat-add-people" loading={busy()} disabled={!!intent.pending() || !ready()}>
          {added() ? t().saveName : t().add}
        </Button>
      </DialogActions>
    </div>
  );
}
