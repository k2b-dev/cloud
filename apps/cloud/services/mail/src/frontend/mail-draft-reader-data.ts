import { getDateConfig, loadPendingApprovals } from "@k2b/cloud/server";
import type { Context } from "hono";
import type { MailAddress } from "../contracts";
import { drafts, type MailRequestContext, mailboxAccess, mailboxes, messages, senderIdentities } from "../service";
import { loadSendReviewContent } from "../service/capability-review-readers";
import { renderDraftBodyHtml } from "../service/compose-renderer";
import * as publicResources from "../service/public-resources";
import { mailComposerMessages } from "./_components/mail-composer-messages";
import { mailConversationUiMessages } from "./_components/mail-conversation-ui-messages";
import type { MailDraftDeed, MailDraftReaderData } from "./_components/v2/MailDraftReaderV2";
import { type DraftFileShown, mailDraftView } from "./mail-draft-view";
import { mailPageMessages } from "./pages-messages";
import { projectComposeData, projectSsrMailboxList, resolveSsrMailboxResourceId } from "./ssr-public-boundary";

const person = (address: Pick<MailAddress, "name" | "address">) =>
  address.name ? `${address.name} <${address.address}>` : address.address;

/** The address of a draft read in its mailbox: the Drafts list with the draft in the reader place. */
export const mailDraftViewHref = (mailboxShortId: string, folderShortId: string | null, draftShortId: string, review?: URLSearchParams) => {
  const params = new URLSearchParams();
  if (folderShortId) params.set("folder", folderShortId);
  params.set("draftView", draftShortId);
  for (const name of ["revision", "sendContent"]) {
    const value = review?.get(name);
    if (value !== null && value !== undefined) params.set(name, value);
  }
  return `/app/mail/${encodeURIComponent(mailboxShortId)}?${params}`;
};

/** The Drafts folder of a mailbox (public id), where a draft is read; null when the mailbox has none. */
export const draftsFolderShortId = async (context: MailRequestContext, mailboxId: string): Promise<string | null> => {
  const folders = await messages.listFolders(context, mailboxId);
  if (!folders.ok) return null;
  const folder = folders.data.find((candidate) => messages.isEffectiveDraftsFolder(candidate, folders.data));
  if (!folder) return null;
  return (await publicResources.publicIds("folders", [folder.id])).get(folder.id) ?? null;
};

/**
 * A draft as the mailbox's reader place shows it on UI v2 (the mockup's "Entwurf"), read once on the server: its head,
 * its approvals, every recipient, its text through the send path's own renderer, and its files with public ids. A review
 * link (`revision`, `sendContent`) shows the exact version under review with the send's own files, or says that version
 * is gone. Null when the person may not read the draft, which then answers as an unknown one.
 */
