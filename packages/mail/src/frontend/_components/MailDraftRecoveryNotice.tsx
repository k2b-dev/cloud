import { prompts, useLocale } from "@k2b/ui";
import { Notice } from "@k2b/ui/v2";
import { createSignal, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { DraftRecoveryCopy, MailDraft } from "../../contracts";
import { readApiError } from "./api-response";
import { mailComposerMessages } from "./mail-composer-messages";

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
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const [openedSource, setOpenedSource] = createSignal<string>();
  const controller = new AbortController();
  // Keep the explicit selection across a lost response: the service returns its
  // already-created draft even though that copy is no longer unresolved.
  let selectedCopy: { source: string; id: string } | undefined;
  onCleanup(() => controller.abort());
  const open = async () => {
    if (busy()) return;
    setBusy(true);
    setError("");
    const source = props.draftId;
    const mailboxId = props.mailboxId;
    const revision = props.revision;
    try {
      let copyId = selectedCopy?.source === source ? selectedCopy.id : undefined;
      if (!copyId) {
        const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["recovery-copies"].$get(
          { param: { mailboxId, draftId: source } },
          { init: { signal: controller.signal } },
        );
        if (!response.ok) throw new Error(await readApiError(response, t().recoveryCopiesFailed));
        const copies: DraftRecoveryCopy[] = await response.json();
        const eligible = copies.filter((copy) => {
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
          if (!selected || controller.signal.aborted) return;
          copy = eligible.find((item) => item.id === selected.recoveryCopyId);
          if (!copy) throw new Error(t().recoveryCopyUnavailable);
        }
        copyId = copy.id;
        selectedCopy = { source, id: copyId };
      }
      if (controller.signal.aborted || source !== props.draftId || mailboxId !== props.mailboxId) return;
      const opened = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["recovery-copies"][":recoveryCopyId"].restore.$post(
        {
          param: { mailboxId, draftId: source, recoveryCopyId: copyId },
          json: { expectedRevision: revision, asNew: true },
        },
        { init: { signal: controller.signal } },
      );
      if (!opened.ok) throw new Error(await readApiError(opened, t().saveAsNewFailed));
      const draft: MailDraft = await opened.json();
      if (controller.signal.aborted || source !== props.draftId || mailboxId !== props.mailboxId) return;
      props.onOpen(draft);
      setOpenedSource(source);
    } catch (failure) {
      if (!controller.signal.aborted && source === props.draftId && mailboxId === props.mailboxId)
        setError(failure instanceof Error ? failure.message : t().saveAsNewFailed);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  // A committed copy can disappear from the unresolved count before its
  // response arrives. Keep the pending action and any retry error mounted.
  return (
    <Show when={openedSource() !== props.draftId && (props.available !== false || busy() || error())}>
      <Notice
        tone={error() ? "bad" : "note"}
        icon="history"
        primary={{ label: t().openRecoveryAsNew, disabled: busy(), busy: busy(), onClick: () => void open() }}
      >
        <span role={error() ? "alert" : "status"}>{error() || t().closedRecoveryAvailable}</span>
      </Notice>
    </Show>
  );
}
