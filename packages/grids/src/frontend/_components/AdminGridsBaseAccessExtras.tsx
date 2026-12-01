import { principalLabel } from "@k2b/cloud/access/ui";
import type { AccessEntry } from "@k2b/cloud/contracts/shared";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { prompts, toast, useLocale } from "@k2b/ui";
import { Button, Row, Section, Text } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { gridsAdminMessages } from "../admin-messages";

// The v2 sections the base's access dialog adds below its list. A v2 module of its own, so the v1 administration
// menu that opens the dialog keeps its classes.

export type ScopedAccessEntry = AccessEntry & {
  resourceType: "base" | "customApp";
  resourceId: string;
  resourceName: string;
  tableId: string | null;
  tableName: string | null;
};

const readErrorMessage = (_response: unknown, fallback: string): Promise<string> => Promise.resolve(fallback);

/** App access, listed under the base's own access. Apps never inherit the base's access; revoking applies right away. */
const AppAccessList = (props: { baseId: string; entries: ScopedAccessEntry[]; signal?: AbortSignal }) => {
  const locale = useLocale();
  const t = () => gridsAdminMessages.resolve([locale()]).t;
  const label = (entry: AccessEntry) => principalLabel(entry, locale());
  const permissionLabel = (permission: AccessEntry["permission"]) => {
    if (permission === "none") return t().permissionNone;
    if (permission === "read") return t().permissionRead;
    if (permission === "write") return t().permissionWrite;
    return t().permissionAdmin;
  };
  const [entries, setEntries] = createSignal(props.entries);
  // The list is built before the dialog owns it, so it follows the dialog owner's signal instead of its own cleanup:
  // once the page changed, a late answer reports nothing.
  const disposed = () => props.signal?.aborted === true;
  const revoke = mutations.create<ScopedAccessEntry, ScopedAccessEntry>({
    mutation: async (entry) => {
      const response = await apiClient.admin.bases[":baseId"].access[":accessId"].$delete({
        param: { baseId: props.baseId, accessId: entry.id },
      });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().revokeAppFailed));
      return entry;
    },
    onSuccess: (entry) => {
      if (disposed()) return;
      setEntries((current) => current.filter((item) => item.id !== entry.id));
      toast.success(t().appAccessRevoked);
    },
    onError: (err) => {
      if (!disposed()) void prompts.error(err.message);
    },
  });
  props.signal?.addEventListener("abort", () => revoke.abort(), { once: true });
  // A section of the v2 access dialog: each app's own grant, revoked at once (it is not part of the dialog's draft).
  return (
    <Section title={t().appAccess} count={entries().length} summary={t().appAccessDescription}>
      <For each={entries()}>
        {(entry) => (
          <Row
            icon="app-window"
            lines={[entry.resourceName, `${label(entry)} · ${permissionLabel(entry.permission)}`]}
            end={
              <Button
                variant="ghost"
                icon="x"
                label={t().revokeAppFor({ name: label(entry) })}
                disabled={revoke.loading()}
                onClick={() => revoke.mutate(entry)}
              />
            }
          />
        )}
      </For>
    </Section>
  );
};

/** What the base's access covers, and the apps' own grants below it. */
export const BaseAccessExtras = (props: { baseId: string; description: string; appEntries: ScopedAccessEntry[]; signal?: AbortSignal }) => (
  <>
    <Text muted>{props.description}</Text>
    <Show when={props.appEntries.length > 0}>
      <AppAccessList baseId={props.baseId} entries={props.appEntries} signal={props.signal} />
    </Show>
  </>
);
