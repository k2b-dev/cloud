import { z } from "zod";
import type { CapabilityManifest } from "./capabilities";
import { CAPABILITY_MAX_REQUEST_BYTES } from "./capability-calls";
import { type CapabilityContract, type CapabilityContractIssue, capabilityContractIssues } from "./capability-compatibility";
import { CloudResourceRefSchema } from "./resource-reference";

/*
 * Bounds of a drafted message. The field limits are those of Mail's public `draft.create` (`InlineAttachmentInputSchema`
 * and `DraftCreateInputSchema` in apps/cloud/services/mail/src/capability-contracts.ts), the provider that existed when the role
 * was introduced; the text counts UTF-8 bytes, which is within Mail's 64 Ki characters. The field limits alone can add
 * up to more than the capability request budget (`CAPABILITY_MAX_REQUEST_BYTES`, 256 KiB): 200 recipients with escaped
 * names reach about 300 KiB. So the whole input, as JSON in UTF-8, must also fit that budget less 1 KiB for the
 * invocation envelope (`{"input":…}` and an optional target), and a consumer learns that before the call.
 */
/** The whole create input as JSON (`JSON.stringify`) in UTF-8 bytes. */
export const MESSAGE_DRAFT_CREATE_INPUT_MAX_BYTES = CAPABILITY_MAX_REQUEST_BYTES - 1024;
/** One attachment of at most 105 KiB decoded. */
export const MESSAGE_DRAFT_ATTACHMENT_MAX_BYTES = 105 * 1024;
/** Base64 of 105 KiB, rounded up to whole KiB. */
export const MESSAGE_DRAFT_ATTACHMENT_MAX_BASE64 = 140 * 1024;
export const MESSAGE_DRAFT_MAX_ATTACHMENTS = 1;
export const MESSAGE_DRAFT_MAX_RECIPIENTS = 200;
/** RFC 5322's line limit, which Mail applies to the subject. */
export const MESSAGE_DRAFT_SUBJECT_MAX = 998;
/** Plain-text body in UTF-8 bytes. */
export const MESSAGE_DRAFT_TEXT_MAX_BYTES = 64 * 1024;
export const MESSAGE_DRAFT_RECIPIENT_NAME_MAX = 200;
/** Senders per page; a sender is a few hundred bytes, so a page stays far below the 256 KiB result budget. */
export const MESSAGE_DRAFT_SENDERS_PAGE_LIMIT = 100;

/** Bytes that base64 text decodes to; contracts also run in the browser, which has no `Buffer`. */
const decodedBase64Bytes = (value: string) => Math.floor((value.length * 3) / 4) - (value.match(/=*$/)?.[0].length ?? 0);
const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength;
const CursorSchema = z.string().min(1).max(2048).describe("Opaque continuation cursor; keep the other inputs unchanged.");
const AddressSchema = z.string().email().max(320);

export const MessageDraftSendersInputSchema = z
  .object({
    cursor: CursorSchema.optional(),
    limit: z.number().int().min(1).max(MESSAGE_DRAFT_SENDERS_PAGE_LIMIT).default(50).describe("Maximum senders in this page."),
  })
  .strict();
export const MessageDraftSenderSchema = z
  .object({
    account: CloudResourceRefSchema.describe("Where the draft is created, such as a mailbox."),
    accountTitle: z.string().min(1).max(500).describe("The account's name for people."),
    identity: CloudResourceRefSchema.describe("The sender the draft is sent from."),
    label: z.string().min(1).max(500).describe("The sender's name in a picker."),
    name: z.string().max(500).nullable().describe("Display name in the From header, or null."),
    address: AddressSchema.describe("Address in the From header."),
    isDefault: z.boolean().describe("The account's default sender."),
  })
  .strict();
/** Only senders the caller may create drafts from now: ready to send and in an account they may compose new messages in. */
export const MessageDraftSendersDataSchema = z.array(MessageDraftSenderSchema).max(MESSAGE_DRAFT_SENDERS_PAGE_LIMIT);

export const MessageDraftRecipientSchema = z
  .object({
    name: z.string().max(MESSAGE_DRAFT_RECIPIENT_NAME_MAX).nullable().optional().describe("Optional display name."),
    address: AddressSchema.describe("Recipient address."),
  })
  .strict();
export const MessageDraftAttachmentSchema = z
  .object({
    filename: z.string().trim().min(1).max(255).describe("Filename shown to recipients."),
    contentType: z.string().trim().min(1).max(255).describe("MIME type with parameters, such as text/calendar; method=REQUEST."),
    base64: z
      .string()
      .min(1)
      .max(MESSAGE_DRAFT_ATTACHMENT_MAX_BASE64)
      .refine((value) => decodedBase64Bytes(value) <= MESSAGE_DRAFT_ATTACHMENT_MAX_BYTES, "Attachment exceeds 105 KiB")
      .describe("Base64 content of at most 105 KiB decoded."),
  })
  .strict();
