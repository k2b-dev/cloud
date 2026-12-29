import type { AdminServiceAccountOwner } from "@k2b/cloud/contracts";
import { apiKeyStateMark } from "@k2b/cloud/shared/api-key-state";
import { useLocale } from "@k2b/ui";
import { Button, Chip, Dialog, Facts, Notice } from "@k2b/ui/v2";
import { Show } from "solid-js";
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

/** The mark of a key; a key that works no more keeps the symbol of a closed key in the colour of its state. */
export const keyMark = (entry: AccountKey): { icon: string; color: string } =>
  entry.state === "revoked"
    ? { icon: "key-off", color: "#dc2626" }
    : entry.state === "active"
      ? { icon: "key", color: "#2563eb" }
      : { icon: "key-off", color: "#d97706" };

/** Who owns the account of a key. Only the app of an object knows its title, so the kind and ID stand here. */
export const ownerWords = (words: ApiKeyMessages, owner: AdminServiceAccountOwner): string =>
  owner.kind === "person" ? owner.name : owner.kind === "resource" ? `${owner.ref.type} · ${owner.ref.id}` : words.organization;

/** Whether a key works, or what stops it: the same words and mark in the list and in the open key. */
export function KeyStateChip(props: { state: AccountKey["state"] }) {
  const locale = useLocale();
  const mark = () => apiKeyStateMark(props.state, locale());
  return <Chip status={mark().status}>{mark().label}</Chip>;
}

/**
 * One key opened from the list (on the phone the only way to its deeds): its facts, and "Revoke" until it is revoked. A deed closes this dialog first and opens its own, so no dialog stands on another.
 */
export function KeyDialog(props: {
  entry: AccountKey | null;
  close: () => void;
  revoke: (entry: AccountKey) => void;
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
              when={entry().state !== "revoked" && !props.managedAt}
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
              <Button danger icon="key-off" onClick={() => props.revoke(entry())}>
                {t().revoke}
              </Button>
            </Show>
          }
        >
          <Facts
            items={[
              { label: words().account, value: entry().account.name },
              { label: words().belongsTo, value: ownerWords(words(), entry().owner) },
              { label: words().prefix, value: entry().prefix, mono: true },
              { label: t().status, value: <KeyStateChip state={entry().state} /> },
              { label: t().created, value: entry().created },
              { label: t().lastUsed, value: entry().lastUsed ?? words().neverUsed },
              { label: t().expires, value: entry().expires ?? words().never },
            ]}
          />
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
