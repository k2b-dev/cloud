import sanitizeHtml from "sanitize-html";
import { emailFooterWords } from "../../shared/email-footer";
import { EMAIL_HTML_SANITIZE_OPTIONS } from "../../shared/email-html";
import * as settings from "../settings";
import { coreSettings } from "../settings/api";

const sanitizeContent = (content: string): string => sanitizeHtml(content, { allowedTags: [], allowedAttributes: {} });

// sanitize-html decodes entities before escaping &, < and > again. Decode only
// those escapes once, so literal entity text is not recursively interpreted.
const htmlText = (html: string): string =>
  sanitizeContent(html.replace(/<(?:br|hr)\b[^>]*>|<\/(?:p|pre|blockquote|div|h[1-6]|li|tr|td|th|ul|ol|table)>/gi, " "))
    .replace(/&(amp|lt|gt);/g, (entity) => (entity === "&amp;" ? "&" : entity === "&lt;" ? "<" : ">"))
    .replace(/\s+/g, " ")
    .trim();

// The frame has no stylesheet, so a `pre` would keep the client default `white-space: pre` and push long
// lines past the frame. The sender's own style comes last and still wins.
const frameHtmlOptions = {
  ...EMAIL_HTML_SANITIZE_OPTIONS,
  transformTags: {
    ...EMAIL_HTML_SANITIZE_OPTIONS.transformTags,
    pre: (tagName, attribs) => ({
      tagName,
      attribs: { ...attribs, style: `white-space:pre-wrap;overflow-wrap:break-word;${attribs.style ?? ""}` },
    }),
  },
} satisfies sanitizeHtml.IOptions;

export const prepareNotificationEmail = async (opts: {
  content?: string;
  rawHtml?: string;
  /** The language of the subject. Without it, the default language of Cloud applies. */
  locale?: string;
}): Promise<{ html: string; text: string }> => {
  const rawAppUrl = await settings.get<string>("app.url");
  const appUrl = rawAppUrl.startsWith("http") ? rawAppUrl : `https://${rawAppUrl}`;
  const appName = await settings.get<string>("app.name");
  const body = opts.rawHtml ? sanitizeHtml(opts.rawHtml, frameHtmlOptions) : opts.content ? `<p>${sanitizeContent(opts.content)}</p>` : "";
  const locale = opts.locale ?? (await settings.get<string>("app.locale"));
  return { html: await buildHtml(appUrl, appName, body, locale), text: opts.content ? sanitizeContent(opts.content) : htmlText(body) };
};

/**
 * Builds the default HTML mail template wrapper when no raw HTML was provided.
 */
const buildHtml = async (appUrl: string, appName: string, content: string, locale: string) => {
  const footer = emailFooterWords(locale);
  const logoUri = await coreSettings.get<string>("app.logo");
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
    <tr><td align="center">
      <table width="100%" style="max-width:520px;" cellpadding="0" cellspacing="0">

        <!-- Header -->
        <tr><td style="background:#ffffff;padding:20px 24px;border-radius:12px 12px 0 0;border:1px solid #e4e4e7;border-bottom:none;">
          <table cellpadding="0" cellspacing="0"><tr>
          ${
            logoUri
              ? `<td style="padding-right:12px;vertical-align:middle;">
              <img src="${logoUri}" alt="Logo" width="28" height="28" style="display:block;">
            </td>`
              : ""
          }
            <td style="vertical-align:middle;">
              <span style="font-size:16px;font-weight:600;color:#18181b;">${appName}</span>
            </td>
          </tr></table>
        </td></tr>

        <!-- Content -->
        <tr><td style="background:#ffffff;padding:28px 24px;border-left:1px solid #e4e4e7;border-right:1px solid #e4e4e7;">
          <div style="font-size:14px;line-height:1.6;color:#27272a;">
            ${content}
          </div>
        </td></tr>

        <!-- Footer -->
        <tr><td style="background:#fafafa;padding:16px 24px;border-radius:0 0 12px 12px;border:1px solid #e4e4e7;border-top:none;">
          <p style="margin:0 0 8px;font-size:11px;color:#71717a;text-align:center;">
            <a href="${appUrl}/impressum" style="color:#71717a;text-decoration:underline;">${footer.imprint}</a>
            &nbsp;&middot;&nbsp;
            <a href="${appUrl}/legal/terms" style="color:#71717a;text-decoration:underline;">${footer.terms}</a>
            &nbsp;&middot;&nbsp;
            <a href="${appUrl}/legal/privacy" style="color:#71717a;text-decoration:underline;">${footer.privacy}</a>
          </p>
          <p style="margin:0;font-size:11px;color:#a1a1aa;text-align:center;">
            ${footer.automatic}
          </p>
        </td></tr>

      </table>
    </td></tr>
  </table>
</body>
<!-- the answer is 42 ;D -->
</html>
`;
};
