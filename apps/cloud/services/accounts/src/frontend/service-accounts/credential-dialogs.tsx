import { coreClient } from "@k2b/cloud/clients/core";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Chip, Dialog, Facts, Notice, Text, useToast } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { z } from "zod";
import { apiClient } from "@/api/client";
import { type AccountsMessages, useAccountsMessages } from "../messages";
import type { AccountKey } from "./api-key-row";
import { type ApiKeyMessages, useApiKeyMessages } from "./messages";

/** Revokes one key through the Accounts API; a refusal carries the server's sentence, anything else `fallback`. */
export const revokeCredential = async (credentialId: string, fallback: string, signal?: AbortSignal): Promise<void> => {
  const response = await apiClient["service-accounts"].credentials[":id"]
    .$delete({ param: { id: credentialId } }, { init: { signal } })
    .catch(() => null);
  if (response?.ok) return;
  const body = z.object({ message: z.string() }).safeParse(await response?.json().catch(() => null));
  throw new Error(body.success ? body.data.message : fallback);
};

export const accessLabel = (t: AccountsMessages, access: AccountKey["access"]) =>
  access === "models" ? t.modelsOnlyKey : access === "legacy" ? t.legacyLimitedKey : t.fullKeyAccess;

/**
 * The mark of a key: its purpose in its colour (full access, AI models only, an agent's legacy key); a key that works
 * no more keeps the symbol of a closed key in the colour of its state.
 */
export const keyMark = (entry: AccountKey): { icon: string; color: string } =>
  !entry.active
    ? { icon: "key-off", color: "#dc2626" }
    : entry.expired
      ? { icon: "key-off", color: "#d97706" }
      : entry.access === "models"
        ? { icon: "sparkles", color: "#7c3aed" }
        : entry.access === "legacy"
          ? { icon: "lock", color: "#b45309" }
          : { icon: "key", color: "#2563eb" };

const statusChip = (t: AccountsMessages, row: AccountKey) =>
  row.active ? <Chip status="ok">{t.active}</Chip> : <Chip status="bad">{t.revoked}</Chip>;

/**
 * One key opened from the list (on the phone the only way to its deeds): its facts, and "Replace" and "Revoke" while
 * it is active. A deed closes this dialog first and opens its own, so no dialog stands on another.
 */
export function KeyDialog(props: {
  entry: AccountKey | null;
  close: () => void;
  revoke: (entry: AccountKey) => void;
  replace: (entry: AccountKey, serviceAccountId: string) => void;
  /** Where the key is managed instead (an app's rotating keys): the dialog offers no deed, only the way there. */
  managedAt?: string;
}) {
  const t = useAccountsMessages();
  const words = useApiKeyMessages();
  return (
    <Show when={props.entry}>
      {(entry) => (
        <Dialog
          title={words().keyOf({ name: entry().name })}
          open
          onOpenChange={(open) => {
            if (!open) props.close();
          }}
          foot={
            <Show
              when={entry().active && !props.managedAt}
              fallback={
                <Show when={props.managedAt} fallback={<Button onClick={props.close}>{t().close}</Button>}>
                  {(href) => (
                    <Button href={href()} forward>
                      {words().openAppKeys}
                    </Button>
                  )}
                </Show>
              }
            >
              <Show when={entry().replace}>
                {(target) => (
                  <Button icon="replace" onClick={() => props.replace(entry(), target().serviceAccountId)}>
                    {t().replaceKey}
                  </Button>
                )}
              </Show>
              <Button danger icon="key-off" onClick={() => props.revoke(entry())}>
                {t().revoke}
              </Button>
            </Show>
          }
        >
          <Facts
            items={[
              { label: words().access, value: accessLabel(t(), entry().access) },
              { label: words().prefix, value: entry().prefix, mono: true },
              { label: t().status, value: statusChip(t(), entry()) },
              { label: t().created, value: entry().created },
              { label: t().lastUsed, value: entry().lastUsed ?? words().neverUsed },
              { label: t().expires, value: entry().expires ?? words().never },
            ]}
          />
          <Show when={entry().access === "legacy"}>
            <Notice tone="note">{t().legacyLimitedKeyHint}</Notice>
          </Show>
          <Show when={props.managedAt}>
            <Notice tone="note" icon="apps">
              {words().appKeysManaged}
            </Notice>
          </Show>
        </Dialog>
      )}
    </Show>
  );
}

