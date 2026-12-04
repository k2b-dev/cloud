import { mutation, query } from "@k2b/stdlib/solid";
import { prompts, useLocale } from "@k2b/ui";
import { Button, Notice } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { DraftRecoveryCopy, MailDraft } from "../../contracts";
import { readApiError } from "./api-response";
import { mailComposerMessages } from "./mail-composer-messages";

type OpenRecoveryIntent = { mailboxId: string; draftId: string; revision: number };

/** The same explicit recovery action in an ended composer and its read-only draft page. */
export default function MailDraftRecoveryNotice(props: {
  mailboxId: string;
  draftId: string;
  revision: number;
  currentActor: { kind: "user" | "service_account"; id: string };
  available?: boolean;
  onOpen: (draft: MailDraft) => void;
}) {
  const locale = useLocale();
  const t = () => mailComposerMessages.resolve([locale()]).t;
  const [requestedSource, setRequestedSource] = createSignal<string>();
  const [openedSource, setOpenedSource] = createSignal<string>();
  const copies = query.create<string, DraftRecoveryCopy[]>({
    source: () => props.draftId,
    enabled: () => requestedSource() === props.draftId,
    load: async (draftId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["recovery-copies"].$get(
        { param: { mailboxId: props.mailboxId, draftId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().recoveryCopiesFailed));
      return response.json();
    },
  });
  const open = mutation.create<MailDraft, OpenRecoveryIntent, OpenRecoveryIntent & { recoveryCopyId: string }>({
    abortOnCleanup: true,
    onBefore: async (intent, { cancel, signal }) => {
      setRequestedSource(intent.draftId);
      await copies.refresh();
      if (signal.aborted || intent.draftId !== props.draftId || intent.mailboxId !== props.mailboxId) return cancel();
      const failure = copies.error();
      if (failure) throw failure;
      const eligible = (copies.data() ?? []).filter((copy) => {
        const creator = copy.createdBy;
        return (
          copy.refusedDeviceInput &&
          (!copy.restoredAt || copy.openedDraftId) &&
          ((creator.kind === "user" && props.currentActor.kind === "user" && creator.userId === props.currentActor.id) ||
            (creator.kind === "service_account" &&
              props.currentActor.kind === "service_account" &&
              creator.serviceAccountId === props.currentActor.id))
        );
      });
      let copy = eligible[0];
      if (!copy) throw new Error(t().noRecoveryCopies);
      if (eligible.length > 1) {
        const selected = await prompts.form({
          title: t().openRecoveryAsNew,
          confirmText: t().openRecoveryAsNew,
          fields: {
            recoveryCopyId: {
              type: "select",
              label: t().recoveryCopy,
              required: true,
              default: copy.id,
              options: eligible.map((item) => ({
                id: item.id,
                label: item.content.body.replaceAll(/\s+/g, " ").slice(0, 80) || t().emptyMessage,
              })),
            },
          },
        });
        if (!selected || signal.aborted) return cancel();
        copy = eligible.find((item) => item.id === selected.recoveryCopyId);
        if (!copy) throw new Error(t().recoveryCopyUnavailable);
      }
      // The mutation keeps this selection on retry, including after a lost response.
      return { ...intent, recoveryCopyId: copy.id };
    },
    mutation: async (_, { mailboxId, draftId, recoveryCopyId, revision, abortSignal }) => {
      const opened = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["recovery-copies"][":recoveryCopyId"].restore.$post(
        {
          param: { mailboxId, draftId, recoveryCopyId },
          json: { expectedRevision: revision, asNew: true },
        },
        { init: { signal: abortSignal } },
      );
      if (!opened.ok) throw new Error(await readApiError(opened, t().saveAsNewFailed));
      return opened.json();
    },
    onSuccess: (draft, intent) => {
      if (!intent || intent.draftId !== props.draftId || intent.mailboxId !== props.mailboxId) return;
      props.onOpen(draft);
      setOpenedSource(intent.draftId);
    },
  });
  const inProgress = () => open.status() === "pending" || open.status() === "loading";
  const error = () => open.error()?.message;
  // A committed copy can disappear from the unresolved count before its
  // response arrives. Keep the pending action and any retry error mounted.
  return (
    <Show when={openedSource() !== props.draftId && (props.available !== false || inProgress() || error())}>
      <Notice tone={error() ? "bad" : "note"} icon="history">
        <span class="flex flex-wrap items-center justify-between gap-3">
          <span role={error() ? "alert" : "status"}>{error() || t().closedRecoveryAvailable}</span>
          <Button
            mutation={open}
            failed={false}
            action={() =>
              open.failure()?.retry() ?? open.mutate({ mailboxId: props.mailboxId, draftId: props.draftId, revision: props.revision })
            }
          >
            {t().openRecoveryAsNew}
          </Button>
        </span>
      </Notice>
    </Show>
  );
}
