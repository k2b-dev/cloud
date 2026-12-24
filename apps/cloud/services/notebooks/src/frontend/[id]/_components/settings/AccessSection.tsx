import { AccessEditor, type ResourceApiKey, ResourceApiKeys } from "@k2b/cloud/access/v2";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { createDraft, Failed, Loading, Section, Select, Setting, type Settings, useLocale } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "@/api/client";
import { isNoteDeletePermission, type NoteDeletePermission } from "@/lib/note-delete-permission";
import type { Notebook } from "../sidebar/types";
import { notebookSettingsMessages } from "./messages";
import { readErrorMessage } from "./utils";

export function ApiKeysSection(props: { settings: Settings; notebook: Notebook }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  // client-only: this panel mounts when the user opens settings or visits its tab.
  const apiKeys = query.create({
    enabled: () => !isServer,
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
    <>
      <Show
        when={apiKeys.data()}
        fallback={
          <Show when={apiKeys.error()} fallback={<Loading rows={3} />}>
            <Failed
              title={t().apiKeysNotLoadedTitle}
              titleLevel={4}
              text={t().tryAgainOffer}
              retryLabel={t().tryAgain}
              onRetry={() => void apiKeys.refresh()}
            />
          </Show>
        }
      >
        {(items) => (
          <ResourceApiKeys
            title={t().apiKeys}
            description={t().apiKeysPanelDescription}
            settings={props.settings}
            initialKeys={items()}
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
      <Show when={reconcileError()}>
        {(message) => (
          <Failed title={t().apiKeysStaleTitle} titleLevel={4} text={message()} retryLabel={t().reloadList} onRetry={reconcile} />
        )}
      </Show>
    </>
  );
}

export function PermissionsSection(props: { settings: Settings; notebook: Notebook }) {
  const locale = useLocale();
  const t = () => notebookSettingsMessages.resolve([locale()]).t;
  const id = props.notebook.id;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const options = { init: { signal: controller.signal } };
  return (
    <AccessEditor
      settings={props.settings}
      target={{ type: "notebooks.notebook", id }}
      resourceName={props.notebook.name}
      loadEntries={async (signal) => {
        const response = await apiClient[":id"].access.$get({ param: { id } }, { init: { signal } });
        if (!response.ok) throw new Error(await readErrorMessage(response, t().permissionsLoadFailed));
        const entries: AccessEntry[] = await response.json();
        return entries.filter((entry) => entry.serviceAccountKind !== "resource_bound");
      }}
      grantAccess={async (principal, permission) => {
        const response = await apiClient[":id"].access.$post({ param: { id }, json: { principal, permission } }, options);
        if (!response.ok) throw new Error(await readErrorMessage(response, t().grantAccessFailed));
        return response.json();
      }}
      updateAccess={async (accessId, permission) => {
        const response = await apiClient[":id"].access[":accessId"].$patch({ param: { id, accessId }, json: { permission } }, options);
        if (!response.ok) throw new Error(await readErrorMessage(response, t().updateAccessFailed));
      }}
      revokeAccess={async (accessId) => {
        const response = await apiClient[":id"].access[":accessId"].$delete({ param: { id, accessId } }, options);
        if (!response.ok) throw new Error(await readErrorMessage(response, t().revokeAccessFailed));
      }}
    />
  );
}

/** Admins choose whether everyone who can write, or only admins, may delete and lock notes. Editing stays open to writers. */
export function NoteDeleteAndLockSection(props: {
  settings: Settings;
  notebook: Notebook;
  onNotebookChange: (notebook: Notebook) => void;
}) {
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

  const draft = createDraft({ permission: props.notebook.noteDeletePermission });
  const label = (permission: NoteDeletePermission) => (permission === "write" ? t().deleteByWriters : t().deleteByAdmins);
  props.settings.add({
    changes: () =>
      draft.dirty()
        ? [t().whoMayDeleteAndLockNotes + " · " + label(draft.stored().permission) + " → " + label(draft.value().permission)]
        : [],
    discard: draft.discard,
    save: async () => {
      const sent = draft.value();
      if ((await mutation.mutate(sent.permission)) !== "success") throw mutation.error();
      draft.saved(sent);
    },
  });
  return (
    <Section title={t().deletingAndLockingNotes} summary={t().deletingAndLockingNotesDescription}>
      <Setting
        compact
        name="delete-permission"
        label={t().whoMayDeleteAndLockNotes}
        hint={t().whoMayDeleteAndLockNotesHelp}
        was={draft.dirty() ? label(draft.stored().permission) : undefined}
      >
        <Select
          label={t().whoMayDeleteAndLockNotes}
          value={draft.value().permission}
          onChange={(next) => {
            if (isNoteDeletePermission(next)) draft.set("permission", next);
          }}
          options={[
            { value: "write", label: t().deleteByWriters },
            { value: "admin", label: t().deleteByAdmins },
          ]}
        />
      </Setting>
    </Section>
  );
}
