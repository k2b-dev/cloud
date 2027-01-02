import { apiClient } from "@k2b/cloud/clients/core";
import type { WebAuthnPasskey } from "@k2b/cloud/contracts";
import { adminAuthorityErrorMessage } from "@k2b/cloud/shared";
import { dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation, query } from "@k2b/stdlib/solid";
import { Button, confirm, Dialog, Empty, Field, Illustration, Input, Notice, Row, Section, useLocale } from "@k2b/ui/v2";
import { browserSupportsWebAuthn, startRegistration } from "@simplewebauthn/browser";
import { createEffect, createSignal, For, onMount, Show } from "solid-js";
import { useAccountMessages } from "./AccountWorkspace";
import { confirmIdentity, SignInNeededError, takeReturnIntent, throwIfSignInNeeded } from "./confirm-identity";
import { transportWords } from "./kinds";
import { useSecurityMessages } from "./security-messages";

const ADD_INTENT = { key: "add", value: "passkey" };

/** Only a stable, machine-readable code reaches the person; server prose never does. */
const safeErrorCode = async (res: { status: number; json: () => Promise<unknown> }): Promise<string> => {
  const body = await res.json().catch(() => null);
  const code = body && typeof body === "object" && "code" in body ? body.code : null;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : `HTTP ${res.status}`;
};

/**
 * Security › Passkeys: the person's passkeys, adding one (named first, then the browser's registration) and deleting
 * one after a question. Adding needs a recent sign-in; after it the dialog opens again with the name entered.
 */