export const loadMailDraftReader = async (
  c: Context,
  input: {
    context: MailRequestContext;
    mailboxId: string;
    mailboxShortId: string;
    draftShortId: string;
    review: URLSearchParams;
    /** Where x and the phone's way back lead: the Drafts list as it was. */
    list: { label: string; href: string };
  },
): Promise<MailDraftReaderData | null> => {
  const { context, mailboxId, mailboxShortId, draftShortId } = input;
  const locale = context.locale ?? "en";
  const t = mailPageMessages.resolve([locale]).t;
  const ui = mailConversationUiMessages.resolve([locale]).t;
  const composer = mailComposerMessages.resolve([locale]).t;
  const draftId = await resolveSsrMailboxResourceId("drafts", mailboxId, draftShortId);
  if (!draftId) return null;
  const mailboxHref = `/app/mail/${encodeURIComponent(mailboxShortId)}`;
  // the same link the draft's send review uses, so the reader shows the approvals that would send this draft
  const approvalLink = `${mailboxHref}/compose/${encodeURIComponent(draftShortId)}`;
  const [result, write, approvals] = await Promise.all([
    drafts.getDraft(context, mailboxId, draftId),
    mailboxAccess.requireMailboxAccess(context, mailboxId, "write"),
    loadPendingApprovals(c, { app: "mail", link: approvalLink }),
  ]);
  if (!result.ok) return null;
  const draft = result.data;
  const subject = draft.subject || ui.noSubject;
  const text = {
    attachments: ui.attachments,
    noMessageBody: ui.noMessageBody,
    to: ui.to,
    close: t.draftClose,
    approvals: t.draftApprovals,
  };
  const base = { draftId: draftShortId, subject, list: input.list, text };
  const view = (
    shown: Parameters<typeof mailDraftView>[0]["draft"],
    files: DraftFileShown[],
    extra: { revision?: number; from?: string },
  ) =>
    mailDraftView({
      locale,
      dateConfig: getDateConfig(c),
      mailboxId: mailboxShortId,
      draftId: draftShortId,
      draft: shown,
      files,
      renderMarkdown: renderDraftBodyHtml,
      rights: write.ok ? "edit" : "read",
      waiting: approvals.count > 0,
      ...extra,
    });
  // A review link must show the exact message under review or say that it is gone; never today's draft in its place.
  const revision = input.review.get("revision");
  const sendHash = input.review.get("sendContent");
  const changed = (): MailDraftReaderData => ({
    ...base,
    ...view(draft, [], {}),
    facts: [],
    changed: {
      title: t.reviewChanged,
      text: t.reviewChangedDescription,
      current: { label: t.openCurrentDraftInline, href: mailDraftViewHref(mailboxShortId, null, draftShortId) },
    },
  });
  if (revision !== null && (!/^[1-9]\d*$/.test(revision) || Number(revision) !== draft.revision)) return changed();
  if (sendHash !== null && (revision === null || !/^[a-f0-9]{64}$/.test(sendHash) || !draft.senderIdentityId)) return changed();
  const content =
    sendHash !== null && draft.senderIdentityId
      ? await loadSendReviewContent({ context, mailboxId, draft, senderIdentityId: draft.senderIdentityId })
      : null;
  if (content && !content.ok) return changed();
  const reviewed = content?.ok ? content.data : null;
  if (reviewed && reviewed.contentHash !== sendHash) return changed();
  const [projected, identities, writable] = await Promise.all([
    projectComposeData({ mailbox: { id: mailboxId }, identities: [], draft }),
    !reviewed && draft.senderIdentityId ? senderIdentities.listSenderIdentities(context, mailboxId) : null,
    // the copy goes where the person may write new mail: this mailbox if they may, else the first one they may, found
    // among all their mailboxes (not only a first page of the readable ones)
    !write.ok && draft.state === "draft" ? mailboxes.writableMailboxForNewMail(context, mailboxId) : null,
  ]);
  const own = projected.draft ?? draft;
  // A review shows the send's files: the draft's own (in their order, with their download), then what the send adds
  // (the mailbox's logo, the contact card) without one.
  const files: DraftFileShown[] = reviewed
    ? reviewed.draft.attachments.map((file, index) => {
        const match = own.attachments[index];
        return match && match.filename === file.filename
          ? { id: match.id, filename: match.filename, contentType: match.contentType, byteLength: match.byteLength }
          : { filename: file.filename, ...(file.byteLength === undefined ? {} : { byteLength: file.byteLength }) };
      })
    : own.attachments;
  const sender = identities?.ok ? identities.data.find((identity) => identity.id === draft.senderIdentityId) : undefined;
  const from = reviewed
    ? person({ name: reviewed.from.name ?? null, address: reviewed.from.address ?? "" })
    : sender
      ? person({ name: sender.displayName || null, address: sender.fromAddress })
      : undefined;
  const target = writable?.ok && writable.data ? (await projectSsrMailboxList([writable.data]))[0]?.id : undefined;
  const currentActor =
    context.actor.kind === "user"
      ? { kind: "user" as const, id: context.actor.user.id }
      : context.actor.kind === "service_account"
        ? { kind: "service_account" as const, id: context.actor.serviceAccount.id }
        : null;
  const deed: MailDraftDeed | undefined =
    draft.state === "draft"
      ? write.ok
        ? {
            kind: "link",
            label: t.editDraft,
            icon: "pencil",
            href: `${mailboxHref}?${
              own.conversationId
                ? new URLSearchParams({ conversation: own.conversationId, draft: draftShortId })
                : new URLSearchParams({ draft: draftShortId })
            }`,
          }
        : {
            kind: "copy",
            label: t.draftCopy,
            source: { mailboxId: mailboxShortId, draftId: draftShortId },
            targetMailboxId: target ?? null,
            ...(target ? {} : { reason: t.draftCopyNowhere }),
            failed: t.draftCopyFailed,
          }
      : own.conversationId && draft.state !== "discarded"
        ? {
            kind: "link",
            label: composer.openMessage,
            icon: "mail-opened",
            href: `${mailboxHref}?${new URLSearchParams({ conversation: own.conversationId })}`,
          }
        : undefined;
  const shown = reviewed
    ? {
        ...draft,
        to: reviewed.draft.to,
        cc: reviewed.draft.cc,
        bcc: reviewed.draft.bcc,
        body: reviewed.draft.body,
        format: reviewed.draft.format,
      }
    : draft;
  return {
    ...base,
    ...view(shown, files, { ...(revision !== null ? { revision: draft.revision } : {}), ...(from ? { from } : {}) }),
    ...(deed ? { deed } : {}),
    ...(draft.state !== "draft" && draft.refusedRecoveryCopyCount && write.ok && write.data.scope !== "assigned" && currentActor
      ? { recovery: { revision: draft.revision, currentActor } }
      : {}),
    ...(approvals.count > 0 ? { approvals: { link: approvalLink, initial: approvals } } : {}),
  };
};
