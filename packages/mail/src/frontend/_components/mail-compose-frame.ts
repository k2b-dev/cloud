import type { Accessor, JSX } from "solid-js";
import type { MailReplyFrameChoice, MailReplyFrameMenu } from "./mail-reply-frame";

/**
 * Another presentation of a draft in its own place (a compose window, the Assistant's draft panel), chosen by its host
 * (the Mail v2). As with the reply box's frame, the composer keeps every draft, save, lease, recipient, attachment,
 * assistant and send rule and hands the frame the parts it already drew (the recipient fields, the subject, the text,
 * the notices) plus the state and the deeds of its rows and its bar. The frame only places them. Without a frame the
 * draft draws v1, unchanged.
 */
export type MailComposeFrame = {
  render: (parts: MailComposeFrameParts) => JSX.Element;
  /** Send alone, in the frame's look, where the host holds it outside the frame: a phone sheet's head. */
  send: (send: MailComposeFrameSend) => JSX.Element;
};

export type MailComposeFrameSend = MailComposeFrameParts["send"];

export type MailComposeFrameParts = {
  /** What is being written, for assistive technology, such as "New message". */
  label: () => string;
  editable: Accessor<boolean>;
  /** The sender the message goes out from, with its menu; null while no verified sender can send (a notice says why). */
  sender: () => { name: string; address: string; choice: MailReplyFrameChoice | null } | null;
  /** The To field: the recipients as removable chips, typed addresses and suggestions. */
  to: JSX.Element;
  /** The Cc and Bcc fields, shown once someone asks for them or a draft has them. */
  cc: JSX.Element;
  bcc: JSX.Element;
  ccShown: Accessor<boolean>;
  showCc: (field: "cc" | "bcc") => void;
  /** The subject field. */
  subject: JSX.Element;
  /** Someone else writing along in a shared draft. */
  peers: JSX.Element;
  /** The lines above the text: a suggestion, and why the draft waits or cannot be edited, each with its way out. */
  top: JSX.Element;
  /** The text with its attachments, signature and quote, as one scrolling surface. */
  body: JSX.Element;
  /** Puts the caret at the end of the text and focuses it: a click into the empty room of the writing surface. */
  focusEnd: () => void;
  /** Where a shared draft says why Send waits, right above the bar. */
  hint: JSX.Element;
  tools: {
    /** Formatting is offered for Markdown text only. */
    formatting: () => { pressed: boolean; disabled: boolean; toggle: () => void; label: string } | null;
    attach: { label: () => string; disabled: () => boolean; run: () => void };
    signature: () => MailReplyFrameChoice | null;
    /** Only where the calendar integration is available. */
    calendar: () => { label: string; disabled: boolean; run: () => void } | null;
    /** The assistant, link, emoji, preview, delivery and message options, plain text, recovery and a shared draft's deeds. */
    more: MailReplyFrameMenu;
  };
  /** What happens to the text right now (saving, saved, offline, uploading), at its fixed place in the bar. */
  status: JSX.Element;
  discard: { label: () => string; disabled: () => boolean; run: () => void };
  /** Tomorrow morning, Monday morning, or a chosen time: the same scheduled Send as v1's. */
  sendLater: MailReplyFrameMenu;
  send: {
    label: () => string;
    /** The same Send as v1's, with every review and guard; after a failure it repeats the failed delivery. */
    run: () => void;
    busy: () => boolean;
    disabled: () => boolean;
    /** Why Send waits, said where Send is. */
    blocked: () => string | null;
    /** False where the host holds Send itself, such as a phone sheet's head above the keyboard. */
    inBar: () => boolean;
  };
};
