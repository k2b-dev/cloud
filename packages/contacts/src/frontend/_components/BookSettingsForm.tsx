import type { GrantableLevel } from "@k2b/cloud/access/ui";
import { AccessEditor, type ResourceApiKey, ResourceApiKeys } from "@k2b/cloud/access/v2";
import type { AccessEntry, Principal } from "@k2b/cloud/contracts";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { TagEditor, toast } from "@k2b/ui";
import {
  createDraft,
  createSettings,
  describeChanges,
  Failed,
  Field,
  Input,
  Loading,
  Section,
  SettingsDialog,
  useLocale,
} from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { ContactBook, ContactTag } from "../../service";
import { readErrorMessage } from "./api";
import BookActions from "./BookActions";
import type { BookSettingsContext } from "./BookSettingsDialog";
import { bookMessages } from "./book-messages";
import { createBlockedReconciliation, createQueuedReconciliation, settingsInteractionBlocked } from "./book-settings-reconcile";
import DeleteBookButton from "./DeleteBookButton";

type Props = {
  context: () => BookSettingsContext;
  initialTab?: string;
  protectDraft?: boolean;
  onClose: () => void;
  onDeleted: () => void;
  onWorkspaceChange: () => void;
  onReconcile: () => Promise<void>;
};

/** Contact book settings for book administrators. */
export default function BookSettingsForm(props: Props) {
  const locale = useLocale();
  const t = () => bookMessages.resolve([locale()]).t;
  const bookId = () => props.context().book.id;
  const settings = createSettings();
  const draft = createDraft({ name: props.context().book.name, description: props.context().book.description ?? "" });
  const name = () => draft.value().name;
  const savedName = () => draft.stored().name;
  const [tagEditorDirty, setTagEditorDirty] = createSignal(false);
  const [reconcileError, setReconcileError] = createSignal<string | null>(null);
  const [settingsReconciling, setSettingsReconciling] = createSignal(false);
  const [ownerRequestCount, setOwnerRequestCount] = createSignal(0);
  const [deleteBookActive, setDeleteBookActive] = createSignal(false);
  const [tagReconcileError, setTagReconcileError] = createSignal<string | null>(null);
  const [tagReconciling, setTagReconciling] = createSignal(false);
  let deleteTagConfirming = false;
  let disposed = false;
  const nameError = () => (name().trim() ? undefined : t().bookNameRequired);
  const settingsCoverage = createQueuedReconciliation(props.onReconcile, (state) => {
    setSettingsReconciling(state.reconciling);
    setReconcileError(state.error);
  });
  const reconcile = settingsCoverage.run;
  const coverageBlocked = () => settingsReconciling() || reconcileError() !== null;

  const updateMutation = mutations.create<ContactBook, { bookId: string; name: string; description: string | null }>({
    mutation: async (input, { abortSignal }) => {
      const response = await apiClient.books[":bookId"].$patch(
        {
          param: { bookId: input.bookId },
          json: { name: input.name, description: input.description },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().updateBookFailed));
      return response.json();
    },
    onSuccess: (book) => {
      draft.saved({ name: book.name, description: book.description ?? "" });
      props.onWorkspaceChange();
    },
  });
  settings.add({
    changes: () => describeChanges(draft, { name: t().bookNameLabel, description: t().descriptionLabel }),
    invalid: () => !!nameError() || coverageBlocked(),
    discard: draft.discard,
    save: async () => {
      if (
        (await updateMutation.mutate({ bookId: bookId(), name: name().trim(), description: draft.value().description.trim() || null })) !==
        "success"
      )
        throw updateMutation.error();
      await reconcile(t().settingsSavedReloadFailed);
    },
  });

  type TagValue = { name: string; color: string };
  const createTagMutation = mutations.create<ContactTag, { bookId: string; value: TagValue }>({
    mutation: async (input, { abortSignal }) => {
      const response = await apiClient.books[":bookId"].tags.$post(
        { param: { bookId: input.bookId }, json: input.value },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().createTagFailed));
      return response.json();
    },
  });

  const updateTagMutation = mutations.create<ContactTag, { bookId: string; tagId: string; value: TagValue }>({
    mutation: async (input, { abortSignal }) => {
      const response = await apiClient.books[":bookId"].tags[":tagId"].$patch(
        { param: { bookId: input.bookId, tagId: input.tagId }, json: input.value },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().updateTagFailed));
      return response.json();
    },
  });

  const deleteTagMutation = mutations.create<void, { bookId: string; tagId: string }>({
    mutation: async (input, { abortSignal }) => {
      const response = await apiClient.books[":bookId"].tags[":tagId"].$delete(
        { param: { bookId: input.bookId, tagId: input.tagId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().deleteTagFailed));
    },
  });
  const tagOperationPending = () =>
    createTagMutation.loading() ||
    updateTagMutation.loading() ||
    deleteTagMutation.loading() ||
    tagReconciling() ||
    tagReconcileError() !== null;

  const tagCoverage = createBlockedReconciliation(props.onReconcile, (state) => {
    setTagReconciling(state.reconciling);
    setTagReconcileError(state.error);
  });

  const completeTagWrite = async (successMessage: string, failureMessage: string) => {
    props.onWorkspaceChange();
    await tagCoverage.run(failureMessage);
    if (!disposed) toast.success(successMessage);
  };

  const createTag = async (value: TagValue) => {
    if (disposed || settingsBusy()) return;
    const outcome = await createTagMutation.mutate({ bookId: bookId(), value: { ...value } });
    if (disposed) return;
    if (outcome === "error") throw createTagMutation.error();
    if (outcome !== "success") return;
    await completeTagWrite(t().tagCreated, t().tagCreatedReloadFailed);
  };
  const updateTag = async (tag: ContactTag, value: TagValue) => {
    if (disposed || settingsBusy()) return;
    const outcome = await updateTagMutation.mutate({ bookId: bookId(), tagId: tag.id, value: { ...value } });
    if (disposed) return;
    if (outcome === "error") throw updateTagMutation.error();
    if (outcome !== "success") return;
    await completeTagWrite(t().tagUpdated, t().tagUpdatedReloadFailed);
  };

  const deleteTag = async (tag: ContactTag) => {
    if (disposed || settingsBusy()) return;
    deleteTagConfirming = true;
    try {
      const confirmed = await settings.ask({
        title: t().deleteTagTitle,
        body: t().deleteTagConfirm({ name: tag.name }),
        confirm: t().delete,
        danger: true,
        cancel: t().cancel,
      });
      if (!confirmed || disposed) return;

      const outcome = await deleteTagMutation.mutate({ bookId: bookId(), tagId: tag.id });
      if (disposed) return;
      if (outcome === "error") throw deleteTagMutation.error();
      if (outcome !== "success") return;
      await completeTagWrite(t().tagDeleted, t().tagDeletedReloadFailed);
    } finally {
      deleteTagConfirming = false;
    }
  };

  const requestControllers = new Set<AbortController>();
  const runRequest = async <T,>(request: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    if (disposed) throw new DOMException(t().settingsClosedAbort, "AbortError");
    if (settingsBusy()) throw new Error(t().settingsChangeInProgress);
    const controller = new AbortController();
    requestControllers.add(controller);
    setOwnerRequestCount((count) => count + 1);
    try {
      const result = await request(controller.signal);
      if (disposed) throw new DOMException(t().settingsClosedAbort, "AbortError");
      return result;
    } finally {
      requestControllers.delete(controller);
      if (!disposed) setOwnerRequestCount((count) => Math.max(0, count - 1));
    }
  };

  // Set by every saved access change, also when a later one fails and the person discards the rest.
  let wroteAccess = false;

  const grantAccess = async (input: { bookId: string; principal: Principal; permission: GrantableLevel }): Promise<AccessEntry> => {
    const created = await runRequest(async (abortSignal) => {
      const response = await apiClient.books[":bookId"].access.$post(
        { param: { bookId: input.bookId }, json: { principal: input.principal, permission: input.permission } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().grantAccessFailed));
      return response.json();
    });
    wroteAccess = true;
    props.onWorkspaceChange();
    return created;
  };
  const updateAccess = async (input: { bookId: string; accessId: string; permission: GrantableLevel }): Promise<void> => {
    await runRequest(async (abortSignal) => {
      const response = await apiClient.books[":bookId"].access[":accessId"].$patch(
        { param: { bookId: input.bookId, accessId: input.accessId }, json: { permission: input.permission } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().updateAccessFailed));
    });
    wroteAccess = true;
    props.onWorkspaceChange();
  };
  const revokeAccess = async (input: { bookId: string; accessId: string }): Promise<void> => {
    await runRequest(async (abortSignal) => {
      const response = await apiClient.books[":bookId"].access[":accessId"].$delete(
        { param: { bookId: input.bookId, accessId: input.accessId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().revokeAccessFailed));
    });
    wroteAccess = true;
    props.onWorkspaceChange();
  };

  type CreateApiKeyInput = { name: string; expiresAt: string | null; permission: GrantableLevel };
  const createApiKey = async (input: {
    bookId: string;
    value: CreateApiKeyInput;
  }): Promise<{ credential: ResourceApiKey; token: string }> => {
    const created = await runRequest(async (abortSignal) => {
      const response = await apiClient.books[":bookId"]["api-keys"].$post(
        { param: { bookId: input.bookId }, json: input.value },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().createApiKeyFailed));
      return response.json();
    });
    props.onWorkspaceChange();
    reconcile(t().apiKeyCreatedReloadFailed);
    return created;
  };
  const revokeApiKey = async (input: { bookId: string; credentialId: string }): Promise<void> => {
    await runRequest(async (abortSignal) => {
      const response = await apiClient.books[":bookId"]["api-keys"][":credentialId"].$delete(
        { param: { bookId: input.bookId, credentialId: input.credentialId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().revokeApiKeyFailed));
    });
    props.onWorkspaceChange();
    reconcile(t().apiKeyRevokedReloadFailed);
  };

  onCleanup(() => {
    disposed = true;
    updateMutation.abort();
    createTagMutation.abort();
    updateTagMutation.abort();
    deleteTagMutation.abort();
    for (const controller of requestControllers) controller.abort();
    requestControllers.clear();
    tagCoverage.dispose();
    settingsCoverage.dispose();
  });

  const settingsActivityBlocked = () =>
    settingsInteractionBlocked({
      writePending: updateMutation.loading() || ownerRequestCount() > 0 || tagOperationPending() || deleteTagConfirming,
      childWritePending: deleteBookActive(),
      coveragePending: settingsReconciling(),
      coverageError: reconcileError() !== null,
    });
  const settingsBusy = settingsActivityBlocked;
  // Escape reads this outside the render owner. Keep the condition out of the JSX getter.
  const dialogBusy = () => settingsBusy() && !reconcileError() && !tagReconcileError();
  const access = () => (
    <Show when={props.context().accessEntries}>
      {(entries) => (
        <AccessEditor
          settings={settings}
          target={{ type: "contacts.book", id: bookId() }}
          resourceName={savedName()}
          canEdit={!coverageBlocked()}
          loadEntries={async (signal) => {
            const response = await apiClient.books[":bookId"].access.$get({ param: { bookId: bookId() } }, { init: { signal } });
            if (!response.ok) throw new Error(await readErrorMessage(response, t().updateAccessFailed));
            return (await response.json()).filter((entry) => entry.serviceAccountKind !== "resource_bound");
          }}
          initialEntries={entries().filter((entry) => entry.serviceAccountKind !== "resource_bound")}
          grantAccess={(principal, permission) => grantAccess({ bookId: bookId(), principal, permission })}
          updateAccess={(accessId, permission) => updateAccess({ bookId: bookId(), accessId, permission })}
          revokeAccess={(accessId) => revokeAccess({ bookId: bookId(), accessId })}
          afterSave={async () => {
            if (wroteAccess && !disposed) {
              wroteAccess = false;
              await reconcile(t().accessSavedReloadFailed);
            }
          }}
        />
      )}
    </Show>
  );
  const general = () => (
    <Section title={t().identityTitle} summary={t().identityDescription}>
      <Field name="book-name" label={t().bookNameLabel} hint={t().bookNameDescription} error={nameError()} required>
        <Input label={t().bookNameLabel} value={name()} onInput={(v) => draft.set("name", v)} />
      </Field>
      <Field name="book-description" label={t().descriptionLabel} hint={t().descriptionDescription}>
        <Input
          label={t().descriptionLabel}
          multiline
          rows={3}
          value={draft.value().description}
          onInput={(v) => draft.set("description", v)}
        />
      </Field>
    </Section>
  );
  const tags = () => (
    <Section title={t().vocabularyTitle} summary={t().vocabularyDescription}>
      <Show when={tagReconciling()}>
        <Loading rows={1} />
      </Show>
      <Show when={tagReconcileError()}>{(error) => <Failed quiet text={error()} onRetry={() => void tagCoverage.retry()} />}</Show>
      <TagEditor
        items={props.context().tags}
        onCreate={createTag}
        onUpdate={updateTag}
        onDelete={deleteTag}
        onDirtyChange={setTagEditorDirty}
        disabled={coverageBlocked() || tagReconciling() || tagReconcileError() !== null}
      />
    </Section>
  );
  const keys = () => (
    <Show when={props.context().apiKeys}>
      {(items) => (
        <ResourceApiKeys
          settings={settings}
          disabled={coverageBlocked() || tagEditorDirty()}
          title={t().integrationAccessTitle}
          description={t().integrationAccessDescription}
          initialKeys={items()}
          createKey={(value) => createApiKey({ bookId: bookId(), value })}
          revokeKey={(credentialId) => revokeApiKey({ bookId: bookId(), credentialId })}
        />
      )}
    </Show>
  );
  const transfer = () => (
    <Section title={t().contactDataTitle} summary={t().contactDataDescription}>
      <BookActions
        settings={settings}
        bookId={bookId()}
        canWrite={!coverageBlocked() && !settings.dirty() && !tagEditorDirty()}
        onImported={props.onWorkspaceChange}
      />
    </Section>
  );
  const danger = () => (
    <Section title={t().deleteBookTitle} summary={t().deleteBookGroupDescription}>
      <DeleteBookButton
        settings={settings}
        bookId={bookId()}
        bookName={savedName()}
        onDeleted={props.onDeleted}
        onPendingChange={setDeleteBookActive}
        disabled={coverageBlocked() || settings.dirty() || tagEditorDirty()}
      />
    </Section>
  );
  return (
    <SettingsDialog
      settings={settings}
      title={t().settingsTitle}
      meta={savedName()}
      initialTab={props.initialTab}
      busy={dialogBusy()}
      unsaved={tagEditorDirty()}
      onClose={props.onClose}
      notice={
        <Show when={reconcileError()}>{(error) => <Failed quiet text={error()} onRetry={() => void settingsCoverage.retry()} />}</Show>
      }
      tabs={[
        { id: "general", label: t().tabGeneral, icon: "address-book", group: t().groupBook, content: general },
        { id: "tags", label: t().tabTags, icon: "tags", group: t().groupBook, content: tags },
        ...(props.context().accessEntries
          ? [{ id: "access", label: t().tabAccess, icon: "shield", group: t().groupSharing, content: access }]
          : []),
        ...(props.context().apiKeys
          ? [{ id: "api-keys", label: t().tabApiKeys, icon: "key", group: t().groupSharing, content: keys }]
          : []),
        { id: "transfer", label: t().tabTransfer, icon: "arrows-exchange", group: t().groupData, content: transfer },
        ...(props.protectDraft ? [] : [{ id: "danger", label: t().tabDanger, icon: "trash", group: t().groupData, content: danger }]),
      ]}
    />
  );
}