/** The one question before a key is revoked; it resolves whether the key is gone. */
export const confirmRevoke = async (t: AccountsMessages, words: ApiKeyMessages, entry: AccountKey) =>
  Dialog.confirm({
    title: words.revokeTitle({ name: entry.name }),
    description: words.revokeConsequence,
    confirm: t.revoke,
    danger: true,
    cancel: t.cancel,
  });

const CreatedSchema = z.object({ token: z.string().min(1) });

/**
 * Replacing an agent's legacy key: the new key is created first and shown once; the old key is revoked only on an
 * explicit press. Closing earlier keeps both keys, so a program that still uses the old one never stops by surprise.
 */
export function ReplaceKeyDialog(props: {
  name: string;
  serviceAccountId: string;
  credentialId: string;
  /** `changed` when a key was created, may have been, or the old one was revoked: the list must be read again. */
  close: (changed: boolean) => void;
}) {
  const t = useAccountsMessages();
  const toast = useToast();
  const [token, setToken] = createSignal<string | null>(null);
  // A lost answer may follow a created key: never offer a second creation, and let the list show what exists.
  const [uncertain, setUncertain] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const busy = () => creation.loading() || revocation.loading();

  const creation = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      setError(null);
      const response = await coreClient.admin.identity["service-accounts"][":id"]["api-keys"]
        .$post(
          { param: { id: props.serviceAccountId }, json: { name: props.name, access: "full", expiresAt: null } },
          { init: { signal: abortSignal } },
        )
        .catch(() => null);
      const body: unknown = await response?.json().catch(() => null);
      if (response && !response.ok && response.status < 500) {
        const refused = z.object({ message: z.string() }).safeParse(body);
        throw new Error(refused.success ? refused.data.message : t().replaceKeyFailed);
      }
      const created = CreatedSchema.safeParse(response?.ok ? body : null);
      if (!created.success) {
        setUncertain(true);
        throw new Error(t().replaceKeyUncertain);
      }
      return created.data.token;
    },
    onError: (cause) => setError(cause.message),
  });
  const create = async () => {
    if (busy() || uncertain() || token()) return;
    if ((await creation.mutate()) === "success") {
      setToken(creation.data());
      toast(t().replaceKeyCreated, { status: "ok" });
      // The create button leaves; focus goes to the copy button of the new key.
      queueMicrotask(() =>
        document.querySelector<HTMLButtonElement>('[data-k2-part="Dialog"] [data-k2-part="Facts"] button')?.focus({ preventScroll: true }),
      );
    }
  };
  const revocation = mutation.create({
    mutation: (_: void, { abortSignal }) => {
      setError(null);
      return revokeCredential(props.credentialId, t().revokeApiKeyFailed, abortSignal);
    },
    onError: (cause) => setError(cause.message),
  });
  const revokeOld = async () => {
    if (busy()) return;
    if ((await revocation.mutate()) === "success") props.close(true);
  };
  const close = () => {
    if (!busy()) props.close(token() !== null || uncertain());
  };

  return (
    <Dialog
      title={t().replaceKeyTitle({ name: props.name })}
      open
      // While the new key shows, a stray press outside would lose its one copy: only the buttons, × and Escape close.
      dismissible={token() === null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      foot={
        <Show
          when={token()}
          fallback={
            <>
              <Button onClick={close} disabled={creation.loading()}>
                {t().cancel}
              </Button>
              <Button variant="primary" icon="key" mutation={creation} failed={false} disabled={uncertain()} action={() => void create()}>
                {t().replaceKeyCreate}
              </Button>
            </>
          }
        >
          <Button onClick={() => props.close(true)} disabled={revocation.loading()}>
            {t().replaceKeyLater}
          </Button>
          <Button variant="primary" danger icon="key-off" mutation={revocation} failed={false} action={() => void revokeOld()}>
            {t().replaceKeyRevokeOld}
          </Button>
        </Show>
      }
    >
      <Text>{t().replaceKeyIntro}</Text>
      <Show when={token()}>
        {(value) => (
          <>
            <Notice tone="warn" icon="key">
              {t().machineKeyOneTime}
            </Notice>
            <Facts items={[{ label: t().apiKey, value: value(), copy: value(), mono: true }]} />
          </>
        )}
      </Show>
      <Show when={error()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
    </Dialog>
  );
}
