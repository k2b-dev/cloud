import { i18n } from "@k2b/stdlib";

/** The way out of a place that could not be loaded, said in its sentence: "You can try again." */
export const mailFailureMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      retrySentence: "You can {action}.",
      retryInline: "try again",
    },
    de: {
      retrySentence: "Du kannst es {action}.",
      retryInline: "erneut versuchen",
    },
  },
});

const bare = (sentence: string) => sentence.trim().replace(/\.$/, "");

/**
 * The sentence under the title of a failed place, with its retry inside. The reason stands before it, unless it is only
 * the `generic` words for this failure ("The mailbox could not be loaded."), which the title already says.
 */
export const mailRetry = (locale: string, reason?: string, generic?: string): { text: string; retryLabel: string } => {
  const { t } = mailFailureMessages.resolve([locale]);
  const said = reason?.trim() && bare(reason) !== bare(generic ?? "") ? reason.trim() : undefined;
  const ended = said && !/[.!?…]$/.test(said) ? `${said}.` : said;
  return { text: ended ? `${ended} ${t.retrySentence}` : t.retrySentence, retryLabel: t.retryInline };
};
