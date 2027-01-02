import { AccessEditor } from "@k2b/cloud/access/v2";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { createDraft, Section, Select, Setting, type Settings, useLocale } from "@k2b/ui/v2";
import { onCleanup } from "solid-js";
import { apiClient } from "@/api/client";
import { isNoteDeletePermission, type NoteDeletePermission } from "@/lib/note-delete-permission";
import type { Notebook } from "../sidebar/types";
import { notebookSettingsMessages } from "./messages";
import { readErrorMessage } from "./utils";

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
      ownAccounts
      loadEntries={async (signal) => {
        // The accounts of the notebook itself stand under "Service accounts".
        const response = await apiClient[":id"].access.$get({ param: { id }, query: { ownAccounts: "false" } }, { init: { signal } });
        if (!response.ok) throw new Error(await readErrorMessage(response, t().permissionsLoadFailed));
        return response.json();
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
