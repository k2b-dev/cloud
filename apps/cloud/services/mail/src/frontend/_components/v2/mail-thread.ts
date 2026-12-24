import type { MailWorkspaceMessage } from "../../../service/workspace";
import { normalizeContentId, referencedContentIds } from "../mail-message-presentation";

/** Only an unambiguous earlier message can be the source of a jump. Equal or cyclic headers cannot loop. */
export function replyHistory<
  Message extends Pick<MailWorkspaceMessage, "id" | "messageId" | "parentMessageId" | "subject" | "writer" | "from" | "security">,
>(messages: readonly Message[]) {
  const byHeader = new Map<string, Message | null>();
  const children = new Map<string, Message[]>();
  const parent = new Map<string, Message>();
  const original = new Map<string, Message>();
  const roots: Message[] = [];
  const indirect = new Set<string>();
  let previous: Message | undefined;
  for (const message of messages) {
    const source = message.parentMessageId && byHeader.get(message.parentMessageId);
    if (source) {
      parent.set(message.id, source);
      // A forwarded body is untrusted text. Only target an earlier, readable source from this conversation.
      if (/^(?:fwd?|wg)\s*:/i.test(message.subject.trim()) && !source.writer && source.from.length && !source.security?.linksDisabled)
        original.set(message.id, source);
      if (source !== previous) indirect.add(message.id);
      const replies = children.get(source.id) ?? [];
      replies.push(message);
      children.set(source.id, replies);
    } else roots.push(message);
    if (message.messageId) byHeader.set(message.messageId, byHeader.has(message.messageId) ? null : message);
    previous = message;
  }
  const rows: { message: Message; depth: number }[] = [];
  const visit = (message: Message, depth: number) => {
    rows.push({ message, depth });
    for (const child of children.get(message.id) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return { parent, original, indirect, rows, branches: [...children.values()].filter((replies) => replies.length > 1).length };
}

/** The header, the tiles and the viewer must agree about inline images and blocked files. */
export function messageFiles(message: Pick<MailWorkspaceMessage, "security" | "sanitizedHtml" | "attachments">) {
  if (message.security?.linksDisabled || !message.attachments.length) return [];
  const inline = new Set(referencedContentIds(message.sanitizedHtml ?? ""));
  return message.attachments.filter((file) => !file.contentId || !inline.has(normalizeContentId(file.contentId)));
}

export const fileHref = (mailbox: string, message: string, id: string) =>
  `/api/mail/mailboxes/${mailbox}/messages/${message}/attachments/${id}`;
