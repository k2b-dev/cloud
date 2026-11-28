import { isCommandPath } from "@k2b/cloud/contracts/command-path";

export const mailDraftReturnHref = (value: string, mailboxId: string): string => (isCommandPath(value) ? value : `/app/mail/${mailboxId}`);

export const mailDraftHref = (mailboxId: string, draftId: string, returnHref: string, options: { popout?: boolean } = {}): string => {
  const query = new URLSearchParams({ return: mailDraftReturnHref(returnHref, mailboxId) });
  if (options.popout) query.set("window", "1");
  return `/app/mail/${mailboxId}/compose/${draftId}?${query}`;
};

/** A draft of the Drafts folder: a reply opens in its conversation, a new message as a window over the list (`?draft=`). */
export const mailDraftFolderHref = (mailboxId: string, draft: { id: string; conversationId: string | null }, listPath: string): string => {
  if (draft.conversationId) return mailDraftHref(mailboxId, draft.id, listPath);
  const target = new URL(listPath, "http://mail.local");
  target.searchParams.set("draft", draft.id);
  return `${target.pathname}${target.search}`;
};

export const mailConversationHref = (mailboxId: string, conversationId: string, returnHref: string): string => {
  const target = new URL(mailDraftReturnHref(returnHref, mailboxId), "http://mail.local");
  if (target.pathname !== `/app/mail/${mailboxId}`) return `${target.pathname}${target.search}${target.hash}`;
  target.searchParams.delete("message");
  target.searchParams.set("conversation", conversationId);
  return `${target.pathname}${target.search}`;
};

/**
 * Whether "In own window" opens an untouched seed in a window of its own (`mailDraftSeedHref`) instead of saving it as a
 * draft first. Only on v1: the v2 pilot (a reply box drawn in the v2 frame) has no seed page, so its seed is saved and
 * opens as a draft, in the draft's normal window.
 */
export const ownWindowOpensSeed = (state: { seed: boolean; draft: boolean; unsaved: boolean; v2: boolean }): boolean =>
  state.seed && !state.draft && !state.unsaved && !state.v2;

export const mailDraftSeedHref = (mailboxId: string, seedId: string, returnHref: string, options: { popout?: boolean } = {}): string => {
  const query = new URLSearchParams({ return: mailDraftReturnHref(returnHref, mailboxId) });
  if (options.popout) query.set("window", "1");
  return `/app/mail/${mailboxId}/compose/local/${seedId}?${query}`;
};

/**
 * New message's own parameters on a mailbox's URL (UI v2): `compose` opens its dialog over the mailbox, the others are
 * what it starts from. Closing the dialog drops them; a Command link drops its own as it runs.
 */
export const MAIL_COMPOSE_PARAMETERS = ["compose", "mailbox", "mailto", "autostart", "return"] as const;

/** The mailbox with New message's dialog over it, carrying what `/app/mail/compose` was asked, so reload and Back keep it. */
export const mailComposeDialogHref = (mailboxId: string, query: URLSearchParams): string => {
  const next = new URLSearchParams(query);
  next.set("compose", "1");
  return `/app/mail/${mailboxId}?${next}`;
};

/** Mail opens with `?draft=` in the draft's mailbox, which opens the draft as a window there. */
export const openInMailbox = (draft: { id: string; mailboxId: string }) =>
  window.location.replace(`/app/mail/${encodeURIComponent(draft.mailboxId)}?${new URLSearchParams({ draft: draft.id })}`);

export const mailtoHandlerTemplate = (origin: string): string => `${origin.replace(/\/+$/, "")}/app/mail/compose?mailto=%s`;

type MailtoRegistrationResult = { kind: "requested" } | { kind: "unsupported" } | { kind: "failed" };

export const registerMailtoHandler = (
  navigatorValue: Pick<Navigator, "registerProtocolHandler"> | Record<string, never>,
  origin: string,
): MailtoRegistrationResult => {
  if (!("registerProtocolHandler" in navigatorValue) || typeof navigatorValue.registerProtocolHandler !== "function") {
    return { kind: "unsupported" };
  }
  try {
    navigatorValue.registerProtocolHandler("mailto", mailtoHandlerTemplate(origin));
    return { kind: "requested" };
  } catch {
    return { kind: "failed" };
  }
};
