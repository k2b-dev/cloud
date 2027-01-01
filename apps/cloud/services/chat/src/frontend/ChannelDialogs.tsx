import { Button, Combobox, IconButton, InlineGuidance, Select, TextInput } from "@k2b/ui";
import { createEffect, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { z } from "zod";
import { type DiscoveryEntrySchema, MEMBER_PAGE_SIZE } from "../service/contracts";
import { type ChannelApi, type ChannelSettings, createChannelApi } from "./channel-api";
import { type ChannelField, refusedField, says } from "./channel-refusal";
import { type ChatDialogStore, type Conversation, DialogActions, DialogError, errorMessage, useChatMessages } from "./chat-dialog";
import { ChatRequestError } from "./chat-store";
import { createIntent } from "./create-intent";

type Entry = z.infer<typeof DiscoveryEntrySchema> & { displayName: string };
/** Who an entry names. */
const keyOf = ({ principal }: Pick<Entry, "principal">) => (principal.type === "group" ? principal.groupId : principal.type);
export type EditProps = {
  store: ChatDialogStore;
  viewerId: string;
  locale: string;
  guest: boolean;
  conversation?: Conversation;
  onSaved?: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
};

/** The directory's groups whose name matches, from two letters on; ten at most. */
const searchGroups = async (search: string, signal: AbortSignal, failed: string) => {
  if (search.trim().length < 2) return [];
  const url = new URL("/api/accounts/entities", location.href);
  url.searchParams.set("search", search.trim());
  url.searchParams.set("kinds", "group");
  url.searchParams.set("per_page", "10");
  const response = await fetch(url, { signal, credentials: "same-origin" });
  if (!response.ok) throw new Error(failed);
  const result = z
    .object({
      items: z.array(z.object({ kind: z.literal("group"), group: z.object({ id: z.uuid(), name: z.string() }) })),
    })
    .parse(await response.json());
  return result.items.map((item) => item.group);
};

export function createChannelForm(props: EditProps & { close: (id?: string) => void; api?: ChannelApi }) {
  const api = props.api ?? createChannelApi();
  const t = useChatMessages();
  const [name, setName] = createSignal(props.conversation?.name ?? "");
  const [purpose, setPurpose] = createSignal(props.conversation?.purpose ?? "");
  const [entries, setEntries] = createSignal<Entry[]>([]);
  // Who joins a new channel reads it; whoever creates it decides otherwise.
  const [permission, setPermission] = createSignal<"read" | "write">(props.conversation ? "write" : "read");
  const [busy, setBusy] = createSignal(false);
  createEffect(() => props.onBusyChange?.(busy()));
  /** Why the last save failed, and the field it is about. */
  const [error, setError] = createSignal<{ message: string; field?: ChannelField }>();
  /** The words for one field, or without one those that are about none. */
  const errorAt = (field?: ChannelField) => (error()?.field === field ? error()?.message : undefined);
  /** What the last save failed with, for a dialog with words of its own. */
  const [failure, setFailure] = createSignal<unknown>();
  const [recovering, setRecovering] = createSignal(false);
  const intent = props.conversation
    ? undefined
    : createIntent(`${props.viewerId}:channel`, (saved) => {
        setRecovering(true);
        setName(saved.input.name ?? "");
        setPurpose(saved.input.purpose ?? "");
        setPermission(saved.input.discovery?.[0]?.permission ?? "read");
        setEntries(
          (saved.input.discovery ?? []).map((entry) => ({
            ...entry,
            displayName:
              entry.principal.type === "authenticated"
                ? t().allAuthenticated
                : (saved.chosen.find(
                    (chosen) =>
                      chosen.principal.type === "group" &&
                      entry.principal.type === "group" &&
                      chosen.principal.groupId === entry.principal.groupId,
                  )?.displayName ?? t().unavailable),
          })),
        );
      });
  const locked = () => busy() || !!intent?.pending();
  const cancel = () => {
    intent?.clear();
    props.close();
  };
  /** The settings this dialog started from; a save changes those and no newer ones. */
  let stored: ChannelSettings | undefined;
  const [options, { mutate, refetch }] = createResource(async () => {
    if (!props.conversation) return api.options();
    stored = await api.get(props.conversation.id);
    setEntries(stored.entries);
    return stored;
  });
  /**
   * Whether the stored audience only lost entries that this dialog no longer has either, as after a group was deleted
   * and then taken out here. A save then undoes nothing that someone else did, and goes on from what is stored now.
   */
  const followsStored = async (id: string) => {
    const now = await api.get(id).catch(() => undefined);
    const before = new Map(stored?.entries.map((entry) => [keyOf(entry), entry.permission]));
    if (!now || now.entries.some((entry) => before.get(keyOf(entry)) !== entry.permission)) return false;
    const kept = new Set(now.entries.map(keyOf));
    if (entries().some((entry) => before.has(keyOf(entry)) && !kept.has(keyOf(entry)))) return false;
    stored = now;
    return true;
  };
  const discoveryChanged = (failure: unknown) => failure instanceof ChatRequestError && failure.code === "DISCOVERY_CHANGED";
  const save = async () => {
    if (busy() || !canSave()) return;
    if (!intent?.pending()) {
      if (entries().length && !name().trim()) {
        setError({ field: "name", message: t().channelNameRequired });
        return;
      }
      if ((entries().length || !props.conversation) && !purpose().trim()) {
        setError({ field: "purpose", message: t().channelPurposeRequired });
        return;
      }
    }
    setBusy(true);
    forgive();
    try {
      const discovery = entries().map(({ principal, permission }) => ({ principal, permission }));
      const conversation = props.conversation;
      if (conversation) {
        // Only what this dialog changed is sent, and only on top of the audience it showed.
        const nextName = name().trim();
        const nextPurpose = purpose().trim();
        const update = () =>
          api.update(conversation.id, {
            entries: discovery,
            ...(nextName !== (conversation.name ?? "") ? { name: nextName } : {}),
            ...(nextPurpose !== (conversation.purpose ?? "") ? { purpose: nextPurpose } : {}),
            ...(stored ? { revision: stored.revision } : {}),
          });
        await update().catch(async (failure) => {
          if (!discoveryChanged(failure) || !(await followsStored(conversation.id))) throw failure;
          await update();
        });
        await props.onSaved?.();
        props.close(conversation.id);
      } else if (intent) {
        const input = intent.begin(
          { members: [], name: name().trim(), purpose: purpose().trim(), discovery },
          entries().flatMap((entry) =>
            entry.principal.type === "group" ? [{ principal: entry.principal, displayName: entry.displayName }] : [],
          ),
        );
        const result = await props.store.create(input);
        if (result.outcome !== "created") throw new Error(t().requestFailed);
        intent.clear();
        props.close(result.conversation.id);
      }
    } catch (failure) {
      intent?.failed(failure);
      setFailure(failure);
      setRecovering(!!intent?.pending());
      let message = errorMessage(failure, t().requestFailed);
      if (failure instanceof ChatRequestError && failure.status === 401) message = t().signedOut;
      if (discoveryChanged(failure)) {
        // Someone else changed the audience: show the stored one, so a second save cannot bring back what they removed.
        message = t().discoveryChanged;
        await refetch();
      } else if (says(failure, "authenticatedDiscoveryDisabled")) {
        // The setting changed since this dialog loaded it. Everything that was entered stays.
        mutate((known) => known && { ...known, allowAuthenticated: false });
        message = `${t().authenticatedDiscoveryDisabled} ${t().removeDisabledAudience}`;
      }
      setError({ field: refusedField(failure), message });
    } finally {
      setBusy(false);
    }
  };
  const choose = (principal: Entry["principal"], displayName: string) => {
    if (locked() || entries().length >= MEMBER_PAGE_SIZE) return;
    if (entries().some((entry) => keyOf(entry) === keyOf({ principal }))) return;
    setEntries([...entries(), { principal, displayName, permission: permission() }]);
    forgive();
  };
  /** Groups not yet in the audience. */
  const findGroups = async (search: string, signal: AbortSignal) =>
    (await searchGroups(search, signal, t().requestFailed)).filter(
      (group) => !entries().some((entry) => entry.principal.type === "group" && entry.principal.groupId === group.id),
    );
  const setEntryPermission = (entry: Entry, next: "read" | "write") => {
    setEntries(entries().map((known) => (known === entry ? { ...known, permission: next } : known)));
    forgive();
  };
  /** A new channel has one right for everybody who joins, whoever finds it. */
  const setAudience = (audience: Omit<Entry, "permission">[]) =>
    setEntries(audience.slice(0, MEMBER_PAGE_SIZE).map((entry) => ({ ...entry, permission: permission() })));
  const setJoining = (next: "read" | "write") => {
    setPermission(next);
    setEntries(entries().map((entry) => ({ ...entry, permission: next })));
  };
  /** An edited field takes back what the last save was refused for. */
  const forgive = () => {
    setError(undefined);
    setFailure(undefined);
  };
  const edit = (change: (text: string) => void) => (text: string) => {
    change(text);
    forgive();
  };
  const removeEntry = (entry: Entry) => {
    setEntries(entries().filter((known) => known !== entry));
    forgive();
  };
  /**
   * Whether there is something to save, or an unknown answer waits for its retry. A change starts from the stored
   * audience, so it has to be there; a new channel needs one.
   */
  const canSave = () =>
    !!intent?.pending() || (!options.error && (props.conversation ? !options.loading : entries().length > 0) && !disabledAudience());
  /** The setting forbids "everyone signed in", but the audience still names it. */
  const disabledAudience = () =>
    !intent?.pending() &&
    !options.error &&
    options()?.allowAuthenticated === false &&
    entries().some((entry) => entry.principal.type === "authenticated");
  /** The entry to take out after a refusal: everyone where the setting forbids it, otherwise a group. */
  const refusedEntry = () =>
    entries().find((entry) => entry.principal.type === (disabledAudience() ? "authenticated" : "group")) ?? entries()[0];
  /**
   * Saves, and puts the focus where a refusal is corrected: on the field, or for the audience on the button of the
   * entry to take out, which `entryLabel` names. The fields are off meanwhile, so otherwise the focus returns to where
   * it was. The reason then scrolls into view, because the form can be longer than the window.
   */
  const saveFrom = async (dialog: Element | null | undefined, entryLabel: (name: string) => string) => {
    const from = document.activeElement;
    await save();
    const refused = error();
    if (!refused || !dialog?.isConnected) return;
    const entry = refused.field === "audience" ? refusedEntry() : undefined;
    const wrong = entry
      ? [...dialog.querySelectorAll("button")].find((button) => button.getAttribute("aria-label") === entryLabel(entry.displayName))
      : refused.field && dialog.querySelector('[aria-invalid="true"]');
    const target = [wrong, from].find((element) => element?.isConnected && !element.matches(":disabled"));
    if (target instanceof HTMLElement) target.focus();
    [...dialog.querySelectorAll('[role="alert"]')]
      .find((alert) => alert.textContent?.includes(refused.message))
      ?.scrollIntoView({ block: "nearest" });
  };
  return {
    t,
    name,
    setName,
    purpose,
    setPurpose,
    entries,
    permission,
    setPermission,
    busy,
    errorAt,
    failure,
    forgive,
    edit,
    recovering,
    intent,
    locked,
    cancel,
    options,
    refetch,
    save,
    saveFrom,
    choose,
    findGroups,
    setEntryPermission,
    setAudience,
    setJoining,
    removeEntry,
    canSave,
    disabledAudience,
  };
}

export function ChannelDialog(
  props: EditProps & { close: (id?: string) => void; setDismissHandler: (handler: () => void) => void; api?: ChannelApi },
): JSX.Element {
  const {
    t,
    name,
    setName,
    purpose,
    setPurpose,
    entries,
    permission,
    setPermission,
    busy,
    errorAt,
    edit,
    recovering,
    intent,
    locked,
    cancel,
    options,
    refetch,
    saveFrom,
    choose,
    findGroups,
    setEntryPermission,
    removeEntry,
    canSave,
    disabledAudience,
  } = createChannelForm(props);
  props.setDismissHandler(() => {
    if (!busy()) props.close();
  });
  return (
    <div class="chat-dialog">
      <form
        id="chat-channel"
        class="chat-dialog__body"
        onSubmit={(event) => {
          event.preventDefault();
          void saveFrom(event.currentTarget, (entry) => t().removeName({ name: entry }));
        }}
      >
        <TextInput
          label={t().name}
          required
          value={name}
          onValueChange={edit(setName)}
          maxLength={80}
          disabled={locked()}
          error={errorAt("name")}
        />
        <TextInput
          label={t().purpose}
          required={!props.conversation || entries().length > 0}
          value={purpose}
          onValueChange={edit(setPurpose)}
          maxLength={300}
          disabled={locked()}
          error={errorAt("purpose")}
        />
        <InlineGuidance icon="ti ti-history">{t().discoveryHistory}</InlineGuidance>
        <Show when={!intent?.pending() && options.loading}>
          <InlineGuidance loading>{t().loadingChats}</InlineGuidance>
        </Show>
        <Show when={!intent?.pending() && options.error}>
          <DialogError message={t().requestFailed} />
          <Button variant="text" onClick={() => void refetch()}>
            {t().retry}
          </Button>
        </Show>
        <Show when={intent?.pending() || (!options.loading && !options.error)}>
          <Show when={disabledAudience() && !errorAt("audience")}>
            <InlineGuidance tone="warning">
              {t().authenticatedDiscoveryDisabled} {t().removeDisabledAudience}
            </InlineGuidance>
          </Show>
          <fieldset class="flex flex-col gap-2" disabled={locked()}>
            <legend class="mb-2 text-sm font-medium">{t().discoverableFor}</legend>
            <Show when={!recovering()}>
              <Select
                label={t().joiningPermission}
                disabled={locked()}
                value={permission}
                onValueChange={(value) => {
                  if (value === "read" || value === "write") setPermission(value);
                }}
                options={[
                  { id: "read", label: t().permissionRead },
                  { id: "write", label: t().permissionWrite },
                ]}
              />
              <Show
                when={
                  !options.error && options()?.allowAuthenticated && !entries().some((entry) => entry.principal.type === "authenticated")
                }
              >
                <Button variant="secondary" disabled={locked()} onClick={() => choose({ type: "authenticated" }, t().allAuthenticated)}>
                  {t().allAuthenticated}
                </Button>
              </Show>
              <Show when={!props.guest}>
                <Combobox
                  aria-label={t().findGroup}
                  placeholder={t().findGroup}
                  disabled={locked() || entries().length >= MEMBER_PAGE_SIZE}
                  fetchData={async (search, signal) =>
                    (await findGroups(search, signal)).map((group) => ({ id: group.id, label: group.name, icon: "ti-users-group" }))
                  }
                  onSelect={(group) => choose({ type: "group", groupId: group.id }, group.label)}
                />
              </Show>
            </Show>
            <ul class="flex flex-col gap-2" aria-label={t().discoverableFor}>
              <For each={entries()}>
                {(entry) => (
                  <li class="flex items-center gap-2">
                    <span class="min-w-0 flex-1 text-sm">{entry.displayName}</span>
                    <Select
                      aria-label={`${t().joiningPermission}: ${entry.displayName}`}
                      disabled={locked()}
                      value={() => entry.permission}
                      onValueChange={(next) => {
                        if (next === "read" || next === "write") setEntryPermission(entry, next);
                      }}
                      options={[
                        { id: "read", label: t().permissionRead },
                        { id: "write", label: t().permissionWrite },
                      ]}
                    />
                    <IconButton
                      label={t().removeName({ name: entry.displayName })}
                      disabled={locked()}
                      variant="ghost"
                      size="sm"
                      onClick={() => removeEntry(entry)}
                    >
                      <i class="ti ti-x" />
                    </IconButton>
                  </li>
                )}
              </For>
            </ul>
            <Show when={errorAt("audience")}>{(message) => <DialogError message={message()} />}</Show>
          </fieldset>
          <Show when={entries().some((entry) => entry.principal.type === "authenticated")}>
            <p class="text-sm text-dimmed">{t().authenticatedExplanation}</p>
          </Show>
        </Show>
      </form>
      <Show when={intent?.pending() && !busy()}>
        <p class="text-sm text-dimmed" role="status">
          {t().createRecovery}
        </p>
      </Show>
      <Show when={errorAt()}>{(message) => <DialogError message={message()} />}</Show>
      <DialogActions>
        <Button variant="secondary" disabled={busy()} onClick={cancel}>
          {t().cancel}
        </Button>
        <Button type="submit" form="chat-channel" loading={busy()} disabled={!canSave()}>
          {props.conversation ? t().save : recovering() ? t().retry : t().newChannel}
        </Button>
      </DialogActions>
    </div>
  );
}
