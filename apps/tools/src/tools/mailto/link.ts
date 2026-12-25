import { addressOf } from "@k2b/ui/v2";

export type Draft = { to: string; cc: readonly string[]; bcc: readonly string[]; subject: string; body: string };

/** A quoted part, such as `"Berg, Anna"`: a comma or a bracket inside it is one of its signs. */
const quoted = String.raw`"(?:[^"\\]|\\.)*"`;
/** One entry of a list: everything up to a comma or semicolon outside quotes and `<…>`. */
const entry = new RegExp(String.raw`(?:${quoted}|<(?:${quoted}|[^<>"])*>|[^,;"<>])+`, "g");
/** A name without quotes may hold a comma where its address is the only one (`Berg, Anna <anna@example.org>`). */
const oneWithName = new RegExp(String.raw`^(?:${quoted}|[^<>"@])*<(?:${quoted}|[^<>"])*>$`);
/** `name <address>`, with nothing behind the address and no second one before it. */
const withName = new RegExp(String.raw`^(?:${quoted}|[^<>"])*<(?:${quoted}|[^<>"])*>$`);
/** The name before the `@` may be quoted and then holds any sign (`"a,b"@example.org`). */
const address = new RegExp(String.raw`^(?:${quoted}|[^\s@<>"]+)@[^\s@<>"]+$`);

/** The bare addresses of the "To" field, or nothing when one of its entries is no address. */
export const recipients = (to: string): string[] | undefined => {
  const one = oneWithName.test(to.trim());
  // what no entry takes is a separator; anything else is a quote or bracket that is never closed
  if (!one && /[^,;\s]/.test(to.replace(entry, ""))) return undefined;
  const list = (one ? [to] : (to.match(entry) ?? [])).map((item) => item.trim()).filter(Boolean);
  const bare = list.map((item) => (withName.test(item) ? item.slice(item.lastIndexOf("<") + 1, -1).trim() : item));
  return bare.length > 0 && bare.every((item) => address.test(item)) ? bare : undefined;
};

/** `encodeURIComponent` leaves brackets and the apostrophe; they would end a Markdown link or an attribute. */
const encode = (value: string) =>
  encodeURIComponent(value.toWellFormed()).replace(/[()']/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`);

/** The addresses of a header: the `@` of each and the commas between them stay plain (RFC 6068), all else is encoded. */
const addresses = (list: readonly string[]) =>
  list
    .map((item) => {
      // the last `@`: one before it stands inside a quoted name and is encoded
      const at = item.lastIndexOf("@");
      return at < 0 ? encode(item) : `${encode(item.slice(0, at))}@${encode(item.slice(at + 1))}`;
    })
    .join(",");

const escapeHtml = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The `mailto:` link of a draft, and the same link as Markdown and HTML with `label` as its words. */
export const emailLink = (draft: Draft, label: (to: string) => string) => {
  const to = recipients(draft.to);
  if (!to) return undefined;
  const params: string[] = [];
  // a tag may hold a display form ("Anna <anna@example.org>"); the link takes the bare address
  if (draft.cc.length > 0) params.push(`cc=${addresses(draft.cc.map(addressOf))}`);
  if (draft.bcc.length > 0) params.push(`bcc=${addresses(draft.bcc.map(addressOf))}`);
  if (draft.subject.trim()) params.push(`subject=${encode(draft.subject.trim())}`);
  // a line break in a mail link is CR LF (RFC 6068)
  if (draft.body.trim()) params.push(`body=${encode(draft.body.trim().replace(/\r?\n/g, "\r\n"))}`);
  const href = `mailto:${addresses(to)}${params.length > 0 ? `?${params.join("&")}` : ""}`;
  const words = draft.subject.trim() || label(to.join(", "));
  return {
    href,
    markdown: `[${words.replace(/[\\[\]<>`*_]/g, "\\$&")}](${href})`,
    html: `<a href="${escapeHtml(href)}">${escapeHtml(words)}</a>`,
  };
};
