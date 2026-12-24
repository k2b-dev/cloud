import { convert, type HtmlToTextOptions } from "html-to-text";

/**
 * "Als Text kopieren": a message or a whole conversation as plain text, for the clipboard. Each message carries its
 * header lines, then its text. Loaded on demand, as html-to-text stays out of the mailbox's first load.
 */

type Address = { name: string | null; address: string };

export type MailCopyTextMessage = {
  from: Address[];
  to: Address[];
  cc?: Address[];
  sentAt: string | null;
  internalDate: string;
  subject: string;
  plainText: string | null;
  sanitizedHtml: string | null;
  security?: { linksDisabled: boolean } | null;
};

export type MailCopyTextLabels = {
  from: string;
  to: string;
  cc: string;
  date: string;
  subject: string;
  /** Stands where a link's address was, in a message whose links a security policy disables. */
  linkRemoved: string;
};

/** Content a reader never sees: hidden elements, images and embedded media (remote content) stay out of the text. */
const HIDDEN = [
  "[hidden]",
  '[style*="display:none"]',
  '[style*="display: none"]',
  '[style*="visibility:hidden"]',
  '[style*="visibility: hidden"]',
  "img",
  "picture",
  "video",
  "audio",
  "iframe",
  "object",
  "embed",
  "svg",
  "style",
  "script",
  "template",
];

const htmlOptions = (linksDisabled: boolean): HtmlToTextOptions => ({
  wordwrap: false,
  selectors: [
    ...HIDDEN.map((selector) => ({ selector, format: "skip" })),
    // "text (url)"; with links disabled only the words stay.
    {
      selector: "a",
      options: linksDisabled ? { ignoreHref: true } : { hideLinkHrefIfSameAsText: true, noAnchorUrl: true, linkBrackets: ["(", ")"] },
    },
    { selector: "ul", options: { itemPrefix: "- " } },
    { selector: "blockquote", options: { trimEmptyLines: true } },
    ...["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({ selector, options: { uppercase: false } })),
  ],
});

/** Web addresses in text: what a link would lead to, also when it stands as plain words. */
const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>()"']+/gi;

/** The text of a message: its text part when it has one, otherwise its sanitised HTML as readable text. */
export const mailMessageBodyText = (message: MailCopyTextMessage, labels: Pick<MailCopyTextLabels, "linkRemoved">): string => {
  const linksDisabled = message.security?.linksDisabled ?? false;
  let text = "";
  if (message.plainText?.trim()) text = message.plainText;
  else if (message.sanitizedHtml) {
    try {
      // A quote's empty line keeps its ">" without the space after it.
      text = convert(message.sanitizedHtml, htmlOptions(linksDisabled)).replace(/[ \t]+$/gm, "");
    } catch {
      text = "";
    }
  }
  if (linksDisabled) text = text.replace(URL_PATTERN, labels.linkRemoved);
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

const addresses = (list: Address[] | undefined): string =>
  (list ?? []).map((entry) => (entry.name?.trim() ? `${entry.name.trim()} <${entry.address}>` : entry.address)).join(", ");

/** One message: Von, An, Cc when it has one, Datum and Betreff, a blank line, then its text. */
export const mailMessageCopyText = (
  message: MailCopyTextMessage,
  labels: MailCopyTextLabels,
  formatDate: (value: string) => string,
): string => {
  const cc = addresses(message.cc);
  const head = [
    `${labels.from}: ${addresses(message.from)}`,
    `${labels.to}: ${addresses(message.to)}`,
    ...(cc ? [`${labels.cc}: ${cc}`] : []),
    `${labels.date}: ${formatDate(message.sentAt ?? message.internalDate)}`,
    `${labels.subject}: ${message.subject}`,
  ];
  const body = mailMessageBodyText(message, labels);
  return body ? `${head.join("\n")}\n\n${body}` : head.join("\n");
};

const SEPARATOR = "\n\n----------------------------------------\n\n";

/** A whole conversation, oldest message first, each with its header lines. */
export const mailConversationCopyText = (
  messages: readonly MailCopyTextMessage[],
  labels: MailCopyTextLabels,
  formatDate: (value: string) => string,
): string =>
  messages
    // in the order they arrived, as the server keeps the conversation (a sender's own date can be anything)
    .toSorted((a, b) => Date.parse(a.internalDate) - Date.parse(b.internalDate))
    .map((message) => mailMessageCopyText(message, labels, formatDate))
    .join(SEPARATOR);
