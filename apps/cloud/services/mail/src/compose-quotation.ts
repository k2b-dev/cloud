import { type DateContext, dates, i18n } from "@k2b/stdlib";
import { findMarkdownInfoBlocks, scanMarkdownInfoBlock } from "@k2b/ui";
import type { MailAddress } from "./contracts";
import { messageForwardTextOf } from "./forward-text";

type QuoteMessage = {
  from: MailAddress[];
  to: MailAddress[];
  subject: string;
  internalDate: string;
  plainText: string | null;
  forwardText?: string;
};

export const mailComposeDerivationMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      forwardedMessage: "Forwarded message",
      from: "From",
      date: "Date",
      subject: "Subject",
      to: "To",
      unknownSender: "Unknown sender",
      noSubject: "(no subject)",
      undisclosedRecipients: "Undisclosed recipients",
      quoteAttribution: ({ date, sender }: { date: string; sender: string }) => `${date} ${sender} wrote:`,
    },
    de: {
      forwardedMessage: "Weitergeleitete Nachricht",
      from: "Von",
      date: "Datum",
      subject: "Betreff",
      to: "An",
      unknownSender: "Unbekannter Absender",
      noSubject: "(kein Betreff)",
      undisclosedRecipients: "Nicht offengelegte Empfänger",
      quoteAttribution: ({ date, sender }) => `Am ${date} schrieb ${sender}:`,
    },
  },
});

export const formatMailAddress = (address: MailAddress): string =>
  address.name ? `${address.name} <${address.address}>` : address.address;

export const replySubject = (subject: string): string => (/^re:/i.test(subject) ? subject : `Re: ${subject}`);
export const forwardSubject = (subject: string): string => (/^fwd:/i.test(subject) ? subject : `Fwd: ${subject}`);

/** Whether a line is the one that `quoteReplyBody` writes above a quote: "… Ada wrote:" or "Am … schrieb Ada:". */
export const isReplyAttribution = (line: string): boolean => line.endsWith(":") && /\b(?:wrote|schrieb)\b/iu.test(line);

const belowAttribution = (text: string, from: number): boolean =>
  from > 1 && isReplyAttribution(text.slice(text.lastIndexOf("\n", from - 2) + 1, from).trimEnd());

/** `text` with what `write` returns in place of each info block in the form of a quote (`> [!note]`). */
const replaceQuoteBlocks = (text: string, write: (source: string, inside: string, from: number) => string): string => {
  let result = "";
  let at = 0;
  for (const { from, length, word, body } of findMarkdownInfoBlocks(text)) {
    if (word === undefined) continue;
    result += text.slice(at, from) + write(text.slice(from, from + length), body, from);
    at = from + length;
  }
  return result + text.slice(at);
};

/**
 * Text of somebody else that starts with `[!word]` would turn its quote into an info block, which goes out without any
 * sign of a quotation. An empty quote line above it keeps the quote, and the sent message does not show that line.
 */
const keepQuotes = (text: string, isQuotation: (from: number) => boolean = () => true): string =>
  replaceQuoteBlocks(text, (source, _inside, from) => (isQuotation(from) ? `>\n${source}` : source));

/**
 * Keeps the quotations of a draft that has no such line, as those that Mail wrote before `[!word]` made an info block:
 * a quote right below its "… wrote:" line, and every quote from `history` on, where a forwarded message starts.
 */
export const keepDraftQuotes = (body: string, history: number): string =>
  keepQuotes(body, (from) => from >= history || belowAttribution(body, from));

export const forwardMessageBody = (message: QuoteMessage, dateConfig: DateContext, locale = dateConfig.locale ?? "en"): string => {
  const { t } = mailComposeDerivationMessages.resolve([locale]);
  const localizedDateConfig = { ...dateConfig, locale };
  return keepQuotes(`

---------- ${t.forwardedMessage} ----------
${t.from}: ${message.from.map(formatMailAddress).join(", ") || t.unknownSender}
${t.date}: ${dates.formatDateTime(message.internalDate, localizedDateConfig)}
${t.subject}: ${message.subject || t.noSubject}
${t.to}: ${message.to.map(formatMailAddress).join(", ") || t.undisclosedRecipients}

${messageForwardTextOf(message)}`);
};

/**
 * Whether a body quotes on its own, as "Quote selection" does: a Markdown quote line or an HTML blockquote outside code
 * blocks. Then the whole original stays out, so nothing goes along twice. An info block (`> [!note]`) is no quote, only
 * what it holds can be one, unless it stands right below a "… wrote:" line.
 */
export const bodyQuotes = (body: string): boolean => {
  const prose = replaceQuoteBlocks(body, (source, inside, from) => (belowAttribution(body, from) ? source : `${inside}\n`)).replace(
    /^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm,
    "",
  );
  return /^ {0,3}>/m.test(prose) || /<blockquote\b/i.test(prose);
};

/**
 * The quote a reply draft gets when its caller does not choose: a reply or reply all with a source message quotes it,
 * unless the body quotes on its own. An explicit choice, null included, always wins.
 */
export const defaultReplyQuoteSource = <T>(params: {
  quoteSource: T | null | undefined;
  intent: string | undefined;
  sourceMessageId: string | null | undefined;
  body: string;
  quote: () => T;
}): T | null => {
  if (params.quoteSource !== undefined) return params.quoteSource;
  const replies = params.intent === "reply" || params.intent === "reply_all";
  return replies && params.sourceMessageId && !bodyQuotes(params.body) ? params.quote() : null;
};

export const quoteReplyBody = (
  message: QuoteMessage,
  selectedText: string,
  dateConfig: DateContext,
  locale = dateConfig.locale ?? "en",
): string => {
  const { t } = mailComposeDerivationMessages.resolve([locale]);
  const sender = message.from[0]?.name || message.from[0]?.address || t.unknownSender;
  const date = dates.formatDateTime(message.internalDate, { ...dateConfig, locale });
  const quote = selectedText
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  // Every line has a `>`, so this is one quote and its first line alone decides what it is.
  const opensBlock = scanMarkdownInfoBlock(quote.slice(0, quote.search(/\n|$/))) !== null;
  return `${t.quoteAttribution({ date, sender })}\n${opensBlock ? ">\n" : ""}${quote}\n\n`;
};
