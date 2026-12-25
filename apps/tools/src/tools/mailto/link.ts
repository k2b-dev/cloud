import { addressOf } from "@k2b/ui/v2";

export type Draft = { to: string; cc: readonly string[]; bcc: readonly string[]; subject: string; body: string };

/** The bare addresses of the "To" field, or nothing when one of its entries is no address. */
export const recipients = (to: string): string[] | undefined => {
  // one address with a name may hold a comma ("Berg, Anna" <anna@example.org>)
  const list = (/^[^<]*<[^<>]*>$/.test(to.trim()) ? [to] : to.split(/[,;]/)).map((entry) => addressOf(entry.trim())).filter(Boolean);
  return list.length > 0 && list.every((address) => /^[^\s@<>"]+@[^\s@<>"]+$/.test(address)) ? list : undefined;
};

/** `encodeURIComponent` leaves brackets and the apostrophe; they would end a Markdown link or an attribute. */
const encode = (value: string) =>
  encodeURIComponent(value.toWellFormed()).replace(/[()']/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`);

const escapeHtml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The `mailto:` link of a draft, and the same link as Markdown and HTML with `label` as its words. */
export const emailLink = (draft: Draft, label: (to: string) => string) => {
  const to = recipients(draft.to);
  if (!to) return undefined;
  const params: string[] = [];
  // a tag may hold a display form ("Anna <anna@example.org>"); the link takes the bare address
  if (draft.cc.length > 0) params.push(`cc=${encode(draft.cc.map(addressOf).join(","))}`);
  if (draft.bcc.length > 0) params.push(`bcc=${encode(draft.bcc.map(addressOf).join(","))}`);
  if (draft.subject.trim()) params.push(`subject=${encode(draft.subject.trim())}`);
  // a line break in a mail link is CR LF (RFC 6068)
  if (draft.body.trim()) params.push(`body=${encode(draft.body.trim().replace(/\r?\n/g, "\r\n"))}`);
  const href = `mailto:${encode(to.join(","))}${params.length > 0 ? `?${params.join("&")}` : ""}`;
  const words = draft.subject.trim() || label(to.join(", "));
  return {
    href,
    markdown: `[${words.replace(/[\\[\]<>`*_]/g, "\\$&")}](${href})`,
    html: `<a href="${escapeHtml(href)}">${escapeHtml(words)}</a>`,
  };
};