export const usePasskeys = (props: {
  initialPasskeys: WebAuthnPasskey[];
  /** The time of the server's answer, so relative times read the same on the server and in the first paint. */
  now: string;
  timeZone: string;
}) => {
  const words = useSecurityMessages();
  const t = useAccountMessages();
  const locale = useLocale();
  const [passkeys, setPasskeys] = createSignal<WebAuthnPasskey[]>(props.initialPasskeys);
  const [open, setOpen] = createSignal(false);
  const [name, setName] = createSignal("");
  const [tried, setTried] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const deleting = () => removeMutation.loading();
  // A deletion that failed stays a fact at the section (the passkey is still active), not a passing toast.
  const [deleteError, setDeleteError] = createSignal<string | null>(null);
  const base = new Date(props.now);

  const openCreate = (initialName?: string) => {
    setName(initialName ?? "");
    setTried(false);
    setError(null);
    setOpen(true);
  };

  // The whole ceremony is one mutation: the server's options, the browser's own passkey dialog, then the server's check.
  const registration = mutation.create({
    mutation: async (trimmed: string): Promise<WebAuthnPasskey> => {
      if (!browserSupportsWebAuthn()) throw new Error(t().passkeysUnsupported);
      const optionsRes = await apiClient.me.passkeys.registration.start.$post();
      await throwIfSignInNeeded(optionsRes.clone());
      if (!optionsRes.ok)
        throw new Error(
          (await safeErrorCode(optionsRes)) === "SIGN_IN_METHOD_UNAVAILABLE" ? t().signInMethodUnavailable : t().passkeyRegistrationFailed,
        );
      const options = await optionsRes.json();
      const response = await startRegistration({ optionsJSON: options as never });
      const verifyRes = await apiClient.me.passkeys.registration.verify.$post({ json: { name: trimmed, response } });
      await throwIfSignInNeeded(verifyRes.clone());
      if (!verifyRes.ok)
        throw new Error(
          (await safeErrorCode(verifyRes)) === "SIGN_IN_METHOD_UNAVAILABLE" ? t().signInMethodUnavailable : t().passkeyAddFailed,
        );
      const data = await verifyRes.json();
      return data as WebAuthnPasskey;
    },
  });
  const busy = registration.loading;

  const create = async () => {
    setTried(true);
    const trimmed = name().trim();
    if (busy() || !trimmed) return;
    setError(null);
    const outcome = await registration.mutate(trimmed);
    const added = registration.data();
    if (outcome === "success" && added) {
      setPasskeys([added, ...passkeys()]);
      setOpen(false);
      return;
    }
    if (outcome !== "error") return;
    const cause = registration.error();
    if (cause instanceof SignInNeededError && cause.code === "REAUTHENTICATE") {
      setOpen(false);
      const outcome = await confirmIdentity(
        t().passkeyReauthenticate,
        ADD_INTENT,
        { title: t().confirmIdentity, confirm: t().confirmIdentity },
        { name: trimmed },
      );
      if (outcome === "no-room") setError(t().noRoomForDraft);
      setOpen(outcome !== "left");
      return;
    }
    setError(cause instanceof SignInNeededError ? t().browserSignInRequired : (cause?.message ?? t().passkeyAddFailed));
  };

  // Back from "Confirm identity": continue where the person started, with the name they entered.
  onMount(() => {
    const returned = takeReturnIntent(ADD_INTENT);
    if (!returned) return;
    const draft = returned.draft;
    openCreate(draft && typeof draft === "object" && "name" in draft && typeof draft.name === "string" ? draft.name : undefined);
  });

  /** Reloads the list from the server; keeps the current list when the reload itself fails. */
  const snapshot = query.create({
    source: () => true,
    initial: { source: true, data: props.initialPasskeys },
    load: async (_, { abortSignal }) => {
      const response = await apiClient.me.passkeys.$get(undefined, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(t().passkeyDeleteFailed);
      return (await response.json()).items;
    },
  });
  createEffect(() => {
    const items = snapshot.data();
    if (items) setPasskeys(items);
  });
  const reload = async () => {
    await snapshot.refresh();
    return snapshot.error() === null;
  };
  const dropLocally = (id: string) => setPasskeys(passkeys().filter((passkey) => passkey.id !== id));
  const deleteFailure = (status: number): string => {
    if (status === 401) return t().passkeyDeleteSessionExpired;
    if (status === 403) return t().passkeyDeleteForbidden;
    if (status === 404) return t().passkeyDeleteNotFound;
    return t().passkeyDeleteFailed;
  };
  const removeMutation = mutation.create({
    mutation: async ([passkey]: [passkey: WebAuthnPasskey], { abortSignal }) => {
      setDeleteError(null);
      try {
        const res = await apiClient.me.passkeys[":id"]
          .$delete({ param: { id: passkey.id } }, { init: { signal: abortSignal } })
          .catch(() => null);
        if (!res) {
          // No response: the deletion may or may not have happened, so show the server's state.
          await reload();
          throw new Error(t().passkeyDeleteUnconfirmed);
        }
        // After a confirmed deletion the server's list is the truth; fall back to the local list offline.
        if (res.ok) {
          if (!(await reload())) dropLocally(passkey.id);
          return;
        }
        const code = await safeErrorCode(res);
        const adminMessage = adminAuthorityErrorMessage(code, locale());
        if (adminMessage) throw new Error(adminMessage);
        // The delete is owner-scoped, so 404 means this account has no such passkey (any more).
        if (res.status === 404 && !(await reload())) dropLocally(passkey.id);
        throw new Error(`${deleteFailure(res.status)} ${t().errorCode({ code })}`);
      } catch (cause) {
        if (abortSignal.aborted) throw cause;
        setDeleteError(cause instanceof Error ? cause.message : t().passkeyDeleteFailed);
        throw cause;
      }
    },
  });
  const remove = async (passkey: WebAuthnPasskey) => {
    const agreed = await confirm({
      title: t().deletePasskey,
      description: t().deletePasskeyConfirm({ name: passkey.name }),
      confirm: t().delete,
      danger: true,
      cancel: t().cancel,
    });
    if (agreed) return removeMutation.mutate([passkey]);
  };

  const line = (passkey: WebAuthnPasskey) =>
    [
      t().created({ date: dates.formatDate(passkey.createdAt, { locale: locale(), timeZone: props.timeZone }) }),
      passkey.lastUsedAt
        ? t().used({ date: dates.formatDateTimeRelative(passkey.lastUsedAt, { locale: locale(), timeZone: props.timeZone, base }) })
        : t().neverUsed,
      // how the key reaches the browser, in words (the raw WebAuthn names mean nothing to people)
      ...(transportWords(passkey.transports, t()).length > 0 ? [transportWords(passkey.transports, t()).join(", ")] : []),
    ].join(" · ");

  const section = () => (
    <Section id="passkeys" title={t().passkeys} summary={words().passkeyIntro}>
      <Show when={deleteError()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>

      <Show
        when={passkeys().length > 0}
        fallback={
          <Empty
            illustration={<Illustration name="welcome" />}
            text={t().noPasskeys}
            inlineAction={{ label: t().noPasskeysAction, busy: busy(), onClick: () => openCreate() }}
          />
        }
      >
        <For each={passkeys()}>
          {(passkey) => (
            <Row
              icon="fingerprint"
              lines={[passkey.name, line(passkey)]}
              meta={passkey.backedUp ? t().synced : undefined}
              end={
                <Button
                  danger
                  variant="ghost"
                  icon="trash"
                  label={t().deleteNamedPasskey({ name: passkey.name })}
                  disabled={deleting()}
                  mutation={removeMutation}
                  failed={false}
                  action={() => void remove(passkey)}
                />
              }
            />
          )}
        </For>
      </Show>
      <Show when={passkeys().length === 1}>
        <Notice tone="note" icon="key">
          {words().secondPasskey}
        </Notice>
      </Show>
    </Section>
  );

  const dialog = () => (
    <Dialog
      title={t().addPasskey}
      open={open()}
      onOpenChange={(next) => !busy() && setOpen(next)}
      foot={
        <>
          <Button disabled={busy()} onClick={() => setOpen(false)}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="fingerprint" mutation={registration} failed={false} action={() => void create()}>
            {t().addPasskey}
          </Button>
        </>
      }
    >
      <Field
        name="name"
        label={t().name}
        hint={t().passkeyNameDescription}
        error={tried() && !name().trim() ? t().passkeyNameRequired : undefined}
        required
      >
        <Input
          value={name()}
          onInput={setName}
          placeholder={t().passkeyNamePlaceholder}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isComposingKey(event)) void create();
          }}
        />
      </Field>
      <Show when={error()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
    </Dialog>
  );
  return { section, dialog, add: () => openCreate() };
};
