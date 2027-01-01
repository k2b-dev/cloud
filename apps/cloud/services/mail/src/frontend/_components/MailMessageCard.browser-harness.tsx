import type { DateContext } from "@k2b/stdlib";
import { LocaleProvider } from "@k2b/ui";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import type { MessageDetail } from "../../service/messages";
import MailConversationReader from "./MailConversationReader";

const NO_DETAIL_ERRORS = {
  collaboration: null,
  tags: null,
  comments: null,
  assignableUsers: null,
  activity: null,
  reminder: null,
  keep: null,
  reference: null,
  summary: null,
  drafts: null,
};

/** The real reader with one message whose body has not arrived; the test answers its body requests. */
declare global {
  interface Window {
    mountReader: (locale: "en" | "de") => void;
    setHydration: (status: string) => void;
    setTextFailure: () => void;
    setAttachments: (state: MessageDetail["attachmentsState"]) => void;
  }
}

const now = "2026-08-16T12:00:00.000Z";
const pending: MessageDetail = {
  id: "Msg001",
  subject: "Quarterly review",
  messageId: "<quarterly-review@example.test>",
  internalDate: now,
  sentAt: now,
  from: [{ name: "Ada Example", address: "ada@example.test" }],
  to: [],
  preview: "",
  hasAttachments: false,
  replyTo: [],
  cc: [],
  flags: [],
  keywords: [],
  hydrationStatus: "envelope",
  attachmentsState: "loading",
  remoteAvailable: true,
  folderId: "Fold01",
  deletedOnServer: false,
  contentType: "text/plain",
  sizeBytes: 64,
  plainText: null,
  sanitizedHtml: null,
  forwardText: "",
  selectedHeaders: {},
  sourceAvailable: false,
  mailingList: null,
  remoteContent: { imageIds: [], allowedByRule: false, allowRules: [], sender: "ada@example.test", domain: "example.test" },
  delivery: null,
  attachments: [],
};

/** A message above 1 MB: its text is there, and its files are still on their way, failed or too large. */
const large = (state: MessageDetail["attachmentsState"]): MessageDetail => ({
  ...pending,
  subject: "Plans for the new stand",
  hydrationStatus: state === "complete" ? "complete" : "body",
  attachmentsState: state,
  contentType: "text/html",
  hasAttachments: true,
  plainText: "Hello,\n\nhere are the plans for the new stand.",
  sanitizedHtml:
    '<p>Hello,</p><p>here are the plans for the new stand. The drawing shows the front.</p><p><img src="cid:front@example.test" alt="Front" width="120" height="60"></p><p>Best regards<br>Ada</p>',
  attachments: [
    { id: "Att001", filename: "Stand plans.pdf", contentType: "application/pdf", contentId: null, sizeBytes: 20_447_232, checksum: null },
    {
      id: "Att002",
      filename: "Photos of the hall.zip",
      contentType: "application/zip",
      contentId: null,
      sizeBytes: 9_437_184,
      checksum: null,
    },
    { id: "Att003", filename: "front.png", contentType: "image/png", contentId: "<front@example.test>", sizeBytes: 68, checksum: null },
  ],
});

const noop = () => {};

window.mountReader = (locale) => {
  const host = document.getElementById("root");
  if (!host) throw new Error("Missing harness root");
  const [message, setMessage] = createSignal(pending);
  window.setHydration = (status) => setMessage({ ...pending, hydrationStatus: status });
  window.setAttachments = (state) => setMessage(large(state));
  window.setTextFailure = () =>
    setMessage({
      ...pending,
      hydrationStatus: "complete",
      attachmentsState: "complete",
      hydrationErrorCode: "MIME_TEXT_REPAIR_FAILED",
      sanitizedHtml: "<p>Readable HTML body</p>",
    });
  render(
    () => (
      <LocaleProvider locale={locale}>
        <div id="reader" class="flex h-[100dvh] min-h-0 flex-col overflow-hidden bg-[var(--ui-surface-raised)]">
          <MailConversationReader
            currentUserId="Usr001"
            mailboxId="Box001"
            requestUrl="/app/mail/Box001?conversation=Conv01"
            canWrite
            canAdmin={false}
            mailboxWide
            identities={[]}
            onOpenDeliverySettings={noop}
            selectionKey="Conv01"
            selectedConversationId="Conv01"
            selectedMessageId={null}
            unread={false}
            flagged={false}
            inJunk={false}
            keep={null}
            reference={null}
            subject={pending.subject}
            messages={[message()]}
            activity={[]}
            conversationSummary={null}
            conversationDrafts={[]}
            totalMessageCount={1}
            error={null}
            dateConfig={{ locale, timeZone: "Europe/Berlin" } as DateContext}
            readingFormat="automatic"
            theme="light"
            calendarIntegrationAvailable={false}
            collaboration={null}
            reminder={null}
            assignableUsers={[]}
            onCollaborationChange={noop}
            tags={[]}
            comments={[]}
            commentsCursor={null}
            detailErrors={NO_DETAIL_ERRORS}
            presence={[]}
            actionPending={false}
            structurePending={false}
            onAction={noop}
            onOpenHref={noop}
            onManageTags={noop}
            onMergeConversation={noop}
            onReassignMessage={noop}
            onAssignConversation={noop}
            onAssignConversationToMe={noop}
            assignment={null}
            workStatus={null}
            completionPending={false}
            onSetCompletion={noop}
            respondRequest={null}
            onRespondRequestHandled={noop}
            onSplitMessage={noop}
            onKeep={noop}
            onStopKeeping={noop}
            onSummarySaved={async () => {}}
            onReconcile={async () => {}}
            onReconcileAfterWrite={async () => {}}
            onClose={noop}
            replyPosition="bottom"
          />
        </div>
      </LocaleProvider>
    ),
    host,
  );
};