export const MessageDraftCreateInputSchema = z
  .object({
    account: CloudResourceRefSchema.describe("Account of a sender from the senders Query."),
    identity: CloudResourceRefSchema.describe("Sender from the senders Query."),
    to: z.array(MessageDraftRecipientSchema).min(1).max(MESSAGE_DRAFT_MAX_RECIPIENTS).describe("Primary recipients."),
    subject: z.string().max(MESSAGE_DRAFT_SUBJECT_MAX).describe("Subject."),
    text: z
      .string()
      .max(MESSAGE_DRAFT_TEXT_MAX_BYTES)
      .refine((value) => utf8Bytes(value) <= MESSAGE_DRAFT_TEXT_MAX_BYTES, "Text exceeds 64 KiB")
      .describe("Plain-text body of at most 64 KiB in UTF-8."),
    attachments: z.array(MessageDraftAttachmentSchema).max(MESSAGE_DRAFT_MAX_ATTACHMENTS).default([]).describe("Attachments."),
  })
  .strict()
  .refine((input) => utf8Bytes(JSON.stringify(input)) <= MESSAGE_DRAFT_CREATE_INPUT_MAX_BYTES, {
    message: "The draft exceeds 255 KiB as JSON; shorten the text, the recipients or the attachment",
  });
/** The draft; consumers link it with `cloudResourceHref`, which opens it for editing. */
export const MessageDraftCreateDataSchema = z.object({ draft: CloudResourceRefSchema }).loose();

/** The senders Query is closed-world; creating is idempotent, so a retry with the same key returns the same draft. */
export const messageDrafts = {
  senders: { kind: "query", input: MessageDraftSendersInputSchema, data: MessageDraftSendersDataSchema },
  create: { kind: "action", idempotency: "required", input: MessageDraftCreateInputSchema, data: MessageDraftCreateDataSchema },
} as const satisfies Record<string, CapabilityContract>;
export type MessageDraftFunction = keyof typeof messageDrafts;
export const MESSAGE_DRAFT_FUNCTIONS = ["senders", "create"] as const satisfies readonly MessageDraftFunction[];
export type MessageDraftIssue = CapabilityContractIssue & { function: MessageDraftFunction; localId: string };

/** Startup and registry check of a `messageDrafts` declaration against the contract. */
export const messageDraftsIssues = (manifest: CapabilityManifest): MessageDraftIssue[] => {
  const declaration = manifest.messageDrafts;
  if (!declaration) return [];
  return MESSAGE_DRAFT_FUNCTIONS.flatMap((name) => {
    const localId = declaration[name];
    const query = manifest.queries.find((operation) => operation.localId === localId);
    const action = manifest.actions.find((operation) => operation.localId === localId);
    const issues: CapabilityContractIssue[] = query
      ? capabilityContractIssues(messageDrafts[name], { kind: "query", operation: query })
      : action
        ? capabilityContractIssues(messageDrafts[name], { kind: "action", operation: action })
        : [{ code: "kind", path: "$", message: `No Query or Action named ${localId}` }];
    const operation = query ?? action;
    if (operation?.openWorld) issues.push({ code: "kind", path: "$", message: "Message draft operations must have openWorld: false" });
    // People reach both through the consumer under their own authority.
    if (query?.appOnly || operation?.appCallers)
      issues.push({ code: "kind", path: "$", message: "Message draft operations must be person-callable" });
    if (action?.destructive) issues.push({ code: "kind", path: "$", message: "Creating a draft must not be destructive" });
    // The account is input, not a target, so a mandate without grants would not bind it to one account.
    const policy = action && manifest.policies && Object.hasOwn(manifest.policies, localId) ? manifest.policies[localId] : undefined;
    if (policy && "silent" in policy && policy.routines !== false)
      issues.push({ code: "kind", path: "$", message: "Creating a draft must declare routines: false" });
    return issues.map((issue) => ({ ...issue, function: name, localId }));
  });
};

export type MessageDraftSendersInput = z.output<typeof MessageDraftSendersInputSchema>;
export type MessageDraftSender = z.output<typeof MessageDraftSenderSchema>;
export type MessageDraftRecipient = z.output<typeof MessageDraftRecipientSchema>;
export type MessageDraftAttachment = z.output<typeof MessageDraftAttachmentSchema>;
export type MessageDraftCreateInput = z.output<typeof MessageDraftCreateInputSchema>;
export type MessageDraftCreateData = z.output<typeof MessageDraftCreateDataSchema>;
