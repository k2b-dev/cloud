/** Generated messages of common and unusual structure. */
import { base64Lines, type MimePart } from "./mime-message";

export const file = (name: string, options: Partial<MimePart> = {}): MimePart => ({
  type: "application/pdf",
  disposition: "attachment",
  filename: name,
  encoding: "base64",
  content: base64Lines(`generated ${name} `.repeat(200)),
  ...options,
});
export const text = (content: string, options: Partial<MimePart> = {}): MimePart => ({
  type: "text/plain",
  parameters: { charset: "utf-8" },
  encoding: "8bit",
  content,
  ...options,
});
const html = (content: string, options: Partial<MimePart> = {}): MimePart => text(content, { type: "text/html", ...options });
export const multipart = (subtype: string, children: MimePart[], options: Partial<MimePart> = {}): MimePart => ({
  type: `multipart/${subtype}`,
  parameters: { boundary: `b-${subtype}-${children.length}` },
  children,
  ...options,
});
const forwarded = "From: other@example.test\r\nSubject: Inside\r\nContent-Type: text/plain\r\n\r\nText of the forwarded message";

/** `early`: the text can be shown before the attachments. Otherwise the message is loaded as a whole. */
export const structures: { name: string; root: MimePart; early: boolean }[] = [
  { name: "plain text and a file", root: multipart("mixed", [text("Hello"), file("a.pdf")]), early: true },
  { name: "only HTML and a file", root: multipart("mixed", [html("<p>Hello <b>you</b></p>"), file("a.pdf")]), early: true },
  {
    name: "both texts and a file",
    root: multipart("mixed", [multipart("alternative", [text("Plain"), html("<p>Rich</p>")]), file("a.pdf")]),
    early: true,
  },
  {
    name: "a picture in the text",
    root: multipart("related", [
      html('<p>Look <img src="cid:pic@example.test"></p>'),
      file("pic.png", { type: "image/png", disposition: "inline", contentId: "pic@example.test" }),
    ]),
    early: true,
  },
  {
    name: "a related part inside the alternatives",
    root: multipart("mixed", [
      multipart("alternative", [
        text("Plain"),
        multipart("related", [html('<img src="cid:x@example.test">'), file("x.png", { type: "image/png", contentId: "x@example.test" })]),
      ]),
      file("b.pdf"),
    ]),
    early: true,
  },
  {
    name: "several texts around files",
    root: multipart("mixed", [text("First"), file("a.pdf"), text("Second"), file("b.pdf"), html("<p>Third</p>")]),
    early: true,
  },
  { name: "the file before the text", root: multipart("mixed", [file("a.pdf"), text("After the file")]), early: true },
  {
    name: "a text file as attachment",
    root: multipart("mixed", [text("Body"), text("Notes", { disposition: "attachment", filename: "notes.txt" })]),
    early: true,
  },
  {
    name: "an HTML file as attachment",
    root: multipart("mixed", [text("Body"), html("<p>Report</p>", { disposition: "attachment", filename: "r.html" })]),
    early: true,
  },
  { name: "a text marked inline", root: multipart("mixed", [text("Inline", { disposition: "inline" }), file("a.pdf")]), early: true },
  { name: "an unknown disposition", root: multipart("mixed", [text("Odd", { disposition: "x-other" }), file("a.pdf")]), early: true },
  {
    name: "a signed message",
    root: multipart("signed", [
      multipart("mixed", [text("Signed"), file("a.pdf")]),
      file("smime.p7s", { type: "application/pkcs7-signature" }),
    ]),
    early: true,
  },
  {
    name: "an encrypted message",
    root: multipart("encrypted", [
      { type: "application/pgp-encrypted", content: "Version: 1" },
      { type: "application/octet-stream", disposition: "inline", filename: "encrypted.asc", content: "generated" },
    ]),
    early: true,
  },
  { name: "an S/MIME message as one part", root: file("smime.p7m", { type: "application/pkcs7-mime" }), early: true },
  {
    name: "a forwarded message as file",
    root: multipart("mixed", [
      text("See below"),
      { type: "message/rfc822", disposition: "attachment", filename: "mail.eml", content: forwarded },
    ]),
    early: true,
  },
  {
    name: "a forwarded message shown in place",
    root: multipart("mixed", [text("See below"), { type: "message/rfc822", disposition: "inline", content: forwarded }]),
    early: false,
  },
  {
    name: "a forwarded message without disposition",
    root: multipart("mixed", [text("See below"), { type: "message/rfc822", content: forwarded }, file("a.pdf")]),
    early: true,
  },
  {
    name: "a calendar invitation",
    root: multipart("mixed", [
      multipart("alternative", [
        text("Invitation"),
        html("<p>Invitation</p>"),
        text("BEGIN:VCALENDAR\r\nEND:VCALENDAR", { type: "text/calendar" }),
      ]),
      file("agenda.pdf"),
    ]),
    early: true,
  },
  {
    name: "a delivery report",
    root: multipart("report", [
      text("It could not be delivered"),
      { type: "message/delivery-status", content: "Reporting-MTA: dns; mx.example.test\r\n\r\nFinal-Recipient: rfc822; a@example.test" },
      { type: "message/rfc822", content: forwarded },
    ]),
    early: true,
  },
  {
    name: "quoted-printable text",
    root: multipart("mixed", [text("Gr=C3=BC=C3=9Fe =\r\nweiter", { encoding: "quoted-printable" }), file("a.pdf")]),
    early: true,
  },
  {
    name: "base64 text",
    root: multipart("mixed", [text(base64Lines("Grüße in Base64"), { encoding: "base64" }), file("a.pdf")]),
    early: true,
  },
  {
    name: "text in an older character set",
    root: multipart("mixed", [text("", { parameters: { charset: "iso-8859-1" }, content: Buffer.from("Grüße", "latin1") }), file("a.pdf")]),
    early: true,
  },
  {
    name: "text in an unknown character set",
    root: multipart("mixed", [text("", { parameters: { charset: "x-unknown" }, content: Buffer.from([0x47, 0xfc, 0x21]) }), file("a.pdf")]),
    early: true,
  },
  {
    name: "format=flowed text",
    root: multipart("mixed", [text("One line \r\ngoes on", { parameters: { charset: "utf-8", format: "flowed" } }), file("a.pdf")]),
    early: true,
  },
  {
    name: "a text part without headers",
    root: multipart("mixed", [{ type: "", content: "No headers at all" }, file("a.pdf")]),
    early: true,
  },
  {
    name: "text around the parts",
    root: multipart("mixed", [text("Body"), file("a.pdf")], { preamble: "Not shown", epilogue: "Not shown either" }),
    early: true,
  },
  { name: "an empty text", root: multipart("mixed", [text(""), file("a.pdf")]), early: true },
  { name: "files only", root: multipart("mixed", [file("a.pdf"), file("b.pdf")]), early: true },
  {
    name: "a file without a name",
    root: multipart("mixed", [text("Body"), { type: "application/octet-stream", encoding: "base64", content: base64Lines("x") }]),
    early: true,
  },
  {
    name: "a file name in several encoded pieces",
    root: multipart("mixed", [
      text("Body"),
      file("a.pdf", {
        rawHeaders: [
          "Content-Type: application/pdf",
          "Content-Transfer-Encoding: base64",
          "Content-Disposition: attachment; filename*0*=utf-8''Pr%C3%BCf; filename*1*=bericht.pdf",
        ],
      }),
    ]),
    early: true,
  },
  {
    name: "a folded boundary with spaces",
    root: multipart("mixed", [text("Body"), file("a.pdf")], { parameters: { boundary: "=_ part one two" } }),
    early: true,
  },
  {
    name: "a boundary that is not plain text",
    root: multipart("mixed", [text("Body"), file("a.pdf")], { parameters: { boundary: "grün" } }),
    early: false,
  },
  { name: "no boundary in the structure", root: multipart("mixed", [text("Body"), file("a.pdf")], { parameters: {} }), early: false },
  { name: "one plain text", root: text("Only text"), early: false },
  { name: "texts without a file", root: multipart("alternative", [text("Plain"), html("<p>Rich</p>")]), early: false },
  { name: "a text that is itself large", root: multipart("mixed", [text("x".repeat(1024 * 1024 + 1)), file("a.pdf")]), early: false },
];
