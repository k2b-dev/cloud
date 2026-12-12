import { AccessSummary, type GrantableLevel, type ResourceApiKey, ResourceApiKeys } from "@k2b/cloud/access/ui";
import { openAccessDialog } from "@k2b/cloud/access/v2";
import type { AccessEntry, Principal } from "@k2b/cloud/contracts";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { Button, Placeholder, prompts, Select, SettingsField, SettingsGroup, useLocale } from "@k2b/ui";
import { createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { isNoteDeletePermission, type NoteDeletePermission } from "@/lib/note-delete-permission";
import type { Notebook } from "../sidebar/types";
import { notebookSettingsMessages } from "./messages";
import { SaveStatus } from "./shared";
import { readErrorMessage } from "./utils";

function RetryButton(props: { loading: boolean; onClick: () => void }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  return (
    <Button type="button" variant="secondary" size="sm" disabled={props.loading} onClick={props.onClick}>
      <i class={props.loading ? "ti ti-loader-2 animate-spin" : "ti ti-refresh"} aria-hidden="true" />
      {t().retry}
    </Button>
  );
}

export function ApiKeysSection(props: { notebook: Notebook }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const apiKeys = query.create({
    source: () => props.notebook.id,
    load: async (notebookId, { abortSignal }): Promise<ResourceApiKey[]> => {
      const response = await apiClient[":id"]["api-keys"].$get({ param: { id: notebookId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().apiKeysLoadFailed));
      return ((await response.json()) as { items: ResourceApiKey[] }).items;
    },
  });
  const [reconcileError, setReconcileError] = createSignal<string | null>(null);
  const reconcile = () => {
    setReconcileError(null);
    void apiKeys.invalidate().catch(() => setReconcileError(t().apiKeysReconcileFailed));
  };

  return (
    <SettingsGroup title={t().integrationAccess} description={t().integrationAccessDescription}>
      <Show when={!apiKeys.loading()} fallback={<Placeholder state="loading" variant="panel" title={t().loadingApiKeys} />}>
        <Show
          when={apiKeys.data()}
          keyed
          fallback={
            <Placeholder
              state="error"
              variant="panel"
              title={t().couldNotLoadApiKeys}
              description={apiKeys.error()?.message ?? t().apiKeysCouldNotLoad}
              action={<RetryButton loading={apiKeys.refreshing()} onClick={() => void apiKeys.refresh()} />}
            />
          }
        >
          {(items) => (
            <ResourceApiKeys
              title={t().apiKeys}
              description={t().apiKeysPanelDescription}
              initialKeys={items}
              createKey={async (input) => {
                const response = await apiClient[":id"]["api-keys"].$post({
                  param: { id: props.notebook.id },
                  json: input,
                });
                if (!response.ok) throw new Error(await readErrorMessage(response, t().createApiKeyFailed));
                const created = (await response.json()) as { credential: ResourceApiKey; token: string };
                reconcile();
                return created;
              }}
              revokeKey={async (credentialId) => {
                const response = await apiClient[":id"]["api-keys"][":credentialId"].$delete({
                  param: { id: props.notebook.id, credentialId },
                });
                if (!response.ok) throw new Error(await readErrorMessage(response, t().revokeApiKeyFailed));
                reconcile();
              }}
            />
          )}
        </Show>
      </Show>
      <Show when={reconcileError()}>
        <div class="flex items-center justify-between gap-2 text-xs text-amber-700 dark:text-amber-300">
          <span>{reconcileError()}</span>
          <RetryButton loading={apiKeys.refreshing()} onClick={() => reconcile()} />
        </div>
      </Show>
    </SettingsGroup>
  );
}

/** Object keys have their own tab; every other grant, agents included, belongs to who may use the notebook. */
const visibleEntries = (entries: AccessEntry[]) => entries.filter((entry) => entry.serviceAccountKind !== "resource_bound");

export function PermissionsSection(props: { notebook: Notebook }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const accessEntries = query.create({
    source: () => props.notebook.id,
    load: async (notebookId, { abortSignal }): Promise<AccessEntry[]> => {
      const response = await apiClient[":id"].access.$get({ param: { id: notebookId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().permissionsLoadFailed));
      return (await response.json()) as AccessEntry[];
    },
  });
  const [reconcileError, setReconcileError] = createSignal<string | null>(null);
  const reconcile = async () => {
    setReconcileError(null);
    try {
      await accessEntries.invalidate();
    } catch {
      setReconcileError(t().accessReconcileFailed);
    }
  };
  // Set by every saved change, also when a later one fails and the person discards the rest.
  let wrote = false;
  // A plain guard, not a loading state: a disabled button could not take focus back when the dialog closes.
  let running = false;
  const grantAccess = async (principal: Principal, permission: GrantableLevel) => {
    const response = await apiClient[":id"].access.$post({
      param: { id: props.notebook.id },
      json: { principal, permission },
    });
    if (!response.ok) throw new Error(await readErrorMessage(response, t().grantAccessFailed));
    wrote = true;
    return (await response.json()) as AccessEntry;
  };
  const updateAccess = async (accessId: string, permission: GrantableLevel) => {
    const response = await apiClient[":id"].access[":accessId"].$patch({
      param: { id: props.notebook.id, accessId },
      json: { permission },
    });
    if (!response.ok) throw new Error(await readErrorMessage(response, t().updateAccessFailed));
    wrote = true;
  };
  const revokeAccess = async (accessId: string) => {
    const response = await apiClient[":id"].access[":accessId"].$delete({
      param: { id: props.notebook.id, accessId },
    });
    if (!response.ok) throw new Error(await readErrorMessage(response, t().revokeAccessFailed));
    wrote = true;
  };
  // Changes are collected in the dialog and saved together; the list here shows what is stored.
  const edit = async () => {
    // The list missed a saved change: read it first, so the dialog never starts from an old list.
    if (reconcileError()) {
      await reconcile();
      if (reconcileError()) return;
    }
    const entries = accessEntries.data();
    if (!entries) return;
    wrote = false;
    await openAccessDialog({
      target: { type: "notebooks.notebook", id: props.notebook.id },
      resourceName: props.notebook.name,
      subtitle: t().accessDialogSubtitle,
      initialEntries: visibleEntries(entries),
      grantAccess,
      updateAccess,
      revokeAccess,
    });
    // Awaited, so a second click waits for the saved list instead of opening the old one.
    if (wrote) await reconcile();
  };
  const run = () => {
    if (running || accessEntries.refreshing()) return;
    running = true;
    edit()
      .catch((error: Error) => prompts.error(error.message))
      .finally(() => {
        running = false;
      });
  };

  return (
    <SettingsGroup title={t().peopleGroups} description={t().peopleGroupsDescription}>
      <SettingsGroup.Action>
        <Button
          size="sm"
          variant="secondary"
          disabled={!accessEntries.data()}
          aria-disabled={accessEntries.refreshing() || undefined}
          onClick={run}
        >
          <i class={accessEntries.refreshing() ? "ti ti-loader-2 animate-spin" : "ti ti-lock-access"} aria-hidden="true" />
          {t().editAccess}
        </Button>
      </SettingsGroup.Action>
      <Show when={!accessEntries.loading()} fallback={<Placeholder state="loading" variant="panel" title={t().loadingAccess} />}>
        <Show
          when={accessEntries.data()}
          fallback={
            <Placeholder
              state="error"
              variant="panel"
              title={t().couldNotLoadAccess}
              description={accessEntries.error()?.message ?? t().accessCouldNotLoad}
              action={<RetryButton loading={accessEntries.refreshing()} onClick={() => void accessEntries.refresh()} />}
            />
          }
        >
          {(entries) => <AccessSummary entries={visibleEntries(entries())} />}
        </Show>
      </Show>
      <Show when={reconcileError()}>
        <div class="flex items-center justify-between gap-2 text-xs text-amber-700 dark:text-amber-300">
          <span>{reconcileError()}</span>
          <RetryButton loading={accessEntries.refreshing()} onClick={() => void reconcile()} />
        </div>
      </Show>
    </SettingsGroup>
  );
}

/** Admins choose whether everyone who can write, or only admins, may delete and lock notes. Editing stays open to writers. */
export function NoteDeleteAndLockSection(props: { notebook: Notebook; onNotebookChange: (notebook: Notebook) => void }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const mutation = mutations.create<Notebook, NoteDeletePermission>({
    mutation: async (next, { abortSignal }) => {
      const res = await apiClient[":id"].$patch(
        { param: { id: props.notebook.id }, json: { noteDeletePermission: next } },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await readErrorMessage(res, t().updateFailed));
      return res.json();
    },
    onSuccess: (next) => props.onNotebookChange(next),
  });
  onCleanup(mutation.abort);

  return (
    <SettingsGroup title={t().deletingAndLockingNotes} description={t().deletingAndLockingNotesDescription}>
      <SettingsField label={t().whoMayDeleteAndLockNotes} description={t().whoMayDeleteAndLockNotesHelp} error={() => undefined}>
        <Select
          aria-label={t().whoMayDeleteAndLockNotes}
          value={() => props.notebook.noteDeletePermission}
          onValueChange={(next) => {
            if (!mutation.loading() && isNoteDeletePermission(next) && next !== props.notebook.noteDeletePermission) {
              void mutation.mutate(next);
            }
          }}
          options={[
            { value: "write", label: t().deleteByWriters, icon: "ti ti-pencil" },
            { value: "admin", label: t().deleteByAdmins, icon: "ti ti-shield" },
          ]}
          searchable={false}
          clearable={false}
          disabled={mutation.loading()}
        />
      </SettingsField>
      <SaveStatus loading={mutation.loading()} error={mutation.error()?.message} retry={() => void mutation.retry()} />
    </SettingsGroup>
  );
}
